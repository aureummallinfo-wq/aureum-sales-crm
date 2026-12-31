'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.resolve(__dirname,'../../../..');
const server=fs.readFileSync(path.join(root,'backend/crm-api-server.js'),'utf8');
const relational=fs.readFileSync(path.join(root,'backend/db/relational-api.js'),'utf8');
const neon=fs.readFileSync(path.join(root,'backend/db/neon-repository.js'),'utf8');

test('response notification mapper preserves current alert fields and strips raw customer/audit/actor data',()=>{
  const source=server.slice(server.indexOf('function notificationView(item)'),server.indexOf('\nconst WEBHOOK_SOURCE_TYPES',server.indexOf('function notificationView(item)')));
  const view=vm.runInNewContext(source+'\nnotificationView',{users:[{id:'actor-secret',full_name:'private-actor'}]});
  const item={id:'notification',event_type:'lead_response_overdue',title:'Lead response overdue',message:'Record follow-up',
    related_entity_type:'lead_assignment_response',related_entity_id:'assignment',dedupe_key:'dedupe',
    lead_id:'public-lead',assignment_id:'assignment',deadline_at:'deadline',assigned_at:'assignment-time',
    response_state:'overdue_untouched',action_required:true,is_read:true,created_at:'created',read_at:'read',
    actor_user_id:'actor-secret',lead_name:'private-customer',phone:'private-phone',email:'private-email',metadata:{private:'note'}};
  const mapped=JSON.parse(JSON.stringify(view(item)));
  for(const field of ['id','lead_id','assignment_id','deadline_at','assigned_at','response_state','action_required','is_read'])assert.equal(mapped[field],item[field],field);
  assert.equal(mapped.actor,'Aureum workspace');
  assert.ok(!JSON.stringify(mapped).includes('private-')&&!JSON.stringify(mapped).includes('actor-secret'));
  const legacy=JSON.parse(JSON.stringify(view({event_type:'follow_up_due',title:'Follow-up',actor_user_id:'actor-secret'})));
  assert.equal(legacy.actor,'private-actor','legacy mapper behavior retained');
});

test('actual relational notification-read route returns 404 for denied reads, 200 only on confirmed read',async()=>{
  const line=relational.split(/\r?\n/).find(l=>l.includes('const notification = pathname.match('));
  assert.ok(line,'relational route found');
  const handle=vm.runInNewContext('(async function({pathname,req,user,repository,workspaceId,json,res,unauthenticated}){'+line+'})',{});
  const run=async outcome=>{
    const arg={pathname:'/api/notifications/alert-uuid/read',req:{method:'PATCH'},user:{id:'agent'},workspaceId:'workspace',
      repository:{markNotificationRead:async(...args)=>{assert.deepEqual(args,['workspace','agent','alert-uuid']);return outcome;}},
      json:(_res,status,body)=>({status,body}),res:{}};
    return handle(arg);
  };
  assert.equal((await run(false)).status,404);assert.equal((await run(undefined)).status,404);assert.equal((await run(true)).status,200);
  const getLine=relational.split(/\r?\n/).find(l=>l.includes("pathname === '/api/notifications'"));
  assert.ok(getLine.includes('data.map(notificationView)'));
  assert.match(neon,/leadReminderFeed\.mark\(\{workspaceId:workspace,userId,identifier:key\}\)/);
  const feed=fs.readFileSync(path.join(root,'backend/lead-alert-notification-feed.js'),'utf8');
  assert.match(feed,/mark:markOpenResponseNotificationRead/);
  assert.match(feed,/mark:markOpenAttentionNotificationRead/);
  const fallback=neon.slice(neon.indexOf('async function markNotificationRead'),neon.indexOf('async function markAllNotificationsRead'));
  assert.match(fallback,/related_entity_type IS DISTINCT FROM 'lead_assignment_response'/);
  assert.match(fallback,/event_key NOT IN \('lead_response_due_soon','lead_response_overdue'\)/);
  assert.match(fallback,/related_entity_type IS DISTINCT FROM 'lead_attention'/);
  assert.match(fallback,/event_key IS DISTINCT FROM 'lead_needs_attention'/);
  const readAll=neon.slice(neon.indexOf('async function markAllNotificationsRead'),neon.indexOf('const webhookColumns'));
  assert.match(readAll,/UPDATE crm.notifications SET is_read=true/);
  assert.doesNotMatch(readAll,/lead_assignment_history|first_action_at|lead_activities/);
});
