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
    assert.deepEqual(await worker.tick(),{skipped:true,reason:'in_process_busy'});
    release();
    assert.deepEqual(await worker.ready,{created:1});
    assert.deepEqual(await worker.tick(),{failed:true});
    assert.equal(errors,1);
    assert.deepEqual(await worker.tick(),{created:1});
    assert.equal(calls,3);
  }finally{worker.stop();}
  assert.deepEqual(await worker.tick(),{skipped:true,reason:'stopped'});
  assert.equal(calls,3);
});

test('worker advances committed keyset cursors, retries same page on failure or cross-process contention, resets on workspace change',async()=>{
  const cursor='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  let workspaceId='workspace-a';
  const seen=[];
  const worker=startLeadResponseAlertWorker({
    loadContext:async()=>({sql:{},workspaceId}),scanLimit:25,limit:10,
    run:async(client,opts)=>{
      seen.push([opts.workspaceId,opts.cursor,opts.scanLimit,opts.limit]);
      if(seen.length===1)return {nextCursor:cursor};
      if(seen.length===2)throw new Error('failed page');
      if(seen.length===3)return {skipped:true,reason:'workspace_busy',nextCursor:null};
      return {nextCursor:null};
    }
  });
  try{
    assert.deepEqual(await worker.ready,{nextCursor:cursor});
    assert.deepEqual(await worker.tick(),{failed:true});
    assert.deepEqual(await worker.tick(),{skipped:true,reason:'workspace_busy',nextCursor:null});
    assert.deepEqual(await worker.tick(),{nextCursor:null});
    await worker.tick();
    workspaceId='workspace-b';await worker.tick();
    assert.deepEqual(seen,[
      ['workspace-a',null,25,10],['workspace-a',cursor,25,10],['workspace-a',cursor,25,10],
      ['workspace-a',cursor,25,10],['workspace-a',null,25,10],['workspace-b',null,25,10]
    ]);
  }finally{worker.stop();}
});

test('contended database advisory lock skips all alert work and releases the transaction',async()=>{
  const id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',queries=[];
  let released=false;
  const sql={pool:{connect:async()=>({
    async query(text){queries.push(text);return {rows:text.includes('pg_try_advisory_xact_lock')?[{acquired:false}]:[]};},
    release(){released=true;}
  })}};
  assert.deepEqual(await generateLeadResponseAlerts(sql,{workspaceId:id,cursor:id}),{
    created:0,dueSoon:0,overdue:0,scanned:0,nextCursor:id,skipped:true,reason:'workspace_busy'
  });
  assert.equal(queries.at(-1),'COMMIT');
  assert.ok(released);
  assert.ok(!queries.some(query=>query.includes('crm.leads')||query.includes('crm.notifications')));
});

test('alert functions fail closed for nontransactional worker and read clients',async()=>{
  const id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  await assert.rejects(generateLeadResponseAlerts({query:async()=>[]},{workspaceId:id}),/transactional PostgreSQL/);
  assert.deepEqual(await listOpenResponseNotifications({query:async()=>{throw new Error('must not read');}},{workspaceId:id,userId:id}),[]);
  await assert.rejects(listOpenResponseNotifications({}, {workspaceId:'untrusted',userId:id}),/Valid workspace\/user ID/);
});
