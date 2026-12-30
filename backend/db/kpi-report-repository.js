'use strict';

const { canAccessScreen, canAccessRoute, isSalesManagerScopeRole } = require('../security-utils');
const { createVerifiedSalesReportRepository } = require('./verified-sales-report-repository');
const { createVerifiedSalesTargetReportRepository } = require('./verified-sales-target-report-repository');

// Reports use a read-only projection of canonical lead facts. Follow-up and
// customer activities are mirrors of lead activities, not extra work events.
const LIMITS = Object.freeze({ agents: 2000, leads: 30000, history: 180000, events: 180000, pending: 30000, responseAudit: 360000 });
const OUT_OF_SCOPE_OWNER = '__outside_kpi_scope__';
const TERMINAL = new Set(['closed won', 'closed lost', 'not interested', 'invalid']);
const TASK_KEYS = Object.freeze([
  'task_schema_version', 'task_type', 'task_action', 'task_subtype', 'task_channel',
  'task_outcome', 'next_task_type', 'next_task_action', 'next_task_subtype',
  'next_task_channel', 'next_task_outcome', 'terminal_status', 'outcome',
  'call_state', 'task_state', 'task_purpose', 'call_purpose',
]);
const canonicalStatus = value => String(value || '').trim().toLowerCase() === 'closed lost'
  ? 'Not Interested' : String(value || '').trim();
const lowered = value => String(value || '').trim().toLowerCase();
const iso = value => value == null ? null : new Date(value).toISOString();
const text = value => value == null ? null : String(value);
const error = (status, message) => Object.assign(new Error(message), { status, statusCode: status });

function metadataProjection(alias) {
  // All keys and aliases are internal constants, never request input. Omit
  // notes, descriptions, manager remarks, attachments and contact details.
  return "jsonb_strip_nulls(jsonb_build_object(" + TASK_KEYS.map(key =>
    "'" + key + "',left(" + alias + ".metadata->>'" + key + "',120)"
  ).join(',') + "))";
}
function safeMetadata(value) {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return {}; }
  }
  return Object.fromEntries(TASK_KEYS.filter(key => value?.[key] != null &&
    ['string', 'number', 'boolean'].includes(typeof value[key])).map(key => [key, String(value[key]).slice(0, 120)]));
}
function nextMetadata(metadata) {
  return Object.fromEntries(['type', 'action', 'subtype', 'channel', 'outcome']
    .filter(key => metadata['next_task_' + key])
    .map(key => ['task_' + key, metadata['next_task_' + key]]));
}
const teamLeadScope = 'l.workspace_id=$1 AND l.deleted_at IS NULL AND l.created_at<$2::timestamptz AND ($3::uuid IS NULL OR l.assigned_team_id=$3::uuid)';
const hasTerminalTag = alias => "(CASE WHEN jsonb_typeof(" + alias +
  ".metadata->'tags')='array' THEN (" + alias +
  ".metadata->'tags') ?| ARRAY['Closed Won','Closed Lost','Not Interested','Invalid'] ELSE false END)";

async function inReadSnapshot(sql, callback) {
  if (!sql.pool?.connect) return callback(sql.query.bind(sql), false);
  const connection = await sql.pool.connect();
  try {
    await connection.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    // Bound report load time and give the online CRM preference.
    await connection.query("SET LOCAL statement_timeout = '15000ms'");
    const result = await callback(async (query, params) => (await connection.query(query, params)).rows, true);
    await connection.query('COMMIT');
    return result;
  } catch (e) {
    try { await connection.query('ROLLBACK'); } catch { /* preserve original failure */ }
    throw e;
  } finally {
    connection.release();
  }
}

async function bounded(query, statement, params, limit) {
  const rows = await query(statement, [...params, limit + 1]);
  if (!Array.isArray(rows)) throw error(503, 'KPI report data is unavailable.');
  // Do not present truncated activity history as complete, or compute false
  // totals/ratios on partial rows.
  if (rows.length > limit) throw error(413, 'The KPI report exceeds its safe data limit. Please contact an administrator.');
  return rows;
}

// Savepoint names come from fixed internal constants. PostgreSQL rejects any
// further queries after a failed statement until rollback: isolate optional
// financial-source schema/read errors without leaving or shifting the report's
// read-only repeatable-read snapshot. A failed recovery itself must propagate.
async function withFinancialSavepoint(query, source, read) {
  const savepoint = source === 'sales' ? 'kpi_verified_sales_read' : 'kpi_verified_targets_read';
  await query('SAVEPOINT ' + savepoint);
  let result;
  try {
    result = await read();
  } catch (e) {
    await query('ROLLBACK TO SAVEPOINT ' + savepoint);
    result = { authorizationDenied: e?.status === 403 };
  }
  await query('RELEASE SAVEPOINT ' + savepoint);
  return result;
}
function validatedFinancialSource(result, source, allowed) {
  if (result?.availability !== true || !Array.isArray(result[source]) ||
      !/^[a-f0-9]{64}$/i.test(result.sourceFingerprint || '') ||
      result[source].some(row => !row || !allowed.has(source === 'sales' ? row.creditedAgentId : row.agentId))) {
    return { facts:[], ready:false, fingerprint:null };
  }
  return { facts:result[source], ready:true, fingerprint:result.sourceFingerprint };
}

function createKpiReportRepository(sql, { enableVerifiedFinancialCandidates = false } = {}) {
  if (!sql || typeof sql.query !== 'function') throw new TypeError('A relational query client is required.');
  // Trusted constructor option for local integration/review only. No request
  // flag or environment variable can activate financial reporting. Current
  // production construction remains default false.
  const enabled = enableVerifiedFinancialCandidates === true;
  const salesRepository = createVerifiedSalesReportRepository(sql, {enabled});
  const targetRepository = createVerifiedSalesTargetReportRepository(sql, {enabled});
  return {
    async loadFacts({ workspaceId, user, range, includeVerifiedFinancialCandidates = false } = {}) {
      if (!workspaceId || !user?.id || String(user.workspace_id || '') !== String(workspaceId)
        || user.must_change_password || !canAccessRoute(user.role, 'reports') || !canAccessScreen(user, 'reports')) {
        throw error(403, 'KPI report access is not permitted.');
      }
      const cutoffMs = Date.parse(range?.cutoffUtcExclusive);
      const cutoff = Number.isFinite(cutoffMs) ? iso(cutoffMs) : null;
      if (!cutoff || !Number.isFinite(Date.parse(range?.asOf)) || Date.parse(cutoff) > Date.parse(range.asOf)) {
        throw error(400, 'A valid KPI report cutoff is required.');
      }
      return inReadSnapshot(sql, async (query, consistentSnapshot) => {
        // Resolve authenticated identity and current team in the database;
        // never accept caller-provided team, agent role or workspace scope.
        const identity = await query(
          'SELECT u.id,u.workspace_id,u.role_key AS role,u.status,u.screen_access,u.must_change_password,t.id AS team_id FROM crm.users u LEFT JOIN crm.teams t ON t.id=u.team_id AND t.workspace_id=u.workspace_id ' +
          'WHERE u.workspace_id=$1 AND u.deleted_at IS NULL AND (u.id::text=$2 OR u.legacy_id=$2) ORDER BY u.id LIMIT 2',
          [workspaceId, String(user.db_id || user.id)]
        );
        const actor = identity?.length === 1 ? identity[0] : null;
        if (!actor || actor.role !== user.role || actor.status !== 'active' || actor.must_change_password ||
            !canAccessRoute(actor.role, 'reports') || !canAccessScreen(actor, 'reports')) {
          throw error(403, 'KPI report access is not permitted.');
        }
        const teamScoped = isSalesManagerScopeRole(actor.role);
        const agentScoped = actor.role === 'sales_agent';
        const aggregateOnly = actor.role === 'hr';
        const teamId = teamScoped ? actor.team_id : null;
        if (teamScoped && !teamId) throw error(403, 'A sales team is required for this KPI report.');

        // Team-scoped records follow existing lead visibility (assigned team),
        // not a requested actor filter. Global/latest state is resolved within
        // this authorized pool before the domain projects individual agents.
        const scopeId = agentScoped ? actor.id : teamId;
        const leadScope = agentScoped ? teamLeadScope.replace('l.assigned_team_id', 'l.assigned_agent_id') : teamLeadScope;
        const agentScopeColumn = agentScoped ? 'u.id' : 'u.team_id';
        const base = [workspaceId, cutoff, scopeId];
        const agentRows = await bounded(query,
          "SELECT u.id,coalesce(u.legacy_id,u.id::text) AS agent_id,u.full_name," +
          "coalesce(t.legacy_id,t.id::text) AS team_id " +
          "FROM crm.users u LEFT JOIN crm.teams t ON t.id=u.team_id AND t.workspace_id=u.workspace_id " +
          "WHERE u.workspace_id=$1 AND u.deleted_at IS NULL AND u.status='active' AND u.role_key='sales_agent' " +
          "AND ($2::uuid IS NULL OR " + agentScopeColumn + "=$2::uuid) ORDER BY u.id LIMIT $3",
          [workspaceId, scopeId], LIMITS.agents);
        const agents = agentRows.map(row => ({ id: text(row.agent_id), name: row.full_name, teamId: text(row.team_id) }));
        const agentMap = new Map(agentRows.map(row => [text(row.id), text(row.agent_id)]));
        const allowedAgentIds = aggregateOnly ? [] : [...agents.map(row => row.id), ...(!agentScoped ? ['unassigned'] : [])];
        const actorId = id => agentMap.get(text(id)) || null;
        // Preserve assignment truth without exposing an out-of-scope person's
        // identifier or falsely classifying them as unassigned.
        const ownerId = id => id == null ? null : actorId(id) || OUT_OF_SCOPE_OWNER;

        const leadRows = await bounded(query,
          "SELECT l.id,l.created_at,l.received_at,l.updated_at,l.assigned_agent_id,s.name AS status," +
          "CASE WHEN " + hasTerminalTag('l') + " THEN true ELSE false END AS has_terminal_tag," +
          "CASE WHEN jsonb_typeof(l.metadata->'tags')='array' THEN EXISTS (SELECT 1 FROM jsonb_array_elements_text(l.metadata->'tags') tag WHERE lower(trim(tag)) IN ('not interested','closed lost','not interested client','closed lost / not interested client')) ELSE false END AS has_not_interested_tag " +
          "FROM crm.leads l LEFT JOIN crm.lead_statuses s ON s.id=l.status_id AND s.workspace_id=l.workspace_id " +
          "WHERE " + leadScope + " ORDER BY l.id LIMIT $4", base, LIMITS.leads);
        const leads = leadRows.map(row => ({
          id: text(row.id), createdAt: iso(row.created_at), receivedAt: iso(row.received_at),
          ownerId: ownerId(row.assigned_agent_id), status: row.has_not_interested_tag ? 'Not Interested' : canonicalStatus(row.status), assignments: [], statuses: [], responseEvents: [],
          stateIncomplete: !canonicalStatus(row.status) && !row.has_not_interested_tag || Date.parse(row.updated_at) >= Date.parse(cutoff),
          terminalTagConflict: row.has_terminal_tag && !TERMINAL.has(lowered(row.has_not_interested_tag ? 'Not Interested' : canonicalStatus(row.status))),
          historyComplete: false,
        }));
        const leadMap = new Map(leads.map(lead => [lead.id, lead]));
        const leadRowMap = new Map(leadRows.map(row => [text(row.id), row]));
        // The legacy first_action_at can be cleared by non-response actions.
        // Independently attest new assignment starts and performed actions via
        // the server's transactional lead audit markers. Scope the read to the
        // same visible leads and never expose audit descriptions or raw data.
        let responseAvailability = false;
        const verifiedAssignments = new Map(), conflictingAssignments = new Set(), responseBindings = new Map(), conflictingBindings = new Set();
        if (consistentSnapshot && !aggregateOnly) {
          await query('SAVEPOINT kpi_response_accountability_read');
          try {
            const markers = await bounded(query,
              "SELECT m.entity_id AS lead_id,m.actor_user_id,m.action," +
              "m.after_data->>'assignment_history_id' AS assignment_id,m.after_data->>'activity_id' AS activity_id " +
              "FROM crm.audit_events m JOIN crm.leads l ON l.id=m.entity_id " +
              "WHERE " + leadScope + " AND m.workspace_id=l.workspace_id AND m.entity_type='lead' " +
              "AND m.action IN ('lead_assignment_epoch_started','lead_assignment_response_recorded') " +
              "AND m.created_at<$2::timestamptz ORDER BY m.id LIMIT $4", base, LIMITS.responseAudit);
            responseAvailability = true;
            for (const marker of markers) {
              const leadId = text(marker.lead_id), assignmentId = text(marker.assignment_id);
              if (!leadMap.has(leadId) || !assignmentId) { responseAvailability = 'partial'; continue; }
              if (marker.action === 'lead_assignment_epoch_started') {
                const existing = verifiedAssignments.get(assignmentId);
                if (existing && existing !== leadId) { responseAvailability = 'partial'; conflictingAssignments.add(assignmentId); }
                else if (!conflictingAssignments.has(assignmentId)) verifiedAssignments.set(assignmentId, leadId);
              } else {
                const activityId = text(marker.activity_id), actor = actorId(marker.actor_user_id);
                if (!activityId) { responseAvailability = 'partial'; continue; }
                if (!actor) continue; // only present-day permitted agents are included
                const binding = {leadId,assignmentId,actor};
                const existing = responseBindings.get(activityId);
                if (existing && (existing.leadId !== leadId || existing.assignmentId !== assignmentId || existing.actor !== actor)) {
                  conflictingBindings.add(activityId); responseAvailability = 'partial';
                } else responseBindings.set(activityId,binding);
              }
            }
          } catch {
            await query('ROLLBACK TO SAVEPOINT kpi_response_accountability_read');
            responseAvailability = false;
            verifiedAssignments.clear(); responseBindings.clear(); conflictingBindings.clear();
          }
          await query('RELEASE SAVEPOINT kpi_response_accountability_read');
        }
        const assignmentRows = await bounded(query,
          "SELECT h.id,h.lead_id,h.from_agent_id,h.to_agent_id,h.created_at,h.requires_action " +
          "FROM crm.lead_assignment_history h JOIN crm.leads l ON l.id=h.lead_id " +
          "WHERE " + leadScope + " AND h.created_at<$2::timestamptz " +
          "ORDER BY h.lead_id,h.created_at,h.id LIMIT $4", base, LIMITS.history);
        const assignmentRowById = new Map(assignmentRows.map(row => [text(row.id),row]));
        for (const row of assignmentRows) {
          const id = text(row.id), leadId = text(row.lead_id);
          leadMap.get(leadId)?.assignments.push({ id, at: iso(row.created_at), ownerId: ownerId(row.to_agent_id),
            fromOwnerId: ownerId(row.from_agent_id), requiresAction: row.requires_action === true,
            responseHistoryVerified: !conflictingAssignments.has(id) && verifiedAssignments.get(id) === leadId });
        }

        const statusRows = await bounded(query,
          "SELECT h.id,h.lead_id,h.created_at,previous_status.name AS from_status,new_status.name AS status " +
          "FROM crm.lead_status_history h JOIN crm.leads l ON l.id=h.lead_id " +
          "JOIN crm.lead_statuses new_status ON new_status.id=h.to_status_id AND new_status.workspace_id=l.workspace_id " +
          "LEFT JOIN crm.lead_statuses previous_status ON previous_status.id=h.from_status_id AND previous_status.workspace_id=l.workspace_id " +
          "WHERE " + leadScope + " AND h.created_at<$2::timestamptz " +
          "ORDER BY h.lead_id,h.created_at,h.id LIMIT $4", base, LIMITS.history);
        const transitions = [];
        let transitionPartial = teamScoped || agentScoped;
        const assignmentIndex = new Map();
        for (const row of statusRows) {
          const lead = leadMap.get(text(row.lead_id));
          if (!lead) continue;
          const status = canonicalStatus(row.status);
          const at = iso(row.created_at);
          // A current owner is not evidence for historical ownership. Use
          // only the explicit prior assignment history; same-time ambiguity
          // cannot be resolved by unrelated table UUIDs.
          let index = assignmentIndex.get(lead.id) ?? -1;
          while (index + 1 < lead.assignments.length && lead.assignments[index + 1].at < at) index++;
          assignmentIndex.set(lead.id, index);
          const assignment = lead.assignments[index];
          const sameTimeAssignment = lead.assignments[index + 1]?.at === at;
          const knownOwner = Boolean(assignment) && !sameTimeAssignment && assignment.ownerId !== OUT_OF_SCOPE_OWNER;
          lead.statuses.push({ at, status, ...(knownOwner ? { ownerId: assignment.ownerId } : {}) });
          if (lowered(canonicalStatus(row.from_status)) === lowered(status) || !['closed won', 'not interested'].includes(lowered(status))) continue;
          if (!knownOwner) {
            // Company totals can count an explicit status change even when its
            // historical owner is unknown. Distinguish unknown from unassigned.
            transitionPartial = true;
            if (!teamScoped && !agentScoped) transitions.push({ id: text(row.id), leadId: lead.id, at, status });
          } else {
            transitions.push({ id: text(row.id), leadId: lead.id, at, status, ownerId: assignment.ownerId });
          }
        }
        const eventRows = await bounded(query,
          "SELECT a.id,a.lead_id,a.actor_user_id,a.activity_type,a.created_at," + metadataProjection('a') + " AS task_metadata," +
          "CASE WHEN rf.id IS NOT NULL AND coalesce(rf.lead_id,rc.lead_id)=l.id THEN r.id ELSE NULL END AS receipt_id " +
          "FROM crm.lead_activities a JOIN crm.leads l ON l.id=a.lead_id " +
          "LEFT JOIN crm.follow_up_command_receipts r ON r.id=(CASE WHEN (a.metadata->>'command_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (a.metadata->>'command_id')::uuid ELSE NULL END) AND r.workspace_id=l.workspace_id " +
          "AND r.actor_user_id=a.actor_user_id AND r.status='completed' AND r.response_status BETWEEN 200 AND 299 " +
          "AND r.command_type IN ('task_centre_create','task_centre_save') " +
          "LEFT JOIN crm.follow_ups rf ON rf.id=r.follow_up_id AND rf.workspace_id=l.workspace_id " +
          "LEFT JOIN crm.customers rc ON rc.id=rf.customer_id AND rc.workspace_id=l.workspace_id " +
          "WHERE " + leadScope + " AND a.created_at<$2::timestamptz " +
          "ORDER BY a.lead_id,a.created_at,a.id LIMIT $4", base, LIMITS.events);
        const events = [];
        const plans = [];
        const observedCommands = new Set();
        const eventsPartial = teamScoped || agentScoped;
        for (const row of eventRows) {
          const metadata = safeMetadata(row.task_metadata);
          const id = text(row.id);
          const leadId = text(row.lead_id);
          const at = iso(row.created_at);
          const attributedActor = actorId(row.actor_user_id);
          const binding = responseBindings.get(id);
          if (binding && !conflictingBindings.has(id)) {
            const assignmentRow = assignmentRowById.get(binding.assignmentId);
            if (!attributedActor || binding.actor !== attributedActor || binding.leadId !== leadId ||
                !assignmentRow || text(assignmentRow.lead_id) !== leadId || ownerId(assignmentRow.to_agent_id) !== attributedActor) {
              responseAvailability = 'partial';
            } else {
              // Separate the strict response source from legacy receipt
              // deduplication. An unrelated earlier replay cannot suppress
              // the exact audit-bound canonical activity.
              leadMap.get(leadId)?.responseEvents.push({ id, leadId, actorId: attributedActor, at,
                type: row.activity_type, metadata, verifiedAssignmentId: binding.assignmentId });
            }
            responseBindings.delete(id);
          }
          if (agentScoped && attributedActor === null) continue;
          // Canonical lead rows are never unioned with mirrored activities.
          // A verified command receipt additionally protects task-centre
          // replay duplicates, without guessing from text/time similarity.
          const workEventId = row.receipt_id ? 'command:' + text(row.receipt_id) : 'activity:' + id;
          if (row.receipt_id && observedCommands.has(workEventId)) continue;
          if (row.receipt_id) observedCommands.add(workEventId);
          events.push({ id, workEventId, leadId, actorId: attributedActor, at, metadata, type: row.activity_type });
          if (metadata.next_task_type && !metadata.terminal_status &&
              !['not interested', 'not interested client', 'closed won'].includes(lowered(metadata.next_task_subtype)) &&
              lowered(metadata.next_task_type) !== 'closed won') {
            plans.push({
              id: 'next:' + id, workEventId, leadId, actorId: attributedActor, at, dueAt: null,
              type: metadata.next_task_type, subtype: metadata.next_task_subtype || null, metadata: nextMetadata(metadata),
            });
          }
        }
        if (responseBindings.size) responseAvailability = responseAvailability ? 'partial' : false;
        // The pending row is mutable; never infer a historical plan lifecycle
        // from its current status / due date. It is valid only as a current
        // snapshot. The schedule facts above instead come from activity logs.
        const pendingRows = await bounded(query,
          "SELECT f.id,l.id AS lead_id,f.created_at,f.updated_at,f.due_at,f.follow_up_type," +
          metadataProjection('f') + " AS task_metadata " +
          "FROM crm.follow_ups f LEFT JOIN crm.customers c ON c.id=f.customer_id AND c.workspace_id=f.workspace_id " +
          "JOIN crm.leads l ON l.id=coalesce(f.lead_id,c.lead_id) AND l.workspace_id=f.workspace_id " +
          "LEFT JOIN crm.lead_statuses s ON s.id=l.status_id AND s.workspace_id=l.workspace_id " +
          "WHERE f.workspace_id=$1 AND " + leadScope + " " +
          "AND f.deleted_at IS NULL AND f.created_at<$2::timestamptz " +
          (agentScoped ? "AND f.assigned_agent_id=$3::uuid " : "") +
          "AND f.status IN ('Pending','Overdue','Missed','Rescheduled') AND f.completed_at IS NULL " +
          "AND NOT f.cancelled_by_closure AND coalesce(f.metadata->>'consolidated_into','')='' " +
          "AND (f.customer_id IS NULL OR (c.id IS NOT NULL AND c.deleted_at IS NULL AND c.lead_id=l.id)) " +
          "AND lower(coalesce(s.name,'')) NOT IN ('closed won','closed lost','not interested','invalid') " +
          "AND lower(coalesce(c.customer_status,'')) NOT IN ('closed won','closed lost','not interested','invalid') " +
          "AND NOT " + hasTerminalTag('l') + " AND NOT coalesce(" + hasTerminalTag('c') + ",false) " +
          "ORDER BY l.id,f.updated_at DESC,f.created_at DESC,f.id LIMIT $4", base, LIMITS.pending);
        const currentPlans = [];
        const currentLeadPlans = new Set();
        let pendingPartial = !consistentSnapshot;
        for (const row of pendingRows) {
          const leadId = text(row.lead_id);
          const lead = leadMap.get(leadId);
          if (Date.parse(row.updated_at) >= Date.parse(cutoff)) pendingPartial = true;
          if (!lead || TERMINAL.has(lowered(lead.status)) || leadRowMap.get(leadId)?.has_terminal_tag) continue;
          if (currentLeadPlans.has(leadId)) { pendingPartial = true; continue; }
          currentLeadPlans.add(leadId);
          const metadata = safeMetadata(row.task_metadata);
          const planMetadata = metadata.next_task_type ? nextMetadata(metadata) : metadata;
          currentPlans.push({
            id: text(row.id), leadId, actorId: lead.ownerId, ownerId: lead.ownerId,
            at: iso(row.updated_at || row.created_at), dueAt: iso(row.due_at),
            type: planMetadata.task_type || row.follow_up_type, subtype: planMetadata.task_subtype || null,
            metadata: planMetadata, completedAt: null, cancelledAt: null,
          });
        }
        const financialAccess = {
          authorized: enabled && includeVerifiedFinancialCandidates === true && consistentSnapshot && actor.role === 'super_admin' &&
            !actor.must_change_password && !user.must_change_password,
          sales:false, targets:false, salesFingerprint:null, targetsFingerprint:null,
        };
        let sales = [], targets = [];
        // No financial schema queries for denied roles (including HR aggregate
        // and both manager roles) or when the snapshot cannot be guaranteed.
        if (financialAccess.authorized) {
          const args = {workspaceId,user,range};
        const allowed = new Set(allowedAgentIds.filter(id => id !== 'unassigned'));
        // Financial repositories validate credits for all sales roles. Validate
        // that source mapping first, then project only the active sales agents
        // included in this report.
        const financialUsers = await bounded(query,
          "SELECT coalesce(legacy_id,id::text) AS agent_id FROM crm.users WHERE workspace_id=$1 AND deleted_at IS NULL " +
          "AND role_key IN ('sales_agent','sales_manager','project_manager') ORDER BY id LIMIT $2", [workspaceId], LIMITS.agents);
        const financialAllowed = new Set(financialUsers.map(row => text(row.agent_id)));
          const saleSource = await withFinancialSavepoint(query, 'sales',
            () => salesRepository.readFactsInSnapshot(query,args));
          const targetSource = !saleSource?.authorizationDenied ? await withFinancialSavepoint(query, 'targets',
            () => targetRepository.readFactsInSnapshot(query,args)) : null;
          if (saleSource?.authorizationDenied || targetSource?.authorizationDenied) {
            financialAccess.authorized = false;
          } else {
            const sale = validatedFinancialSource(saleSource,'sales',financialAllowed);
            const target = validatedFinancialSource(targetSource,'targets',financialAllowed);
            sales = sale.facts.filter(row => allowed.has(row.creditedAgentId));
            targets = target.facts.filter(row => allowed.has(row.agentId));
            financialAccess.sales = sale.ready;
            financialAccess.targets = target.ready;
            financialAccess.salesFingerprint = sale.fingerprint;
            financialAccess.targetsFingerprint = target.fingerprint;
          }
        }
        return {
          agents, allowedAgentIds, aggregateOnly, leads, events, plans, currentPlans, transitions,
          financialAccess, sales, targets,
          availability: {
            historicalLeadState: false, historicalPending: false,
              currentLeadState: consistentSnapshot ? true : 'partial',
            currentPending: pendingPartial ? 'partial' : true,
            events: eventsPartial ? 'partial' : true,
            // Actor totals in a team-scoped view omit activities on leads now
            // outside the team. In contrast, the bounded event query above
            // includes every canonical activity of each currently permitted
            // lead, even from another team or an unknown performer. Work and
            // ART use that lead-owned history, not performer attribution.
            workEvents: consistentSnapshot && !agentScoped ? true : 'partial',
            responseAccountability: responseAvailability,
            // Old schedule actions were not all captured in immutable task
            // metadata. Count recorded plans only, never infer from due date.
            plans: 'partial', transitions: transitionPartial ? 'partial' : true,
            sales: financialAccess.sales, targets: financialAccess.targets,
          },
        };
      });
    },
  };
}

module.exports = { createKpiReportRepository };
