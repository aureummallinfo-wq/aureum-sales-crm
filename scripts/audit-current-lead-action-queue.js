'use strict';
// Read-only operational reconciliation. Never run this as a migration or as a
// scheduler. Requires an explicitly verified workspace and an authorized DB URL.
const {currentActionProjectionSql,currentAdminActionScopeSql,ownerScopeDriftSql,responseDueSoonHours}=require('../backend/db/lead-action-queue-repository');
const {WINDOW_HOURS}=require('../backend/lead-response-accountability');
const {sqlLeadBankSource,sqlMetaOrigin}=require('../backend/lead-origin');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function checkedCount(value){const num=Number(value);if(!Number.isSafeInteger(num)||num<0)throw Error('Invalid aggregate count');return num;}
// The existing registry origin predicates take Lead Bank precedence over
// external IDs and recognize Meta attribution fields in both metadata levels.
// Return a fixed bucket, never store or expose source names or personal data.
const externalOrigin="lower(btrim(coalesce(nullif(l.external_source,''), l.metadata->>'external_source','')))";
const originEvidence=['form_id','form_name','source_form','source_form_name','external_lead_id','meta_lead_id','staging_id','meta_staging_id','source_channel'].flatMap(key=>[
  `nullif(btrim(l.metadata->>'${key}'),'') IS NOT NULL`,
  `nullif(btrim(l.metadata->'meta_attribution'->>'${key}'),'') IS NOT NULL`
]).join(' OR ');
const originSql=`CASE WHEN ${sqlLeadBankSource(externalOrigin)} THEN 'lead_bank'
  WHEN ${sqlMetaOrigin(externalOrigin,'l.external_lead_id',originEvidence)} THEN 'meta'
  WHEN ${externalOrigin}='' THEN 'manual' ELSE 'other' END`;
const originBuckets=['meta','lead_bank','manual','other'];
function reconcileCounts(c){return {
  statesMatch:c.assignedCount===c.pending+c.dueSoon+c.overdueUntouched+c.timely+c.workedLate+c.unknown,
  currentScopeMatches:c.nonDeletedLeadRecords===c.assignedCount+c.ownerScopeDrift+c.unassigned+c.inactiveOrInvalidOwner,
  needsActionMatches:c.needsAction===c.pending+c.dueSoon+c.overdueUntouched,
  unknownMatches:c.unknown===c.unverifiedAssignment+c.unverifiedResponse,
  hotIsSubset:c.hotAtRisk<=c.dueSoon+c.overdueUntouched
};}

async function auditCurrentLeadActionQueue(connection,{workspaceId,asOf,warningHours}={}){
  if(!UUID.test(String(workspaceId||'')))throw Error('Verified workspace UUID required');
  if(typeof currentAdminActionScopeSql!=='string'||typeof ownerScopeDriftSql!=='function')throw Error('Current queue projection unavailable');
  const query=async(sql,params=[]) => (await connection.query(sql,params)).rows;
  const dueSoonHours=responseDueSoonHours(warningHours);
  await query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try{
    await query("SET LOCAL statement_timeout='20s'");await query("SET LOCAL lock_timeout='1s'");
    const [workspace]=await query('SELECT EXISTS(SELECT 1 FROM crm.workspaces WHERE id=$1::uuid) AS verified,clock_timestamp()::text AS as_of',[workspaceId]);
    if(!workspace?.verified)throw Error('Workspace unavailable');
    const cutoff=new Date(asOf||workspace.as_of).toISOString();
    const rows=await query(`WITH ${currentActionProjectionSql({scopeSql:currentAdminActionScopeSql})},
      audit_intake AS MATERIALIZED (
        SELECT l.id,${originSql} AS origin,l.assigned_agent_id,
          owner.id AS active_owner_id,owner.team_id IS DISTINCT FROM l.assigned_team_id AS owner_team_drift
        FROM crm.leads l LEFT JOIN crm.users owner ON owner.id=l.assigned_agent_id AND owner.workspace_id=l.workspace_id
          AND owner.deleted_at IS NULL AND owner.status='active' AND owner.role_key IN ('sales_agent','sales_manager')
        WHERE l.workspace_id=$1 AND l.deleted_at IS NULL)
      SELECT ai.origin,count(*)::bigint AS "nonDeletedLeadRecords",count(p.lead_id)::bigint AS "assignedCount",
        count(*) FILTER (WHERE state='pending')::bigint AS pending,
        count(*) FILTER (WHERE state='due_soon')::bigint AS "dueSoon",
        count(*) FILTER (WHERE state='overdue_untouched')::bigint AS "overdueUntouched",
        count(*) FILTER (WHERE state='timely')::bigint AS timely,
        count(*) FILTER (WHERE state='worked_late')::bigint AS "workedLate",
        count(*) FILTER (WHERE state='unknown')::bigint AS unknown,
        count(*) FILTER (WHERE state IN ('pending','due_soon','overdue_untouched'))::bigint AS "needsAction",
        count(*) FILTER (WHERE temperature IN ('hot','very_hot') AND state IN ('due_soon','overdue_untouched'))::bigint AS "hotAtRisk",
        count(*) FILTER (WHERE state='unknown' AND NOT coalesce(history_verified,false))::bigint AS "unverifiedAssignment",
        count(*) FILTER (WHERE state='unknown' AND history_verified)::bigint AS "unverifiedResponse",
        count(*) FILTER (WHERE ai.active_owner_id IS NOT NULL AND ai.owner_team_drift)::bigint AS "ownerScopeDrift",
        count(*) FILTER (WHERE ai.assigned_agent_id IS NULL)::bigint AS unassigned,
        count(*) FILTER (WHERE ai.assigned_agent_id IS NOT NULL AND ai.active_owner_id IS NULL)::bigint AS "inactiveOrInvalidOwner"
      FROM audit_intake ai LEFT JOIN action_projection p ON p.lead_id=ai.id
      GROUP BY GROUPING SETS ((ai.origin),())`,[workspaceId,cutoff,dueSoonHours]);
    const aggregate=rows.find(r=>r.origin===null);
    if(!aggregate||rows.some(r=>r.origin!==null&&!originBuckets.includes(r.origin)))throw Error('Invalid origin reconciliation');
    const toCounts=row=>Object.fromEntries(Object.entries(row).filter(([key])=>key!=='origin').map(([key,value])=>[key,checkedCount(value)]));
    const summary=toCounts(aggregate);
    const byOrigin=originBuckets.map(origin=>({origin,counts:toCounts(rows.find(r=>r.origin===origin)||Object.fromEntries(Object.keys(summary).map(k=>[k,0])))}));
    const [drift]=await query(ownerScopeDriftSql(),[workspaceId]);
    const result={asOf:cutoff,policy:{slaHours:WINDOW_HOURS,dueSoonHours},counts:summary,byOrigin};
    result.reconciliation={...reconcileCounts(summary),ownerScopeDriftMatches:summary.ownerScopeDrift===checkedCount(drift.count),
      originCountsMatch:Object.keys(summary).every(key=>byOrigin.reduce((sum,entry)=>sum+entry.counts[key],0)===summary[key]),
      eachOriginReconciles:byOrigin.every(entry=>Object.values(reconcileCounts(entry.counts)).every(Boolean))};
    return result;
  }finally{await query('ROLLBACK');}
}

if(require.main===module){
  (async()=>{
    const [, , workspace, confirmation]=process.argv;
    if(!UUID.test(String(workspace||''))||confirmation!=='--read-only'||!process.env.DATABASE_URL){console.error('Usage: node scripts/audit-current-lead-action-queue.js <verified-workspace-uuid> --read-only (authorized DATABASE_URL required)');process.exitCode=1;return;}
    const {Pool}=require('pg');const pool=new Pool({connectionString:process.env.DATABASE_URL,max:1,connectionTimeoutMillis:5000});
    try {const connection=await pool.connect();try{const result=await auditCurrentLeadActionQueue(connection,{workspaceId:workspace});console.log(JSON.stringify(result,null,2));if(!Object.values(result.reconciliation).every(Boolean))process.exitCode=2;}finally{connection.release();}}
    catch{console.error('Read-only reconciliation failed; verify authorized DB access, schema and timeout. No repair executed.');process.exitCode=1;}finally{await pool.end();}
  })().catch(()=>{console.error('Read-only reconciliation failed.');process.exitCode=1;});
}
module.exports={auditCurrentLeadActionQueue};
