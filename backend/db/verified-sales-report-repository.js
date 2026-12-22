'use strict';

const crypto = require('node:crypto');
const { canAccessRoute, canAccessScreen } = require('../security-utils');
const { projectVerifiedSalesLedger } = require('../verified-sales-ledger-domain');

// Opt-in candidate read adapter only. Production remains disabled. Explicit activation, business
// reconciliation and a signed-off financial access policy remain release gates.
// Do not infer money or unit sales from any existing lead, inventory or goal.
const LIMITS = Object.freeze({ agents: 2000, coverage: 2000, sales: 30000, events: 180000 });
const MAX_PERIOD_MS = 366 * 86400000;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const PUBLIC_AGENT_ID = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,119}$/;
const unavailable = reason => ({ sales: [], availability: 'unavailable', reason });
const error = (status, message) => Object.assign(new Error(message), { status, statusCode: status });
const string = v => v == null ? null : String(v);
const iso = v => v == null ? null : new Date(v).toISOString();
const valueHash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

function rangeForRead(range) {
  const start = Date.parse(range?.startUtc);
  const end = Date.parse(range?.endUtcExclusive);
  const asOf = Date.parse(range?.asOf);
  const cutoff = Math.min(end, asOf);
  if (![start, end, asOf].every(Number.isFinite) || end <= start || cutoff <= start || end - start > MAX_PERIOD_MS ||
      (range?.cutoffUtcExclusive != null && Date.parse(range.cutoffUtcExclusive) !== cutoff)) {
    throw error(400, 'A valid financial report cutoff and date range are required.');
  }
  return { startUtc: iso(start), endUtcExclusive: iso(end), asOf: iso(asOf), cutoffUtcExclusive: iso(cutoff) };
}

async function bounded(query, statement, args, limit) {
  const rows = await query(statement, [...args, limit + 1]);
  if (!Array.isArray(rows)) throw error(503, 'Verified sales source is unavailable.');
  if (rows.length > limit) throw error(413, 'Verified sales source exceeds its safe report limit.');
  return rows;
}

function authorizedAdmin(actor) {
  return actor?.role === 'super_admin' && !actor.must_change_password &&
    canAccessRoute(actor.role, 'reports') && canAccessScreen(actor, 'reports');
}

function createVerifiedSalesReportRepository(sql, { enabled = false } = {}) {
  // The production PostgreSQL adapter is a callable tagged-query client.
  // Keep object-style adapters and their unavailable-source behavior intact.
  if (!sql || (typeof sql !== 'object' && !(typeof sql === 'function' && typeof sql.query === 'function'))) throw new TypeError('A relational query client is required.');

  function validateInput({workspaceId,user,range} = {}) {
    // Reports permission alone is not a financial permission. Only an explicit
    // server-side construction opt-in may use this candidate for super admins.
    if (!UUID.test(String(workspaceId || '')) || !user?.id ||
        String(user.workspace_id || '') !== String(workspaceId) || !authorizedAdmin(user)) {
      throw error(403, 'Verified sales access is not permitted.');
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
    if (enabled !== true) return unavailable('Financial report source is not activated.');
    if (typeof query !== 'function') throw new TypeError('A server-owned snapshot query is required.');

    // Never accept a caller's team/role/agent list as authority. Recheck
    // session identity and permission using current workspace DB records.
    const identity = await query(
      'SELECT id,role_key AS role,status,screen_access,must_change_password ' +
      'FROM crm.users WHERE workspace_id=$1 AND deleted_at IS NULL AND (id::text=$2 OR legacy_id=$2) ORDER BY id LIMIT 2',
      [workspaceId, String(user.db_id || user.id)]);
    const actor = identity?.length === 1 ? identity[0] : null;
    if (!actor || actor.status !== 'active' || !authorizedAdmin(actor)) throw error(403, 'Verified sales access is not permitted.');

    // Check additive candidate relations before touching them. Absence is
    // expected on a legacy release and must never look like zero sales.
    const [schema] = await query("SELECT to_regclass('crm.kpi_sale_unit_identities')::text AS units," +
      "to_regclass('crm.kpi_verified_sales')::text AS sales," +
      "to_regclass('crm.kpi_verified_sale_events')::text AS events," +
      "to_regclass('crm.kpi_sales_coverage')::text AS coverage");
    if (!schema?.units || !schema.sales || !schema.events || !schema.coverage) {
      return unavailable('Verified sales schema is unavailable.');
    }

    // Certification is a durable record, not an empty query or deployment
    // flag. Only complete, explicitly reconciled scopes may produce totals.
    // A provenance presence marker is enough for the pure projection; no
    // arbitrary source reference strings or documentary content leave SQL.
    const coverageRows = await bounded(query,
      "SELECT id,workspace_id,start_utc,end_utc_exclusive,verified_at,recorded_at,verified_by,recorded_by,complete," +
      "(CASE WHEN length(btrim(provenance_ref))>0 THEN 'present' ELSE '' END) AS provenance_ref " +
      'FROM crm.kpi_sales_coverage WHERE workspace_id=$1 AND start_utc<$3::timestamptz AND end_utc_exclusive>$2::timestamptz ' +
      'ORDER BY start_utc,end_utc_exclusive,verified_at,id LIMIT $4',
      [workspaceId, window.startUtc, window.cutoffUtcExclusive], LIMITS.coverage);
    if (!coverageRows.length) {
      return unavailable('No reconciled sales coverage for the requested period.');
    }

    // Resolve the current report-eligible agent mapping internally. A past
    // sale credited to a now-unrepresentable agent must make totals
    // incomplete; do not silently rewrite credit to current lead owner.
    const agentRows = await bounded(query,
      "SELECT id,coalesce(legacy_id,id::text) AS agent_id FROM crm.users WHERE workspace_id=$1 AND deleted_at IS NULL " +
      "AND role_key IN ('sales_agent','sales_manager','project_manager') ORDER BY id LIMIT $2", [workspaceId], LIMITS.agents);
    const agentMap = new Map(agentRows.map(row => [string(row.id), string(row.agent_id)]));
    if (new Set(agentMap.values()).size !== agentMap.size || [...agentMap.values()].some(id =>
      !PUBLIC_AGENT_ID.test(id || '') || id === 'unassigned' || id === 'all')) {
      return unavailable('Verified sales agent identity mapping is ambiguous.');
    }

    // Read all workspace booking histories through the booking cutoff, not
    // just rows booked in the requested period: a prior still-active unit
    // booking may conflict with a later rebooking. Query trust is bounded
    // by tenant joins, row limits, and one consistent database snapshot.
    // Lead/customer links become opaque presence indicators only.
    const saleRows = await bounded(query,
      'SELECT s.id,s.workspace_id,u.id AS unit_id,s.credited_agent_id,s.credited_team_id,s.booked_effective_at,s.recorded_by,s.verified_by,' +
      "(CASE WHEN l.id IS NOT NULL AND c.id IS NOT NULL AND length(btrim(s.credit_provenance_ref))>0 THEN 'linked' ELSE NULL END) AS lead_link," +
      "(CASE WHEN l.id IS NOT NULL AND c.id IS NOT NULL AND length(btrim(s.credit_provenance_ref))>0 THEN 'linked' ELSE NULL END) AS customer_link " +
      'FROM crm.kpi_verified_sales s LEFT JOIN crm.kpi_sale_unit_identities u ON u.workspace_id=s.workspace_id AND u.id=s.unit_id ' +
      'LEFT JOIN crm.leads l ON l.workspace_id=s.workspace_id AND l.id=s.lead_id ' +
      'LEFT JOIN crm.customers c ON c.workspace_id=s.workspace_id AND c.id=s.customer_id AND c.lead_id=s.lead_id ' +
      'WHERE s.workspace_id=$1 AND s.booked_effective_at<$2::timestamptz ORDER BY s.booked_effective_at,s.id LIMIT $3',
      [workspaceId, window.cutoffUtcExclusive], LIMITS.sales);
    const eventRows = await bounded(query,
      'SELECT e.id,e.workspace_id,e.sale_id,e.sequence,e.type,e.effective_at,e.verified_at,e.recorded_at,e.actor_id,e.verifier_id,' +
      "e.amount_pkr::text AS amount_pkr,(CASE WHEN length(btrim(e.provenance_ref))>0 THEN 'present' ELSE '' END) AS provenance_ref," +
      "md5(e.idempotency_key) AS idempotency_marker " +
      'FROM crm.kpi_verified_sale_events e JOIN crm.kpi_verified_sales s ON s.workspace_id=e.workspace_id AND s.id=e.sale_id ' +
      'WHERE e.workspace_id=$1 AND s.booked_effective_at<$2::timestamptz ORDER BY e.sale_id,e.sequence,e.id LIMIT $3',
      [workspaceId, window.cutoffUtcExclusive], LIMITS.events);
    const coverage = coverageRows.map(row => ({
      id:string(row.id), workspaceId:string(row.workspace_id), startUtc:iso(row.start_utc), endUtcExclusive:iso(row.end_utc_exclusive),
      verifiedAt:iso(row.verified_at), recordedAt:iso(row.recorded_at),
      verifiedBy:row.recorded_by && row.recorded_by!==row.verified_by ? string(row.verified_by) : null,
      provenanceRef:row.provenance_ref, complete:row.complete === true,
    }));
    const sales = saleRows.map(row => ({
      id:string(row.id), workspaceId:string(row.workspace_id), unitId:string(row.unit_id),
      leadId:row.lead_link, customerId:row.customer_link, creditedAgentId:string(row.credited_agent_id),
      creditedTeamId:string(row.credited_team_id), bookedEffectiveAt:iso(row.booked_effective_at),
      recordedBy:string(row.recorded_by), verifiedBy:string(row.verified_by),
    }));
    const events = eventRows.map(row => ({
      id:string(row.id), workspaceId:string(row.workspace_id), saleId:string(row.sale_id), sequence:Number(row.sequence),
      type:row.type, effectiveAt:iso(row.effective_at), verifiedAt:iso(row.verified_at), recordedAt:iso(row.recorded_at),
      actorId:string(row.actor_id), verifierId:string(row.verifier_id), amountPkr:row.amount_pkr,
      provenanceRef:row.provenance_ref, idempotencyKey:row.idempotency_marker,
    }));
    const input = { sales, events, coverage };
    const projected = projectVerifiedSalesLedger(input, { ...window, workspaceId, allowedAgentIds:[...agentMap.keys()], requireAllCredits:true });

    if (projected.availability !== true) {
      return unavailable('Verified sales coverage or transaction history is incomplete.');
    }

    // Map database actor IDs to the existing KPI public-agent keys. Only
    // minimal permitted financial facts survive; no unit, lead, customer,
    // recorder/verifier, receipt or provenance identifiers are returned.
    const projectedSales = projected.sales.map(sale => ({
      id:sale.id, creditedAgentId:agentMap.get(String(sale.creditedAgentId)),
      bookedAt:sale.bookedAt, verifiedAt:sale.verifiedAt, verified:true,
      status:'booked', amountPkr:sale.amountPkr,
    }));
    if (projectedSales.some(sale => !sale.creditedAgentId)) {
      return unavailable('Verified sales agent identity mapping is incomplete.');
    }
    // Hash deterministic, bounded facts (including certificates and event
    // versions). A future summary/snapshot must invalidate on ledger change.
    const sourceFingerprint = valueHash([input, [...agentMap], window]);
    return { sales:projectedSales, availability:true, sourceFingerprint };
  }

  return {
    readFactsInSnapshot,
    async loadFacts(args = {}) {
      validateInput(args);
      if (enabled !== true) return unavailable('Financial report source is not activated.');
      if (typeof sql.pool?.connect !== 'function') return unavailable('A repeatable-read financial snapshot is unavailable.');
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
        return unavailable('Verified sales source is unavailable.');
      } finally {
        connection?.release?.();
      }
    },
  };
}

module.exports = { createVerifiedSalesReportRepository };
