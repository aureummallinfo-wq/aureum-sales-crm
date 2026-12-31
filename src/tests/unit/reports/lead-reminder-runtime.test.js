'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {leadReminderPolicy,startLeadReminderRuntime}=require('../../../../backend/lead-reminder-runtime');
const {createLeadReminderFeed}=require('../../../../backend/lead-alert-notification-feed');
const {createPostgresSql}=require('../../../../backend/db/sql-client');

test('reminders are explicitly gated, independently controlled and use a single isolated worker connection',async()=>{
  assert.deepEqual(leadReminderPolicy({}),{response:false,attention:false});
  assert.deepEqual(leadReminderPolicy({CRM_LEAD_RESPONSE_ALERTS_ENABLED:'TRUE',CRM_LEAD_ATTENTION_ALERTS_ENABLED:'true'}),{response:false,attention:true});
  assert.deepEqual(leadReminderPolicy({CRM_LEAD_RESPONSE_ALERTS_ENABLED:'true',CRM_LEAD_ATTENTION_ALERTS_ENABLED:'true'}),{response:true,attention:true});
  const sql=createPostgresSql('postgres://fixture:fixture@127.0.0.1:9/fixture',{workload:'crm-oltp',isolatedWorker:true});
  assert.equal(sql.pool.options.max,1);
  assert.equal(sql.pool.options.connectionTimeoutMillis,2000);
  assert.equal(sql.pool.options.application_name,'crm-lead-reminder-worker');
  await sql.end();
});

test('runtime serializes both workloads, independently advances cursors, retries failures, and caps writes',async()=>{
  const calls=[],errors=[],metrics=[];
  let scope='w1',count=0;
  const worker=startLeadReminderRuntime({
    policy:{response:true,attention:true},
    loadContext:async()=>({sql:{},workspaceId:scope}),
    runResponse:async(_,opts)=>{
      calls.push(['r',opts.workspaceId,opts.cursor,opts.limit,opts.scanLimit]);
      if(++count===2)throw Object.assign(new Error('timeout'),{code:'57014'});
      return {created:2,scanned:250,nextCursor:'r'+count};
    },
    runAttention:async(_,opts)=>{
      calls.push(['a',opts.workspaceId,opts.cursor,opts.limit,opts.writeLimit]);
      if(count===3)throw new Error('legacy unavailable');
      return {created:1,scanned:250,nextCursor:'a'+count};
    },
    onError:(kind,error)=>errors.push([kind,error.message]),
    onTick:(kind,stats)=>metrics.push([kind,stats])
  });
  try{
    await worker.ready;await worker.tick();await worker.tick();await worker.tick();
    scope='w2';await worker.tick();
    assert.deepEqual(calls,[
      ['r','w1',null,25,250],['a','w1',null,250,10],
      ['r','w1','r1',25,250],['r','w1','r1',25,250],['a','w1','a1',250,10],
      ['r','w1','r3',25,250],['r','w2',null,25,250],['a','w2',null,250,10]
    ]);
    assert.deepEqual(errors,[['response','timeout'],['attention','legacy unavailable']]);
    assert.ok(metrics.every(([,x])=>!Object.hasOwn(x,'nextCursor')&&Object.keys(x).every(k=>['created','scanned','skipped','failed','durationMs'].includes(k))));
    assert.ok(metrics.some(([kind,x])=>kind==='response'&&x.failed));
    assert.ok(metrics.some(([kind,x])=>kind==='attention'&&x.failed));
  }finally{worker.stop();}
});

test('disabled reminder workload does not run while separately enabled one still works',async()=>{
  let response=0,attention=0;
  const worker=startLeadReminderRuntime({
    policy:{response:false,attention:true},loadContext:async()=>({sql:{},workspaceId:'w'}),
    runResponse:async()=>{response++;},runAttention:async()=>{attention++;return {created:0,nextCursor:null};}
  });
  try{await worker.ready;await worker.tick();await worker.tick();assert.equal(response,0);assert.equal(attention,2);}
  finally{worker.stop();}
});

test('notification feed contains only exact current-authorized kinds, handles reminder failure independently, fails closed on mark',async()=>{
  let rows=[],lookupError=false;
  const calls=[],errors=[];
  const sql={pool:{connect(){}},query:async(statement,params)=>{
    calls.push([statement,params]);
    if(lookupError)throw Error('database unavailable');
    return rows;
  }};
  const scope={workspaceId:'workspace',userId:'agent'};
  const feed=createLeadReminderFeed(sql,{onError:(kind)=>errors.push(kind),handlers:{
    lead_assignment_response:{list:async()=>{throw Error('timeout');},mark:async(_,opts)=>{assert.equal(opts.workspaceId,'workspace');return false;}},
    lead_attention:{list:async(_,opts)=>{assert.deepEqual(opts,scope);return [{id:'validated'}];},
      mark:async(_,opts)=>{assert.deepEqual(opts,{...scope,identifier:'id'});return true;}}
  }});
  assert.deepEqual(await feed.list(scope),[]);
  assert.equal(calls.length,1,'no durable candidates means no action validation');
  rows=[{related_entity_type:'lead_assignment_response'},{related_entity_type:'lead_attention'},{related_entity_type:'malformed'}];
  assert.deepEqual(await feed.list(scope),[{id:'validated'}]);
  assert.deepEqual(errors,['lead_assignment_response']);
  await feed.list(scope);assert.deepEqual(errors,['lead_assignment_response'],'rate-limited log');
  assert.equal(await feed.mark({...scope,identifier:'id'}),false,'ambiguous matches rejected');
  rows=[{related_entity_type:'lead_attention'}];
  assert.equal(await feed.mark({...scope,identifier:'id'}),true);
  assert.match(calls.at(-1)[0],/user_id=\$1/);
  rows=[{related_entity_type:'lead_assignment_response'}];
  assert.equal(await feed.mark({...scope,identifier:'id'}),false);
  lookupError=true;assert.deepEqual(await feed.list(scope),[]);
  await assert.rejects(feed.mark({...scope,identifier:'id'}),/database unavailable/);
});
