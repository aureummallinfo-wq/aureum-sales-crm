'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { createNeonRepository } = require('../../../backend/db/neon-repository');
const { createRelationalApi } = require('../../../backend/db/relational-api');
const statusPolicy = require('../../../frontend/shared/crm-status-tags');

async function fixture(t) {
  const db = new PGlite();
  t.after(() => db.close());
  const q = (statement, parameters=[]) => db.query(statement, parameters);
  const sql = { query: async (...args) => (await q(...args)).rows };
  const migration = name => fs.readFileSync(path.join(__dirname,'../../../db/migrations',name),'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;','');
  await db.exec(migration('002_production_crm_schema.sql'));
  await db.exec(migration('003_workspace_settings.sql'));
  const w1 = randomUUID(), w2 = randomUUID();
  await q("INSERT INTO crm.workspaces (id,legacy_id,name) VALUES ($1,'workspace_default','Synthetic workspace 1'),($2,'workspace_two','Synthetic workspace 2')", [w1,w2]);
  return { db,q,sql,w1,w2,migration,repository:createNeonRepository(sql) };
}

test('relational presence heartbeat updates only exact authenticated active user in their workspace', async t => {
  const {q,w1,w2,repository}=await fixture(t);
  const actor=randomUUID(), foreign=randomUUID(), collision=randomUUID(), inactive=randomUUID(), deleted=randomUUID(), locked=randomUUID();
  for(const [id,workspace,legacy,status,deletedAt,mustChange] of [
    [actor,w1,'shared','active',null,false], [foreign,w2,'shared','active',null,false],
    [collision,w1,actor,'active',null,false], [inactive,w1,'inactive','inactive',null,false],
    [deleted,w1,'deleted','active','2025-01-01',false], [locked,w1,'locked','active',null,true]
  ]) {
    await q(`INSERT INTO crm.users(id,workspace_id,legacy_id,full_name,email,password_hash,role_key,status,last_login_at,last_activity_at,deleted_at,must_change_password)
      VALUES ($1,$2,$3,'Synthetic user',$4,'synthetic-hash','sales_agent',$5,'2025-01-01','2025-01-01',$6,$7)`,[id,workspace,legacy,`${id}@example.invalid`,status,deletedAt,mustChange]);
  }
  const token='synthetic-presence-'+randomUUID();
  await repository.createSession({userId:actor,token,expiresAt:new Date(Date.now()+3600000).toISOString()});
  const session=await repository.findSession(token,w1);
  assert.equal(session.id,'shared');assert.equal(session.db_id,actor);assert.equal(session.workspace_id,w1);
  assert.equal(await repository.findSession(token,w2),null);
  const initialOtherUsers=(await q('SELECT id,last_activity_at FROM crm.users WHERE id <> $1 ORDER BY id',[actor])).rows;
  const updated=await repository.updateLastActivity(w1,session);
  assert.ok(updated);assert.equal(updated.db_id,actor);assert.equal(updated.id,'shared');assert.ok(Date.parse(updated.last_activity_at)>Date.parse('2025-01-01'));
  assert.equal(await repository.updateLastActivity(w2,session),null,'foreign workspace denied');
  assert.equal(await repository.updateLastActivity(w1,{...session,db_id:foreign}),null,'foreign DB ID denied');
  assert.equal(await repository.updateLastActivity(w1,{...session,db_id:collision}),null,'legacy/public identity mismatch denied');
  assert.equal(await repository.updateLastActivity(w1,{...session,id:collision}),null,'forged public identity denied');
  for(const [id,legacy] of [[inactive,'inactive'],[deleted,'deleted'],[locked,'locked']]){
    assert.equal(await repository.updateLastActivity(w1,{...session,db_id:id,id:legacy}),null,'unusable database account denied even with stale active actor');
  }
  const unchanged=(await q('SELECT id,last_activity_at FROM crm.users WHERE id <> $1 ORDER BY id',[actor])).rows;
  assert.equal(unchanged.length,5);
  assert.deepEqual(unchanged,initialOtherUsers,'unrelated users unchanged');

  const api=createRelationalApi({repository,workspaceId:w1,json:(res,status,payload)=>{res.status=status;res.payload=payload;return true;},readBodyLimited:async()=>({})});
  const heartbeat=async user=>{const res={};await api.handle({method:'POST'},res,new URL('https://fixture.invalid/api/presence/heartbeat'),user);return res;};
  assert.equal((await heartbeat(null)).status,401);
  assert.equal((await heartbeat({...session,workspace_id:w2})).status,403);
  assert.equal((await heartbeat({...session,db_id:foreign})).status,404);
  const response=await heartbeat(session);
  assert.equal(response.status,200);assert.equal(response.payload.data.userId,'shared');
  assert.equal(response.payload.data.presenceStatus,'Online');
  assert.ok(Date.parse(response.payload.data.lastActivityAt)>Date.parse('2025-01-01'));
});

test('customer status configuration reads preserve migrated slug rows and handle both unique identities idempotently', async t=>{
  const {db,q,sql,w1,w2,migration,repository}=await fixture(t);
  for(const file of ['008_customer_statuses.sql','009_shared_crm_status_tags.sql','011_expand_crm_status_tags.sql'])await db.exec(migration(file));
  const [before]=(await q("UPDATE crm.customer_statuses SET name='HOT',color='#123456',sort_order=81,is_default=false,is_active=false WHERE workspace_id=$1 AND slug='hot' RETURNING *",[w2])).rows;
  assert.equal(before.legacy_id,'crm-status-hot','actual migration has a different legacy ID than runtime seed');
  await q("DELETE FROM crm.customer_statuses WHERE workspace_id=$1 AND slug='cold'",[w2]);
  const [reserved]=(await q("INSERT INTO crm.customer_statuses(workspace_id,legacy_id,name,slug,is_default,is_active,color,sort_order) VALUES($1,'customer-status-cold','Historical status','historical-status',false,false,'#aabbcc',567) RETURNING *",[w2])).rows;
  const priorW1=(await q('SELECT * FROM crm.customer_statuses WHERE workspace_id=$1 ORDER BY id',[w1])).rows;
  // Separate repository instances simulate two cold workers, not just a
  // cached second call within the same instance.
  const second=createNeonRepository(sql);
  const [firstResult,secondResult]=await Promise.all([repository.listLeadConfiguration(w2,'customer-statuses'),second.listLeadConfiguration(w2,'customer-statuses')]);
  assert.deepEqual(firstResult,secondResult);
  assert.deepEqual(firstResult.map(row=>row.name),statusPolicy.values);
  const hot=firstResult.find(row=>row.name==='Hot');
  assert.equal(hot.id,before.id);assert.equal(hot.legacy_id,before.legacy_id);assert.equal(hot.color,before.color);
  assert.equal(hot.is_active,false);assert.equal(hot.sort_order,before.sort_order);assert.equal(hot.is_default,before.is_default);
  assert.deepEqual((await q('SELECT * FROM crm.customer_statuses WHERE id=$1',[before.id])).rows[0],before,'reading never rewrites the stored row');
  const cold=firstResult.find(row=>row.name==='Cold');
  assert.ok(cold.id);assert.equal(cold.legacy_id,null);assert.notEqual(cold.id,reserved.id);
  assert.deepEqual((await q('SELECT * FROM crm.customer_statuses WHERE id=$1',[reserved.id])).rows[0],reserved,'reserved legacy identity and history remain unchanged');
  const count=(await q("SELECT count(*)::int AS count FROM crm.customer_statuses WHERE workspace_id=$1 AND slug=ANY($2::text[])",[w2,statusPolicy.values.map(name=>name.toLowerCase().replace(/[^a-z0-9]+/g,'-'))])).rows[0].count;
  assert.equal(count,statusPolicy.values.length,'exactly one row for every approved slug');
  assert.deepEqual(await repository.listLeadConfiguration(w2,'customer-statuses'),firstResult);
  assert.deepEqual((await q('SELECT * FROM crm.customer_statuses WHERE workspace_id=$1 ORDER BY id',[w1])).rows,priorW1,'other tenant untouched');
});

test('standalone relational heartbeat never enqueues the legacy snapshot sync, including unauthenticated and stale actors', async t => {
  const {db,q,sql,w1,migration,repository}=await fixture(t);
  await db.exec(migration('010_request_rate_limits.sql'));
  const person=randomUUID(), token='synthetic-standalone-heartbeat-'+randomUUID();
  await q(`INSERT INTO crm.users(id,workspace_id,legacy_id,full_name,email,password_hash,role_key,status,last_login_at,last_activity_at)
    VALUES ($1,$2,'standalone-person','Synthetic user','standalone@example.invalid','synthetic-hash','sales_agent','active',now(),'2025-01-01')`,[person,w1]);
  await repository.createSession({userId:person,token,expiresAt:new Date(Date.now()+3600000).toISOString()});
  // Exercise the actual server handler with a disposable relational SQL
  // transport. No external connection or legacy import is performed.
  const keys=['NODE_ENV','DATABASE_URL','AUREUM_DATABASE_DRIVER','AUREUM_WORKSPACE_ID','AUREUM_PERSISTENCE','CRM_LEAD_RESPONSE_ALERTS_ENABLED'];
  const oldEnv=Object.fromEntries(keys.map(key=>[key,process.env[key]]));
  const fixtureUrl='postgresql://fixture:fixture@disposable.invalid/synthetic';
  Object.assign(process.env,{NODE_ENV:'test',DATABASE_URL:fixtureUrl,AUREUM_DATABASE_DRIVER:'postgres',AUREUM_WORKSPACE_ID:'workspace_default',AUREUM_PERSISTENCE:'0',CRM_LEAD_RESPONSE_ALERTS_ENABLED:'false'});
  const clientPath=require.resolve('../../../backend/db/sql-client');
  const syncPath=require.resolve('../../../backend/db/neon-state-sync');
  const apiPath=require.resolve('../../../backend/crm-api-server');
  const originalClient=require(clientPath),originalSync=require(syncPath);
  let compatibilitySyncs=0;
  const inProcess=(strings,...values)=>{let statement='';for(let i=0;i<strings.length;i++){statement+=strings[i];if(i<values.length)statement+='$'+(i+1);}return sql.query(statement,values);};
  inProcess.query=sql.query;
  inProcess.pool={connect:async()=>({query:q,release(){}})};
  require.cache[clientPath].exports={...originalClient,createPostgresSql(url,options){assert.equal(url,fixtureUrl);assert.deepEqual(options,{workload:'crm-oltp'});return inProcess;}};
  require.cache[syncPath].exports={...originalSync,syncCrmSnapshot(){compatibilitySyncs++;throw new Error('Heartbeat must not invoke a compatibility sync.');}};
  delete require.cache[apiPath];
  t.after(()=>{
    delete require.cache[apiPath];require.cache[clientPath].exports=originalClient;require.cache[syncPath].exports=originalSync;
    for(const key of keys){if(oldEnv[key]===undefined)delete process.env[key];else process.env[key]=oldEnv[key];}
  });
  const {requestHandler}=require(apiPath);
  async function heartbeat(cookie){
    const req={method:'POST',url:'/api/presence/heartbeat',headers:{host:'127.0.0.1',...(cookie?{cookie:`aureum_session=${cookie}`}:{})},socket:{remoteAddress:'127.0.0.1'}};
    const res={statusCode:200,headersSent:false,headers:{},setHeader(name,value){this.headers[name]=value;},getHeader(name){return this.headers[name];},writeHead(status,headers={}){this.statusCode=status;this.headersSent=true;Object.assign(this.headers,headers);},end(body){this.body=body;this.headersSent=true;}};
    await requestHandler(req,res);
    await new Promise(resolve=>setImmediate(resolve));
    return {status:res.statusCode,handled:req.__aureumRelationalHandled,payload:JSON.parse(String(res.body||'{}'))};
  }
  const success=await heartbeat(token);
  assert.equal(success.status,200);assert.equal(success.handled,true);assert.equal(success.payload.data.userId,'standalone-person');
  const unauthenticated=await heartbeat();
  assert.equal(unauthenticated.status,401);assert.equal(unauthenticated.handled,true);
  await q("UPDATE crm.users SET status='inactive' WHERE id=$1",[person]);
  const stale=await heartbeat(token);
  assert.ok([401,403,404].includes(stale.status));assert.equal(stale.handled,true);
  assert.equal(compatibilitySyncs,0,'relational heartbeat must not reconcile the legacy snapshot');
});
