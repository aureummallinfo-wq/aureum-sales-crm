'use strict';

// Candidate financial source contract. Pure, read-only projection. Do not enable KPI
// financial metrics from this module until the source, coverage and permissions are approved.
const ID = /^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,159}$/;
const EXACT_PKR = /^(?:0|[1-9]\d{0,13})(?:\.\d{1,2})?$/;
const MAX_MINOR = BigInt(Number.MAX_SAFE_INTEGER);
const ISO_TIME = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const TYPES = new Set(['booking', 'amend', 'void']);

function identifier(value) { return typeof value === 'string' && ID.test(value); }
function reference(value) {
  // Documentary provenance is a presence check only. Actual document/authority is
  // verified upstream by the approved workflow; never copy references into KPI facts.
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 240 && !/[\x00-\x1f\x7f]/.test(value);
}
function instant(value) {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  const match = typeof value === 'string' && ISO_TIME.exec(value);
  if (!match) return null;
  const fraction = /\.(\d+)(?:Z|[+-]\d{2}:\d{2})$/.exec(value)?.[1];
  if (fraction && /[1-9]/.test(fraction.slice(3))) return null; // sub-ms history must not silently collapse
  const day = Number(match[3]), year = Number(match[1]), month = Number(match[2]);
  if (year < 1 || month < 1 || month > 12 || day < 1) return null;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  if (day > [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]) return null;
  // Date.parse accepts 24:00:00 and can normalize a calendar day; reject that form.
  if (Number(value.slice(11, 13)) > 23) return null;
  const epoch = Date.parse(value);
  return Number.isFinite(epoch) ? epoch : null;
}
function iso(time) { return new Date(time).toISOString(); }

/** Parse a strictly positive exact decimal amount in PKR (NUMERIC(16,2)); never round JS numbers. */
function parseExactPkr(value) {
  if (typeof value !== 'string' || !EXACT_PKR.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  const cents = (fraction + '00').slice(0, 2);
  const minor = BigInt(whole) * 100n + BigInt(cents);
  if (minor <= 0n || minor > MAX_MINOR) return null;
  return { minor, amountPkr: whole + '.' + cents };
}

function normalizeHeader(row) {
  if (!row || !['id', 'workspaceId', 'unitId', 'creditedAgentId', 'recordedBy', 'verifiedBy'].every(k => identifier(row[k])) ||
      row.recordedBy === row.verifiedBy ||
      (row.creditedTeamId != null && !identifier(row.creditedTeamId)) ||
      !identifier(row.leadId) || !identifier(row.customerId)) return null;
  const bookedAt = instant(row.bookedEffectiveAt);
  if (bookedAt === null) return null;
  return {
    id: row.id, workspaceId: row.workspaceId, unitId: row.unitId,
    leadId: row.leadId ?? null, customerId: row.customerId ?? null,
    creditedAgentId: row.creditedAgentId, creditedTeamId: row.creditedTeamId ?? null,
    bookedAt, recordedBy: row.recordedBy, verifiedBy: row.verifiedBy
  };
}

function normalizeEvent(row) {
  if (!row || !['id', 'workspaceId', 'saleId', 'actorId', 'verifierId', 'idempotencyKey'].every(k => identifier(row[k])) ||
      !Number.isSafeInteger(row.sequence) || row.sequence < 1 || !TYPES.has(row.type) ||
      row.actorId === row.verifierId || !reference(row.provenanceRef)) return null;
  const effectiveAt = instant(row.effectiveAt), verifiedAt = instant(row.verifiedAt), recordedAt = instant(row.recordedAt);
  if ([effectiveAt, verifiedAt, recordedAt].some(t => t === null) ||
      effectiveAt > verifiedAt || verifiedAt > recordedAt) return null;
  const amount = row.type === 'void' ? null : parseExactPkr(row.amountPkr);
  if (row.type === 'void' ? row.amountPkr != null : amount === null) return null;
  return {
    id: row.id, workspaceId: row.workspaceId, saleId: row.saleId, sequence: row.sequence,
    type: row.type, effectiveAt, verifiedAt, recordedAt, actorId: row.actorId,
    verifierId: row.verifierId, idempotencyKey: row.idempotencyKey,
    provenanceRef: row.provenanceRef, amountPkr: amount?.amountPkr ?? null
  };
}

function completeCoverage(rows, start, cutoff, asOf, latestVisibleRecord) {
  const intervals = [];
  for (const row of rows) {
    const from = instant(row.startUtc), to = instant(row.endUtcExclusive);
    const verifiedAt = instant(row.verifiedAt), recordedAt = instant(row.recordedAt);
    if (recordedAt !== null && recordedAt > asOf) continue;
    // No supersession rule is approved for a negative/incomplete attestation.
    // An overlapping negative known at this snapshot blocks the period, even
    // when a prior positive exists. Malformed negative dates also fail closed.
    if (row.complete !== true) {
      if (from === null || to === null || from >= to || (to > start && from < cutoff)) return false;
      continue;
    }
    if (!identifier(row.verifiedBy) || !reference(row.provenanceRef) ||
        [from, to, verifiedAt, recordedAt].some(t => t === null) || from >= to ||
        to > verifiedAt || verifiedAt > recordedAt || recordedAt > asOf ||
        verifiedAt < latestVisibleRecord || to <= start || from >= cutoff) continue;
    intervals.push([Math.max(from, start), Math.min(to, cutoff)]);
  }
  let cursor = start;
  for (const [from, to] of intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    if (from > cursor) return false;
    cursor = Math.max(cursor, to);
    if (cursor >= cutoff) return true;
  }
  return cursor >= cutoff;
}

function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

/**
 * Project verified sales as of a half-open effective reporting window.
 * Input must be a complete workspace-wide ledger (including unit booking histories
 * independent of selected agent, so overlapping bookings can be detected). The scoped
 * read adapter is responsible for tenant/role authorization and verified provenance.
 * The period ends at min(endUtcExclusive, asOf). A booking is credited only if its
 * effective and approval timestamps precede that cutoff. Formal first independent
 * booking approval (verifiedAt), not a backdated effective day, is the recognition
 * date for the KPI period; the effective day remains the stock timeline. Documentary backfills have
 * separate recordedAt; facts recorded after the report snapshot are not visible.
 * A verified amend replaces the full amount (not a delta); a verified void ends the
 * sale. Rebook is a new sale ID and booking on the same canonical unit, after void.
 * Unknown/uncertified coverage is unavailable, never zero. Invalid histories are
 * quarantined rather than first-wins, and incomplete data is explicitly partial.
 */
function projectVerifiedSalesLedger(input, scope) {
  const diagnostics = { invalidHeaders: 0, invalidEvents: 0, duplicateReplays: 0, conflictingReplays: 0,
    invalidHistories: 0, overlappingBookings: 0, unknownCredits: 0 };
  const unavailable = reason => ({ sales: [], availability: 'unavailable', reason, diagnostics });
  if (!input || !scope || !identifier(scope.workspaceId) ||
      !Array.isArray(scope.allowedAgentIds) ||
      scope.allowedAgentIds.some(id => !identifier(id) || id === 'unassigned') ||
      (scope.teamId != null && !identifier(scope.teamId)) ||
      ![input.sales, input.events, input.coverage].every(Array.isArray)) return unavailable('Invalid source contract or authorized scope');
  const start = instant(scope.startUtc), end = instant(scope.endUtcExclusive), asOf = instant(scope.asOf);
  if ([start, end, asOf].some(t => t === null) || start >= end) return unavailable('Invalid report window');
  const cutoff = Math.min(end, asOf);
  if (start >= cutoff) return unavailable('Report window has no elapsed time');
  if ([input.sales, input.events, input.coverage].some(rows => rows.some(row => !row || row.workspaceId !== scope.workspaceId))) {
    return unavailable('Source failed workspace isolation');
  }
  // A later recorded documentary correction may add or change a historically
  // verified event. Require a fresh sign-off at or after every visible ledger
  // record that could affect a unit's state through this cutoff.
  let latestVisibleRecord = -Infinity;
  for (const row of input.events) {
    const effectiveAt = instant(row.effectiveAt), verifiedAt = instant(row.verifiedAt), recordedAt = instant(row.recordedAt);
    if ([effectiveAt, verifiedAt, recordedAt].every(t => t !== null) &&
        effectiveAt < cutoff && verifiedAt < cutoff && recordedAt <= asOf) latestVisibleRecord = Math.max(latestVisibleRecord, recordedAt);
  }
  if (!completeCoverage(input.coverage, start, cutoff, asOf, latestVisibleRecord))
    return unavailable('Verified ledger coverage is incomplete or no longer current for this period');

  const headers = new Map(), bad = new Set(), taintedUnits = new Set();
  for (const row of input.sales) {
    const header = normalizeHeader(row);
    if (!header) {
      diagnostics.invalidHeaders++;
      if (identifier(row.id)) bad.add(row.id);
      if (identifier(row.unitId)) taintedUnits.add(row.unitId);
      continue;
    }
    const existing = headers.get(header.id);
    if (existing) {
      if (same(existing, header)) diagnostics.duplicateReplays++;
      else {
        diagnostics.conflictingReplays++; bad.add(header.id);
        taintedUnits.add(existing.unitId); taintedUnits.add(header.unitId);
      }
      continue;
    }
    headers.set(header.id, header);
  }

  const eventIds = new Map(), keys = new Map(), bySale = new Map();
  for (const row of input.events) {
    const event = normalizeEvent(row);
    if (!event) {
      diagnostics.invalidEvents++;
      if (identifier(row.saleId)) bad.add(row.saleId);
      continue;
    }
    // A future record cannot affect what this report snapshot knows.
    if (event.recordedAt > asOf) continue;
    const existing = eventIds.get(event.id);
    if (existing) {
      if (same(existing, event)) diagnostics.duplicateReplays++;
      else { diagnostics.conflictingReplays++; bad.add(existing.saleId); bad.add(event.saleId); }
      continue;
    }
    const keyEvent = keys.get(event.idempotencyKey);
    if (keyEvent) {
      // A replay must refer to the same durable event ID. A second ID with the
      // same idempotency key is a conflict, even if the other fields agree.
      diagnostics.conflictingReplays++;
      bad.add(keyEvent.saleId);
      bad.add(event.saleId);
      continue;
    }
    eventIds.set(event.id, event);
    keys.set(event.idempotencyKey, event);
    if (!headers.has(event.saleId)) { diagnostics.invalidEvents++; continue; }
    if (!bySale.has(event.saleId)) bySale.set(event.saleId, []);
    bySale.get(event.saleId).push(event);
  }

  const intervalsByUnit = new Map(), candidates = [];
  const futureOnly = new Set(input.events.filter(row => {
    const recordedAt = instant(row.recordedAt);
    return recordedAt !== null && recordedAt > asOf;
  }).map(row => row.saleId));
  for (const header of headers.values()) {
    if (bad.has(header.id)) continue;
    const history = (bySale.get(header.id) || []).sort((a, b) => a.sequence - b.sequence);
    if (history.length === 0 && futureOnly.has(header.id)) continue;
    let invalid = history.length === 0, previous = null, voided = false;
    for (let i = 0; i < history.length && !invalid; i++) {
      const e = history[i];
      if (e.sequence !== i + 1 || (i === 0 ? e.type !== 'booking' || e.effectiveAt !== header.bookedAt ||
        e.actorId !== header.recordedBy || e.verifierId !== header.verifiedBy
        : e.type === 'booking' || voided || e.effectiveAt < previous.effectiveAt ||
          e.verifiedAt < previous.verifiedAt || e.recordedAt < previous.recordedAt)) invalid = true;
      if (e.type === 'void') voided = true;
      previous = e;
    }
    if (invalid) { diagnostics.invalidHistories++; bad.add(header.id); continue; }

    const visible = history.filter(e => e.effectiveAt < cutoff && e.verifiedAt < cutoff);
    const booking = visible[0];
    if (!booking) continue;
    const last = visible[visible.length - 1];
    const voidAt = last.type === 'void' ? last.effectiveAt : null;
    const interval = { id: header.id, start: booking.effectiveAt, end: voidAt ?? Infinity };
    if (!intervalsByUnit.has(header.unitId)) intervalsByUnit.set(header.unitId, []);
    if (interval.start < interval.end) intervalsByUnit.get(header.unitId).push(interval);
    if (voidAt !== null || booking.verifiedAt < start) continue;
    candidates.push({ header, booking, amountPkr: last.amountPkr });
  }

  // Sweep each unit's booking intervals. Overlap detection includes earlier active
  // bookings and historical voided bookings, not merely the selected agents/window.
  const overlaps = new Set();
  for (const intervals of intervalsByUnit.values()) {
    let longest = null;
    for (const current of intervals.sort((a, b) => a.start - b.start || a.id.localeCompare(b.id))) {
      if (longest && current.start < longest.end) {
        overlaps.add(longest.id);
        overlaps.add(current.id);
      }
      if (!longest || current.end > longest.end) longest = current;
    }
  }
  diagnostics.overlappingBookings = overlaps.size;
  for (const id of overlaps) bad.add(id);
  for (const id of bad) if (headers.has(id)) taintedUnits.add(headers.get(id).unitId);

  const allowed = new Set(scope.allowedAgentIds), sales = [];
  for (const { header, booking, amountPkr } of candidates) {
    if (bad.has(header.id) || taintedUnits.has(header.unitId)) continue;
    if (scope.teamId != null && header.creditedTeamId !== scope.teamId) continue;
    if (!allowed.has(header.creditedAgentId)) {
      if (scope.requireAllCredits === true) diagnostics.unknownCredits++;
      continue;
    }
    sales.push({ id: header.id, leadId: header.leadId, creditedAgentId: header.creditedAgentId,
      bookedAt: iso(booking.verifiedAt), verifiedAt: iso(booking.verifiedAt), // KPI bookedAt is recognition timestamp
      verified: true, status: 'booked', amountPkr });
  }
  sales.sort((a, b) => a.bookedAt.localeCompare(b.bookedAt) || a.id.localeCompare(b.id));
  const degraded = Object.entries(diagnostics).some(([k, value]) => k !== 'duplicateReplays' && value > 0);
  return { sales, availability: degraded ? 'partial' : true,
    reason: degraded ? 'Verified ledger contains quarantined or unrepresentable records' : null, diagnostics };
}

module.exports = { parseExactPkr, projectVerifiedSalesLedger };
