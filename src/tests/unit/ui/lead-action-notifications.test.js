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
const alert={id:'alert-1',event_type:'lead_response_overdue',related_entity_type:'lead_assignment_response',title:'Overdue <script>',message:'Response required',created_at:'2026-12-30T10:00:00Z',is_read:false,lead_id:'lead-1',assignment_id:'epoch-1',action_required:true};
function fixture(){
  let session='account-a',feed=[{...alert}],unread=7,failFeed=false,failRead=false,reads=0,allowLead=true,canOpen=true;
  let interval;
  const calls=[],opens=[],nav=[],toasts=[],events=new Map();
  const state={role:'SALES_AGENT',authUser:{id:'user-a'},screen:'dashboard',drawer:null,notificationOpen:true,notificationFilter:'all',notificationHydrated:false,notificationDisplayLimit:20,notificationsData:[],notificationsUnread:0};
  const ctx={state,notificationFeedSession9:null,notificationFeedRequest9:0,notificationFeedFailed9:false,notificationPollSession9:null,notificationMutationTimer9:null,
    portalSessionKey:()=>session,canAccess:s=>allowLead||s!=='my-leads',AureumUI:{escape:v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')},icons:{bell:'<svg></svg>'},
    document:{querySelector:()=>null,hidden:false,addEventListener:(key,cb)=>events.set(key,cb)},window:{clearInterval(){},clearTimeout, setInterval(cb){interval=cb;return 1;},setTimeout,addEventListener:(key,cb)=>events.set(key,cb)},
    navigate:s=>{nav.push(s);state.screen=s;state.drawer=null;},openLead:async(id,opts)=>{opens.push({id,opts});return canOpen;},showToast:s=>toasts.push(s),
    apiFetch:async(p,o)=>{calls.push([p,o]);if(p==='/api/notifications/read-all'){unread=0;feed=feed.map(x=>({...x,is_read:true}));return{};}if(p.endsWith('/read')){reads++;if(failRead)throw Error('superseded');return{};}if(p==='/api/notifications'){if(failFeed)throw Error('offline');return{data:feed,unread};}throw Error('unexpected route '+p);}};
  const api=vm.runInNewContext(implementation+'\n({renderNotificationControl9,loadNotifications9,bindNotifications9,notificationScreen9,stopNotificationPolling9,ensureNotificationPolling9})',ctx);
  const button=(selector,dataset)=>{const el={dataset,disabled:false,addEventListener(type,cb){this.callback=cb;}};api.bindNotifications9({querySelectorAll:q=>q===selector?[el]:[]});return el;};
  return {api,ctx,calls,opens,nav,toasts,button,events,poll:()=>interval?.(),get reads(){return reads;},set feed(v){feed=v;},set failFeed(v){failFeed=v;},set failRead(v){failRead=v;},set session(v){session=v;},set allowLead(v){allowLead=v;},set canOpen(v){canOpen=v;}};
}
const actionUI=/Lead action required|Open queue|unknown assignment histories|lead alerts|notification-work-count|notification-action-center/;
test('ordinary bell shows unread feed and a read reminder remains available without an ART queue',async()=>{
  const f=fixture();await f.api.loadNotifications9();
  let html=f.api.renderNotificationControl9();
  assert.match(html,/7 unread/);assert.match(html,/Open lead/);assert.match(html,/notification-reminder-indicator/);assert.match(html,/lead reminders pending/);assert.doesNotMatch(html,actionUI);
  assert.match(html,/Overdue &lt;script&gt;/);assert.doesNotMatch(html,/<script>/);
  const readAll=f.button('[data-notification-read-all]',{});await readAll.callback({stopPropagation(){}});
  html=f.api.renderNotificationControl9();assert.match(html,/0 unread/);assert.match(html,/Open lead/);assert.match(html,/notification-reminder-indicator/);assert.match(html,/lead reminders pending/);assert.doesNotMatch(html,actionUI);
  assert.deepEqual(f.calls.map(([url])=>url),['/api/notifications','/api/notifications/read-all','/api/notifications']);
});
test('a read reminder retains the bell indicator until actual work or authorization changes',async()=>{
  const f=fixture();f.feed=[{...alert,is_read:true}];await f.api.loadNotifications9();
  assert.match(f.api.renderNotificationControl9(),/notification-reminder-indicator/);
  f.feed=[{...alert,is_read:true,action_required:false}];await f.api.loadNotifications9();
  let html=f.api.renderNotificationControl9();assert.doesNotMatch(html,/notification-reminder-indicator|lead reminders pending|Action pending/);
  f.feed=[{...alert,is_read:true}];await f.api.loadNotifications9();
  f.session='different-account';assert.doesNotMatch(f.api.renderNotificationControl9(),/notification-reminder-indicator|lead reminders pending|Action pending/);
});
test('legacy untimed operational reminder has the same exact authorization and only belongs in the Lead reminders filter',async()=>{
  const f=fixture();const attention={id:'attention-1',event_type:'lead_needs_attention',related_entity_type:'lead_attention',title:'Lead needs attention',message:'Please work on this lead.',created_at:alert.created_at,is_read:true,lead_id:'legacy-public-id',action_required:true};
  f.feed=[attention,{...alert,id:'unrelated',event_type:'task_assigned',related_entity_type:'task'}];
  f.ctx.state.notificationFilter='lead-response';await f.api.loadNotifications9();
  const html=f.api.renderNotificationControl9();assert.match(html,/Lead needs attention/);assert.match(html,/Action pending · Open lead/);assert.match(html,/notification-reminder-indicator/);assert.doesNotMatch(html,/Overdue &lt;script&gt;|ART|24.hour/);
  await f.button('[data-notification-read]',{notificationRead:attention.id}).callback({stopPropagation(){}});
  assert.equal(f.reads,1,'already-read action reminders still require the scoped read endpoint');
  assert.deepEqual(f.nav,['my-leads']);assert.equal(f.opens[0].id,attention.lead_id);assert.equal(f.opens[0].opts.force,true);
  const stale=fixture();stale.feed=[attention];stale.failRead=true;await stale.api.loadNotifications9();await stale.button('[data-notification-read]',{notificationRead:attention.id}).callback({stopPropagation(){}});
  assert.equal(stale.opens.length,0);
  const wrongType=fixture();wrongType.feed=[{...attention,related_entity_type:'lead_assignment_response'}];await wrongType.api.loadNotifications9();assert.doesNotMatch(wrongType.api.renderNotificationControl9(),/notification-reminder-indicator|Open lead/);
});
test('failed feed is explicitly unavailable and cannot show invented zero or old account content',async()=>{
  const f=fixture();await f.api.loadNotifications9();f.failFeed=true;await f.api.loadNotifications9();
  const html=f.api.renderNotificationControl9();assert.match(html,/Notifications unavailable/);assert.doesNotMatch(html,/0 unread|Overdue &lt;script&gt;|notification-reminder-indicator|lead reminders pending/);
});
test('polling, focus and successful CRM mutations refresh only the scoped notification feed',async()=>{
  const f=fixture();f.api.ensureNotificationPolling9();await f.ctx.state.notificationLoading;
  f.poll();await f.ctx.state.notificationLoading;
  f.events.get('focus')();await f.ctx.state.notificationLoading;
  f.events.get('visibilitychange')();await f.ctx.state.notificationLoading;
  f.events.get('aureum:lead-action-changed')();await new Promise(resolve=>setTimeout(resolve,300));
  assert.equal(f.calls.length,5);assert.ok(f.calls.every(([url])=>url==='/api/notifications'));
  f.api.stopNotificationPolling9();assert.doesNotMatch(f.api.renderNotificationControl9(),/Overdue &lt;script&gt;/);
});
test('late notification feed from a previous signed-in account cannot replace current notifications',async()=>{
  const f=fixture();let resolveOld;const oldPromise=new Promise(resolve=>{resolveOld=resolve;});let request=0;
  f.ctx.apiFetch=async()=>++request===1?oldPromise:{data:[{...alert,id:'account-b-alert',title:'Current account'}],unread:1};
  const old=f.api.loadNotifications9();f.session='account-b';f.ctx.state.authUser={id:'user-b'};
  await f.api.loadNotifications9();assert.match(f.api.renderNotificationControl9(),/Current account/);
  resolveOld({data:[alert],unread:7});await old;
  assert.match(f.api.renderNotificationControl9(),/Current account/);assert.doesNotMatch(f.api.renderNotificationControl9(),/Overdue &lt;script&gt;|7 unread/);
});
test('durable reminder opens exact lead in My Leads only after read succeeds and forces authorization',async()=>{
  const f=fixture();await f.api.loadNotifications9();
  const btn=f.button('[data-notification-read]',{notificationRead:'alert-1'});await btn.callback({stopPropagation(){}});
  assert.equal(f.reads,1);assert.equal(f.opens.length,1);assert.equal(f.opens[0].id,'lead-1');assert.equal(f.opens[0].opts.force,true);assert.deepEqual(f.nav,['my-leads']);
  assert.equal(f.ctx.state.notificationOpen,false);
  const stale=fixture();await stale.api.loadNotifications9();stale.failRead=true;await stale.button('[data-notification-read]',{notificationRead:'alert-1'}).callback({stopPropagation(){}});
  assert.equal(stale.opens.length,0);assert.equal(stale.nav.length,0);
  const denied=fixture();denied.allowLead=false;await denied.api.loadNotifications9();await denied.button('[data-notification-read]',{notificationRead:'alert-1'}).callback({stopPropagation(){}});
  assert.equal(denied.opens.length,0);assert.equal(denied.nav.length,0);
  const noLongerOwned=fixture();noLongerOwned.canOpen=false;await noLongerOwned.api.loadNotifications9();await noLongerOwned.button('[data-notification-read]',{notificationRead:'alert-1'}).callback({stopPropagation(){}});
  assert.ok(noLongerOwned.ctx.state.notificationOpen,'server-denied detail does not imply a successful link');
});
test('resolved reminder is not a link; ordinary lead notifications preserve role navigation',async()=>{
  const f=fixture();f.feed=[{...alert,action_required:false}];await f.api.loadNotifications9();assert.doesNotMatch(f.api.renderNotificationControl9(),/Open lead/);await f.button('[data-notification-read]',{notificationRead:'alert-1'}).callback({stopPropagation(){}});
  assert.equal(f.opens.length,0);assert.equal(f.nav.length,0);
  assert.equal(f.api.notificationScreen9({event_type:'new_lead_assigned'}),'my-leads');
  f.ctx.state.role='SALES_MANAGER';assert.equal(f.api.notificationScreen9({event_type:'new_lead_assigned'}),'leads');assert.equal(f.api.notificationScreen9(alert),'leads');
});
test('fresh durable reminders can toast while the user is not editing or viewing the bell',async()=>{
  const f=fixture();f.feed=[];f.ctx.state.notificationOpen=false;await f.api.loadNotifications9();
  f.feed=[alert];await f.api.loadNotifications9();assert.deepEqual(f.toasts,['Overdue <script>: Response required']);
  f.ctx.state.drawer='lead';f.feed=[alert,{...alert,id:'alert-2',title:'New reminder'}];await f.api.loadNotifications9();assert.equal(f.toasts.length,1);
});
test('both layouts retain shared bell; no non-report registries or bell use the ART action queue',()=>{
  assert.match(source,/\$\{renderNotificationControl9\(\)\}/);
  assert.match(read('frontend/module9-settings-account-runtime.js'),/\$\{renderNotificationControl9\(\)\}/);
  const css=read('frontend/aureum-design-system.css');assert.match(css,/\.app-shell \.topbar \.notification-wrap\s*\{\s*display:block/);assert.doesNotMatch(css,/\.app-shell \.topbar \.notification-wrap\s*\{\s*display:\s*none/);
  for(const file of ['frontend/settings-system-enhancements.js','frontend/features/leads/leads-module.js','frontend/features/customers/customers-module.js','frontend/features/follow-ups/followups-module.js']){
    assert.doesNotMatch(read(file),/AureumLeadActionCenter|\/api\/leads\/action-(?:queue|states)|\/api\/follow-ups\/workload-exceptions/);
  }
  const shell=read('frontend/app-shell.js');assert.match(shell,/new CustomEvent\('aureum:lead-action-changed'\)/);
  assert.match(shell,/async function openLead\(id, \{ force = false \} = \{\}\)/);
  assert.match(shell,/apiFetch\(`\/api\/leads\/\$\{encodeURIComponent\(String\(id\)\)\}`, force \? \{ cacheTtl: 0, force: true \}/);
});

test('forced lead drawer rejects denied, wrong-identity and stale-session responses without marking them seen',async()=>{
  const shell=read('frontend/app-shell.js');
  const start=shell.indexOf('async function openLead('),end=shell.indexOf('function bind()',start);
  const build=reply=>{
    let session='user-a';const marks=[],calls=[];const state={leads:{items:[]},drawer:null};
    const ctx={state,window:{AureumSidebarBadges:{markLeadSeen:lead=>marks.push(lead)}},portalSessionKey:()=>session,render(){},profileLoadError:(error,id)=>({error:error.message,status:error.status,id}),apiFetch:(url,options)=>{calls.push({url,options});return reply();}};
    return {open:vm.runInNewContext(shell.slice(start,end)+'\nopenLead',ctx),state,marks,calls,set session(v){session=v;}};
  };
  const allowed=build(async()=>({data:{id:'mine/1',full_name:'Mine'}}));
  assert.equal(await allowed.open('mine/1',{force:true}),true);assert.equal(allowed.state.leadDetail.data.id,'mine/1');assert.equal(allowed.calls[0].url,'/api/leads/mine%2F1');assert.equal(allowed.calls[0].options.cacheTtl,0);assert.equal(allowed.calls[0].options.force,true);assert.equal(allowed.marks.length,1);
  const denied=build(async()=>{throw {status:403,message:'Forbidden'};});assert.equal(await denied.open('other',{force:true}),false);assert.equal(denied.state.leadDetail.status,403);assert.equal(denied.marks.length,0);
  const wrong=build(async()=>({data:{id:'other',full_name:'Wrong'}}));assert.equal(await wrong.open('mine',{force:true}),false);assert.equal(wrong.state.leadDetail.status,404);assert.equal(wrong.state.leadDetail.error,'Lead not found.');assert.equal(wrong.marks.length,0);assert.equal(wrong.state.leadDetail.data,undefined);
  let resolve;const pending=new Promise(r=>{resolve=r;});const stale=build(()=>pending);
  const opening=stale.open('mine',{force:true});stale.session='user-b';resolve({data:{id:'mine'}});assert.equal(await opening,false);assert.equal(stale.state.leadDetail,null);assert.equal(stale.marks.length,0);
});
