'use strict';

const {canAccessScreen}=require('../security-utils');
const {currentActionProjectionSql,currentAdminActionScopeSql,ownerScopeDriftSql,readQueueFilters}=require('./lead-action-queue-repository');

const ROLES=['super_admin','sales_manager','sales_agent'];
const WORKLOAD_STATES=['all','overdue_open','recorded_missed','worked_with_next_action','worked_next_action_unknown'];
const MAX_ROSTER=2000;
const error=(status,message)=>Object.assign(new Error(message),{status});
const denied=()=>error(403,'Scheduled follow-up workload access is not permitted.');
const iso=value=>value==null?null:new Date(value).toISOString();
const numeric=value=>Number(value||0);

function readWorkloadFilters(params={}) {
  const get=key=>typeof params.get==='function'?params.get(key):params[key];
  const state=String(get('state')||'all');
  if(!WORKLOAD_STATES.includes(state))throw error(400,'Invalid scheduled workload filter.');
  const {page,pageSize,agentId,teamId}=readQueueFilters({page:get('page'),pageSize:get('pageSize')||15,agentId:get('agentId'),teamId:get('teamId')});
  return {state,page,pageSize,agentId,teamId};
}

const publicId=alias=>`coalesce(nullif(${alias}.legacy_id,''),${alias}.id::text)`;
const activeOwner=(alias,related)=>`${alias}.id=${related}.assigned_agent_id AND ${alias}.workspace_id=${related}.workspace_id
  AND ${alias}.deleted_at IS NULL AND ${alias}.status='active' AND ${alias}.role_key IN ('sales_agent','sales_manager')`;
const activeTag=alias=>`NOT EXISTS (
  SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(${alias}.metadata->'tags')='array' THEN ${alias}.metadata->'tags' ELSE '[]'::jsonb END) tag
  WHERE replace(lower(trim(tag #>> '{}')),'_',' ') IN ('closed won','not interested','invalid'))`;
const activeLead=(alias,status)=>`coalesce(${status}.name,'') NOT IN ('Closed Won','Not Interested','Invalid') AND ${activeTag(alias)}`;
const activeCustomer=alias=>`coalesce(${alias}.customer_status,'') NOT IN ('Closed Won','Not Interested','Invalid') AND ${activeTag(alias)}`;
const selected=(field,team)=>`($4::uuid IS NULL OR ${field}=$4) AND ($5::uuid IS NULL OR ${team}=$5)`;
const countFields=['assignedLeads','scheduledUpcoming','overdueOpen','recordedMissed','exceptions','unknownScheduleRecords','workedActiveLeads','workedWithNextAction','workedNextActionUnknown','unverifiedNextAction'];
const countObject=row=>Object.fromEntries(countFields.map(key=>[key,numeric(row?.[key])]));

// Current schedule contract is deliberately separate from first-response
// classification. A persisted active relationship/reminder and due_at are
// evidence of a schedule, not of an unattempted phone call or agent misconduct.
function workloadSql(role) {
  const leadScope=role==='sales_agent'?'l.assigned_agent_id=$3::uuid':role==='sales_manager'?'l.assigned_team_id=$3::uuid AND owner.team_id=$3::uuid':'$3::uuid IS NULL AND '+currentAdminActionScopeSql;
  const taskScope=role==='sales_agent'?'f.assigned_agent_id=$3::uuid':role==='sales_manager'?'f.assigned_team_id=$3::uuid AND owner.team_id=$3::uuid':'$3::uuid IS NULL AND owner.team_id IS NOT DISTINCT FROM f.assigned_team_id';
  const rosterScope=role==='sales_agent'?'u.id=$3::uuid':role==='sales_manager'?'u.team_id=$3::uuid':'$3::uuid IS NULL';
  const leadDriftScope=role==='sales_manager'?'l.assigned_team_id=$3::uuid':role==='super_admin'?'$3::uuid IS NULL':'false';
  const taskDriftScope=role==='sales_manager'?'f.assigned_team_id=$3::uuid':role==='super_admin'?'$3::uuid IS NULL':'false';
  return `WITH ${currentActionProjectionSql({scopeSql:leadScope+' AND '+selected('l.assigned_agent_id','l.assigned_team_id'),asOfSql:'$2::timestamptz',dueSoonSql:'0'})},
  roster AS MATERIALIZED (
    SELECT u.id AS owner_id,${publicId('u')} AS agent_id,u.full_name AS agent_name,u.role_key,
      ${publicId('t')} AS team_id,t.name AS team_name
    FROM crm.users u LEFT JOIN crm.teams t ON t.id=u.team_id AND t.workspace_id=u.workspace_id
    WHERE u.workspace_id=$1 AND u.deleted_at IS NULL AND u.status='active' AND u.role_key IN ('sales_agent','sales_manager')
      AND (${rosterScope}) AND ${selected('u.id','u.team_id')}
  ), active_leads AS MATERIALIZED (
    SELECT p.*,l.next_follow_up_at AS summary_next_at
    FROM action_projection p JOIN crm.leads l ON l.id=p.lead_id AND l.workspace_id=$1
    LEFT JOIN crm.lead_statuses ls ON ls.id=l.status_id AND ls.workspace_id=l.workspace_id
    WHERE ${activeLead('l','ls')}
  ), candidate_tasks AS MATERIALIZED (
    SELECT f.id AS task_id,${publicId('f')} AS task_public_id,f.assigned_agent_id AS owner_id,
      f.assigned_team_id AS assigned_team_id,f.follow_up_type,f.due_at,f.status,f.completed_at,
      f.lead_id AS stored_lead_id,f.customer_id AS stored_customer_id,
      c.id AS customer_id,l.id AS lead_id,p.lead_public_id,p.lead_name,
      p.agent_public_id,p.agent_name,p.team_public_id,p.team_name,
      (c.id IS NOT NULL AND l.id IS NOT NULL AND p.lead_id IS NOT NULL
       AND c.assigned_agent_id=f.assigned_agent_id AND c.assigned_team_id IS NOT DISTINCT FROM f.assigned_team_id
       AND l.assigned_agent_id=c.assigned_agent_id AND l.assigned_team_id IS NOT DISTINCT FROM c.assigned_team_id
       AND (f.lead_id IS NULL OR f.lead_id=c.lead_id)) AS relationship_verified,
      (c.id IS NOT NULL AND l.id IS NOT NULL AND p.lead_id IS NOT NULL
       AND c.assigned_agent_id=f.assigned_agent_id AND c.assigned_team_id IS NOT DISTINCT FROM f.assigned_team_id
       AND l.assigned_agent_id=c.assigned_agent_id AND l.assigned_team_id IS NOT DISTINCT FROM c.assigned_team_id
       AND (f.lead_id IS NULL OR f.lead_id=c.lead_id)
       AND (NOT (${activeCustomer('c')}) OR NOT (${activeLead('l','ls')}))) AS suppressed_by_status
    FROM crm.follow_ups f JOIN crm.users owner ON ${activeOwner('owner','f')}
    LEFT JOIN crm.customers c ON c.workspace_id=f.workspace_id AND c.deleted_at IS NULL
      AND (c.id=f.customer_id OR (f.customer_id IS NULL AND c.lead_id=f.lead_id))
    LEFT JOIN crm.leads l ON l.id=c.lead_id AND l.workspace_id=f.workspace_id AND l.deleted_at IS NULL
    LEFT JOIN crm.lead_statuses ls ON ls.id=l.status_id AND ls.workspace_id=l.workspace_id
    LEFT JOIN action_projection p ON p.lead_id=l.id
    WHERE f.workspace_id=$1 AND f.deleted_at IS NULL AND NOT f.cancelled_by_closure
      AND f.status NOT IN ('Completed','Cancelled') AND coalesce(f.metadata->>'consolidated_into','')=''
      AND (${taskScope}) AND ${selected('f.assigned_agent_id','f.assigned_team_id')}
  ), unknown_tasks AS MATERIALIZED (
    SELECT task_id,owner_id FROM candidate_tasks
    WHERE NOT suppressed_by_status AND (NOT coalesce(relationship_verified,false)
      OR completed_at IS NOT NULL OR due_at IS NULL OR NOT isfinite(due_at)
      OR status NOT IN ('Pending','Overdue','Missed','Rescheduled','Contacted')
      OR (status='Missed' AND due_at>$2::timestamptz))
  ), canonical_tasks AS MATERIALIZED (
    -- Match the Follow-ups list: choose earliest still-open reminder per
    -- protected customer relationship; do not double-count duplicate reminders.
    SELECT DISTINCT ON (customer_id) *,
      CASE WHEN due_at<=$2::timestamptz AND status='Missed' THEN 'recorded_missed'
        WHEN due_at<=$2::timestamptz THEN 'overdue_open' ELSE 'scheduled_upcoming' END AS schedule_state
    FROM candidate_tasks
    WHERE relationship_verified AND NOT suppressed_by_status AND completed_at IS NULL
      AND due_at IS NOT NULL AND isfinite(due_at) AND status IN ('Pending','Overdue','Missed','Rescheduled','Contacted')
      AND NOT (status='Missed' AND due_at>$2::timestamptz)
    ORDER BY customer_id,due_at ASC,task_id DESC
  ), next_per_lead AS MATERIALIZED (
    SELECT DISTINCT ON (lead_id) * FROM canonical_tasks ORDER BY lead_id,due_at ASC,task_id DESC
  ), worked_leads AS MATERIALIZED (
    SELECT al.*,n.task_public_id AS next_task_id,n.due_at AS next_due_at,n.follow_up_type AS next_task_type,
      n.schedule_state AS next_schedule_state,
      CASE WHEN n.task_id IS NOT NULL THEN 'worked_with_next_action' ELSE 'worked_next_action_unknown' END AS coverage_state
    FROM active_leads al LEFT JOIN next_per_lead n ON n.lead_id=al.lead_id
    WHERE al.state IN ('timely','worked_late') AND al.first_response_at IS NOT NULL
  ), lead_counts AS (
    SELECT owner_id,count(*)::bigint AS "assignedLeads" FROM action_projection GROUP BY owner_id
  ), schedule_counts AS (
    SELECT owner_id,count(*) FILTER (WHERE schedule_state='scheduled_upcoming')::bigint AS "scheduledUpcoming",
      count(*) FILTER (WHERE schedule_state='overdue_open')::bigint AS "overdueOpen",
      count(*) FILTER (WHERE schedule_state='recorded_missed')::bigint AS "recordedMissed",
      count(*) FILTER (WHERE schedule_state IN ('overdue_open','recorded_missed'))::bigint AS exceptions
    FROM canonical_tasks GROUP BY owner_id
  ), unknown_counts AS (
    SELECT owner_id,count(DISTINCT task_id)::bigint AS "unknownScheduleRecords" FROM unknown_tasks GROUP BY owner_id
  ), worked_counts AS (
    SELECT owner_id,count(*)::bigint AS "workedActiveLeads",
      count(*) FILTER (WHERE coverage_state='worked_with_next_action')::bigint AS "workedWithNextAction",
      count(*) FILTER (WHERE coverage_state='worked_next_action_unknown')::bigint AS "workedNextActionUnknown"
    FROM worked_leads GROUP BY owner_id
  ), summary_pointer_counts AS (
    SELECT al.owner_id,count(*)::bigint AS "unverifiedNextAction" FROM active_leads al
      LEFT JOIN next_per_lead n ON n.lead_id=al.lead_id
    WHERE al.summary_next_at IS NOT NULL AND n.task_id IS NULL GROUP BY al.owner_id
  ), roster_rows AS MATERIALIZED (
    SELECT r.agent_id AS "agentId",r.agent_name AS "agentName",r.role_key AS role,r.team_id AS "teamId",r.team_name AS "teamName",
      coalesce(lc."assignedLeads",0) AS "assignedLeads",coalesce(sc."scheduledUpcoming",0) AS "scheduledUpcoming",
      coalesce(sc."overdueOpen",0) AS "overdueOpen",coalesce(sc."recordedMissed",0) AS "recordedMissed",coalesce(sc.exceptions,0) AS exceptions,
      coalesce(uc."unknownScheduleRecords",0) AS "unknownScheduleRecords",coalesce(wc."workedActiveLeads",0) AS "workedActiveLeads",
      coalesce(wc."workedWithNextAction",0) AS "workedWithNextAction",coalesce(wc."workedNextActionUnknown",0) AS "workedNextActionUnknown",
      coalesce(sp."unverifiedNextAction",0) AS "unverifiedNextAction"
    FROM roster r LEFT JOIN lead_counts lc ON lc.owner_id=r.owner_id
      LEFT JOIN schedule_counts sc ON sc.owner_id=r.owner_id LEFT JOIN unknown_counts uc ON uc.owner_id=r.owner_id
      LEFT JOIN worked_counts wc ON wc.owner_id=r.owner_id LEFT JOIN summary_pointer_counts sp ON sp.owner_id=r.owner_id
  ), lead_drift AS (${ownerScopeDriftSql({scopeSql:leadDriftScope+' AND '+selected('l.assigned_agent_id','l.assigned_team_id')})}),
  task_drift AS (
    SELECT count(*)::bigint AS count FROM crm.follow_ups f JOIN crm.users owner ON ${activeOwner('owner','f')}
    WHERE f.workspace_id=$1 AND f.deleted_at IS NULL AND NOT f.cancelled_by_closure AND f.completed_at IS NULL
      AND f.status NOT IN ('Completed','Cancelled') AND coalesce(f.metadata->>'consolidated_into','')=''
      AND owner.team_id IS DISTINCT FROM f.assigned_team_id AND (${taskDriftScope}) AND ${selected('f.assigned_agent_id','f.assigned_team_id')}
  ), drill_rows AS MATERIALIZED (
    SELECT lead_public_id AS "leadId",lead_name AS "leadName",agent_public_id AS "agentId",agent_name AS "agentName",
      team_public_id AS "teamId",team_name AS "teamName",task_public_id AS "followUpId",follow_up_type AS "taskType",
      due_at AS "dueAt",status AS "persistedStatus",schedule_state AS state,NULL::text AS "nextScheduleState",task_id::text AS row_key
    FROM canonical_tasks WHERE schedule_state IN ('overdue_open','recorded_missed')
      AND ($6='all' OR schedule_state=$6)
    UNION ALL
    SELECT lead_public_id,lead_name,agent_public_id,agent_name,team_public_id,team_name,next_task_id,next_task_type,
      next_due_at,NULL::text,coverage_state,next_schedule_state,lead_id::text
    FROM worked_leads WHERE coverage_state=$6
  ), page_rows AS (
    SELECT * FROM drill_rows ORDER BY "dueAt" NULLS LAST,row_key LIMIT $7 OFFSET $8
  )
  SELECT (SELECT count(*) FROM drill_rows) AS total,
    (SELECT count(*) FROM roster_rows) AS roster_count,
    (SELECT count(*) FILTER (WHERE "assignedLeads"=0) FROM roster_rows) AS zero_assigned,
    (SELECT count FROM lead_drift) AS lead_drift_count,(SELECT count FROM task_drift) AS schedule_drift_count,
    (SELECT to_jsonb(totals) FROM (SELECT ${countFields.map(key=>`coalesce(sum("${key}"),0) AS "${key}"`).join(',')} FROM roster_rows) totals) AS summary,
    coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY exceptions DESC,"agentName","agentId")
      FROM (SELECT * FROM roster_rows ORDER BY exceptions DESC,"agentName","agentId" LIMIT ${MAX_ROSTER+1}) r),'[]'::jsonb) AS roster,
    coalesce((SELECT jsonb_agg(to_jsonb(p)-'row_key' ORDER BY "dueAt" NULLS LAST,row_key) FROM page_rows p),'[]'::jsonb) AS items`;
}

function createFollowUpWorkloadRepository(sql) {
  return {
    async load({workspaceId,user,filters={}}={}) {
      if(!workspaceId||!user?.id||!ROLES.includes(user.role)||String(user.workspace_id||'')!==String(workspaceId)||user.must_change_password)throw denied();
      const args=readWorkloadFilters(filters);
      if(!sql?.pool?.connect)throw error(503,'Scheduled workload data is unavailable.');
      const conn=await sql.pool.connect();
      const query=async(q,params=[])=>(await conn.query(q,params)).rows;
      try{
        await query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const identity=await query(`SELECT u.id,u.role_key AS role,u.status,u.must_change_password,u.screen_access,t.id AS team_id,
          clock_timestamp()::text AS as_of FROM crm.users u LEFT JOIN crm.teams t ON t.id=u.team_id AND t.workspace_id=u.workspace_id
          WHERE u.workspace_id=$1 AND u.deleted_at IS NULL AND (u.id::text=$2 OR u.legacy_id=$2) ORDER BY u.id LIMIT 2`,[workspaceId,String(user.db_id||user.id)]);
        const actor=identity.length===1?identity[0]:null;
        const leadScreen=actor?.role==='sales_agent'?'my-leads':'leads';
        if(!actor||actor.role!==user.role||actor.status!=='active'||actor.must_change_password
          ||!canAccessScreen(actor,'follow-ups')||!canAccessScreen(actor,leadScreen)||actor.role==='sales_manager'&&!actor.team_id)throw denied();
        const scopeId=actor.role==='sales_agent'?actor.id:actor.role==='sales_manager'?actor.team_id:null;
        let agentId=null,teamId=null;
        if(args.agentId){
          const rows=await query(`SELECT id FROM crm.users WHERE workspace_id=$1 AND deleted_at IS NULL AND status='active'
            AND role_key IN ('sales_agent','sales_manager') AND (id::text=$2 OR legacy_id=$2)
            AND (${actor.role==='sales_agent'?'id=$3::uuid':actor.role==='sales_manager'?'team_id=$3::uuid':'$3::uuid IS NULL'}) ORDER BY id LIMIT 2`,[workspaceId,args.agentId,scopeId]);
          if(rows.length!==1)throw denied();agentId=rows[0].id;
        }
        if(args.teamId){
          const allowed=actor.role==='super_admin'?null:actor.team_id;
          if(actor.role!=='super_admin'&&!allowed)throw denied();
          const rows=await query('SELECT id FROM crm.teams WHERE workspace_id=$1 AND (id::text=$2 OR legacy_id=$2) AND ($3::uuid IS NULL OR id=$3::uuid) ORDER BY id LIMIT 2',[workspaceId,args.teamId,allowed]);
          if(rows.length!==1)throw denied();teamId=rows[0].id;
        }
        const row=(await query(workloadSql(actor.role),[workspaceId,actor.as_of,scopeId,agentId,teamId,args.state,args.pageSize,(args.page-1)*args.pageSize]))[0];
        if(!row||!Array.isArray(row.items)||!Array.isArray(row.roster))throw error(503,'Scheduled workload data is unavailable.');
        if(row.roster.length>MAX_ROSTER)throw error(413,'Scheduled workload roster exceeds its safe size. Select a team or agent.');
        const total=numeric(row.total);
        const result={asOf:iso(actor.as_of),summary:{...countObject(row.summary),activeStaff:numeric(row.roster_count),zeroAssignedStaff:numeric(row.zero_assigned),
          leadScopeDrift:numeric(row.lead_drift_count),scheduleScopeDrift:numeric(row.schedule_drift_count)},
          roster:row.roster.map(a=>({agentId:a.agentId,agentName:a.agentName,teamId:a.teamId,teamName:a.teamName,role:a.role,...countObject(a)})),
          pagination:{page:args.page,pageSize:args.pageSize,total,pages:Math.ceil(total/args.pageSize)},items:row.items};
        await query('COMMIT');return result;
      }catch(e){try{await query('ROLLBACK');}catch{}throw e;}finally{conn.release();}
    }
  };
}
module.exports={WORKLOAD_STATES,readWorkloadFilters,createFollowUpWorkloadRepository,workloadSql};

