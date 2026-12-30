'use strict';

const { canAccessScreen } = require('../security-utils');
const { WINDOW_HOURS } = require('../lead-response-accountability');

const ROLES = Object.freeze(['super_admin', 'sales_manager', 'sales_agent']);
const STATES = Object.freeze(['all','needs_action','hot_at_risk','pending','due_soon','overdue_untouched','timely','worked_late','unknown']);
const DEFAULT_DUE_SOON_HOURS = 4;
const MAX_BREAKDOWN = 2000;
const currentAdminActionScopeSql = 'owner.team_id IS NOT DISTINCT FROM l.assigned_team_id';
const err = (status, message) => Object.assign(new Error(message), { status });

function responseDueSoonHours(value = process.env.CRM_LEAD_RESPONSE_DUE_SOON_HOURS) {
  if (value == null || String(value).trim() === '') return DEFAULT_DUE_SOON_HOURS;
  const hours = Number(value);
  return Number.isFinite(hours) && hours >= 0 && hours <= WINDOW_HOURS ? hours : DEFAULT_DUE_SOON_HOURS;
}

function readQueueFilters(params = {}) {
  const get = key => typeof params.get === 'function' ? params.get(key) : params[key];
  const integer = (key, initial, max) => {
    const text = get(key);
    if (text == null || text === '') return initial;
    if (!/^[1-9]\d*$/.test(String(text)) || Number(text) > max) throw err(400, 'Invalid queue pagination.');
    return Number(text);
  };
  const identifier = key => {
    const value = String(get(key) || '').trim();
    if (value.length > 200 || /[\x00-\x1f\x7f]/.test(value)) throw err(400, 'Invalid queue filter.');
    return value || null;
  };
  const state = String(get('state') || 'all');
  if (!STATES.includes(state)) throw err(400, 'Invalid action queue state.');
  return { page:integer('page',1,100000),pageSize:integer('pageSize',25,100),state,agentId:identifier('agentId'),teamId:identifier('teamId') };
}

function readBatchLeadIds(params) {
  const values = typeof params?.getAll === 'function' ? params.getAll('leadIds')
    : Array.isArray(params) ? params : [params?.leadIds];
  const ids = values.flatMap(value => String(value || '').split(',')).map(value => value.trim());
  if (!ids.length || ids.length > 100 || ids.some(id => !id || id.length > 200 || /[\x00-\x1f\x7f]/.test(id))) {
    throw err(400, 'Choose between 1 and 100 valid lead IDs.');
  }
  return [...new Set(ids)];
}

// Shared server-only CTE. Callers provide fixed SQL predicates and bound
// parameters; never insert request strings as SQL. The notification worker uses
// the same projection, so warning and queue states cannot disagree.
// A response marker exists only after the writer validates a performed task
// against the canonical response classifier in its transaction. Read-side
// integrity requires the immutable marker, exact assignment, exact current
// owner, and persisted same-lead activity within the current interval.
function currentActionProjectionSql({scopeSql='true',asOfSql='$2::timestamptz',dueSoonSql='$3::numeric'}={}) {
  return `scoped_leads AS MATERIALIZED (
    SELECT l.id AS lead_id,coalesce(nullif(l.legacy_id,''),l.id::text) AS lead_public_id,
      l.full_name AS lead_name,l.assigned_agent_id AS owner_id,l.assigned_team_id AS team_id,
      coalesce(nullif(owner.legacy_id,''),owner.id::text) AS agent_public_id,owner.full_name AS agent_name,
      coalesce(nullif(t.legacy_id,''),t.id::text) AS team_public_id,t.name AS team_name,
      coalesce(nullif(ot.legacy_id,''),ot.id::text) AS owner_team_public_id,ot.name AS owner_team_name,
      l.received_at,coalesce(s.name,'New') AS lead_status,to_jsonb(l)->>'lead_temperature' AS temperature,l.next_follow_up_at
    FROM crm.leads l
    JOIN crm.users owner ON owner.id=l.assigned_agent_id AND owner.workspace_id=l.workspace_id
      AND owner.deleted_at IS NULL AND owner.status='active' AND owner.role_key IN ('sales_agent','sales_manager')
    LEFT JOIN crm.teams t ON t.id=l.assigned_team_id AND t.workspace_id=l.workspace_id
    LEFT JOIN crm.teams ot ON ot.id=owner.team_id AND ot.workspace_id=l.workspace_id
    LEFT JOIN crm.lead_statuses s ON s.id=l.status_id AND s.workspace_id=l.workspace_id
    WHERE l.workspace_id=$1 AND l.deleted_at IS NULL AND (${scopeSql})
  ), epoch_candidates AS MATERIALIZED (
    SELECT sl.*,epoch.id AS candidate_id,epoch.created_at AS candidate_at,
      (epoch.id IS NOT NULL AND latest.to_agent_id=sl.owner_id AND epoch.requires_action
       AND NOT EXISTS (SELECT 1 FROM crm.lead_assignment_history tie
         WHERE tie.lead_id=sl.lead_id AND tie.created_at>=epoch.created_at AND tie.created_at<${asOfSql} GROUP BY tie.created_at HAVING count(*)>1)
       AND EXISTS (SELECT 1 FROM crm.audit_events m
         WHERE m.workspace_id=$1 AND m.entity_type='lead' AND m.entity_id=sl.lead_id
           AND m.action='lead_assignment_epoch_started' AND m.created_at<${asOfSql}
           AND m.after_data->>'assignment_history_id'=epoch.id::text)) AS history_verified
    FROM scoped_leads sl
    LEFT JOIN LATERAL (
      SELECT h.to_agent_id,h.created_at,h.id FROM crm.lead_assignment_history h
      WHERE h.lead_id=sl.lead_id AND h.created_at<${asOfSql}
      ORDER BY h.created_at DESC,h.id DESC LIMIT 1
    ) latest ON true
    LEFT JOIN LATERAL (
      SELECT h.created_at,h.id FROM crm.lead_assignment_history h
      WHERE h.lead_id=sl.lead_id AND h.created_at<${asOfSql}
        AND h.to_agent_id IS DISTINCT FROM sl.owner_id
      ORDER BY h.created_at DESC,h.id DESC LIMIT 1
    ) previous_owner ON true
    LEFT JOIN LATERAL (
      SELECT h.id,h.created_at,h.requires_action FROM crm.lead_assignment_history h
      WHERE h.lead_id=sl.lead_id AND h.created_at<${asOfSql} AND h.to_agent_id=sl.owner_id
        AND (previous_owner.id IS NULL OR (h.created_at,h.id)>(previous_owner.created_at,previous_owner.id))
      ORDER BY h.created_at,h.id LIMIT 1
    ) epoch ON true
  ), verified_epochs AS MATERIALIZED (
    SELECT ec.*,
      CASE WHEN ec.history_verified THEN ec.candidate_id END AS assignment_id,
      CASE WHEN ec.history_verified THEN ec.candidate_at END AS assignment_at,
      CASE WHEN ec.history_verified THEN ec.candidate_at+interval '${WINDOW_HOURS} hours' END AS deadline_at
    FROM epoch_candidates ec
  ), verified_work AS MATERIALIZED (
    SELECT ve.*,response.first_response_at,coalesce(response.evidence_conflict,false) AS evidence_conflict
    FROM verified_epochs ve
    LEFT JOIN LATERAL (
      SELECT min(a.created_at) FILTER (WHERE a.lead_id=ve.lead_id AND a.actor_user_id=ve.owner_id
        AND a.created_at>=ve.assignment_at AND a.created_at<${asOfSql}) AS first_response_at,
        bool_or(a.id IS NULL OR a.lead_id IS DISTINCT FROM ve.lead_id
          OR a.actor_user_id IS DISTINCT FROM ve.owner_id OR a.created_at<ve.assignment_at) AS evidence_conflict
      FROM crm.audit_events m
      LEFT JOIN crm.lead_activities a ON a.id=CASE WHEN m.after_data->>'activity_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (m.after_data->>'activity_id')::uuid END
      WHERE ve.history_verified AND m.workspace_id=$1 AND m.entity_type='lead'
        AND m.entity_id=ve.lead_id AND m.actor_user_id=ve.owner_id
        AND m.action='lead_assignment_response_recorded' AND m.created_at<${asOfSql}
        AND m.after_data->>'assignment_history_id'=ve.assignment_id::text
    ) response ON true
  ), action_projection AS MATERIALIZED (
    SELECT vw.*,
      CASE WHEN NOT coalesce(history_verified,false) THEN 'unknown'
        WHEN first_response_at<=deadline_at THEN 'timely'
        WHEN evidence_conflict THEN 'unknown'
        WHEN first_response_at IS NOT NULL THEN 'worked_late'
        WHEN ${asOfSql}>=deadline_at THEN 'overdue_untouched'
        WHEN ${asOfSql}>=deadline_at-(${dueSoonSql}*interval '1 hour') THEN 'due_soon'
        ELSE 'pending' END AS state
    FROM verified_work vw
  )`;
}

function countSql() {
  return `count(*)::bigint AS "assignedCount",
    count(*) FILTER (WHERE state='pending')::bigint AS pending,
    count(*) FILTER (WHERE state='due_soon')::bigint AS "dueSoon",
    count(*) FILTER (WHERE state='overdue_untouched')::bigint AS "overdueUntouched",
    count(*) FILTER (WHERE state='timely')::bigint AS timely,
    count(*) FILTER (WHERE state='worked_late')::bigint AS "workedLate",
    count(*) FILTER (WHERE state='unknown')::bigint AS unknown,
    count(*) FILTER (WHERE state IN ('pending','due_soon','overdue_untouched'))::bigint AS "needsAction",
    count(*) FILTER (WHERE temperature IN ('hot','very_hot') AND state IN ('due_soon','overdue_untouched'))::bigint AS "hotAtRisk"`;
}

const scopeError = () => err(403,'Action queue access is not permitted.');
const number = value => Number(value || 0);
const iso = value => value == null ? null : new Date(value).toISOString();
const countKeys = ['assignedCount','pending','dueSoon','overdueUntouched','timely','workedLate','unknown','needsAction','hotAtRisk'];
function counts(row = {}) {
  return Object.fromEntries(countKeys.map(k=>[k,number(row[k])]));
}
// Also used by the read-only reconciliation path; no owner identities leave it.
function ownerScopeDriftSql({scopeSql='true'}={}) {
  return `SELECT count(*)::bigint AS count
    FROM crm.leads l
    JOIN crm.users owner ON owner.id=l.assigned_agent_id AND owner.workspace_id=l.workspace_id
      AND owner.deleted_at IS NULL AND owner.status='active' AND owner.role_key IN ('sales_agent','sales_manager')
    WHERE l.workspace_id=$1 AND l.deleted_at IS NULL
      AND owner.team_id IS DISTINCT FROM l.assigned_team_id AND (${scopeSql})`;
}
function queuePageSql(scopeSql, driftScopeSql) {
  return `WITH ${currentActionProjectionSql({scopeSql})},
  owner_scope_drift AS (${ownerScopeDriftSql({scopeSql:driftScopeSql})}), matching AS MATERIALIZED (
    SELECT p.*,CASE state WHEN 'overdue_untouched' THEN 1 WHEN 'due_soon' THEN 2
      WHEN 'pending' THEN 3 WHEN 'unknown' THEN 4 WHEN 'worked_late' THEN 5 ELSE 6 END AS sort_order
    FROM action_projection p WHERE $6='all' OR $6=state
      OR ($6='needs_action' AND state IN ('pending','due_soon','overdue_untouched'))
      OR ($6='hot_at_risk' AND temperature IN ('hot','very_hot') AND state IN ('due_soon','overdue_untouched'))
  ), page_rows AS (
    SELECT lead_public_id AS "leadId",lead_name AS "leadName",
      agent_public_id AS "agentId",agent_name AS "agentName",
      team_public_id AS "teamId",team_name AS "teamName",state,
      assignment_at AS "assignedAt",deadline_at AS "dueAt",first_response_at AS "firstResponseAt",
      received_at AS "receivedAt",lead_status AS status,temperature,next_follow_up_at AS "nextFollowUpAt",
      CASE WHEN assignment_at IS NULL THEN NULL ELSE floor(extract(epoch FROM ($2::timestamptz-assignment_at))/60)::bigint END AS "ageMinutes",
      CASE WHEN state='unknown' THEN CASE WHEN history_verified THEN 'Qualifying response history is incomplete' ELSE 'Assignment history is not verified' END END AS reason,
      sort_order,deadline_at,lead_id
    FROM matching ORDER BY sort_order,deadline_at NULLS LAST,lead_id
    LIMIT $7 OFFSET $8
  ), agent_rows AS (
    SELECT agent_public_id AS "agentId",agent_name AS "agentName",
      owner_team_public_id AS "teamId",owner_team_name AS "teamName",${countSql()}
    FROM action_projection GROUP BY agent_public_id,agent_name,owner_team_public_id,owner_team_name
    ORDER BY "overdueUntouched" DESC,"dueSoon" DESC,"agentName","agentId" LIMIT ${MAX_BREAKDOWN+1}
  ), team_rows AS (
    SELECT team_public_id AS "teamId",team_name AS "teamName",${countSql()}
    FROM action_projection GROUP BY team_public_id,team_name
    ORDER BY "overdueUntouched" DESC,"dueSoon" DESC,"teamName","teamId" LIMIT ${MAX_BREAKDOWN+1}
  )
  SELECT (SELECT to_jsonb(summary) FROM (SELECT ${countSql()} FROM action_projection) summary) AS summary,
    (SELECT count FROM owner_scope_drift) AS owner_scope_drift,
    (SELECT count(*)::bigint FROM matching) AS total,
    coalesce((SELECT jsonb_agg(to_jsonb(p)-'sort_order'-'deadline_at'-'lead_id' ORDER BY sort_order,deadline_at NULLS LAST,lead_id) FROM page_rows p),'[]'::jsonb) AS items,
    coalesce((SELECT jsonb_agg(to_jsonb(a) ORDER BY a."overdueUntouched" DESC,a."dueSoon" DESC,a."agentName",a."agentId") FROM agent_rows a),'[]'::jsonb) AS agents,
    coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY t."overdueUntouched" DESC,t."dueSoon" DESC,t."teamName",t."teamId") FROM team_rows t),'[]'::jsonb) AS teams`;
}

function createLeadActionQueueRepository(sql,{dueSoonHours=responseDueSoonHours()}={}) {
  const warningHours=responseDueSoonHours(dueSoonHours);
  const repository = {
    async load({workspaceId,user,filters={},leadIds=null}={}) {
      if (!workspaceId || !user?.id || !ROLES.includes(user.role)
        || String(user.workspace_id||'')!==String(workspaceId) || user.must_change_password) throw scopeError();
      const args=readQueueFilters(filters);
      // Independent statements need one database snapshot. A stateless client
      // must not return permissions read before a concurrent ownership change.
      if (!sql?.pool?.connect) throw err(503,'Action queue data is unavailable.');
      const conn=await sql.pool.connect();
      const query=async(text,values=[]) => (await conn.query(text,values)).rows;
      try {
        await query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const actors=await query(`SELECT u.id,u.role_key AS role,u.status,u.must_change_password,
          u.screen_access,t.id AS team_id,clock_timestamp()::text AS as_of
          FROM crm.users u LEFT JOIN crm.teams t ON t.id=u.team_id AND t.workspace_id=u.workspace_id
          WHERE u.workspace_id=$1 AND u.deleted_at IS NULL AND (u.id::text=$2 OR u.legacy_id=$2) ORDER BY u.id LIMIT 2`,
        [workspaceId,String(user.db_id||user.id)]);
        const actor=actors.length===1?actors[0]:null;
        const requiredScreen=actor?.role==='sales_agent'?'my-leads':'leads';
        if (!actor || actor.role!==user.role || actor.status!=='active' || actor.must_change_password
          || !canAccessScreen(actor,requiredScreen) || actor.role==='sales_manager'&&!actor.team_id) throw scopeError();
        const scope=actor.role==='sales_agent' ? 'l.assigned_agent_id=$4::uuid'
          : actor.role==='sales_manager' ? 'l.assigned_team_id=$4::uuid AND owner.team_id=$4::uuid'
            : '$4::uuid IS NULL AND '+currentAdminActionScopeSql;
        // Manager/company must not count stale cross-team owner metadata as an
        // obligation or reveal the other team's owner. Agent own-record scope
        // remains authoritative regardless of its stale team field.
        const driftScope=actor.role==='sales_manager'?'l.assigned_team_id=$4::uuid'
          : actor.role==='super_admin'?'$4::uuid IS NULL':'false';
        const scopeId=actor.role==='sales_agent'?actor.id:actor.role==='sales_manager'?actor.team_id:null;
        let agentId=null,teamId=null;
        if (args.agentId) {
          const choices=await query(`SELECT id FROM crm.users WHERE workspace_id=$1 AND deleted_at IS NULL
            AND status='active' AND role_key IN ('sales_agent','sales_manager')
            AND (id::text=$2 OR legacy_id=$2)
            AND (${actor.role==='sales_agent'?'id=$3::uuid':actor.role==='sales_manager'?'team_id=$3::uuid':'$3::uuid IS NULL'})
            ORDER BY id LIMIT 2`,[workspaceId,args.agentId,scopeId]);
          if (choices.length!==1) throw scopeError();
          agentId=choices[0].id;
        }
        if (args.teamId) {
          // Agent filters may reference only the actor's own current team.
          const allowedTeam=actor.role==='super_admin'?null:actor.team_id;
          if (actor.role!=='super_admin'&&!allowedTeam) throw scopeError();
          const choices=await query(`SELECT id FROM crm.teams WHERE workspace_id=$1 AND (id::text=$2 OR legacy_id=$2)
            AND ($3::uuid IS NULL OR id=$3::uuid) ORDER BY id LIMIT 2`,[workspaceId,args.teamId,allowedTeam]);
          if (choices.length!==1) throw scopeError();
          teamId=choices[0].id;
        }
        const asOf=iso(actor.as_of);
        const selected=" AND ($5::uuid IS NULL OR l.assigned_agent_id=$5::uuid) AND ($9::uuid IS NULL OR l.assigned_team_id=$9::uuid) AND ($10::text[] IS NULL OR coalesce(nullif(l.legacy_id,''),l.id::text)=ANY($10::text[]) OR l.id::text=ANY($10::text[]))";
        const row=(await query(queuePageSql(scope+selected,driftScope+selected),
          [workspaceId,actor.as_of,warningHours,scopeId,agentId,args.state,args.pageSize,(args.page-1)*args.pageSize,teamId,leadIds]))[0];
        if (!row || !Array.isArray(row.items) || !Array.isArray(row.agents) || !Array.isArray(row.teams)) throw err(503,'Action queue data is unavailable.');
        if (row.agents.length>MAX_BREAKDOWN || row.teams.length>MAX_BREAKDOWN) throw err(413,'Action queue exceeds its safe breakdown size. Select an agent or team.');
        const total=number(row.total);
        const result={asOf,policy:{slaHours:WINDOW_HOURS,dueSoonHours:warningHours},summary:{...counts(row.summary),ownerScopeDrift:number(row.owner_scope_drift)},
          agentBreakdown:row.agents.map(a=>({agentId:a.agentId,agentName:a.agentName,teamId:a.teamId,teamName:a.teamName,...counts(a)})),
          teamBreakdown:row.teams.map(t=>({teamId:t.teamId,teamName:t.teamName,...counts(t)})),
          pagination:{page:args.page,pageSize:args.pageSize,total,pages:Math.ceil(total/args.pageSize)},items:row.items};
        await query('COMMIT');
        return result;
      } catch(e) {
        try { await query('ROLLBACK'); } catch {}
        throw e;
      } finally { conn.release(); }
    },
    async loadStates({workspaceId,user,filters}={}) {
      const leadIds=readBatchLeadIds(filters);
      const queue=await repository.load({workspaceId,user,filters:{pageSize:100},leadIds});
      // Only bounded, authorized lead state rows. Deliberately omit lead names,
      // agent details, and even the batch subset counts to prevent misuse as
      // global queue metrics. Inaccessible IDs are silently omitted.
      return {asOf:queue.asOf,policy:queue.policy,items:queue.items.map(({leadId,state,assignedAt,dueAt,firstResponseAt,ageMinutes,reason})=>({leadId,state,assignedAt,dueAt,firstResponseAt,ageMinutes,reason}))};
    }
  };
  return repository;
}

module.exports={ROLES,STATES,readQueueFilters,readBatchLeadIds,responseDueSoonHours,currentAdminActionScopeSql,ownerScopeDriftSql,currentActionProjectionSql,createLeadActionQueueRepository};

