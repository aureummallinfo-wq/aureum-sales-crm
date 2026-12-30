'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {startLeadResponseAlertWorker,generateLeadResponseAlerts,listOpenResponseNotifications}=require('../../../../backend/lead-response-alerts');

test('worker starts without request access, avoids overlap, retries after failure and stops',async()=>{
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  let contexts=0,calls=0,errors=0;
  const worker=startLeadResponseAlertWorker({
    loadContext:async()=>{contexts++;return {sql:{},workspaceId:'fixture'};},
    run:async()=>{calls++;if(calls===1)await gate;if(calls===2)throw new Error('fixture failure');return {created:1};},
    onError:()=>{errors++;}
  });
  try{
    assert.equal(contexts,1,'worker invoked on startup, no page request');
    assert.deepEqual(await worker.tick(),{skipped:true});
    release();
    assert.deepEqual(await worker.ready,{created:1});
    assert.deepEqual(await worker.tick(),{failed:true});
    assert.equal(errors,1);
    assert.deepEqual(await worker.tick(),{created:1});
    assert.equal(calls,3);
  }finally{worker.stop();}
  assert.deepEqual(await worker.tick(),{skipped:true});
  assert.equal(calls,3);
});

test('alert functions fail closed for nontransactional worker and read clients',async()=>{
  const id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  await assert.rejects(generateLeadResponseAlerts({query:async()=>[]},{workspaceId:id}),/transactional PostgreSQL/);
  assert.deepEqual(await listOpenResponseNotifications({query:async()=>{throw new Error('must not read');}},{workspaceId:id,userId:id}),[]);
  await assert.rejects(listOpenResponseNotifications({}, {workspaceId:'untrusted',userId:id}),/Valid workspace\/user ID/);
});
