'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {classifyQualifyingResponse,projectAssignmentEpochs,buildAssignmentResponseFacts,summarizeAssignmentResponses,WINDOW_MS}=require('../../../../backend/lead-response-accountability');
const {buildKpiReport}=require('../../../../backend/kpi-report-domain');
const day=(n,h='00:00')=>'2026-12-'+String(n).padStart(2,'0')+'T'+h+':00Z';
const epoch=(id,leadId,agentId,startedAt,endedAt=null,historyComplete=true)=>({id,leadId,agentId,startedAt,endedAt,historyComplete});
const call=(id,leadId,actorId,at,verifiedAssignmentId,metadata={task_outcome:'Connected'})=>({id,leadId,actorId,at,type:'Call',metadata,verifiedAssignmentId});
const options=(assignments,events,extra={})=>({assignments,events,asOf:day(6),from:day(1),
  allowedAgentIds:['a','b'],workEvidenceComplete:true,requireVerifiedEvents:true,...extra});

test('strict recorded work requires explicit performed contact evidence, excludes administrative/schedule/terminal metadata',()=>{
  const records=[
    [{type:'Call',metadata:{task_outcome:'Busy'}},'call'],
    [{type:'Call',metadata:{task_subtype:'Not Answered'}},'call'],
    [{type:'Call',metadata:{task_outcome:'Not Interested'}},'call'],
    [{activity_type:'Call',metadata:'{"task_outcome":"Payment-plan discussion"}'},'call'],
    [{type:'WhatsApp',metadata:{task_outcome:'Sent'}},'message'],
    [{type:'Message',metadata:{task_channel:'Email',task_outcome:'Bounced'}},'message'],
    [{type:'Meeting',metadata:{task_action:'Meeting',task_outcome:'Attempt'}},'meeting'],
    [{type:'Meeting',metadata:{task_action:'Meeting',task_subtype:'Company',task_outcome:'Done'}},'meeting'],
    [{type:'Follow-up',metadata:{task_outcome:'Customer contacted'}},'followup'],
    [{type:'WhatsApp sent'},'message'],[{type:'Call logged'},'call'],[{type:'Follow-up completed'},'followup'],
    [{type:'Call'},null],[{type:'WhatsApp'},null],[{type:'Meeting',metadata:{task_subtype:'Company'}},null],
    [{type:'Meeting',metadata:{task_action:'Arrange Meeting',task_outcome:'Done'}},null],
    [{type:'Meeting',metadata:{task_action:'Meeting',task_outcome:'Rescheduled'}},null],
    [{type:'Meeting',metadata:{task_action:'Arrange Meeting',task_subtype:'Not Interested Client',terminal_status:'Not Interested'}},null],
    [{type:'Status updated',metadata:{task_type:'Call',task_outcome:'Connected'}},null],
    [{type:'Note added',metadata:{task_type:'Call',task_outcome:'Connected'}},null],
    [{type:'Follow-up scheduled',metadata:{task_type:'Call',task_outcome:'Connected'}},null],
    [{type:'Call',metadata:{next_task_type:'Call',next_task_outcome:'Connected'}},null],
    [{type:'Call',metadata:{task_type:'Meeting',task_outcome:'Done'}},null],
    [{type:'Follow-up',metadata:{task_outcome:'Completed'}},null],
    [{type:'Call',performed:false,metadata:{task_outcome:'Connected'}},null],
  ];
  for(const [row,expected] of records)assert.equal(classifyQualifyingResponse(row),expected,JSON.stringify(row));
});
test('owner-at-epoch, exact elapsed 24h, transfer-before-deadline, pending and unknown remain separate; untouched included in compliance',()=>{
  const assignments=[
    epoch('old','transfer','a',day(1),day(2,'01:00')),
    epoch('new','transfer','b',day(2,'01:00')),
    epoch('exact','l1','a',day(1)),
    epoch('late','l2','a',day(1)),
    epoch('untouched','l3','a',day(1)),
    epoch('early-transfer','l4','a',day(3),day(3,'12:00')),
    epoch('early-current','l4','b',day(3,'12:00')),
    epoch('pending','l5','a',day(5,'12:00')),
    epoch('legacy','l6','a',day(1),null,false),
  ];
  const events=[
    call('peer','transfer','b',day(1,'08:00'),'old'),
    call('prior','transfer','a',day(2,'02:00'),'old'),
    call('new-response','transfer','b',day(2,'03:00'),'new'),
    call('boundary','l1','a',day(2),'exact'),
    call('after-boundary','l2','a',day(2,'00:01'),'late'),
    call('fake','l3','a',day(1,'03:00'),undefined),
    call('wrong-binding','l3','a',day(1,'04:00'),'late'),
    call('worked-early-current','l4','b',day(3,'13:00'),'early-current'),
    call('cutoff','l5','a',day(6),'pending'),
  ];
  const facts=buildAssignmentResponseFacts(options(assignments,events));
  const map=new Map(facts.map(f=>[f.assignmentId,f]));
  assert.equal(map.get('old').state,'overdue_untouched');
  assert.equal(map.get('new').state,'timely');
  assert.equal(map.get('exact').elapsedMs,WINDOW_MS);
  assert.equal(map.get('exact').state,'timely');
  assert.equal(map.get('late').state,'worked_late');
  assert.equal(map.get('untouched').state,'overdue_untouched');
  assert.equal(map.get('early-transfer').state,'transferred_before_deadline');
  assert.equal(map.get('pending').state,'pending');
  assert.equal(map.get('legacy').state,'unknown');
  const summary=summarizeAssignmentResponses(facts);
  assert.deepEqual([summary.assignmentCount,summary.timely,summary.workedLate,summary.overdueUntouched,
    summary.pending,summary.transferredBeforeDeadline,summary.unknown,summary.matured],[9,3,1,2,1,1,1,6]);
  assert.equal(summary.status,'partial');assert.equal(summary.compliancePct,null);
  const proven=summarizeAssignmentResponses(facts.filter(f=>f.state!=='unknown'));
  assert.equal(proven.status,'available');assert.equal(proven.compliancePct,50);
  assert.equal(proven.current.overdueUntouched,1);
  assert.ok(!JSON.stringify(summary).includes('"transfer"'));
});
test('same-time event needs exact epoch binding; unauthorized owner and cross-epoch evidence cannot be credited',()=>{
  const assignments=[epoch('one','x','a',day(1),day(2)),epoch('two','x','b',day(2))];
  const events=[call('first','x','a',day(1),'one'),call('second','x','b',day(2),'two')];
  const own=buildAssignmentResponseFacts(options(assignments,events,{allowedAgentIds:['b']}));
  assert.equal(own.length,1);assert.equal(own[0].state,'timely');assert.equal(own[0].elapsedMs,0);
  const unbound=buildAssignmentResponseFacts(options(assignments,[call('unbound','x','a',day(1)),call('wrong','x','a',day(2),'two')],
    {allowedAgentIds:['a'],requireVerifiedEvents:false}));
  assert.equal(unbound[0].state,'unknown');
  const equalEnd=buildAssignmentResponseFacts(options(assignments,[call('equal','x','a',day(2),'one')]));
  assert.equal(equalEnd[0].state,'overdue_untouched');
});
test('partial work history cannot assert late or untouched; observed timely known but exact earliest time uncertain',()=>{
  const ass=[epoch('one','one','a',day(1)),epoch('two','two','a',day(1)),epoch('three','three','a',day(1))];
  const facts=buildAssignmentResponseFacts(options(ass,[call('a','one','a',day(1,'10:00'),'one'),call('b','two','a',day(3),'two')],{workEvidenceComplete:false}));
  assert.equal(facts[0].state,'timely');assert.equal(facts[0].elapsedMs,null);
  assert.equal(facts[1].state,'unknown');assert.equal(facts[2].state,'unknown');
  assert.equal(summarizeAssignmentResponses(facts,{availability:'partial'}).compliancePct,null);
});
test('identical replay deduplicated, conflicting canonical events and overlapping histories fail closed',()=>{
  let a=[epoch('one','l1','a',day(1))],e=call('duplicate','l1','a',day(1,'01:00'),'one');
  assert.equal(buildAssignmentResponseFacts(options(a,[e,e]))[0].state,'timely');
  assert.equal(buildAssignmentResponseFacts(options(a,[e,{...e,at:day(3)}]))[0].state,'unknown');
  const overlapping=[epoch('one','l1','a',day(1)),epoch('two','l1','a',day(2))];
  assert.ok(buildAssignmentResponseFacts(options(overlapping,[e])).every(f=>f.state==='unknown'));
});
test('projector retains real assignment dates, ignores team-only same-owner rows and exposes missing/legacy history',()=>{
  const row=(id,ownerId,at,fromOwnerId=null,responseHistoryVerified=true)=>({id,ownerId,at,fromOwnerId,responseHistoryVerified,requiresAction:true});
  const leads=[
    {id:'x',ownerId:'b',assignments:[row('one','a',day(1)),row('team','a',day(2),'a',false),row('two','b',day(3),'a')]},
    {id:'legacy',ownerId:'a',assignments:[row('legacy','a',day(1),null,false)]},
    {id:'missing',ownerId:'a',updated_at:day(2),assignments:[]},
    {id:'mismatch',ownerId:'b',assignments:[row('mismatch','a',day(1))]},
  ];
  const facts=projectAssignmentEpochs(leads,{asOf:day(6),current:true});
  assert.equal(facts.find(f=>f.id==='one').historyComplete,true);
  assert.equal(facts.find(f=>f.id==='one').endedAt,new Date(day(3)).toISOString());
  assert.ok(!facts.some(f=>f.id==='team'));
  assert.equal(facts.find(f=>f.id==='legacy').historyComplete,false);
  assert.equal(facts.find(f=>f.leadId==='missing').startedAt,null);
  assert.equal(facts.find(f=>f.leadId==='missing').id,null);
  assert.ok(facts.filter(f=>f.leadId==='mismatch').every(f=>!f.historyComplete));
});
test('additive KPI summary is selected-agent scoped, independent of approved legacy ART, and count-only',()=>{
  const leads=['a','b'].map((owner,i)=>({id:'private-lead-'+owner,ownerId:owner,createdAt:day(1),receivedAt:day(1),status:'New',
    assignments:[{id:'private-epoch-'+owner,ownerId:owner,at:day(1),requiresAction:true,responseHistoryVerified:true,fromOwnerId:null}],
    responseEvents:i===0?[call('private-response','private-lead-a','a',day(1,'02:00'),'private-epoch-a')]:[]}));
  const f={agents:[{id:'a',name:'A'},{id:'b',name:'B'}],allowedAgentIds:['a','b'],leads,
    events:[call('old-legacy-working','private-lead-b','a',day(1,'03:00'),undefined)],
    availability:{responseAccountability:true,events:true,workEvents:true,currentLeadState:true}};
  const filters={startDate:'2026-12-01',endDate:'2026-12-05',asOf:day(5),agentIds:['b']};
  const report=buildKpiReport(f,filters);
  assert.equal(report.rows.length,1);assert.equal(report.rows[0].agentId,'b');
  assert.equal(report.responseAccountability.overdueUntouched,1);assert.equal(report.responseAccountability.compliancePct,0);
  assert.equal(report.totals.art.value,100,'legacy ART remains distinct');
  assert.equal(report.rows[0].responseAccountability.overdueUntouched,1);
  assert.ok(!JSON.stringify(report.responseAccountability).includes('private'));
  const all=buildKpiReport(f,{...filters,agentIds:['all']});
  assert.equal(all.responseAccountability.compliancePct,50);
  assert.equal(all.responseAccountability.matured,2);
  assert.equal(buildKpiReport({...f,aggregateOnly:true},filters).responseAccountability.status,'unavailable');
  assert.equal(buildKpiReport(f,{...filters,endDate:'2026-12-04'}).responseAccountability.status,'partial');
});
