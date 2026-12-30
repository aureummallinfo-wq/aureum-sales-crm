'use strict';
const crypto = require('node:crypto');
const { canAccessScreen } = require('./security-utils');
const { KPI_GROUPS, KPI_METRICS, buildKpiReport, parseKpiRange, getKpiEvidence } = require('./kpi-report-domain');
const { parseExactPkr } = require('./verified-sales-ledger-domain');
const { parseTargetQuantity, parseTargetPkr } = require('./verified-sales-target-domain');

const ASSIGNMENT_EVIDENCE_PATH = '/api/reports/kpi/assignment-responses';
const ASSIGNMENT_EXPORT_PATH = ASSIGNMENT_EVIDENCE_PATH + '/export';
const ASSIGNMENT_STATES = new Set(['all','timely','worked_late','overdue_untouched','pending','transferred_before_deadline','unknown']);
const ROUTES = new Set(['/api/reports/kpi', '/api/reports/kpi/drill-down', '/api/reports/kpi/export', ASSIGNMENT_EVIDENCE_PATH, ASSIGNMENT_EXPORT_PATH]);
const ROLES = new Set(['super_admin', 'sales_manager', 'sales_agent', 'project_manager', 'hr']);
const MAX_AGENT_IDS = 100;
const MAX_PAGE = 50;
const MAX_SNAPSHOTS = 8;
const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;
const SNAPSHOT_TTL_MS = 5 * 60 * 1000;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,119}$/;
const METRIC_KEYS = KPI_GROUPS.flatMap(group => group.metrics);
// CSV columns follow the approved visible registry. Existing scoped audit
// evidence (including hidden chart and calculation dependencies) stays valid.
const METRIC_SET = new Set(Object.keys(KPI_METRICS));
const ACTUAL_KEYS = new Set(['salesCount', 'salesValue', 'averageSale']);
const TARGET_KEYS = new Set(['targetQty', 'targetValue']);
const ACHIEVEMENT_KEYS = new Set(['targetQtyPct', 'targetValuePct', 'targetAchieved']);
const FINANCIAL_KEYS = new Set([...ACTUAL_KEYS, ...TARGET_KEYS, ...ACHIEVEMENT_KEYS]);
const FINGERPRINT = /^[a-f0-9]{64}$/i;
const DECIMAL = /^(?:0|[1-9]\d{0,79})(?:\.\d{1,2})?$/;
const INTEGER_STRING = /^(?:0|[1-9]\d{0,79})$/;
const AVAILABILITY_KEYS = ['historicalLeadState','historicalPending','currentLeadState','currentPending','events','workEvents','plans','transitions','responseAccountability'];


class KpiRequestError extends Error {
  constructor(status, code, message) {
    super(message); this.status = status; this.code = code;
  }
}
function fail(status, code, message) { throw new KpiRequestError(status, code, message); }
function hash(value) { return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
function parseAgents(raw) {
  if (raw === undefined || raw === null) return undefined;
  const items = Array.isArray(raw) ? raw : String(raw) === '' ? [] : String(raw).split(',');
  if (!items.length || items.length > MAX_AGENT_IDS || items.some(id => typeof id !== 'string' || !ID.test(id))) {
    fail(400, 'KPI_INVALID_AGENT_FILTER', 'Choose a valid list of up to 100 agents.');
  }
  return [...new Set(items)].sort();
}
function ownerIdentity(workspaceId, user) { return hash([workspaceId, String(user.db_id || user.id || '')]); }
function scopeIdentity(workspaceId, user) {
  return hash([workspaceId, String(user.db_id || user.id || ''), user.role, user.team_id || '', user.screen_access ?? user.screenAccess ?? null]);
}
function queryInput(searchParams, allowed) {
  const result = {};
  for (const [key, value] of searchParams.entries()) {
    if (!allowed.includes(key) || Object.prototype.hasOwnProperty.call(result, key)) {
      fail(400, 'KPI_INVALID_FILTER', 'Unsupported or repeated KPI filter.');
    }
    result[key] = value;
  }
  return result;
}
function publicAgent(agent) {
  return { id: String(agent.id), name: String(agent.name || ''), teamId: agent.teamId ? String(agent.teamId) : null };
}
function unavailableMetric() { return { value: null, status: 'unavailable', reason: 'Sales or target source has not been verified.' }; }
function csvCell(value) {
  if (value === null || value === undefined) return '""';
  // Preserve numeric values, but neutralize spreadsheet formulas in user-editable names.
  let s = String(value);
  if (typeof value !== 'number' && /^[\s\uFEFF]*[=+\-@\t\r\n]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}
function toCsv(report, aggregateOnly) {
  const groups = Object.fromEntries(KPI_GROUPS.flatMap(g => g.metrics.map(key => [key, g.title])));
  const columns = METRIC_KEYS.flatMap(k => [groups[k] + ' / ' + KPI_METRICS[k].label + ' [' + k + ']', k + ' availability']);
  const prefix = ['Agent', 'Start date (PKT)', 'End date (PKT)', 'As of (UTC)'];
  const row = (label, metrics) => [label, report.range.startDate, report.range.endDate, report.range.asOf,
    ...METRIC_KEYS.flatMap(k => [metrics[k]?.value ?? null, metrics[k]?.status || 'unavailable'])].map(csvCell).join(',');
  return [prefix.concat(columns).map(csvCell).join(','),
    ...(!aggregateOnly ? report.rows.map(r => row(r.name, r.metrics)) : []),
    row('Total', report.totals)].join('\r\n');
}
function evidenceRecord(record) {
  // Never serialize raw database metadata or free-form customer descriptions.
  const keys = ['id','leadId','lead_id','eventId','saleId','targetId','planId','agentId','actorId','ownerId','at','occurredAt','date','createdAt','dueAt','type','kind','status','category','state','purpose','outcome','mode','channel','metric','value','amount','quantity','eligible','worked','timely','measured','numerator','denominator','reason'];
  const safe = {};
  for (const key of keys) {
    const v = record?.[key];
    if (typeof v === 'string' && v.length <= 160) safe[key] = v;
    else if (typeof v === 'number' && Number.isFinite(v) || typeof v === 'boolean' || v === null) safe[key] = v;
  }
  return safe;
}
function canonicalInstant(value) {
  if (typeof value !== 'string') return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
}
function assignmentEvidenceId(value) {
  // Opaque public audit identifier only. Legacy identifiers can include
  // punctuation; keep them quoted in JSON/CSV but never accept arbitrary
  // text, control characters or unbounded metadata.
  return typeof value==='string' && value.length>0 && value.length<=160 && !/[\x00-\x1f\x7f]/.test(value) ? value : null;
}
function assignmentEvidenceRecord(record, agentName) {
  const unknown = record.state === 'unknown';
  const date = value => !unknown && canonicalInstant(value) ? value : null;
  const assignedAt = date(record.startedAt), observedResponseAt = date(record.firstResponseAt);
  const elapsedMs = !unknown && Number.isSafeInteger(record.elapsedMs) && record.elapsedMs >= 0 &&
    assignedAt && observedResponseAt && Date.parse(observedResponseAt)-Date.parse(assignedAt)===record.elapsedMs
    ? record.elapsedMs : null;
  const unknownReasons = new Set(['Assignment start, owner, or history is not verified','Qualifying response history is incomplete']);
  return {
    leadId:assignmentEvidenceId(record.leadId), assignmentId:assignmentEvidenceId(record.assignmentId),
    agentId:assignmentEvidenceId(record.agentId), agentName:typeof agentName==='string' ? agentName.slice(0,160) : null,
    state:record.state, activeAtCutoff:unknown ? null : record.current === true,
    // An unverified history row may contain a raw timestamp; it is not an
    // authoritative assignment start/end and must not become one in export.
    assignedAt, endedAt:date(record.endedAt), deadlineAt:date(record.deadlineAt),
    observedResponseAt, elapsedMs,
    reason:unknown ? unknownReasons.has(record.reason) ? record.reason : 'Assignment or response evidence is incomplete' : null
  };
}
// The report domain needs full response facts to calculate counts. The API
// snapshot does not: keep only the public drilldown projection, without raw
// response-event IDs, unverified dates, repeated object keys or unused nulls.
// Compact storage is private; the existing 8 MiB cap still measures the
// actual serialized snapshot, and endpoint JSON/CSV stay unchanged.
const ASSIGNMENT_UNKNOWN_REASONS=Object.freeze([
  'Assignment start, owner, or history is not verified',
  'Qualifying response history is incomplete',
  'Assignment or response evidence is incomplete'
]);
function packAssignmentEvidence(records) {
  return (records||[]).map(record=>{
    const safe=assignmentEvidenceRecord(record,null);
    const ids=[safe.leadId,safe.assignmentId,safe.agentId,safe.state];
    if(safe.state==='unknown')return [...ids,ASSIGNMENT_UNKNOWN_REASONS.indexOf(safe.reason)];
    return [...ids,safe.activeAtCutoff,safe.assignedAt,safe.endedAt,safe.deadlineAt,safe.observedResponseAt,safe.elapsedMs];
  });
}
function unpackAssignmentEvidence(row,agentName) {
  const [leadId,assignmentId,agentId,state,activeOrReason,assignedAt,endedAt,deadlineAt,observedResponseAt,elapsedMs]=row;
  const unknown=state==='unknown';
  return {leadId,assignmentId,agentId,agentName:typeof agentName==='string'?agentName.slice(0,160):null,state,
    activeAtCutoff:unknown?null:activeOrReason,assignedAt:unknown?null:assignedAt,endedAt:unknown?null:endedAt,
    deadlineAt:unknown?null:deadlineAt,observedResponseAt:unknown?null:observedResponseAt,elapsedMs:unknown?null:elapsedMs,
    reason:unknown?ASSIGNMENT_UNKNOWN_REASONS[activeOrReason]||ASSIGNMENT_UNKNOWN_REASONS[2]:null};
}
function assignmentEvidenceSelection(report, agentId, state) {
  const agents=new Map((report.rows||[]).map(row=>[String(row.agentId),row]));
  const summary=agentId==='all' ? report.responseAccountability : agents.get(agentId)?.responseAccountability;
  const available=summary && ['available','partial'].includes(summary.status);
  const records=available ? (report.responseEvidence||[]).filter(([, ,owner,responseState])=>agents.has(owner) &&
    (agentId==='all'||owner===agentId) && (state==='all'||responseState===state) &&
    ASSIGNMENT_STATES.has(responseState) && responseState!=='all').map(row=>unpackAssignmentEvidence(row,agents.get(row[2]).name)) : [];
  const counts={all:'assignmentCount',timely:'timely',worked_late:'workedLate',overdue_untouched:'overdueUntouched',pending:'pending',transferred_before_deadline:'transferredBeforeDeadline',unknown:'unknown'};
  if(available && (!Number.isSafeInteger(summary[counts[state]]) || summary[counts[state]]!==records.length)) {
    fail(503,'KPI_SOURCE_UNAVAILABLE','Assignment response records could not be reconciled with the selected snapshot.');
  }
  // Stable ordering across pages of the same frozen snapshot. Unknown times
  // are sorted last, never filled from lead receipt/updated_at.
  records.sort((a,b)=>String(a.assignedAt??'9999').localeCompare(String(b.assignedAt??'9999')) ||
    String(a.leadId??'').localeCompare(String(b.leadId??'')) || String(a.assignmentId??'').localeCompare(String(b.assignmentId??'')) ||
    String(a.agentId??'').localeCompare(String(b.agentId??'')));
  return { records, status:summary?.status || 'unavailable', scope:summary?.scope || 'assignment_epochs_in_currently_visible_leads' };
}
function assignmentEvidenceCsv(report, selection) {
  const header=['Period start (PKT)','Period end (PKT)','Cutoff exclusive (UTC)','Source availability','Scope',
    'Agent ID','Agent','Lead ID','Assignment ID','Response state','Active at cutoff','Verified assigned at (UTC)',
    'Verified ended at (UTC)','Response deadline (UTC)','Verified response observed (UTC)','Exact response elapsed (seconds)','Unknown reason'];
  const prefix=[report.range.startDate,report.range.endDate,report.range.cutoffUtcExclusive,selection.status,selection.scope];
  return [header.map(csvCell).join(','),...selection.records.map(row=>[...prefix,row.agentId,row.agentName,row.leadId,row.assignmentId,
    row.state,row.activeAtCutoff,row.assignedAt,row.endedAt,row.deadlineAt,row.observedResponseAt,
    row.elapsedMs==null ? null : row.elapsedMs/1000,row.reason].map(csvCell).join(','))].join('\r\n');
}
function canonicalDay(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && canonicalInstant(value + 'T00:00:00.000Z');
}
function safeId(value) { return typeof value === 'string' && ID.test(value); }
function gatedSourceFacts(rows, allowed, kind) {
  // The authoritative DB projector has already recognized approved/cutoff-valid
  // facts. Recheck its minimal typed contract at the API boundary; malformed
  // or ambiguous entries cannot become a plausible zero or leak metadata.
  if (!Array.isArray(rows)) return null;
  const ids = new Set(), result = [];
  for (const row of rows) {
    if (!row || !safeId(row.id) || ids.has(row.id) || row.verified !== true) return null;
    ids.add(row.id);
    if (kind === 'sales') {
      const agentId = row.creditedAgentId;
      const money = parseExactPkr(row.amountPkr);
      if (!safeId(agentId) || agentId === 'all' || agentId === 'unassigned' || !allowed.has(agentId) ||
          !money || row.status !== 'booked' || !canonicalInstant(row.bookedAt) ||
          !canonicalInstant(row.verifiedAt) || row.bookedAt > row.verifiedAt) return null;
      result.push({ id:row.id, creditedAgentId:agentId, bookedAt:row.bookedAt, verifiedAt:row.verifiedAt,
        verified:true, status:'booked', amountPkr:money.amountPkr });
    } else {
      const qty = parseTargetQuantity(row.quantity), money = parseTargetPkr(row.valuePkr);
      if (!safeId(row.agentId) || row.agentId === 'all' || row.agentId === 'unassigned' ||
          !allowed.has(row.agentId) || qty === null || !money || !canonicalDay(row.periodStart) ||
          !canonicalDay(row.periodEnd) || row.periodStart > row.periodEnd ||
          !Array.isArray(row.workingDates) || !row.workingDates.length || row.workingDates.length > 366 ||
          row.workingDates.some((day,i) => !canonicalDay(day) || day < row.periodStart ||
            day > row.periodEnd || i > 0 && day <= row.workingDates[i-1])) return null;
      result.push({ id:row.id, agentId:row.agentId, periodStart:row.periodStart, periodEnd:row.periodEnd,
        quantity:Number(qty), valuePkr:money.amountPkr, workingDates:[...row.workingDates], verified:true });
    }
  }
  return result;
}
function scopedFacts(facts, aggregateOnly, financialRequested) {
  const access = facts.financialAccess;
  const authorized = financialRequested && !aggregateOnly && access?.authorized === true;
  const allowed = new Set((facts.allowedAgentIds || []).map(String));
  const sourceReady = (kind, fingerprint) => authorized && access[kind] === true &&
    facts.availability?.[kind] === true && typeof access[fingerprint] === 'string' && FINGERPRINT.test(access[fingerprint]);
  const sales = sourceReady('sales','salesFingerprint') ? gatedSourceFacts(facts.sales, allowed, 'sales') : null;
  const targets = sourceReady('targets','targetsFingerprint') ? gatedSourceFacts(facts.targets, allowed, 'targets') : null;
  const gates = { authorized, sales:sales !== null, targets:targets !== null,
    salesFingerprint:sales !== null ? access.salesFingerprint : null,
    targetsFingerprint:targets !== null ? access.targetsFingerprint : null };
  // Only these operational sources feed the domain. Never store raw disabled
  // financial facts or unconstrained repository fields in the snapshot hash.
  const availability = Object.fromEntries(AVAILABILITY_KEYS.filter(key =>
    [true,false,'partial','unavailable'].includes(facts.availability?.[key])).map(key=>[key,facts.availability[key]]));
  const scoped = { agents:facts.agents, allowedAgentIds:facts.allowedAgentIds, aggregateOnly,
    includeUnassigned:facts.includeUnassigned, leads:facts.leads, events:facts.events,
    plans:facts.plans, currentPlans:facts.currentPlans, transitions:facts.transitions,
    sales:sales ?? [], targets:targets ?? [], availability:{...availability,sales:gates.sales,targets:gates.targets} };
  return { scoped, gates, fingerprint:hash([scoped,gates]) };
}
function permittedFinancialMetric(key,gates) {
  return ACTUAL_KEYS.has(key) ? gates.sales : TARGET_KEYS.has(key) ? gates.targets : gates.sales && gates.targets;
}
function exactPair(value) {
  return value && typeof value.numerator === 'string' && INTEGER_STRING.test(value.numerator) &&
    typeof value.denominator === 'string' && INTEGER_STRING.test(value.denominator) && value.denominator !== '0'
    ? {numerator:value.numerator,denominator:value.denominator} : null;
}
function financialEvidenceRecord(record, key) {
  // Financial evidence exposes an opaque fact ID + credited agent and
  // approved monetary/quantity contribution only. Never generic actor/owner/
  // lead/customer/unit IDs, documentary references, descriptions or arbitrary text.
  if (!record || !safeId(record.id) || !safeId(record.agentId) || !canonicalInstant(record.at) ||
      !['verifiedSale','verifiedTarget'].includes(record.category) ||
      ACTUAL_KEYS.has(key) && record.category !== 'verifiedSale' ||
      TARGET_KEYS.has(key) && record.category !== 'verifiedTarget') return null;
  const amountPkr = record.amountPkr;
  if (typeof amountPkr !== 'string' || !DECIMAL.test(amountPkr) ||
      typeof record.quantity !== 'number' || !Number.isFinite(record.quantity) || record.quantity < 0) return null;
  const safe = {id:record.id,agentId:record.agentId,at:record.at,category:record.category,amountPkr,quantity:record.quantity};
  if (record.category === 'verifiedSale') {
    if (record.quantity !== 1 || !parseExactPkr(amountPkr)) return null;
    return safe;
  }
  const quantityExact = exactPair(record.quantityExact), amountMinorExact = exactPair(record.amountMinorExact);
  if (!quantityExact || !amountMinorExact || !canonicalDay(record.periodStart) || !canonicalDay(record.periodEnd) ||
      record.periodStart > record.periodEnd || !Number.isSafeInteger(record.workingDays) || record.workingDays < 1 ||
      record.workingDays > 366 || !Number.isSafeInteger(record.allocatedWorkingDays) ||
      record.allocatedWorkingDays < 0 || record.allocatedWorkingDays > record.workingDays) return null;
  return {...safe,quantityExact,amountMinorExact,periodStart:record.periodStart,periodEnd:record.periodEnd,
    workingDays:record.workingDays,allocatedWorkingDays:record.allocatedWorkingDays};
}
function guardFinancial(report,gates) {
  // Never let hidden financial data or partially available actuals masquerade
  // as verified sales, targets or achievements. Do not touch Closed Won (a
  // separate operational opportunity transition) or other operational metrics.
  for (const [agentId,metrics] of [['all',report.totals], ...report.rows.map(r => [r.agentId,r.metrics])]) {
    for (const key of FINANCIAL_KEYS) {
      const evidence = report.evidence?.[agentId];
      const item = metrics[key];
      const permitted = permittedFinancialMetric(key,gates);
      if (!permitted || !item || item.status === 'partial') {
        metrics[key] = unavailableMetric();
        if (evidence) evidence[key] = [];
        continue;
      }
      if (item.status !== 'available') { if (evidence) evidence[key] = []; continue; }
      const rows = evidence?.[key];
      const safe = Array.isArray(rows) ? rows.map(record=>financialEvidenceRecord(record,key)) : null;
      if (!safe || safe.some(record=>record===null)) {
        metrics[key] = unavailableMetric();
        if (evidence) evidence[key] = [];
      } else evidence[key] = safe;
    }
    // Financial ratios require the matching actuals and passed target inputs.
    for (const [key,dependencies] of [
      ['averageSale',['salesCount','salesValue']],
      ['targetQtyPct',['salesCount','targetQty']],
      ['targetValuePct',['salesValue','targetValue']],
      ['targetAchieved',['targetQtyPct','targetValuePct']]
    ]) {
      if (metrics[key]?.status==='available' && dependencies.some(dep=>metrics[dep]?.status!=='available')) {
        metrics[key]=unavailableMetric();
        if(report.evidence?.[agentId]) report.evidence[agentId][key]=[];
      }
    }
  }
  if (Array.isArray(report.charts?.trend)) {
    for (const bucket of report.charts.trend) {
      if (bucket.metrics) for (const key of FINANCIAL_KEYS) {
        if (Object.prototype.hasOwnProperty.call(bucket.metrics,key) &&
          (!permittedFinancialMetric(key,gates) || report.totals[key]?.status!=='available')) bucket.metrics[key] = null;
      }
    }
  }
}
// The domain deliberately holds the exact same evidence object in both the
// total and its credited agent's metric list. Keep one object and a positional
// reference in the private snapshot, but only for identities actually shared
// within this metric. Unshared/filtered/guarded records stay separate, so a
// company's availability or financial redaction cannot change an agent row.
function packSharedMetricEvidence(report) {
  const byScope=report.evidence;
  if(!byScope?.all)return;
  for(const key of METRIC_SET){
    const total=byScope.all[key]||[];
    const positions=new Map(total.map((record,index)=>[record,index]));
    for(const agent of report.rows){
      if(agent.agentId==='all')continue;
      const records=byScope[agent.agentId]?.[key];
      if(!Array.isArray(records))continue;
      byScope[agent.agentId][key]=records.map(record=>positions.has(record)?positions.get(record):record);
    }
  }
}
function unpackMetricEvidencePage(report,agentId,metricKey,page) {
  if(agentId==='all')return page;
  const total=getKpiEvidence(report,'all',metricKey);
  return page.map(record=>{
    if(typeof record!=='number')return record;
    const resolved=Number.isSafeInteger(record)&&record>=0&&record<total.length?total[record]:null;
    if(!resolved||typeof resolved!=='object'||Array.isArray(resolved)||String(resolved.agentId)!==agentId) {
      fail(503,'KPI_SOURCE_UNAVAILABLE','Metric evidence could not be reconciled with the selected snapshot.');
    }
    return resolved;
  });
}
function createKpiReportApi({ repository, workspaceId, json, readBodyLimited, now = () => new Date(), enableVerifiedFinancialCandidates = false }) {
  const snapshots = new Map();
  const dateNow = () => new Date(now()).getTime();
  function prune() {
    const ts = dateNow();
    for (const [key, snapshot] of snapshots) if (snapshot.expiresAt <= ts) snapshots.delete(key);
    while (snapshots.size >= MAX_SNAPSHOTS) snapshots.delete(snapshots.keys().next().value);
  }
  const financialRequested = user => enableVerifiedFinancialCandidates === true && user.role === 'super_admin' &&
    String(user.workspace_id || '') === String(workspaceId);
  async function load(user, range) {
    if (typeof repository.loadKpiFacts !== 'function') fail(503, 'KPI_SOURCE_UNAVAILABLE', 'The relational KPI source is not available.');
    // Internal constructor-only opt-in; request body/query/headers never supply it.
    const facts = await repository.loadKpiFacts({ workspaceId, user, range, includeVerifiedFinancialCandidates:financialRequested(user) });
    // Fail closed if a repository ever returns a wider scope for an agent.
    // Request filters and saved company-data flags cannot widen this boundary.
    if (user.role === 'sales_agent') {
      const self = new Set([user.id, user.db_id].filter(Boolean).map(String));
      if (!Array.isArray(facts?.allowedAgentIds) || !Array.isArray(facts?.agents) || facts.aggregateOnly ||
          facts.allowedAgentIds.some(id => !self.has(String(id))) || facts.agents.some(agent => !self.has(String(agent.id)))) {
        fail(403, 'KPI_SCOPE_DENIED', 'Only your own report is available.');
      }
    }
    return facts;
  }
  function requireFacts(facts) {
    if (!facts || !Array.isArray(facts.allowedAgentIds) || !Array.isArray(facts.agents)) fail(503,'KPI_SOURCE_UNAVAILABLE','KPI source scope is unavailable.');
    return facts;
  }
  function validateSnapshotFilters(snapshot,input) {
    const selected = snapshot.selectedAgentIds;
    if (['startDate','endDate','asOf'].some(key=>Object.hasOwn(input,key) && input[key]!==snapshot.range[key]) ||
      Object.hasOwn(input,'agentIds') && JSON.stringify(parseAgents(input.agentIds))!==JSON.stringify([...selected].sort())) {
      fail(409,'KPI_SNAPSHOT_FILTER_MISMATCH','Report filters changed. Refresh the report.');
    }
  }
  function validateSelection(facts, raw, aggregateOnly) {
    const allowed = new Set((facts.allowedAgentIds || []).map(String));
    // The HR company's aggregate scope cannot be sliced into individual agent rows.
    if (aggregateOnly && raw !== undefined) fail(403, 'KPI_AGGREGATE_ONLY', 'Only the company aggregate is available for this role.');
    if (raw && raw.some(id => !allowed.has(id))) fail(403, 'KPI_AGENT_DENIED', 'One or more agents are outside your permitted scope.');
    return raw;
  }
  async function summary(user, input) {
    const filters = { startDate: input.startDate, endDate: input.endDate, dateRange: input.dateRange };
    if (Boolean(filters.startDate) !== Boolean(filters.endDate)) fail(400,'KPI_INVALID_DATE_RANGE','Select both start and end dates.');
    let range;
    try { range = parseKpiRange(filters, now()); if (Date.parse(range.endUtcExclusive) - Date.parse(range.startUtc) > 366 * 86400000) throw new Error('Date range exceeds 366 days'); } catch (err) { fail(400, 'KPI_INVALID_DATE_RANGE', 'Choose a valid date range of up to 366 days in Pakistan time.'); }
    const raw = parseAgents(input.agentIds);
    if ((filters.startDate !== undefined && filters.startDate !== range.startDate) ||
        (filters.endDate !== undefined && filters.endDate !== range.endDate)) fail(400,'KPI_INVALID_DATE_RANGE','Selected dates do not match the requested period.');
    const facts = requireFacts(await load(user, range));
    const aggregateOnly = user.role === 'hr' || facts.aggregateOnly === true;
    const selection = validateSelection(facts, raw, aggregateOnly);
    const { scoped, gates, fingerprint } = scopedFacts(facts, aggregateOnly, financialRequested(user));
    const report = buildKpiReport(scoped, { ...filters, startDate: range.startDate, endDate: range.endDate, asOf: range.asOf, ...(selection !== undefined ? {agentIds:selection} : {}) });
    guardFinancial(report,gates);
    report.responseEvidence=packAssignmentEvidence(report.responseEvidence);
    packSharedMetricEvidence(report);
    const snapshotId = crypto.randomUUID();
    const bytes = Buffer.byteLength(JSON.stringify(report));
    if (bytes > MAX_SNAPSHOT_BYTES) fail(413, 'KPI_REPORT_TOO_LARGE', 'The report evidence exceeds the safe snapshot limit. Select a smaller group or date range.');
    const scope = scopeIdentity(workspaceId, user);
    prune();
    const selectedAgentIds = aggregateOnly ? [] : report.rows.map(row=>String(row.agentId));
    snapshots.set(snapshotId, { report, range, scope, owner:ownerIdentity(workspaceId,user), fingerprint,
      aggregateOnly, selectedAgentIds, filtersFingerprint:hash([range,selectedAgentIds]), expiresAt:dateNow() + SNAPSHOT_TTL_MS });
    const allowed = new Set(facts.allowedAgentIds.map(String));
    const agents = aggregateOnly ? [] : facts.agents.filter(a => allowed.has(String(a.id))).map(publicAgent);
    if (!aggregateOnly && allowed.has('unassigned') && !agents.some(a => a.id === 'unassigned')) agents.push({ id:'unassigned', name:'Unassigned', teamId:null });
    return {
      schemaVersion: report.schemaVersion, range: report.range, snapshotId,
      rows: aggregateOnly ? [] : report.rows,
      totals: report.totals,
      ...(!aggregateOnly && report.responseAccountability ? { responseAccountability: report.responseAccountability } : {}),
      charts: aggregateOnly ? { ...report.charts, coverage: [] } : report.charts,
      agents, selectedAgentIds,
      canDrilldown: !aggregateOnly, aggregateOnly,
      availability: { ...scoped.availability }
    };
  }
  async function getSnapshot(user, id, drillAgentId) {
    if (!/^[a-f0-9-]{36}$/i.test(String(id || ''))) fail(400, 'KPI_INVALID_SNAPSHOT', 'Select a valid KPI snapshot.');
    const snapshot = snapshots.get(id);
    if (!snapshot || snapshot.expiresAt <= dateNow()) {
      if (snapshot) snapshots.delete(id);
      fail(409, 'KPI_SNAPSHOT_EXPIRED', 'This KPI snapshot expired. Refresh the report.');
    }
    if (snapshot.scope !== scopeIdentity(workspaceId, user)) {
      if (snapshot.owner===ownerIdentity(workspaceId,user)) snapshots.delete(id);
      fail(403, 'KPI_SNAPSHOT_DENIED', 'This report is outside your permitted scope.');
    }
    // Check cached selection only after identity/expiry validation. An agent ID that
    // was never in this snapshot must receive 403 rather than refresh or evidence.
    if (drillAgentId && (snapshot.aggregateOnly || drillAgentId !== 'all' && !snapshot.report.rows.some(r=>String(r.agentId)===drillAgentId))) {
      fail(403, snapshot.aggregateOnly ? 'KPI_AGGREGATE_ONLY' : 'KPI_AGENT_DENIED', 'Record evidence is outside your permitted snapshot.');
    }
    // Re-read the authoritative scope and minimal source facts. If any rows, roles,
    // ownership, status or source facts changed since summary, fail closed instead of
    // exposing old record IDs or combining a stale total with new evidence.
    let current;
    try { current = requireFacts(await load(user,snapshot.range)); }
    catch(error) { if (error?.status===403) snapshots.delete(id); throw error; }
    const aggregateOnly = user.role==='hr' || current.aggregateOnly===true;
    const projected = scopedFacts(current,aggregateOnly,financialRequested(user));
    if (projected.fingerprint !== snapshot.fingerprint || aggregateOnly !== snapshot.aggregateOnly ||
      hash([snapshot.range,snapshot.selectedAgentIds])!==snapshot.filtersFingerprint) {
      snapshots.delete(id);
      fail(409, 'KPI_SNAPSHOT_CHANGED', 'CRM data or access changed. Refresh the report.');
    }
    return snapshot;
  }
  async function handle(req, res, url, user) {
    if (!ROUTES.has(url.pathname)) return false;
    res.setHeader?.('Cache-Control', 'private, no-store');
    try {
      if (!user) fail(401, 'KPI_AUTH_REQUIRED', 'Authentication required.');
      if (!ROLES.has(user.role) || !canAccessScreen(user, 'reports') || user.workspace_id && user.workspace_id !== workspaceId || user.must_change_password) {
        // A foreign-workspace request must not evict a legitimate local user's
        // snapshots merely because its identifier matches; local access
        // revocation still invalidates the owner's existing reports.
        if (!user.workspace_id || String(user.workspace_id)===String(workspaceId)) {
          const owner = ownerIdentity(workspaceId,user);
          for (const [id,snapshot] of snapshots) if (snapshot.owner===owner) snapshots.delete(id);
        }
        fail(403, 'KPI_FORBIDDEN', 'Access denied.');
      }
      if (url.pathname === '/api/reports/kpi' && req.method === 'GET') {
        const input = queryInput(url.searchParams, ['startDate','endDate','dateRange','agentIds']);
        return json(res, 200, { data: await summary(user, input) });
      }
      if (url.pathname === '/api/reports/kpi/drill-down' && req.method === 'GET') {
        if (user.role === 'hr') fail(403, 'KPI_AGGREGATE_ONLY', 'HR reports provide aggregate activity only.');
        const input = queryInput(url.searchParams, ['snapshotId','metric','agentId','cursor','pageSize','startDate','endDate','agentIds','asOf']);
        if (!METRIC_SET.has(input.metric) || !ID.test(input.agentId || '')) fail(400,'KPI_INVALID_METRIC','Select a valid metric and agent.');
        const pageSize = input.pageSize == null ? MAX_PAGE : Number(input.pageSize);
        const cursor = input.cursor == null || input.cursor === '' ? 0 : Number(input.cursor);
        if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE || !Number.isSafeInteger(cursor) || cursor < 0) fail(400,'KPI_INVALID_PAGE','Invalid record page.');
        const snapshot = await getSnapshot(user, input.snapshotId, input.agentId);
        validateSnapshotFilters(snapshot,input);
        if (snapshot.aggregateOnly) fail(403, 'KPI_AGGREGATE_ONLY', 'Record evidence is not available for this role.');
        const { report } = snapshot;
        if (input.agentId !== 'all' && !report.rows.some(r => String(r.agentId) === input.agentId)) fail(403, 'KPI_AGENT_DENIED', 'Agent is outside this snapshot.');
        const item = input.agentId === 'all' ? report.totals[input.metric] : report.rows.find(r=>String(r.agentId)===input.agentId)?.metrics[input.metric];
        const records = item?.status === 'unavailable' ? [] : getKpiEvidence(report, input.agentId, input.metric);
        const list = Array.isArray(records) ? records : [];
        // Financial evidence was sanitized before the snapshot was stored.
        const selectedPage=unpackMetricEvidencePage(report,input.agentId,input.metric,list.slice(cursor,cursor+pageSize));
        const page = FINANCIAL_KEYS.has(input.metric) ? selectedPage : selectedPage.map(evidenceRecord);
        return json(res, 200, { data: { metric: input.metric, agentId: input.agentId, value:item?.value ?? null, status:item?.status || 'unavailable',
          numerator:item?.numerator ?? null, denominator:item?.denominator ?? null, records:page, total:list.length,
          nextCursor:cursor + pageSize < list.length ? String(cursor + pageSize) : null } });
      }
      if ((url.pathname === ASSIGNMENT_EVIDENCE_PATH && req.method === 'GET') ||
          (url.pathname === ASSIGNMENT_EXPORT_PATH && req.method === 'POST')) {
        if (user.role === 'hr') fail(403, 'KPI_AGGREGATE_ONLY', 'Record-level assignment evidence is not available for this role.');
        const isExport=url.pathname===ASSIGNMENT_EXPORT_PATH;
        const allowed=['snapshotId','agentId','state','startDate','endDate','agentIds','asOf'];
        let input;
        if (isExport) {
          queryInput(url.searchParams, []);
          input=await readBodyLimited(req,16_384);
          if (!input || typeof input!=='object' || Array.isArray(input) || Object.keys(input).some(key=>!allowed.includes(key))) fail(400,'KPI_INVALID_EXPORT','Invalid assignment evidence export request.');
        } else input=queryInput(url.searchParams,[...allowed,'cursor','pageSize']);
        const agentId=input.agentId, responseState=input.state??'all';
        if (typeof agentId!=='string' || !ID.test(agentId) || !ASSIGNMENT_STATES.has(responseState)) fail(400,'KPI_INVALID_ASSIGNMENT_FILTER','Select a valid agent and assignment response state.');
        const pageSize=input.pageSize==null ? MAX_PAGE : Number(input.pageSize);
        const cursor=input.cursor==null || input.cursor==='' ? 0 : Number(input.cursor);
        if (!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>MAX_PAGE||!Number.isSafeInteger(cursor)||cursor<0) fail(400,'KPI_INVALID_PAGE','Invalid record page.');
        const snapshot=await getSnapshot(user,input.snapshotId,agentId);
        validateSnapshotFilters(snapshot,input);
        if (snapshot.aggregateOnly) fail(403,'KPI_AGGREGATE_ONLY','Record-level assignment evidence is not available for this role.');
        const selection=assignmentEvidenceSelection(snapshot.report,agentId,responseState);
        if (isExport) {
          const csv=assignmentEvidenceCsv(snapshot.report,selection);
          res.writeHead(200, {'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="aureum-assignment-response-history.csv"','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','X-Report-Snapshot-Id':input.snapshotId});
          res.end(csv);
          return true;
        }
        const records=selection.records.slice(cursor,cursor+pageSize);
        return json(res,200,{data:{agentId,state:responseState,scope:selection.scope,status:selection.status,
          range:snapshot.report.range,records,total:selection.records.length,nextCursor:cursor+pageSize<selection.records.length ? String(cursor+pageSize) : null}});
      }
      if (url.pathname === '/api/reports/kpi/export' && req.method === 'POST') {
        // Export filters belong to the JSON snapshot request only.
        queryInput(url.searchParams, []);
        const body = await readBodyLimited(req, 16_384);
        if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k=>!['snapshotId','startDate','endDate','agentIds','asOf'].includes(k))) fail(400,'KPI_INVALID_EXPORT','Invalid export request.');
        const snapshot = await getSnapshot(user, body.snapshotId);
        validateSnapshotFilters(snapshot,body);
        const csv = toCsv(snapshot.report, snapshot.aggregateOnly);
        res.writeHead(200, { 'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="aureum-kpi-report.csv"','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','X-Report-Snapshot-Id':body.snapshotId });
        res.end(csv);
        return true;
      }
      return json(res, 405, { error:{code:'KPI_METHOD_NOT_ALLOWED',message:'Method not allowed.'} });
    } catch (error) {
      if (error instanceof KpiRequestError) return json(res, error.status, { error:{code:error.code,message:error.message} });
      if (error?.status === 403) return json(res, 403, {error:{code:'KPI_SCOPE_DENIED',message:'Access denied.'}});
      if (error?.status === 413 || error?.status === 422 || error?.code === 'PAYLOAD_TOO_LARGE') return json(res, error.status || 413,{error:{code:'KPI_SOURCE_LIMIT',message:'The requested report exceeds the available safe source limits.'}});
      return json(res, 503, { error:{code:'KPI_SOURCE_UNAVAILABLE',message:'The KPI report source is temporarily unavailable. No sample totals are shown.'} });
    }
  }
  return { handle };
}
module.exports = { createKpiReportApi, toCsv, csvCell };
