'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {prepareTargetBatch,reviewTargetBatch}=require('../../../../backend/verified-sales-target-configuration');
const workspaceId='workspace-a',asOf='2026-12-21T14:00:00.000Z';
const recorder={id:'rec-r',workspaceId,role:'super_admin',active:true,capabilities:['target_recorder']};
const verifier={id:'ver-v',workspaceId,role:'super_admin',active:true,capabilities:['target_verifier']};
const target={action:'approve',idempotencyKey:'command-1',provenanceRef:'approved-target-plan',
  agentId:'agent-a',startDate:'2026-12-01',endDateExclusive:'2027-01-01',calendarId:'cal-dec',
  quantityTarget:3,valueTargetPkr:'24921000.25'};
const workingDates=['2026-12-01','2026-12-02','2026-12-03','2026-12-05'];
const calendar={workspaceId,id:'cal-dec',version:1,startDate:'2026-12-01',endDateExclusive:'2027-01-01',workingDates,
  approved:true,verifiedAt:'2026-11-28T12:00:00.000Z',recordedAt:'2026-11-28T12:01:00.000Z',recordedBy:'calendar-editor',verifiedBy:'calendar-reviewer',provenanceRef:'calendar-approval'};
const old={workspaceId,id:'target-existing',agentId:'agent-a',creditedTeamId:'team-a',calendarId:'cal-dec',
   startDate:target.startDate,endDateExclusive:target.endDateExclusive,version:1,status:'active'};
function snap(targets=[]){return {version:'snapshot-v1',agents:[{workspaceId,id:'agent-a',role:'sales_agent',active:true,teamId:'team-a'},
 {workspaceId,id:'agent-b',role:'sales_agent',active:true,teamId:'team-b'}],calendars:[structuredClone(calendar)],targets};}
function prepare(rows=[target],snapshot=snap(),actor=recorder){return prepareTargetBatch({workspaceId,actor,snapshot,rows,asOf});}
function review(prepared,rows=[target],snapshot=snap(),v=verifier,r=recorder){
  return reviewTargetBatch({prepared,recorder:r,verifier:v,snapshot,rows,asOf,expectedFingerprint:prepared.fingerprint});
}
test('valid quantity and exact agreed PKR draft is deterministic; review never writes or activates',()=>{
 const result=prepare(),again=prepare();
 assert.equal(result.status,'awaiting_independent_review');assert.equal(result.fingerprint,again.fingerprint);
 assert.equal(result.draft.commands[0].valueTargetPkr,'24921000.25');assert.equal(result.draft.commands[0].quantityTarget,3);
 assert.equal(review(result).status,'review_ready_not_persisted');assert.equal(result.canWrite,false);assert.equal(review(result).canActivateKpi,false);
});
test('explicit zero target is permitted; actuals/current_value and unsupported fields never accepted',()=>{
 const z=prepare([{...target,quantityTarget:0,valueTargetPkr:'0'}]);assert.equal(z.draft.commands[0].valueTargetPkr,'0.00');
 for(const patch of [{quantityTarget:-1},{quantityTarget:1.2},{quantityTarget:'2'},{valueTargetPkr:4000000},{valueTargetPkr:'1.001'},
  {valueTargetPkr:'1e8'},{current_value:42},{actualCount:1},{achievementPct:100},{workspaceId:'foreign'},{agentId:'unknown'}]){
  const r=prepare([{...target,...patch}]);assert.equal(r.status,'rejected',JSON.stringify(patch));assert.deepEqual(r.commands,[]);
 }
});
test('approved calendar/version required; invalid/duplicate/future working dates and period boundaries fail closed',()=>{
 for(const patch of [{approved:false},{verifiedAt:'2026-12-22T00:00:00.000Z'},{recordedAt:'2026-11-27T00:00:00.000Z'},{recordedAt:'2026-12-22T00:00:00.000Z'},{workingDates:['2026-12-05','2026-12-01']},{workingDates:[]},
  {workingDates:['2026-12-01','2026-12-01']},{workingDates:['2027-01-01']},{workingDates:['2026-02-30']},
  {endDateExclusive:'2026-12-31'},{recordedBy:'calendar-reviewer'}]){
  const s=snap();Object.assign(s.calendars[0],patch);assert.equal(prepare([target],s).status,'rejected',JSON.stringify(patch));
 }
 assert.equal(prepare([{...target,startDate:'2026-02-30'}]).status,'rejected');
});
test('agent identity and active period overlap are validated in trusted workspace and whole batch',()=>{
 assert.equal(prepare([target],snap([old])).status,'rejected');
 assert.equal(prepare([target,{...target,idempotencyKey:'command-2'}]).status,'rejected');
 assert.equal(prepare([target,target]).status,'rejected');
 const other={...old,workspaceId:'foreign',id:'foreign-target'};
 assert.equal(prepare([target],snap([other])).status,'awaiting_independent_review');
 const s=snap();s.agents[0].workspaceId='foreign';assert.equal(prepare([target],s).status,'rejected');
 const malformed=snap([{...old,status:'unknown'}]);assert.equal(prepare([target],malformed).status,'rejected');
});
test('amend/void require existing active immutable scope and explicit revision, cannot shift calendar or agent',()=>{
 const amend={action:'amend',targetId:old.id,idempotencyKey:'amend-1',provenanceRef:'evidence',quantityTarget:4,valueTargetPkr:'30000000'};
 const voided={action:'void',targetId:old.id,idempotencyKey:'void-1',provenanceRef:'evidence'};
 let r=prepare([amend],snap([old]));assert.equal(r.status,'awaiting_independent_review');assert.equal(r.draft.commands[0].expectedTargetVersion,1);
 assert.equal(r.draft.commands[0].calendarId,'cal-dec');
 assert.equal(prepare([{...amend,agentId:'agent-b'}],snap([old])).status,'rejected');
 r=prepare([voided],snap([old]));assert.equal(r.status,'awaiting_independent_review');assert.equal(r.draft.commands[0].valueTargetPkr,null);
 assert.equal(prepare([amend,voided],snap([old])).status,'rejected');
 assert.equal(prepare([amend],snap([{...old,status:'void'}])).status,'rejected');
});
test('independent authorized review rejects cross-tenant, self-approval, revoked access and tampered/stale drafts',()=>{
 const r=prepare();
 for(const v of [{...verifier,workspaceId:'foreign'},{...verifier,role:'hr'},{...verifier,active:false},{...recorder,capabilities:['target_recorder','target_verifier']}])assert.throws(()=>review(r,[target],snap(),v),e=>e.status===403);
 assert.throws(()=>prepare([target],snap(),{...recorder,capabilities:[]}),e=>e.status===403);
 const tampered=structuredClone(r);tampered.draft.commands[0].quantityTarget=99;
 assert.equal(review(tampered).status,'rejected');
 assert.equal(review(r,[{...target,quantityTarget:9}]).reason,'draft_changed_or_reference_stale');
 const s=snap();s.version='snapshot-v2';assert.equal(review(r,[target],s).reason,'draft_changed_or_reference_stale');
 const dates=snap();dates.calendars[0].workingDates.push('2026-12-06');assert.equal(review(r,[target],dates).reason,'draft_changed_or_reference_stale');
});

test('target CSV template supports exact numeric values but excludes actuals, formulas and arbitrary fields',()=>{
 const {parseTargetPlanCsv,prepareTargetCsvBatch}=require('../../../../backend/verified-sales-target-configuration');
 const header='agent_id,start_date,end_date_exclusive,calendar_id,quantity_target,value_target_pkr,provenance_ref,idempotency_key';
 const line='agent-a,2026-12-01,2027-01-01,cal-dec,3,"24921000.25",approved-target-plan,command-1';
 const csv=header+'\r\n'+line+'\r\n';
 assert.deepEqual(parseTargetPlanCsv(csv),[target]);
 assert.equal(prepareTargetCsvBatch({csv,workspaceId,actor:recorder,snapshot:snap(),asOf}).status,'awaiting_independent_review');
 assert.throws(()=>prepareTargetCsvBatch({csv,workspaceId,actor:verifier,snapshot:snap(),asOf}),e=>e.status===403);
 for(const value of [
   header+',actual_count\n'+line+',7',
   header+'\n'+line.replace('agent-a','=A1'),
   header+'\n'+line.replace('24921000.25','1e6'),
   header+'\n'+line.replace(',3,',',3.5,'),
   header+'\n'+line.replace('2026-12-01','2026-02-30'),
   header+'\n'+line+',unknown',
   header+'\n'+line+'\n\n'
 ])assert.throws(()=>parseTargetPlanCsv(value),TypeError);
});

test('candidate review matches verified schema sales beneficiary roles without creating automatic targets',()=>{
 for(const role of ['sales_agent','sales_manager','project_manager']){
   const s=snap();s.agents[0].role=role;
   const draft=prepare([target],s);assert.equal(draft.status,'awaiting_independent_review');assert.equal(draft.canWrite,false);
 }
 for(const role of ['hr','super_admin','unknown']){
   const s=snap();s.agents[0].role=role;
   assert.equal(prepare([target],s).status,'rejected');
 }
});
