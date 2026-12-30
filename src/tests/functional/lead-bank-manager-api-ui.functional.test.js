'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {PGlite}=require('@electric-sql/pglite');
const {createRelationalApi}=require('../../../backend/db/relational-api');
const {createNeonRepository}=require('../../../backend/db/neon-repository');

test('Sales Manager can request source allocation, while API denies other roles and preserves import controls',async()=>{
  const calls=[];
  const repo={
    assignLeadBankCount:async(w,u,input)=>{calls.push({w,u,input});if(!u.team_id)throw new Error('LEAD_BANK_ASSIGN_FORBIDDEN');if(input.targetAgentId==='other-team')throw new Error('LEAD_BANK_TARGET_AGENT_FORBIDDEN');return {assignedCount:input.count};},
    listSocietySourceSummary:async(w,u)=>{calls.push({w,u,summary:true});if(!u.team_id&&u.role==='sales_manager')throw new Error('SOURCE_SUMMARY_FORBIDDEN');return {scope:'team_and_bank',tags:[],coverage:{}};},
    listLeadBankImportBatches:async()=>{throw new Error('unexpected batch access');}
  };
  const api=createRelationalApi({workspaceId:'workspace',repository:repo,json:(r,s,b)=>{r.status=s;r.body=b;return true;},safeText:(v,max)=>String(v||'').slice(0,max),readBody:async req=>req.body});
  const manager={id:'manager',role:'sales_manager',team_id:'team-a',screen_access:['lead-bank']};
  const send=async(user,method,url,body)=>{const res={};await api.handle({method,body},res,new URL(url,'http://test'),user);return res;};
  const body={target_agent_id:'same-team',count:1,idempotency_key:'manager-source-123',source_tag_key:'sui_gas_housing_society'};
  assert.equal((await send(manager,'POST','/api/lead-bank/assign-count',body)).status,201);
  assert.equal(calls[0].u,manager);assert.equal(calls[0].input.sourceTagKey,'sui_gas_housing_society');
  assert.equal((await send(manager,'POST','/api/lead-bank/assign-count',{...body,target_agent_id:'other-team'})).status,403);
  assert.equal((await send({...manager,team_id:null},'POST','/api/lead-bank/assign-count',body)).status,403);
  assert.equal((await send(manager,'GET','/api/lead-bank/source-tags/summary')).status,200);
  assert.equal((await send({...manager,team_id:null},'GET','/api/lead-bank/source-tags/summary')).status,403);
  assert.equal((await send(manager,'GET','/api/lead-bank/import-batches')).status,403);
  assert.equal((await send(manager,'POST','/api/lead-bank/import/preview',{})).status,403);
  assert.equal((await send(manager,'POST','/api/lead-bank/import/commit',{})).status,403);
  assert.equal((await send(manager,'POST','/api/lead-bank/import-batches/whatever/publish',{})).status,403);
  for(const role of ['sales_agent','project_manager','hr']) {
    const u={...manager,role};
    assert.equal((await send(u,'POST','/api/lead-bank/assign-count',body)).status,403);
    assert.equal((await send(u,'GET','/api/lead-bank/source-tags/summary')).status,403);
  }
});

test('Sales Manager sees allocation and scoped counts without import or publication controls',async()=>{
  const source=fs.readFileSync(path.resolve(__dirname,'../../../frontend/features/lead-bank/lead-bank-module.js'),'utf8');
  const state={role:'SALES_MANAGER',screen:'lead-bank'}; const endpoints=[];
  const summary={scope:'team_and_bank',tags:[{display_name:'Sui Gas Housing Society',total:9,claimed:1,assigned:1,owner_issues:0,available:1,under_review:7}],coverage:{eligible:9,unclassified:0}};
  const context={state,window:{},sessionStorage:{getItem:()=>null,removeItem(){},setItem(){}},document:{addEventListener(){}},pageHeader:()=>'',render(){},URLSearchParams,
    apiFetch:async url=>{endpoints.push(url);if(url==='/api/agents')return {data:[{id:'agent-a',role:'sales_agent',status:'active',teamId:'team-a',name:'Agent A'}]};if(url.endsWith('/summary'))return {data:summary};throw new Error(`unexpected ${url}`);}};
  vm.runInNewContext(source,context);await context.window.loadLeadBank();const html=context.window.renderLeadBank();
  assert.match(html,/data-lead-bank-assign-count/);assert.match(html,/Lead source/);assert.match(html,/Agent A/);assert.match(html,/Visible total/);assert.match(html,/workspace-wide/);
  const assertSourceTable=(markup,totalLabel)=>{
    const table=markup.match(/<div class="lead-bank-source-table-wrap">(<table>[\s\S]*?<\/table>)<\/div>/)?.[1] || '';
    assert.deepEqual([...table.matchAll(/<th scope="col">([^<]*)<\/th>/g)].map(m=>m[1]),['Source tag',totalLabel,'Claimed','Assigned now','Owner issues','Available']);
    assert.deepEqual([...table.matchAll(/<td>([^<]*)<\/td>/g)].map(m=>m[1]),['9','1','1','0','1']);
    assert.match(markup,/Totals include under-review records, which cannot be assigned\./);
    assert.equal(state.leadBank.sourceSummary.tags[0].under_review,7);
  };
  assertSourceTable(html,'Visible total');
  assert.doesNotMatch(html,/data-lead-bank-import-source|data-lead-bank-file|data-lead-bank-preview|Import batches/);
  assert.ok(endpoints.includes('/api/agents'));assert.ok(endpoints.includes('/api/lead-bank/source-tags/summary'));assert.ok(!endpoints.includes('/api/lead-bank/import-batches'));
  state.role='SUPER_ADMIN';summary.scope='workspace';assertSourceTable(context.window.renderLeadBank(),'Total');
  state.role='SALES_AGENT';assert.doesNotMatch(context.window.renderLeadBank(),/data-lead-bank-assign-count|Lead Bank source counts/);
});

test('manager and agent team identifiers fall back to same-workspace UUIDs when legacy ids are null',async t=>{
  const db=new PGlite();t.after(()=>db.close());
  const directory=path.resolve(__dirname,'../../../db/migrations');
  for(const n of ['002_production_crm_schema.sql','003_workspace_settings.sql'])
    await db.exec(fs.readFileSync(path.join(directory,n),'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;',''));
  const q=async(sql,params=[]) => (await db.query(sql,params)).rows;
  const repo=createNeonRepository({query:q});
  const w=(await q("INSERT INTO crm.workspaces(name) VALUES ('UUID team QA') RETURNING id"))[0].id;
  const teams=await q("INSERT INTO crm.teams(workspace_id,name) VALUES ($1,'Team A'),($1,'Team B') RETURNING id,name,legacy_id",[w]);
  const teamA=teams.find(x=>x.name==='Team A').id,teamB=teams.find(x=>x.name==='Team B').id;
  assert.ok(teams.every(x=>x.legacy_id===null));
  const people=await q("INSERT INTO crm.users(workspace_id,email,full_name,password_hash,role_key,team_id) VALUES ($1,'uuid-manager@example.test','Manager','hash','sales_manager',$2),($1,'uuid-agent@example.test','Same Team','hash','sales_agent',$2),($1,'uuid-other@example.test','Other Team','hash','sales_agent',$3) RETURNING id,email",[w,teamA,teamB]);
  const manager=people.find(x=>x.email==='uuid-manager@example.test');
  const byId=await repo.findUser(w,manager.id);assert.equal(byId.team_id,teamA);
  assert.equal((await repo.findUserByIdentifier(w,manager.email)).team_id,teamA);
  await repo.createSession({userId:manager.id,token:'uuid-manager-session',expiresAt:'2099-01-01T00:00:00Z'});
  const session=await repo.findSession('uuid-manager-session',w);assert.equal(session.team_id,teamA);
  const scoped=await repo.listUsers(w,session);
  assert.ok(scoped.some(x=>x.email==='uuid-agent@example.test'&&x.team_id===teamA));
  assert.ok(!scoped.some(x=>x.email==='uuid-other@example.test'));
  assert.deepEqual(await repo.listUsers(w,{...session,team_id:null}),[]);
  await q("UPDATE crm.teams SET legacy_id='legacy-team-a' WHERE id=$1",[teamA]);
  const legacySession=await repo.findSession('uuid-manager-session',w);
  assert.equal(legacySession.team_id,'legacy-team-a');
  const legacyScoped=await repo.listUsers(w,legacySession);
  assert.ok(legacyScoped.some(x=>x.email==='uuid-agent@example.test'&&x.team_id==='legacy-team-a'));
  assert.ok(!legacyScoped.some(x=>x.email==='uuid-other@example.test'));

  // A team legacy id colliding with another team's UUID is ambiguous: no team
  // records can be listed by resolving either side of that identifier.
  await q('UPDATE crm.teams SET legacy_id=$1 WHERE id=$2',[teamB,teamA]);
  assert.equal(await repo.resolveTeamId(w,teamB),null);
  const ambiguousTeamSession=await repo.findSession('uuid-manager-session',w);
  assert.equal(ambiguousTeamSession.team_id,teamB);
  assert.deepEqual(await repo.listUsers(w,ambiguousTeamSession),[]);
  await q("UPDATE crm.teams SET legacy_id='legacy-team-a' WHERE id=$1",[teamA]);

  // The authenticated manager's public id can collide with another user's
  // UUID. Source operations must use the session's verified db_id instead.
  const sameAgent=people.find(x=>x.email==='uuid-agent@example.test');
  const otherAgent=people.find(x=>x.email==='uuid-other@example.test');
  await q('UPDATE crm.users SET legacy_id=$1 WHERE id=$2',[otherAgent.id,manager.id]);
  const ambiguousActor=await repo.findSession('uuid-manager-session',w);
  assert.equal(ambiguousActor.id,otherAgent.id);assert.equal(ambiguousActor.db_id,manager.id);
  assert.equal(await repo.resolveUserId(w,otherAgent.id),null);
  const operations=[];
  const spyRepo=createNeonRepository({query:async(sql,params=[])=>{
    if(sql.includes('WITH eligible AS')) { operations.push({kind:'summary',params});return [{tags:[],coverage:{}}]; }
    if(sql.includes('SELECT crm.assign_lead_bank_count(')) { operations.push({kind:'assign',params});return [{result:{assignedCount:1}}]; }
    return q(sql,params);
  }});
  await spyRepo.listSocietySourceSummary(w,ambiguousActor);
  assert.equal(operations.find(x=>x.kind==='summary').params[1],teamA);
  await spyRepo.assignLeadBankCount(w,ambiguousActor,{targetAgentId:sameAgent.id,count:1,idempotencyKey:'actor-collision-key',sourceTagKey:'bahria_town_lahore'});
  assert.equal(operations.find(x=>x.kind==='assign').params[1],manager.id);
  await assert.rejects(spyRepo.assignLeadBankCount(w,{...ambiguousActor,db_id:null},{targetAgentId:sameAgent.id,count:1,idempotencyKey:'actor-collision-key',sourceTagKey:'bahria_town_lahore'}),/LEAD_BANK_ASSIGN_FORBIDDEN/);
  await assert.rejects(spyRepo.listSocietySourceSummary(w,{...ambiguousActor,db_id:otherAgent.id}),/SOURCE_SUMMARY_FORBIDDEN/);

  // A same-team target whose UUID is also another agent's legacy id is not
  // silently resolved to either account.
  await q('UPDATE crm.users SET legacy_id=NULL WHERE id=$1',[manager.id]);
  const sameTeamTarget=(await q("INSERT INTO crm.users(workspace_id,email,full_name,password_hash,role_key,team_id) VALUES ($1,'second-uuid-agent@example.test','Second Agent','hash','sales_agent',$2) RETURNING id",[w,teamA]))[0].id;
  await q('UPDATE crm.users SET legacy_id=$1 WHERE id=$2',[sameTeamTarget,sameAgent.id]);
  assert.equal(await repo.resolveUserId(w,sameTeamTarget),null);
  const cleanManager=await repo.findSession('uuid-manager-session',w);
  const before=operations.filter(x=>x.kind==='assign').length;
  await assert.rejects(spyRepo.assignLeadBankCount(w,cleanManager,{targetAgentId:sameTeamTarget,count:1,idempotencyKey:'target-collision-key',sourceTagKey:'bahria_town_lahore'}),/LEAD_BANK_TARGET_AGENT_REQUIRED/);
  assert.equal(operations.filter(x=>x.kind==='assign').length,before);
  const foreignW=(await q("INSERT INTO crm.workspaces(name) VALUES ('Foreign UUID workspace') RETURNING id"))[0].id;
  const foreignTeam=(await q("INSERT INTO crm.teams(workspace_id,name) VALUES ($1,'Foreign') RETURNING id",[foreignW]))[0].id;
  await q('UPDATE crm.users SET team_id=$1 WHERE id=$2',[foreignTeam,manager.id]);
  const foreignSession=await repo.findSession('uuid-manager-session',w);
  assert.equal(foreignSession.team_id,null);
  assert.deepEqual(await repo.listUsers(w,foreignSession),[]);
});
