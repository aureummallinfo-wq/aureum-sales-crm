'use strict';

const crypto = require('node:crypto');
const { canAccessRoute, canAccessScreen } = require('../security-utils');
const { projectVerifiedSalesTargets } = require('../verified-sales-target-domain');

// Opt-in candidate only: production remains disabled. The existing
// Reports permission is not a financial entitlement. Explicitly reviewed
// target configuration, independent verification and release authorization
// must be established before this adapter can be connected.
const LIMITS = Object.freeze({ agents:2000, targets:24000, events:120000, calendars:24000 });
const DAY = 86400000;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const PUBLIC_AGENT_ID = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,119}$/;
const dateFmt = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Karachi',year:'numeric',month:'2-digit',day:'2-digit'});
const str = v => v == null ? null : String(v);
const iso = v => v == null ? null : new Date(v).toISOString();
const hash = v => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');
const error = (status,message) => Object.assign(new Error(message),{status,statusCode:status});
const unavailable = reason => ({targets:[],availability:'unavailable',reason});

function canonicalInstant(value) {
  // parseKpiRange supplies canonical ISO UTC stamps. Reject normalized or
  // impossible dates rather than silently moving a monetary reporting window.
  if (typeof value!=='string') return NaN;
  const time=Date.parse(value);
  return Number.isFinite(time)&&new Date(time).toISOString()===value?time:NaN;
}
function rangeForRead(range) {
  const start=canonicalInstant(range?.startUtc), end=canonicalInstant(range?.endUtcExclusive), asOf=canonicalInstant(range?.asOf);
  const cutoff=Math.min(end,asOf);
  if (![start,end,asOf].every(Number.isFinite)||end<=start||cutoff<=start||end-start>366*DAY||
      (range?.cutoffUtcExclusive!=null&&canonicalInstant(range.cutoffUtcExclusive)!==cutoff)) {
    throw error(400,'A valid target report cutoff and date range are required.');
  }
  const startDate=dateFmt.format(new Date(start)), endDateExclusive=dateFmt.format(new Date(end));
  const endDate=dateFmt.format(new Date(end-DAY));
  // Never silently reinterpret arbitrary times as whole reporting days or
  // allocate beyond the selected date range. The reports use PKT midnights.
  if (start!==Date.parse(startDate+'T00:00:00+05:00')||
      end!==Date.parse(endDateExclusive+'T00:00:00+05:00')||
      endDate>dateFmt.format(new Date(asOf))||
      (range?.startDate!=null&&range.startDate!==startDate)||
      (range?.endDate!=null&&range.endDate!==endDate)) {
    throw error(400,'Sales target ranges must be whole Pakistan reporting days.');
  }
  return {startDate,endDateExclusive,asOf:iso(asOf),startUtc:iso(start),endUtcExclusive:iso(end),cutoffUtcExclusive:iso(cutoff)};
}
async function bounded(query,statement,args,limit) {
  const rows=await query(statement,[...args,limit+1]);
  if (!Array.isArray(rows)) throw error(503,'Verified target source is unavailable.');
  if (rows.length>limit) throw error(413,'Verified target source exceeds its safe report limit.');
  return rows;
}
function authorizedAdmin(actor) {
  return actor?.role==='super_admin'&&!actor.must_change_password&&
    canAccessRoute(actor.role,'reports')&&canAccessScreen(actor,'reports');
}
function createVerifiedSalesTargetReportRepository(sql, { enabled = false } = {}) {
  // The production PostgreSQL adapter is a callable tagged-query client.
  // Keep object-style adapters and their unavailable-source behavior intact.
  if (!sql || (typeof sql !== 'object' && !(typeof sql === 'function' && typeof sql.query === 'function'))) throw new TypeError('A relational query client is required.');

  function validateInput({workspaceId,user,range} = {}) {
    // Reports permission alone is not a financial permission. Only an explicit
    // server-side construction opt-in may use this candidate for super admins.
    if (!UUID.test(String(workspaceId || '')) || !user?.id ||
        String(user.workspace_id || '') !== String(workspaceId) || !authorizedAdmin(user)) {
      throw error(403, 'Verified sales target access is not permitted.');
    }
    return rangeForRead(range);
  }

  // Internal composition boundary. The caller owns a repeatable-read, read-only
  // transaction and a savepoint around this method. This method never opens,
  // commits, rolls back, or releases a connection. Errors propagate so that a
  // PostgreSQL transaction-aborting error can be rolled back to that savepoint.
  async function readFactsInSnapshot(query, request = {}) {
    const window = validateInput(request);
    const {workspaceId,user} = request;
    if (enabled !== true) return unavailable('Financial target source is not activated.');
    if (typeof query !== 'function') throw new TypeError('A server-owned snapshot query is required.');

    const identity=await query(
      'SELECT id,role_key AS role,status,screen_access,must_change_password '+
      'FROM crm.users WHERE workspace_id=$1 AND deleted_at IS NULL AND (id::text=$2 OR legacy_id=$2) ORDER BY id LIMIT 2',
      [workspaceId,String(user.db_id||user.id)]);
    const actor=identity?.length===1?identity[0]:null;
    if (!actor||actor.status!=='active'||!authorizedAdmin(actor)) throw error(403,'Verified sales target access is not permitted.');

    const [schema]=await query("SELECT to_regclass('crm.kpi_verified_sales_targets')::text AS targets,"+
      "to_regclass('crm.kpi_verified_sales_target_events')::text AS events,"+
      "to_regclass('crm.kpi_sales_target_calendars')::text AS calendars,"+
      "to_regclass('crm.kpi_sales_target_admin_grants')::text AS grants");
    if (!schema?.targets||!schema.events||!schema.calendars||!schema.grants) {
      return unavailable('Verified sales target schema is unavailable.');
    }

    // Never trust user-supplied agent IDs; first obtain the workspace's
    // report-eligible actor map. Team filtering will be a separate future
    // entitlement decision. Historic credit is not moved to current owner.
    const agentRows=await bounded(query,
      "SELECT id,coalesce(legacy_id,id::text) AS agent_id FROM crm.users WHERE workspace_id=$1 AND deleted_at IS NULL "+
      "AND role_key IN ('sales_agent','sales_manager','project_manager') ORDER BY id LIMIT $2",
      [workspaceId],LIMITS.agents);
    const agentMap=new Map(agentRows.map(r=>[str(r.id),str(r.agent_id)]));
    if (new Set(agentMap.values()).size!==agentMap.size||[...agentMap.values()].some(id=>!PUBLIC_AGENT_ID.test(id||'')||id==='all'||id==='unassigned')) {
      return unavailable('Verified target agent identity mapping is ambiguous.');
    }
    const args=[workspaceId,window.startDate,window.endDateExclusive];
    const headerRows=await bounded(query,
      'SELECT id,workspace_id,agent_id,credited_team_id,start_date::text,end_date_exclusive::text,calendar_id,recorded_by,verified_by '+
      'FROM crm.kpi_verified_sales_targets WHERE workspace_id=$1 AND start_date<$3::date AND end_date_exclusive>$2::date '+
      'ORDER BY agent_id,start_date,id LIMIT $4',args,LIMITS.targets);
    if (!headerRows.length) {
      return unavailable('No verified sales target coverage for the requested period.');
    }
    // Complete histories of overlapping target headers are required to
    // reconstruct an as-of revision. The pure domain excludes approvals
    // recorded at/after the selected report cutoff. Fetch history rather
    // than infer a target from an editable current-value field or drop
    // evidence needed to distinguish missing events from future ones.
    const eventRows=await bounded(query,
      'SELECT e.id,e.workspace_id,e.target_id,e.sequence,e.type,e.verified_at,e.recorded_at,e.actor_id,e.verifier_id,'+
      "e.quantity_target,e.value_target_pkr::text AS value_target_pkr,md5(e.idempotency_key) AS idempotency_marker,"+
      "(CASE WHEN length(btrim(e.provenance_ref))>0 THEN 'present' ELSE '' END) AS provenance_ref "+
      'FROM crm.kpi_verified_sales_target_events e JOIN crm.kpi_verified_sales_targets t ON t.workspace_id=e.workspace_id AND t.id=e.target_id '+
      'WHERE e.workspace_id=$1 AND t.start_date<$3::date AND t.end_date_exclusive>$2::date '+
      'ORDER BY e.target_id,e.sequence,e.id LIMIT $4',args,LIMITS.events);
    const calendarRows=await bounded(query,
      'SELECT c.id,c.workspace_id,c.start_date::text,c.end_date_exclusive::text,to_json(c.working_dates)::text AS working_dates_json,c.version,'+
      'c.recorded_by,c.verified_by,c.verified_at,c.recorded_at,'+
      "(CASE WHEN length(btrim(c.provenance_ref))>0 THEN 'present' ELSE '' END) AS provenance_ref "+
      'FROM crm.kpi_sales_target_calendars c WHERE c.workspace_id=$1 AND EXISTS ('+
      'SELECT 1 FROM crm.kpi_verified_sales_targets t WHERE t.workspace_id=c.workspace_id AND t.calendar_id=c.id '+
      'AND t.start_date<$3::date AND t.end_date_exclusive>$2::date) ORDER BY c.start_date,c.version,c.id LIMIT $4',
      args,LIMITS.calendars);
    const targets=headerRows.map(r=>({
      id:str(r.id),workspaceId:str(r.workspace_id),agentId:str(r.agent_id),creditedTeamId:str(r.credited_team_id),
      startDate:r.start_date,endDateExclusive:r.end_date_exclusive,calendarId:str(r.calendar_id),
      recordedBy:str(r.recorded_by),verifiedBy:str(r.verified_by)
    }));
    const events=eventRows.map(r=>({
      id:str(r.id),workspaceId:str(r.workspace_id),targetId:str(r.target_id),sequence:Number(r.sequence),
      type:r.type,verifiedAt:iso(r.verified_at),recordedAt:iso(r.recorded_at),actorId:str(r.actor_id),verifierId:str(r.verifier_id),
      idempotencyKey:r.idempotency_marker,provenanceRef:r.provenance_ref,
      quantityTarget:r.quantity_target==null?null:Number(r.quantity_target),valueTargetPkr:r.value_target_pkr
    }));
    const calendars=calendarRows.map(r=>({
      id:str(r.id),workspaceId:str(r.workspace_id),startDate:r.start_date,endDateExclusive:r.end_date_exclusive,
      workingDates:JSON.parse(r.working_dates_json),version:Number(r.version),recordedBy:str(r.recorded_by),verifiedBy:str(r.verified_by),
      verifiedAt:iso(r.verified_at),recordedAt:iso(r.recorded_at),provenanceRef:r.provenance_ref
    }));
    const input={targets,events,calendars};
    const projected=projectVerifiedSalesTargets(input,{...window,workspaceId,allowedAgentIds:[...agentMap.keys()],requireAllCredits:true});
    if (projected.availability!==true||!Array.isArray(projected.targets)||!projected.targets.length) {
      return unavailable('Verified sales target coverage or revision history is incomplete.');
    }

    // Only publish minimal target configuration facts, not calendar or
    // approval actor IDs, document references, client-written progress,
    // or unverified sales percentages. Existing KPI coverage logic must
    // still enforce a target for each selected agent and full period.
    const projectedTargets=projected.targets.map(t=>({
      id:t.id,agentId:agentMap.get(String(t.agentId)),periodStart:t.periodStart??t.startDate,periodEnd:t.periodEnd??t.endDate,
      quantity:t.quantity,valuePkr:t.valuePkr,workingDates:[...t.workingDates],verified:true
    }));
    if (projectedTargets.some(t=>!t.agentId)) {
      return unavailable('Verified target agent identity mapping is incomplete.');
    }
    const coverage=projected.achievement?.coverage;
    if (!coverage||!['eligible','configured','missing'].every(k=>Number.isSafeInteger(coverage[k])&&coverage[k]>=0)||
        coverage.eligible!==agentMap.size||coverage.configured+coverage.missing!==coverage.eligible) {
      return unavailable('Verified target coverage is unavailable.');
    }
    // A historical target report freezes at its own cutoff. Future
    // revisions must not alter either its projection or source fingerprint.
    // The full histories above still guard a corrupt/missing approval.
    const visibleEvents=events.filter(e=>Date.parse(e.recordedAt)<Date.parse(window.cutoffUtcExclusive));
    const visibleTargetIds=new Set(visibleEvents.map(e=>e.targetId));
    const visibleTargets=targets.filter(t=>visibleTargetIds.has(t.id));
    const visibleCalendarIds=new Set(visibleTargets.map(t=>t.calendarId));
    const visibleCalendars=calendars.filter(c=>visibleCalendarIds.has(c.id)&&Date.parse(c.recordedAt)<Date.parse(window.cutoffUtcExclusive));
    const sourceFingerprint=hash([
      {targets:visibleTargets,events:visibleEvents,calendars:visibleCalendars},
      [...agentMap],window.startDate,window.endDateExclusive,window.cutoffUtcExclusive
    ]);
    return {targets:projectedTargets,availability:true,coverage:{eligible:coverage.eligible,configured:coverage.configured,missing:coverage.missing},sourceFingerprint};
  }

  return {
    readFactsInSnapshot,
    async loadFacts(args = {}) {
      validateInput(args);
      if (enabled !== true) return unavailable('Financial target source is not activated.');
      if (typeof sql.pool?.connect !== 'function') return unavailable('A repeatable-read target snapshot is unavailable.');
      let connection;
      try {
        connection = await sql.pool.connect();
        await connection.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        await connection.query("SET LOCAL statement_timeout = '15000ms'");
        const query = async (statement, params = []) => (await connection.query(statement, params)).rows;
        const result = await readFactsInSnapshot(query,args);
        await connection.query('COMMIT');
        return result;
      } catch (e) {
        try { await connection?.query('ROLLBACK'); } catch { /* preserve original cause */ }
        if (e?.status === 403 || e?.status === 413) throw e;
        // Never expose raw SQL errors or convert unavailable sources to zero.
        return unavailable('Verified sales target source is unavailable.');
      } finally {
        connection?.release?.();
      }
    },
  };
}

module.exports = { createVerifiedSalesTargetReportRepository };
