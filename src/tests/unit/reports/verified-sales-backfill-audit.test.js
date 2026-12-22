'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {dryRunSalesBackfill}=require('../../../../backend/verified-sales-backfill-audit');

const workspaceId='ws-a',asOf='2026-12-21T13:00:00.000Z';
const record={workspaceId,sourceSystem:'inventory',sourceRecordId:'rec-a',bookingId:'booking-a',sourceUnitId:'raw-unit-a',
  creditedAgentId:'agent-a',recordedById:'recorder',verifiedById:'verifier',leadId:'lead-a',customerId:'customer-a',
  bookedAt:'2026-12-01T10:00:00Z',sourceRecordedAt:'2026-12-02T11:00:00Z',verifiedAt:'2026-12-03T11:00:00Z',
  sourceStatus:'verified_booking',agreedPkr:'8307000.25',verificationRef:'approval-ref-a'};
function fixture(records=[record]){
  return {workspaceId,asOf,records,units:[
    {workspaceId,sourceSystem:'inventory',sourceUnitId:'raw-unit-a',canonicalUnitId:'unit-a',verified:true,verificationRef:'unit-proof-a'},
    {workspaceId,sourceSystem:'inventory',sourceUnitId:'raw-unit-b',canonicalUnitId:'unit-b',verified:true,verificationRef:'unit-proof-b'}],
    users:[
      {workspaceId,id:'agent-a',verifiedSalesCredit:true},
      {workspaceId,id:'recorder',authorizedRecorder:true},
      {workspaceId,id:'verifier',authorizedVerifier:true}],
    opportunities:[{workspaceId,type:'lead',id:'lead-a'},{workspaceId,type:'customer',id:'customer-a',leadId:'lead-a'}]};
}

test('verified candidate amounts remain exact and require manual review; never KPI actuals',()=>{
  const input=fixture(),before=structuredClone(input),report=dryRunSalesBackfill(input);
  assert.deepEqual(input,before);
  assert.deepEqual(report.counts,{total:1,candidate:1,ambiguous:0,excluded:0,duplicate:0});
  assert.equal(report.candidateAgreedPkr,'8307000.25');assert.equal(report.candidateAmountOnly,true);
  assert.equal(report.verifiedSalesCount,null);assert.equal(report.verifiedSalesValue,null);assert.equal(report.canImport,false);assert.equal(report.canActivateKpi,false);
});
test('lead statuses, holds, tokens and deposits do not create bookings; foreign rows excluded',()=>{
  const report=dryRunSalesBackfill(fixture([
    {...record,sourceStatus:'lead_closed_won',sourceRecordId:'closed'},
    {...record,sourceStatus:'token',sourceRecordId:'token'},
    {...record,sourceStatus:'deposit_pending',sourceRecordId:'payment'},
    {...record,sourceStatus:'hold',sourceRecordId:'hold'},
    {...record,workspaceId:'ws-b',agreedPkr:'999999999.00'}]));
  assert.equal(report.counts.excluded,5);
  assert.equal(report.counts.candidate,0);
  assert.equal(report.candidateAgreedPkr,'0.00');assert.equal(report.verifiedSalesCount,null);
  assert.ok(!JSON.stringify(report).includes('999999999'));
});
test('exact replay counts once, conflicting source or booking IDs quarantine every candidate',()=>{
  let report=dryRunSalesBackfill(fixture([record,{...record,agreedPkr:'8307000.25'}]));
  assert.deepEqual(report.counts,{total:2,candidate:1,ambiguous:0,excluded:0,duplicate:1});
  report=dryRunSalesBackfill(fixture([record,{...record,agreedPkr:'8307001.25'}]));
  assert.equal(report.counts.ambiguous,2);assert.equal(report.counts.candidate,0);
  report=dryRunSalesBackfill(fixture([record,{...record,agreedPkr:null}]));
  assert.equal(report.counts.ambiguous,2);
});
test('same unit cannot create duplicate active sales; amendments/void need ordered history',()=>{
  const second={...record,bookingId:'booking-b',sourceRecordId:'rec-b'};
  let report=dryRunSalesBackfill(fixture([record,second]));assert.equal(report.counts.ambiguous,2);
  report=dryRunSalesBackfill(fixture([record,{...second,sourceStatus:'void'}]));
  assert.equal(report.counts.ambiguous,2);assert.equal(report.counts.candidate,0);
  report=dryRunSalesBackfill(fixture([record,{...second,sourceUnitId:'raw-unit-b'}]));
  assert.equal(report.counts.candidate,2); assert.equal(report.candidateAgreedPkr,'16614000.50');
});
test('invalid date, missing actual price, verification, opportunity or independent actor are ambiguous',()=>{
  for(const patch of [
    {bookedAt:'2026-02-30T09:00:00Z'}, {verifiedAt:'2026-12-22T09:00:00Z'},
    {agreedPkr:8307000}, {agreedPkr:'1e6'}, {agreedPkr:'0'}, {agreedPkr:'1.005'},
    {verificationRef:null},{verifiedById:'recorder'},{creditedAgentId:'unknown'},
    {sourceUnitId:'unmatched'},{leadId:'missing'},{customerId:'missing'}, {sourceStatus:'unknown'}
  ]) {
    const report=dryRunSalesBackfill(fixture([{...record,...patch}]));
    assert.equal(report.counts.ambiguous,1,JSON.stringify(patch));assert.equal(report.canActivateKpi,false);
  }
});
test('ambiguous tenant-scoped mappings excluded from readiness; no raw evidence or personal data emitted',()=>{
  const input=fixture([{...record,customerPhone:'PRIVATE-NUMBER',customerName:'PRIVATE-NAME'}]);
  input.units.push({...input.units[0]});
  const report=dryRunSalesBackfill(input);assert.equal(report.counts.ambiguous,1);
  assert.doesNotMatch(JSON.stringify(report),/PRIVATE|lead-a|agent-a|approval-ref-a/);
  assert.throws(()=>dryRunSalesBackfill({...fixture(),asOf:'2026-02-30T00:00:00Z'}),TypeError);
  assert.throws(()=>dryRunSalesBackfill({...fixture(),records:null}),TypeError);
});
