'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.resolve(__dirname,'../../../..');
const read=file=>fs.readFileSync(path.join(root,file),'utf8');
const source=read('frontend/settings-system-enhancements.js');
const section=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));
const implementation=section('function notificationCount9(','async function loadSettings9(')+section('async function loadNotifications9(','async function saveSettingsForm(')+section('function refreshNotificationControl9(','function closeMobileSidebar9(');
const actionCounts=(overdueUntouched=2,dueSoon=3,pending=5)=>({assignedCount:20,pending,dueSoon,overdueUntouched,unknown:1,needsAction:overdueUntouched+dueSoon+pending,hotAtRisk:2});
const alert={id:'alert-1',event_type:'lead_response_overdue',title:'Overdue <script>',message:'Response required',created_at:'2026-12-30T10:00:00Z',is_read:false,lead_id:'lead-1',assignment_id:'epoch-1',action_required:true};
function fixture(){
  let session='account-a',summary=actionCounts(),feed=[{...alert}],unread=7,failQueue=false,failRead=false,queueCalls=0,reads=0;
  const calls=[],opens=[],nav=[],toasts=[];
  const ctx={state:{role:'SALES_AGENT',authUser:{id:'user-a'},notificationOpen:true,notificationFilter:'all',notificationHydrated:false,notificationDisplayLimit:20,notificationsData:[],notificationsUnread:0},
    notificationFeedSession9:null,notificationFeedRequest9:0,notificationFeedFailed9:false,notificationPollSession9:null,leadActionNotification9:{session:null,summary:null,state:'idle',checkedAt:0,promise:null},leadActionMutationTimer9:null,
    portalSessionKey:()=>session,canAccess:()=>true,AureumUI:{escape:v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')},icons:{bell:'<svg></svg>'},
    document:{querySelector:()=>null},window:{AureumLeadActionCenter:{open:async o=>{opens.push(o);return true;}},clearInterval(){},clearTimeout(){},setInterval(){return 1;},setTimeout,addEventListener(){}},navigate:s=>nav.push(s),showToast:s=>toasts.push(s),
    apiFetch:async(p,o)=>{calls.push([p,o]);if(p.startsWith('/api/leads/action-queue')){queueCalls++;if(failQueue)throw Error('offline');return {data:{summary}};}if(p==='/api/notifications/read-all'){unread=0;feed=feed.map(x=>({...x,is_read:true}));return{};}if(p.endsWith('/read')){reads++;if(failRead)throw Error('superseded');return{};}if(p==='/api/notifications')return{data:feed,unread};throw Error('unexpected route '+p);}};
  const api=vm.runInNewContext(implementation+'\n({renderNotificationControl9,loadLeadActionNotification9,loadNotifications9,bindNotifications9,notificationScreen9,notificationAccountabilityCounts9,stopNotificationPolling9})',ctx);
  const button=(selector,dataset)=>{const el={dataset,disabled:false,addEventListener(type,cb){this.callback=cb;}};api.bindNotifications9({querySelectorAll:q=>q===selector?[el]:[]});return el;};
  return {api,ctx,calls,opens,nav,toasts,button,get queueCalls(){return queueCalls;},get reads(){return reads;},set summary(v){summary=v;},set feed(v){feed=v;},set failQueue(v){failQueue=v;},set failRead(v){failRead=v;},set session(v){session=v;}};
}
test('visible bell distinguishes backend unread and due alert count; read-all never clears work',async()=>{
  const f=fixture();await f.api.loadNotifications9();await f.api.loadLeadActionNotification9();
  let html=f.api.renderNotificationControl9();
  assert.match(html,/7 unread, 5 lead alerts/); assert.match(html,/>5 due</);assert.match(html,/>2<\/strong><span>Overdue/); assert.match(html,/>3<\/strong><span>Due soon/);
  assert.match(html,/2 Hot\/Very Hot leads due or overdue/);
  assert.match(html,/Overdue &lt;script&gt;/);assert.doesNotMatch(html,/<script>/);
  const readAll=f.button('[data-notification-read-all]',{});await readAll.callback({stopPropagation(){}});
  html=f.api.renderNotificationControl9();assert.match(html,/0 unread, 5 lead alerts/);assert.match(html,/>5 due</);
  assert.equal(f.queueCalls,1,'read-all must not fetch or reset the separate work counter');
});
test('invalid/partial queue response and failed source are unavailable, never invented zero',async()=>{
  const f=fixture();f.summary={...actionCounts(),needsAction:99};await f.api.loadLeadActionNotification9();
  let html=f.api.renderNotificationControl9();assert.match(html,/Lead action count unavailable/);assert.doesNotMatch(html,/0 lead alerts/);
  f.summary=actionCounts();await f.api.loadLeadActionNotification9({force:true});assert.match(f.api.renderNotificationControl9(),/5 lead alerts/);
  f.failQueue=true;await f.api.loadLeadActionNotification9({force:true});html=f.api.renderNotificationControl9();assert.match(html,/Lead action count unavailable/);assert.doesNotMatch(html,/>5 due</);
});
test('queue polling is throttled; changed session and non-sales role cannot see old account details',async()=>{
  const f=fixture();await f.api.loadLeadActionNotification9();await f.api.loadLeadActionNotification9();assert.equal(f.queueCalls,1);
  await f.api.loadNotifications9();f.session='account-b';f.ctx.state.authUser={id:'user-b'};
  assert.doesNotMatch(f.api.renderNotificationControl9(),/5 lead alerts|Overdue &lt;script&gt;|7 unread/);
  f.ctx.state.role='HR';await f.api.loadLeadActionNotification9();assert.equal(f.queueCalls,1);assert.doesNotMatch(f.api.renderNotificationControl9(),/Lead action required/);
});
test('late queue response from a previous signed-in account cannot replace the current count',async()=>{
  const f=fixture();let resolveOld;const oldPromise=new Promise(resolve=>{resolveOld=resolve;});let request=0;
  f.ctx.apiFetch=async()=>++request===1?oldPromise:{data:{summary:actionCounts(7,3,2)}};
  const old=f.api.loadLeadActionNotification9();f.session='account-b';f.ctx.state.authUser={id:'user-b'};
  await f.api.loadLeadActionNotification9();assert.match(f.api.renderNotificationControl9(),/10 lead alerts/);
  resolveOld({data:{summary:actionCounts(2,3,5)}});await old;
  assert.match(f.api.renderNotificationControl9(),/10 lead alerts/);assert.doesNotMatch(f.api.renderNotificationControl9(),/5 lead alerts/);
});
test('durable actionable alert opens exact authorized lead only after read succeeds',async()=>{
  const f=fixture();await f.api.loadNotifications9();
  const btn=f.button('[data-notification-read]',{notificationRead:'alert-1'});await btn.callback({stopPropagation(){}});
  assert.equal(f.reads,1);assert.equal(f.opens.length,1);assert.equal(f.opens[0].leadId,'lead-1');assert.equal(f.opens[0].assignmentId,'epoch-1');assert.equal(f.opens[0].state,'overdue_untouched');assert.equal(f.nav.length,0);
  const stale=fixture();await stale.api.loadNotifications9();stale.failRead=true;await stale.button('[data-notification-read]',{notificationRead:'alert-1'}).callback({stopPropagation(){}});
  assert.equal(stale.opens.length,0);assert.equal(stale.nav.length,0);
});
test('no action link for resolved alert; legacy lead notification targets My Leads for sales agent',async()=>{
  const f=fixture();f.feed=[{...alert,action_required:false}];await f.api.loadNotifications9();await f.button('[data-notification-read]',{notificationRead:'alert-1'}).callback({stopPropagation(){}});
  assert.equal(f.opens.length,0);assert.equal(f.nav.length,0);
  assert.equal(f.api.notificationScreen9({event_type:'new_lead_assigned'}),'my-leads');
  f.ctx.state.role='SALES_MANAGER';assert.equal(f.api.notificationScreen9({event_type:'new_lead_assigned'}),'leads');
});
test('both runtime layouts render shared restored bell and successful business mutations invalidate action queue',()=>{
  assert.match(source,/\$\{renderNotificationControl9\(\)\}/);
  assert.match(read('frontend/module9-settings-account-runtime.js'),/\$\{renderNotificationControl9\(\)\}/);
  const css=read('frontend/aureum-design-system.css');assert.match(css,/\.app-shell \.topbar \.notification-wrap\s*\{\s*display:block/);assert.doesNotMatch(css,/\.app-shell \.topbar \.notification-wrap\s*\{\s*display:\s*none/);
  assert.match(read('frontend/app-shell.js'),/new CustomEvent\('aureum:lead-action-changed'\)/);
  assert.match(read('frontend/index.html'),/lead-action-center\.css\?v=20261230-2/);
});
