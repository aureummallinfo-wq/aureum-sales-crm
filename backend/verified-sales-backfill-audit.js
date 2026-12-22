'use strict';

// Offline reconciliation only. A candidate is not a verified production sale.
// This module has no database connection, write path, or activation switch.
const { parseExactPkr } = require('./verified-sales-ledger-domain');
const MAX_ROWS = 20000;
const SAFE_REF = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/;
const BOOKING = 'verified_booking';
const EXCLUDED = new Set(['lead_closed_won', 'hold', 'token', 'deposit_pending', 'draft', 'rejected']);
const HISTORY_REQUIRED = new Set(['amendment', 'void', 'cancelled', 'rebooked', 'reversed']);
const fields = ['workspaceId','sourceSystem','sourceRecordId','bookingId','sourceUnitId','creditedAgentId','recordedById','verifiedById','leadId','customerId','bookedAt','sourceRecordedAt','verifiedAt','sourceStatus','agreedPkr','verificationRef'];
const validRef = value => typeof value === 'string' && SAFE_REF.test(value);

function validTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) return null;
  const time=Date.parse(value);
  if (!Number.isFinite(time)) return null;
  if (new Date(time).toISOString() !== (value.includes('.') ? value : value.replace(/Z$/, '.000Z'))) return null;
  return time;
}
function requireArray(value, name) {
  if (!Array.isArray(value) || value.length > MAX_ROWS) throw new TypeError(name+' must be an array of no more than '+MAX_ROWS+' rows');
  return value;
}
function makeIndex(values, workspaceId, key) {
  const result = new Map();
  for (const row of values) {
    if (!row || row.workspaceId!==workspaceId) continue;
    const id=key(row);
    if (!id) continue;
    if (result.has(id)) result.set(id,null); // non-unique reference is never auto-reconciled
    else result.set(id,row);
  }
  return result;
}
function auditError(index, reason) { return { row:index+1, disposition:'ambiguous', reason }; }
function serializeMoney(minor) {
  return (minor/100n).toString()+'.'+(minor%100n).toString().padStart(2,'0');
}
function dryRunSalesBackfill(input={}) {
  const {workspaceId,asOf}=input;
  const cutoff=validTime(asOf);
  if(!validRef(workspaceId)||cutoff===null)throw new TypeError('A valid workspace and UTC as-of are required');
  const rows=requireArray(input.records,'records');
  const units=makeIndex(requireArray(input.units,'units'),workspaceId,r=>validRef(r.sourceSystem)&&validRef(r.sourceUnitId)?JSON.stringify([r.sourceSystem,r.sourceUnitId]):null);
  const users=makeIndex(requireArray(input.users,'users'),workspaceId,r=>validRef(r.id)?r.id:null);
  const opportunities=makeIndex(requireArray(input.opportunities,'opportunities'),workspaceId,r=>['lead','customer'].includes(r.type)&&validRef(r.id)?JSON.stringify([r.type,r.id]):null);
  const result=new Array(rows.length);
  const candidates=new Map();
  const bySource=new Map();
  const byBooking=new Map();
  const byUnit=new Map();
  const rawSource=new Map(), rawBooking=new Map(), historyUnits=new Set();
  const pushIndex=(map,key,i)=>{const items=map.get(key)||[];items.push(i);map.set(key,items);};
  for(let i=0;i<rows.length;i++){
    const r=rows[i];
    if(!r||typeof r!=='object'||Array.isArray(r)){result[i]=auditError(i,'malformed_record');continue;}
    if(r.workspaceId!==workspaceId){result[i]={row:i+1,disposition:'excluded',reason:'outside_workspace'};continue;}
    if(validRef(r.sourceSystem)&&validRef(r.sourceRecordId))pushIndex(rawSource,JSON.stringify([r.sourceSystem,r.sourceRecordId]),i);
    if(validRef(r.bookingId))pushIndex(rawBooking,r.bookingId,i);
    if(HISTORY_REQUIRED.has(r.sourceStatus)&&validRef(r.sourceSystem)&&validRef(r.sourceUnitId)){
      const mapping=units.get(JSON.stringify([r.sourceSystem,r.sourceUnitId]));
      if(mapping&&validRef(mapping.canonicalUnitId))historyUnits.add(mapping.canonicalUnitId);
    }
    if(EXCLUDED.has(r.sourceStatus)){result[i]={row:i+1,disposition:'excluded',reason:'not_verified_booking'};continue;}
    if(HISTORY_REQUIRED.has(r.sourceStatus)){result[i]=auditError(i,'requires_verified_event_history');continue;}
    if(r.sourceStatus!==BOOKING){result[i]=auditError(i,'unknown_booking_status');continue;}
    const refs=['sourceSystem','sourceRecordId','bookingId','sourceUnitId','creditedAgentId','recordedById','verifiedById','leadId','customerId','verificationRef'];
    if(refs.some(key=>!validRef(r[key]))){
      result[i]=auditError(i,'missing_stable_references');continue;
    }
    const booked=validTime(r.bookedAt),recorded=validTime(r.sourceRecordedAt),verified=validTime(r.verifiedAt);
    if(booked===null||recorded===null||verified===null||booked>recorded||recorded>verified||verified>cutoff){
      result[i]=auditError(i,'invalid_booking_verification_timeline');continue;
    }
    const amount=parseExactPkr(r.agreedPkr);
    if(!amount){result[i]=auditError(i,'missing_or_invalid_explicit_agreed_pkr');continue;}
    const unit=units.get(JSON.stringify([r.sourceSystem,r.sourceUnitId]));
    if(!unit||unit.verified!==true||!validRef(unit.canonicalUnitId)||!validRef(unit.verificationRef)){
      result[i]=auditError(i,'unverified_unit_mapping');continue;
    }
    const agent=users.get(r.creditedAgentId),recorder=users.get(r.recordedById),verifier=users.get(r.verifiedById);
    if(!agent||agent.verifiedSalesCredit!==true||!recorder||recorder.authorizedRecorder!==true||!verifier||verifier.authorizedVerifier!==true||r.verifiedById===r.recordedById){
      result[i]=auditError(i,'unverified_agent_or_segregation_of_duties');continue;
    }
    const lead=opportunities.get(JSON.stringify(['lead',r.leadId])),customer=opportunities.get(JSON.stringify(['customer',r.customerId]));
    if(!lead||!customer||customer.leadId!==r.leadId){
      result[i]=auditError(i,'unverified_crm_opportunity');continue;
    }
    const fingerprint=JSON.stringify(fields.map(k=>k==='agreedPkr'?amount.amountPkr:r[k]));
    candidates.set(i,{fingerprint,amount:amount.minor,unit:unit.canonicalUnitId,booking:r.bookingId});
    const source=JSON.stringify([r.sourceSystem,r.sourceRecordId]);
    const sourceRows=bySource.get(source)||[];sourceRows.push(i);bySource.set(source,sourceRows);
    const bookingRows=byBooking.get(r.bookingId)||[];bookingRows.push(i);byBooking.set(r.bookingId,bookingRows);
    const unitRows=byUnit.get(unit.canonicalUnitId)||[];unitRows.push(i);byUnit.set(unit.canonicalUnitId,unitRows);
  }
  // Reject conflicting source/booking identities as a group. Exact duplicates
  // count as duplicates, not additional potential sales.
  for(const group of [...bySource.values(),...byBooking.values()]){
    if(group.length<2)continue;
    const distinct=new Set(group.map(i=>candidates.get(i).fingerprint));
    if(distinct.size>1)for(const i of group)result[i]=auditError(i,'conflicting_booking_or_source_identity');
  }
  for(const groups of [rawSource,rawBooking])for(const group of groups.values()){
    if(group.length>1&&group.some(i=>!candidates.has(i)))for(const i of group)if(candidates.has(i))result[i]=auditError(i,"unreconciled_duplicate_or_history");
  }
  for(const [unitId,group] of byUnit){
    if(historyUnits.has(unitId))for(const i of group)result[i]=auditError(i,"unit_has_unreconciled_event_history");
    if(new Set(group.map(i=>candidates.get(i).booking)).size>1)for(const i of group)result[i]=auditError(i,'unit_has_multiple_bookings_requires_history');
  }
  const seen=new Set();
  let minor=0n;
  for(const [i,candidate] of candidates){
    if(result[i])continue;
    if(seen.has(candidate.fingerprint)){result[i]={row:i+1,disposition:'duplicate',reason:'identical_candidate'};continue;}
    seen.add(candidate.fingerprint);
    minor+=candidate.amount;
    result[i]={row:i+1,disposition:'candidate',reason:'requires_external_document_reconciliation_and_approval'};
  }
  const counts={total:rows.length,candidate:0,ambiguous:0,excluded:0,duplicate:0};
  const reasons={};
  for(const row of result){counts[row.disposition]++;reasons[row.reason]=(reasons[row.reason]||0)+1;}
  return Object.freeze({
    reportType:'verified_sales_backfill_dry_run_v1',asOf,
    status:'manual_reconciliation_required',counts:Object.freeze(counts),reasonCounts:Object.freeze(reasons),
    candidateAgreedPkr:serializeMoney(minor),candidateAmountOnly:true,
    // Never claim coverage or verified sales based on caller flags. This report
    // is an audit checklist, not an authoritative sales/target provenance source.
    verifiedSalesCount:null,verifiedSalesValue:null,canImport:false,canActivateKpi:false,
    rows:Object.freeze(result.map(Object.freeze))
  });
}
module.exports={dryRunSalesBackfill};
