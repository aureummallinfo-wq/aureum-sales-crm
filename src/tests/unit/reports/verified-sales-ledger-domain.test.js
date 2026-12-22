'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseExactPkr, projectVerifiedSalesLedger } = require('../../../../backend/verified-sales-ledger-domain');

const time = (day, hour = '09') => `2026-12-${String(day).padStart(2, '0')}T${hour}:00:00.000Z`;
const baseScope = { workspaceId: 'workspace-a', allowedAgentIds: ['agent-1', 'agent-2'],
  startUtc: time(1, '00'), endUtcExclusive: time(20, '00'), asOf: time(21, '20'), requireAllCredits: true };
const certificate = (extra = {}) => ({ workspaceId: 'workspace-a', startUtc: time(1, '00'), endUtcExclusive: time(20, '00'),
  complete: true, verifiedAt: time(20, '10'), recordedAt: time(20, '11'), verifiedBy: 'auditor', provenanceRef: 'audit-ref', ...extra });
const header = (id, unitId = 'unit-1', day = 3, extra = {}) => ({ id, unitId, workspaceId: 'workspace-a', leadId: 'lead-1',
  customerId: 'customer-1', creditedAgentId: 'agent-1', creditedTeamId: 'team-1', bookedEffectiveAt: time(day),
  recordedBy: 'recorder', verifiedBy: 'verifier', ...extra });
const event = (saleId, sequence = 1, type = 'booking', day = 3, amountPkr = '12000000.01', extra = {}) =>
  ({ id: `${saleId}-e${sequence}`, workspaceId: 'workspace-a', saleId, sequence, type, effectiveAt: time(day),
    verifiedAt: time(day, '10'), recordedAt: time(day, '11'), actorId: 'recorder', verifierId: 'verifier',
    idempotencyKey: `${saleId}-key${sequence}`, provenanceRef: 'verified-document', amountPkr, ...extra });
const project = (sales = [], events = [], coverage = [certificate()], scope = baseScope) =>
  projectVerifiedSalesLedger({sales, events, coverage}, scope);

test('exact PKR string parser is positive, bounded, canonical and never rounds floating point', () => {
  assert.deepEqual(parseExactPkr('1250000.1'), { minor: 125000010n, amountPkr: '1250000.10' });
  assert.deepEqual(parseExactPkr('1'), { minor: 100n, amountPkr: '1.00' });
  assert.deepEqual(parseExactPkr('0.01'), { minor: 1n, amountPkr: '0.01' });
  for (const value of [0, 123, null, '', '0', '0.00', '01.23', '-1', '+1', '1e4', '1,000', '1.001', ' 1 ', '90071992547409.92', '100000000000000.00']) {
    assert.equal(parseExactPkr(value), null, String(value));
  }
});

test('zero is permitted only for a complete independently verified reporting period', () => {
  const valid = project();
  assert.equal(valid.availability, true);
  assert.deepEqual(valid.sales, []);
  for (const coverage of [
    [], [certificate({complete:false})], [certificate({verifiedBy:null})],
    [certificate({provenanceRef:''})], [certificate({recordedAt:time(22)})],
    [certificate({verifiedAt:time(19)})], [certificate({startUtc:time(2)})],
    [certificate({endUtcExclusive: time(15)}), certificate({startUtc:time(16)})]
  ]) assert.equal(project([], [], coverage).availability, 'unavailable');
  const stitched = project([], [], [certificate({endUtcExclusive:time(10)}),certificate({startUtc:time(10)})]);
  assert.equal(stitched.availability, true);
});

test('verified transaction is counted once and credited to immutable sale agent, not recorder or lead owner', () => {
  const a = header('s1', 'unit-1', 3, {currentLeadOwnerId:'agent-2', fullName:'Private Name', phone:'private'});
  const e = event('s1');
  const result = project([a,a],[e,e]);
  assert.equal(result.availability,true);
  assert.equal(result.diagnostics.duplicateReplays,2);
  assert.deepEqual(result.sales,[{id:'s1',leadId:'lead-1',creditedAgentId:'agent-1',
    bookedAt:time(3,'10'),verifiedAt:time(3,'10'),verified:true,status:'booked',amountPkr:'12000000.01'}]);
  const serialized = JSON.stringify(result);
  for (const privateValue of ['Private Name','phone','customer-1','unit-1','verified-document','audit-ref','recorder','verifier']) {
    assert.equal(serialized.includes(privateValue),false,privateValue);
  }
});

test('effective amend only changes the amount after verification; void ends the original sale and a new ID rebooks the unit', () => {
  const sales = [header('s1'),header('s2','unit-1',15,{creditedAgentId:'agent-2'})];
  const events = [event('s1'),event('s1',2,'amend',10,'13000000.03'),event('s1',3,'void',14,null),event('s2',1,'booking',15,'15000000.07')];
  const beforeAmend = project(sales,events,[certificate()],{...baseScope,endUtcExclusive:time(10,'10')});
  assert.equal(beforeAmend.availability,true);
  assert.equal(beforeAmend.sales[0].amountPkr,'12000000.01'); // verification exactly at exclusive cutoff
  const afterAmend = project(sales,events,[certificate()],{...baseScope,endUtcExclusive:time(11)});
  assert.equal(afterAmend.sales[0].amountPkr,'13000000.03');
  const afterVoid = project(sales,events,[certificate()],{...baseScope,endUtcExclusive:time(14,'12')});
  assert.deepEqual(afterVoid.sales,[]);
  const afterRebook = project(sales,events);
  assert.equal(afterRebook.availability,true);
  assert.deepEqual(afterRebook.sales.map(s=>[s.id,s.creditedAgentId,s.amountPkr]),[['s2','agent-2','15000000.07']]);
});

test('strict half-open effective dates plus explicit verified timestamp and independent approval', () => {
  const start = time(1,'00');
  const sales = [
    header('left','unit-1',1,{bookedEffectiveAt:start}),
    header('right','unit-2',20,{bookedEffectiveAt:time(20,'00')}),
    header('late','unit-3',19)
  ];
  const events = [
    event('left',1,'booking',1,'1.00',{effectiveAt:start}),
    event('right',1,'booking',20,'2.00',{effectiveAt:time(20,'00')}),
    event('late',1,'booking',19,'3.00',{verifiedAt:time(20,'00'),recordedAt:time(20,'01')})
  ];
  const result = project(sales,events);
  assert.equal(result.availability,true);
  assert.deepEqual(result.sales.map(s=>s.id),['left']);
  const noApproval = project([header('s1')],[event('s1',1,'booking',3,'100',{verifiedAt:null})]);
  assert.equal(noApproval.availability,'partial');
  assert.deepEqual(noApproval.sales,[]);
  assert.equal(project([header('s1','unit-1',3,{verifiedBy:'recorder'})],[event('s1')]).availability,'partial');
  assert.equal(project([header('s1')],[event('s1',1,'booking',3,'100',{verifierId:'recorder'})]).availability,'partial');
});

test('reject malformed chronology, missing documentary reference, missing verification, invalid exact amount, and unsupported event types', () => {
  const sale=header('s1');
  const base=event('s1');
  for (const changed of [
    {...base, amountPkr: 500}, {...base, amountPkr:'0.00'}, {...base, amountPkr:'1.002'},
    {...base, effectiveAt:'2026-02-30T09:00:00Z'}, {...base, verifiedAt:time(2)},
    {...base, recordedAt:time(3)}, {...base, provenanceRef:''},
    {...base, type:'closed_won'}, {...base, idempotencyKey:''}, {...base, sequence:2}
  ]) {
    const result=project([sale],[changed]);
    assert.equal(result.availability,'partial',JSON.stringify(changed));
    assert.deepEqual(result.sales,[]);
  }
  assert.equal(project([sale],[base,event('s1',3,'amend',7,'10')]).availability,'partial');
  assert.equal(project([sale],[base,event('s1',2,'void',10,'1')]).availability,'partial');
  assert.equal(project([sale],[base,event('s1',2,'void',10,null),event('s1',3,'amend',11,'1')]).availability,'partial');
});

test('conflicting ID and idempotency replay quarantine rather than pick first, including affected units', () => {
  const a=header('s1'),b=header('s2','unit-2',4),e=event('s1'),f=event('s2',1,'booking',4);
  for (const rows of [
    [e,{...e,amountPkr:'1.00'},f],
    [e,f,{...f,id:'new-id'}],
    [e,{...f,idempotencyKey:e.idempotencyKey}]
  ]) {
    const result=project([a,b],rows);
    assert.equal(result.availability,'partial');
    assert.ok(result.diagnostics.conflictingReplays>0);
    assert.ok(result.sales.length<2);
  }
  const headerConflict = project([a,{...a,creditedAgentId:'agent-2'}],[e]);
  assert.equal(headerConflict.availability,'partial');
  assert.deepEqual(headerConflict.sales,[]);
});

test('reject overlapping bookings on the same unit even when previous sale is outside date or other agent', () => {
  const sales=[header('first','unit-1',1),header('duplicate','unit-1',10,{creditedAgentId:'agent-2'}),header('safe','unit-2',12)];
  const events=[event('first',1,'booking',1),event('duplicate',1,'booking',10),event('safe',1,'booking',12)];
  const result=project(sales,events,[certificate()],{...baseScope,startUtc:time(8),allowedAgentIds:['agent-2'],requireAllCredits:false});
  assert.equal(result.availability,'partial');
  assert.equal(result.diagnostics.overlappingBookings,2);
  assert.deepEqual(result.sales,[]);
  const full=project(sales,events);
  assert.deepEqual(full.sales.map(s=>s.id),['safe']);
  const validSameBoundary = project([header('first'),header('second','unit-1',10)],[event('first'),event('first',2,'void',10,null),event('second',1,'booking',10)]);
  assert.equal(validSameBoundary.availability,true);
  assert.deepEqual(validSameBoundary.sales.map(s=>s.id),['second']);
});

test('scope is tenant/team/agent exact; unknown historic credit is partial for complete company report', () => {
  const a=header('s1'),e=event('s1');
  assert.equal(project([{...a,workspaceId:'foreign'}],[e]).availability,'unavailable');
  assert.equal(project([a],[{...e,workspaceId:'foreign'}]).availability,'unavailable');
  assert.equal(project([a],[e],[certificate({workspaceId:'foreign'})]).availability,'unavailable');
  assert.equal(project([a],[e],[certificate()],{...baseScope,allowedAgentIds:['unassigned']}).availability,'unavailable');
  const missing=project([a],[e],[certificate()],{...baseScope,allowedAgentIds:['agent-2']});
  assert.equal(missing.availability,'partial');
  assert.equal(missing.diagnostics.unknownCredits,1);
  assert.deepEqual(missing.sales,[]);
  const team=project([a],[e],[certificate()],{...baseScope,teamId:'team-2'});
  assert.equal(team.availability,true);
  assert.deepEqual(team.sales,[]);
});

test('later-recorded facts are not visible in an earlier snapshot (documentary backfills remain explicit)', () => {
  const sale=header('s1');
  // Backfilled transaction was verified on date 3 and recorded as audited evidence on date 22.
  const e=event('s1',1,'booking',3,'500.00',{recordedAt:time(22)});
  assert.deepEqual(project([sale],[e]).sales,[]);
  const stale=project([sale],[e],[certificate()],{...baseScope,asOf:time(23)});
  assert.equal(stale.availability,'unavailable');
  const later=project([sale],[e],[certificate({verifiedAt:time(22,'10'),recordedAt:time(22,'11')})],{...baseScope,asOf:time(23)});
  assert.equal(later.availability,true);
  assert.equal(later.sales[0].amountPkr,'500.00');
});

test('negative attestations are not overridden by an older or unrelated positive certificate', () => {
  const negative = certificate({complete:false,verifiedAt:time(21,'09'),recordedAt:time(21,'10')});
  assert.equal(project([],[],[certificate(),negative]).availability,'unavailable');
  const future = {...negative,verifiedAt:time(22,'09'),recordedAt:time(22,'10')};
  assert.equal(project([],[],[certificate(),future]).availability,true);
  const nonoverlap = {...negative,startUtc:time(20,'00'),endUtcExclusive:time(21,'00')};
  assert.equal(project([],[],[certificate(),nonoverlap]).availability,true);
});

test('booking effective day and independent approval recognition day are distinct', () => {
  const sale = header('s1','unit-1',1);
  const e = event('s1',1,'booking',1,'500.00',{verifiedAt:time(2,'10'),recordedAt:time(2,'11')});
  const day1 = project([sale],[e],[certificate()],{...baseScope,endUtcExclusive:time(2,'00')});
  assert.equal(day1.availability,true);assert.deepEqual(day1.sales,[]);
  const day2 = project([sale],[e],[certificate()],{...baseScope,startUtc:time(2,'00'),endUtcExclusive:time(3,'00')});
  assert.equal(day2.availability,true);assert.equal(day2.sales[0].bookedAt,time(2,'10'));
  assert.equal(day2.sales[0].verifiedAt,time(2,'10'));
});

test('mandatory linked lead/customer and millisecond chronology cannot be silently coerced', () => {
  const sale = header('s1'), e = event('s1');
  for (const missing of ['leadId','customerId']) {
    const result=project([{...sale,[missing]:null}],[e]);
    assert.equal(result.availability,'partial');assert.deepEqual(result.sales,[]);
  }
  const subms=project([sale],[{...e,verifiedAt:'2026-12-03T10:00:00.000001Z'}]);
  assert.equal(subms.availability,'partial');assert.deepEqual(subms.sales,[]);
});
