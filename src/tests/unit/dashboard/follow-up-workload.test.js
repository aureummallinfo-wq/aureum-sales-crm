'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=fs.readFileSync(path.resolve(__dirname,'../../../../frontend/features/dashboard/dashboard-module.js'),'utf8');
const date='2026-12-30T10:00:00Z';
const counts={assignedLeads:20,scheduledUpcoming:3,overdueOpen:6,recordedMissed:2,exceptions:8,unknownScheduleRecords:1,workedActiveLeads:5,workedWithNextAction:4,workedNextActionUnknown:1,unverifiedNextAction:1};
const zero=Object.fromEntries(Object.keys(counts).map(key=>[key,0]));
const row={leadId:'lead-a',leadName:'Synthetic lead <script>',agentId:'agent-a',agentName:'Staff A',teamId:'team-a',teamName:'Team A',followUpId:'task-a',taskType:'Call',dueAt:date,persistedStatus:'Pending',state:'overdue_open',nextScheduleState:null};
const data=(manager=true)=>({asOf:date,summary:{...counts,activeStaff:manager?2:1,zeroAssignedStaff:manager?1:0,leadScopeDrift:manager?1:0,scheduleScopeDrift:manager?1:0},
  roster:[{...counts,agentId:'agent-a',agentName:'Staff A',teamId:'team-a',teamName:'Team A',role:'sales_agent'},...(manager?[{...zero,agentId:'agent-b',agentName:'Unassigned Staff',teamId:'team-a',teamName:'Team A',role:'sales_agent'}]:[])],
  items:[row],pagination:{page:1,pageSize:15,total:8,pages:1}});
function harness(role='SALES_MANAGER'){
  let key='account-a',handler=async()=>data(role!=='SALES_AGENT'),allowed=true;
  const requests=[],opened=[],events={},toasts=[];
  const state={role,authUser:{id:'agent-a',workspace_id:'w',team_id:'team-a'},screen:'dashboard',drawer:null,dashboard:{}};
  const window={aureumPortalSessionKey:()=>key,openFollowup:async id=>{opened.push(id);},addEventListener(name,fn){events[name]=fn;}};
  const c={state,window,document:{addEventListener(name,fn){(events[name]||=[]).push(fn);},querySelector(){return null;},hidden:false},
    icons:{arrow:''},URLSearchParams,Intl,canAccess:()=>allowed,navigate:s=>{state.screen=s;},showToast:m=>toasts.push(m),openLead:async()=>{},
    apiFetch:async(url,options)=>{requests.push({url,options});return handler(url,options);}};
  vm.runInNewContext(source,c,{filename:'dashboard-module.js'});
  return {c,state,requests,opened,events,toasts,reply:fn=>{handler=fn;},switchAccount:k=>{key=k;},allow:v=>{allowed=v;}};
}
test('management renders actual schedule counts, zero-assignment roster, scoped quality flags and escaped data',async()=>{
  const app=harness();
  assert.equal(await app.c.loadFollowUpWorkload(),true);
  const html=app.c.renderFollowUpWorkload();
  assert.equal(app.requests[0].url,'/api/follow-ups/workload-exceptions?state=all&page=1&pageSize=15');
  assert.equal(app.requests[0].options.cacheTtl,0);
  assert.match(html,/Due \/ recorded missed<\/span><strong>8/);
  assert.match(html,/Open overdue<\/span><strong>6/);
  assert.match(html,/Recorded missed<\/span><strong>2/);
  assert.match(html,/2 staff · 1 with zero assigned leads/);
  assert.match(html,/Unassigned Staff/);
  assert.match(html,/1 assigned lead record\(s\) and 1 open reminder record\(s\) have team ownership mismatch/);
  assert.match(html,/data-quality exception, not proof of missed work/);
  assert.match(html,/Synthetic lead &lt;script&gt;/);
  assert.doesNotMatch(html,/<script>/);
  const session=app.c.workloadContext();session.filters.agentId='agent-b';session.filters.state='worked_next_action_unknown';
  await app.c.loadFollowUpWorkload();
  const url=new URL(app.requests.at(-1).url,'https://test.invalid');assert.equal(url.searchParams.get('agentId'),'agent-b');assert.equal(url.searchParams.get('state'),'worked_next_action_unknown');
});
test('agent sees only own server snapshot; stale role/session or malformed data cannot display false zero',async()=>{
  const app=harness('SALES_AGENT');
  await app.c.loadFollowUpWorkload();
  assert.doesNotMatch(app.c.renderFollowUpWorkload(),/Active sales staff|Staff A|Unassigned Staff/);
  app.reply(async()=>({items:[]}));assert.equal(await app.c.loadFollowUpWorkload({force:true}),false);
  assert.match(app.c.renderFollowUpWorkload(),/Unable to load scheduled workload/);
  assert.doesNotMatch(app.c.renderFollowUpWorkload(),/Open overdue<\/span><strong>0/);
  let resolve;app.reply(()=>new Promise(done=>{resolve=done;}));const pending=app.c.loadFollowUpWorkload({force:true});
  app.switchAccount('account-b');resolve(data(false));assert.equal(await pending,false);assert.match(app.c.renderFollowUpWorkload(),/Loading verified scheduled workload/);
  app.allow(false);assert.equal(app.c.renderFollowUpWorkload(),'');
  const hr=harness('HR');assert.equal(hr.c.renderFollowUpWorkload(),'');
});
test('scheduled follow-up action reauthorizes exact current record before opening; mismatches never navigate',async()=>{
  const app=harness();
  app.reply(async()=>({data:{id:'task-a',lead_id:'lead-a'}}));assert.equal(await app.c.openWorkloadFollowUp('task-a','lead-a'),true);
  assert.deepEqual(app.opened,['task-a']);assert.equal(app.requests.at(-1).url,'/api/follow-ups/task-a');
  app.reply(async()=>({data:{id:'task-a',lead_id:'other-lead'}}));assert.equal(await app.c.openWorkloadFollowUp('task-a','lead-a'),false);
  assert.deepEqual(app.opened,['task-a']);assert.ok(app.toasts.length);
});
test('worked lead without verified current schedule displays unknown rather than overdue or missed',async()=>{
  const app=harness();app.reply(async()=>({...data(),items:[{...row,followUpId:null,taskType:null,dueAt:null,state:'worked_next_action_unknown'}],pagination:{page:1,pageSize:15,total:1,pages:1}}));
  assert.equal(await app.c.loadFollowUpWorkload(),true);
  const html=app.c.renderFollowUpWorkload();assert.match(html,/Next action unverified/);assert.match(html,/Review lead/);assert.doesNotMatch(html,/data-workload-task="task-a"/);
});

