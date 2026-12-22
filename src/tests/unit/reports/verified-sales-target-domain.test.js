'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {parseTargetQuantity,parseTargetPkr,calculateTargetAchievement,projectVerifiedSalesTargets}=require('../../../../backend/verified-sales-target-domain');
const W='workspace-a',asOf='2026-12-21T10:00:00.000Z';
const dates=['2026-12-01','2026-12-02','2026-12-03','2026-12-05','2026-12-06','2026-12-07','2026-12-08','2026-12-09','2026-12-11','2026-12-15'];
const calendar={id:'calendar-a',workspaceId:W,startDate:'2026-12-01',endDateExclusive:'2027-01-01',workingDates:dates,version:1,
 recordedBy:'PRIVATE-CALENDAR-RECORDER',verifiedBy:'PRIVATE-CALENDAR-APPROVER',verifiedAt:'2026-11-25T10:00:00Z',recordedAt:'2026-11-25T11:00:00Z',provenanceRef:'PRIVATE-CALENDAR-DOC'};
const header={id:'target-a',workspaceId:W,agentId:'agent-a',creditedTeamId:'team-a',calendarId:calendar.id,startDate:calendar.startDate,endDateExclusive:calendar.endDateExclusive,
 recordedBy:'PRIVATE-RECORDER',verifiedBy:'PRIVATE-VERIFIER'};
const approval={id:'event-a',workspaceId:W,targetId:header.id,sequence:1,type:'approve',verifiedAt:'2026-11-26T10:00:00Z',recordedAt:'2026-11-26T11:00:00Z',
 actorId:header.recordedBy,verifierId:header.verifiedBy,idempotencyKey:'key-a',provenanceRef:'PRIVATE-APPROVAL-DOC',quantityTarget:10,valueTargetPkr:'1000.01'};
const scope={workspaceId:W,allowedAgentIds:['agent-a'],startDate:'2026-12-01',endDateExclusive:'2026-12-08',asOf};
function data(){return structuredClone({calendars:[calendar],targets:[header],events:[approval],sales:[],salesAvailability:true});}
function sale(i,agent='agent-a',pkr='100.00',at='2026-12-05T12:00:00Z'){return {id:'sale-'+i,creditedAgentId:agent,verified:true,status:'booked',bookedAt:at,verifiedAt:at,amountPkr:pkr};}
function second(input,qty=20,value='2000.00',agent='agent-b'){
 input.targets.push({...header,id:'target-b',agentId:agent,creditedTeamId:'team-b'});
 input.events.push({...approval,id:'event-b',targetId:'target-b',idempotencyKey:'key-b',quantityTarget:qty,valueTargetPkr:value});
 return input;
}
function event(input,type,i=2,patch={}){
 input.events.push({...approval,id:'event-'+i,idempotencyKey:'key-'+i,sequence:i,type,verifiedAt:'2026-12-12T10:00:00Z',recordedAt:'2026-12-12T11:00:00Z',...patch});return input;
}

test('exact target parsers accept explicit zero and reject missing, negative, float or imprecise PKR',()=>{
 assert.equal(parseTargetQuantity(0),0n);assert.equal(parseTargetQuantity('0'),0n);
 for(const v of [null,undefined,'',false,'-1',-1,1.1,'1.0','01',2147483648])assert.equal(parseTargetQuantity(v),null);
 assert.deepEqual(parseTargetPkr('0.00'),{minor:0n,amountPkr:'0.00'});
 assert.deepEqual(parseTargetPkr('123.4'),{minor:12340n,amountPkr:'123.40'});
 for(const v of [null,undefined,'',false,123,'00.01','-1','1.001','1e5','90071992547410.00'])assert.equal(parseTargetPkr(v),null);
});
test('approved target uses exact working-day ratio and suppresses documentary and actor metadata',()=>{
 const input=data();input.sales=Array.from({length:6},(_,i)=>sale(i));
 const r=projectVerifiedSalesTargets(input,scope),t=r.achievement.total;
 assert.equal(r.availability,true);assert.equal(r.targets.length,1);
 assert.deepEqual(r.targets[0],{id:'target-a',agentId:'agent-a',periodStart:'2026-12-01',periodEnd:'2026-12-31',startDate:'2026-12-01',endDate:'2026-12-31',quantity:10,valuePkr:'1000.01',workingDates:dates,verified:true});
 assert.deepEqual(r.achievement.coverage,{eligible:1,configured:1,missing:0});
 assert.equal(t.targetQty,'6.000000');assert.equal(t.targetValuePkr,'600.01');
 assert.deepEqual(t.targetValueMinorExact,{numerator:'300003',denominator:'5'});
 assert.equal(t.actualQty,'6');assert.equal(t.actualValuePkr,'600.00');
 assert.equal(t.targetQtyPct,'100.00');assert.equal(t.targetValuePct,'100.00');
 assert.equal(t.targetAchieved,'Below target','rounding display must not grant achievement');
 assert.doesNotMatch(JSON.stringify(r),/PRIVATE-|provenanceRef|idempotencyKey|recordedBy|verifiedBy/);
});
test('explicit calendar includes Friday override, excludes closed/holiday dates and does not infer working week',()=>{
 let r=projectVerifiedSalesTargets(data(),{...scope,startDate:'2026-12-04',endDateExclusive:'2026-12-05'});
 assert.equal(r.achievement.total.targetQty,'0.000000');assert.equal(r.achievement.total.targetQtyPct,null);
 r=projectVerifiedSalesTargets(data(),{...scope,startDate:'2026-12-11',endDateExclusive:'2026-12-12'});
 assert.equal(r.achievement.total.targetQty,'1.000000');
 r=projectVerifiedSalesTargets(data(),{...scope,startDate:'2026-12-10',endDateExclusive:'2026-12-11'});
 assert.equal(r.achievement.total.targetQty,'0.000000');
});
test('current Pakistan-local elapsed date included and future selected days excluded',()=>{
 const r=projectVerifiedSalesTargets(data(),{...scope,startDate:'2026-12-01',endDateExclusive:'2027-01-01',asOf:'2026-12-07T19:01:00Z'});
 assert.equal(r.availability,true);assert.equal(r.achievement.endDateExclusive,'2026-12-09');assert.equal(r.achievement.total.targetQty,'7.000000');
 assert.equal(projectVerifiedSalesTargets(data(),{...scope,asOf:'2026-11-29T12:00:00Z'}).availability,'unavailable');
});
test('as-of recorded visibility controls whole-period amendments and void history',()=>{
 let input=event(data(),'amend',2,{quantityTarget:20,valueTargetPkr:'2000.00'});
 const extended={...scope,endDateExclusive:'2026-12-16'};
 const earlier=projectVerifiedSalesTargets(input,{...extended,asOf:'2026-12-12T10:30:00Z'});
 assert.equal(earlier.targets[0].quantity,10,'approval exists but not yet recorded');
 const historical=projectVerifiedSalesTargets(input,scope);assert.equal(historical.targets[0].quantity,10);assert.equal(historical.achievement.total.targetQty,'6.000000','later approval cannot rewrite earlier date period');
 let r=projectVerifiedSalesTargets(input,extended);assert.equal(r.targets[0].quantity,20);assert.equal(r.achievement.total.targetQty,'20.000000');
 input=event(input,'void',3,{quantityTarget:null,valueTargetPkr:null,verifiedAt:'2026-12-15T10:00:00Z',recordedAt:'2026-12-15T11:00:00Z'});
 r=projectVerifiedSalesTargets(input,extended);assert.equal(r.availability,true);assert.deepEqual(r.targets,[]);
 assert.equal(r.achievement.coverage.missing,1);assert.equal(r.achievement.total.targetQty,null);
 assert.equal(projectVerifiedSalesTargets(input,{...extended,asOf:'2026-12-13T12:00:00Z'}).targets[0].quantity,20);
});
test('target approval requires independent recorder/verifier, calendar authorization, sequential immutable history',()=>{
 const variants=[
  i=>{i.targets[0].verifiedBy=i.targets[0].recordedBy;},
  i=>{i.events[0].verifierId='different-verifier';},
  i=>{i.events[0].actorId=i.events[0].verifierId;},
  i=>{i.events[0].sequence=2;},
  i=>{i.events[0].provenanceRef='';},
  i=>{i.events[0].verifiedAt='2026-11-25T09:00:00Z';},
  i=>{i.calendars[0].workingDates=['2026-12-01','2026-12-01'];},
  i=>{i.calendars[0].workingDates=['2026-12-06','2026-12-01'];},
  i=>{i.calendars[0].workingDates=['2026-11-30'];},
  i=>{i.calendars[0].verifiedBy=i.calendars[0].recordedBy;},
  i=>{i.calendars[0].endDateExclusive='2026-12-31';},
  i=>{i.calendars[0].workingDates=[];},
  i=>{i.events[0].valueTargetPkr=null;},
  i=>{i.events[0].verifiedAt='2026-11-26T10:00:00.0001Z';}
 ];
 for(const mutate of variants){
  const input=data();mutate(input);const r=projectVerifiedSalesTargets(input,scope);
  assert.equal(r.availability,'partial');assert.equal(r.achievement.total.targetQty,null);assert.equal(r.targets.length,0);
 }
});
test('duplicate identical replay is harmless, conflicting event IDs or keys quarantine',()=>{
 let input=data();input.events.push({...approval});
 let r=projectVerifiedSalesTargets(input,scope);assert.equal(r.availability,true);assert.equal(r.diagnostics.duplicateReplays,1);
 input=data();input.events.push({...approval,quantityTarget:11});r=projectVerifiedSalesTargets(input,scope);
 assert.equal(r.availability,'partial');assert.equal(r.targets.length,0);assert.equal(r.diagnostics.conflictingReplays,1);
 input=data();input.events.push({...approval,id:'event-other'});r=projectVerifiedSalesTargets(input,scope);
 assert.equal(r.availability,'partial');assert.equal(r.targets.length,0);
});
test('active periods that overlap for one agent quarantine both; adjacent periods are additive',()=>{
 let input=second(data(),20,'2000.00','agent-a'),r=projectVerifiedSalesTargets(input,scope);
 assert.equal(r.availability,'partial');assert.equal(r.diagnostics.overlappingTargets,2);assert.equal(r.targets.length,0);
 const rows=[{id:'one',agentId:'agent-a',verified:true,periodStart:'2026-12-01',periodEnd:'2026-12-03',quantity:2,valuePkr:'200.00',workingDates:dates.slice(0,3)},
 {id:'two',agentId:'agent-a',verified:true,periodStart:'2026-12-04',periodEnd:'2026-12-07',quantity:3,valuePkr:'300.00',workingDates:dates.slice(3,6)}];
 let a=calculateTargetAchievement(rows,scope,[],true);assert.equal(a.total.targetQty,'5.000000');
 rows[1].periodStart='2026-12-05';a=calculateTargetAchievement(rows,scope,[],true);assert.equal(a.coverage.missing,1);assert.equal(a.total.targetQty,null);
});
test('scope enforces tenant isolation, team/agent selection and unknown credits fail closed',()=>{
 let input=second(data()),r=projectVerifiedSalesTargets(input,{...scope,teamId:'team-a',requireAllCredits:true});
 assert.equal(r.availability,true);assert.deepEqual(r.targets.map(t=>t.agentId),['agent-a']);
 r=projectVerifiedSalesTargets(input,{...scope,requireAllCredits:true});assert.equal(r.availability,'partial');assert.equal(r.diagnostics.unknownCredits,1);
 input.targets.push({...header,id:'foreign-target',workspaceId:'foreign'});r=projectVerifiedSalesTargets(input,scope);
 assert.equal(r.availability,'unavailable');assert.deepEqual(r.targets,[]);assert.equal(r.achievement,null);
});
test('explicit zero target is configured; certified zero actual versus missing ledger are distinct',()=>{
 let input=data();input.events[0].quantityTarget=0;input.events[0].valueTargetPkr='0.00';
 let r=projectVerifiedSalesTargets(input,scope);assert.equal(r.achievement.coverage.configured,1);assert.equal(r.achievement.total.targetQty,'0.000000');
 assert.equal(r.achievement.total.actualQty,'0');assert.equal(r.achievement.total.targetQtyPct,null);assert.equal(r.achievement.total.targetAchieved,null);
 input=data();r=projectVerifiedSalesTargets(input,scope);assert.equal(r.achievement.total.targetQtyPct,'0.00');assert.equal(r.achievement.total.targetAchieved,'Below target');
 input.salesAvailability=false;r=projectVerifiedSalesTargets(input,scope);
 assert.equal(r.achievement.actualsAvailable,false);assert.equal(r.achievement.total.targetQty,'6.000000');assert.equal(r.achievement.total.actualQty,null);assert.equal(r.achievement.total.targetQtyPct,null);
 input.salesAvailability='partial';r=projectVerifiedSalesTargets(input,scope);assert.equal(r.achievement.total.targetValuePct,null);
});
test('weighted achievement is ratio of sums, not mean, and untargeted actuals excluded',()=>{
 const input=second(data(),20,'2000.00');
 input.sales=[...Array.from({length:6},(_,i)=>sale(i)),...Array.from({length:3},(_,i)=>sale(100+i,'agent-b','200.00')),sale(999,'untargeted','999999.99')];
 let r=projectVerifiedSalesTargets(input,{...scope,allowedAgentIds:['agent-a','agent-b']});
 assert.equal(r.availability,true);assert.equal(r.achievement.total.targetQty,'18.000000');
 assert.equal(r.achievement.total.actualQty,'9');assert.equal(r.achievement.total.targetQtyPct,'50.00');
 assert.equal(r.achievement.rows[0].targetQtyPct,'100.00');assert.equal(r.achievement.rows[1].targetQtyPct,'25.00');
 r=projectVerifiedSalesTargets(input,{...scope,allowedAgentIds:['agent-a','agent-b','untargeted']});
 assert.equal(r.achievement.coverage.missing,1);assert.equal(r.achievement.total.targetQtyPct,null);
 assert.equal(r.achievement.configuredOnly.actualQty,'9');assert.equal(r.achievement.configuredOnly.targetQtyPct,'50.00');
});
test('actuals require verified ledger shape, explicit certification and consistent replay',()=>{
 let input=data();input.sales=[sale(1),sale(1)];
 let r=projectVerifiedSalesTargets(input,scope);assert.equal(r.achievement.total.actualQty,'1');
 input.sales=[sale(1),sale(1,'agent-a','101.00')];r=projectVerifiedSalesTargets(input,scope);assert.equal(r.achievement.actualsAvailable,false);
 input.sales=[{...sale(1),verified:false}];r=projectVerifiedSalesTargets(input,scope);assert.equal(r.achievement.total.actualQty,null);
 input.sales=[sale(1,'agent-a','100.00','2026-12-09T12:00:00Z')];r=projectVerifiedSalesTargets(input,scope);assert.equal(r.achievement.total.actualQty,'0');
 delete input.sales;r=projectVerifiedSalesTargets(input,scope);assert.equal(r.achievement.actualsAvailable,false);
});
test('calendar version is frozen to target; duplicate version identity quarantines',()=>{
 let input=data();input.calendars.push({...calendar,id:'calendar-v2',version:2,workingDates:['2026-12-02']});
 let r=projectVerifiedSalesTargets(input,scope);assert.equal(r.availability,true);assert.equal(r.achievement.total.targetQty,'6.000000');
 input.calendars.push({...calendar,id:'calendar-conflict'});r=projectVerifiedSalesTargets(input,scope);
 assert.equal(r.availability,'partial');assert.equal(r.targets.length,0);
});
test('future records are invisible as-of, invalid scope and impossible calendar days rejected',()=>{
 let input=data();input.events.push({...approval,sequence:2,id:'future-a',type:'bad',idempotencyKey:'future-key',recordedAt:'2026-12-31T12:00:00Z'});
 let r=projectVerifiedSalesTargets(input,scope);assert.equal(r.availability,true);assert.equal(r.targets[0].quantity,10);
 r=projectVerifiedSalesTargets(data(),{...scope,endDateExclusive:'2026-02-30'});assert.equal(r.availability,'unavailable');
 r=projectVerifiedSalesTargets(data(),{...scope,allowedAgentIds:['unassigned']});assert.equal(r.availability,'unavailable');
});

test('half-open local report cutoff excludes revision recorded at next-day midnight PKT',()=>{
 let input=event(data(),'amend',2,{quantityTarget:20,valueTargetPkr:'2000.00',verifiedAt:'2026-12-07T18:59:00Z',recordedAt:'2026-12-07T19:00:00Z'});
 let r=projectVerifiedSalesTargets(input,scope);
 assert.equal(r.targets[0].quantity,10);
 r=projectVerifiedSalesTargets(input,{...scope,endDateExclusive:'2026-12-09'});
 assert.equal(r.targets[0].quantity,20);
});
