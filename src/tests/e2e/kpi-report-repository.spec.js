'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { createKpiReportRepository } = require('../../../backend/db/kpi-report-repository');

test('KPI factual projection on PostgreSQL schema is scoped, stable, canonical and read-only', async () => {
  const db = new PGlite();
  await db.waitReady;
  try {
    const schema = name => fs.readFileSync(path.resolve(__dirname, '../../../db/migrations', name), 'utf8');
    // pgcrypto's gen_random_uuid() is built into the PGlite PostgreSQL runtime.
    await db.exec(schema('002_production_crm_schema.sql').replace(/CREATE EXTENSION IF NOT EXISTS pgcrypto;/i, ''));
    await db.exec(schema('017_staff_positions.sql'));
    // The other lifecycle migration statements require previous production
    // deployment data/functions. Exercise the exact schema addition here.
    const closureColumn = schema('012_opportunity_closure.sql').match(/ALTER TABLE crm\.follow_ups ADD COLUMN IF NOT EXISTS cancelled_by_closure boolean NOT NULL DEFAULT false;/i);
    assert.ok(closureColumn);
    await db.exec(closureColumn[0]);
    await db.exec(schema('044_followup_command_receipts.sql'));

    const id = Object.fromEntries([
      'w1','w2','t1','t2','t3','new1','won1','new2','admin','hr','manager','project','a','b','other','inactive',
      'l1','l2','l3','l4','l5','l6','l7','customer','f1','f2','closedF','receipt','act1','actReplay',
      'actOther','actWrongTeam','actPriorTeam','actNowOutside','actTerminal','assignment','transition',
    ].map(key => [key, randomUUID()]));
    const q = (sql, params) => db.query(sql, params);
    for (const key of ['w1','w2']) await q("INSERT INTO crm.workspaces(id,legacy_id,name) VALUES($1,$2,$2)", [id[key], key]);
    for (const [key, ws] of [['t1','w1'],['t2','w1'],['t3','w2']]) {
      await q("INSERT INTO crm.teams(id,workspace_id,legacy_id,name) VALUES($1,$2,$3,$3)", [id[key],id[ws],key]);
    }
    for (const [key, ws, team, role] of [
      ['admin','w1',null,'super_admin'],['hr','w1',null,'hr'],['manager','w1','t1','sales_manager'],
      ['project','w1','t1','project_manager'],['a','w1','t1','sales_agent'],['b','w1','t2','sales_agent'],['other','w2','t3','sales_agent'],['inactive','w1','t1','sales_agent'],
    ]) await q("INSERT INTO crm.users(id,workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES($1,$2,$3,$4,$3,'private-hash',$5,$6)", [id[key],id[ws],key,key+'@example.invalid',role,team?id[team]:null]);
    await q("UPDATE crm.users SET status='inactive' WHERE id=$1",[id.inactive]);
    for (const [key,ws,name] of [['new1','w1','New'],['won1','w1','Closed Won'],['new2','w2','New']]) {
      await q("INSERT INTO crm.lead_statuses(id,workspace_id,name,slug) VALUES($1,$2,$3,$4)", [id[key],id[ws],name,key]);
    }
    for (const [key,ws,team,owner,status] of [
      ['l1','w1','t1','a','new1'],['l2','w1','t2','b','new1'],['l3','w1','t1',null,'new1'],
      ['l4','w1','t2',null,'new1'],['l5','w2','t3','other','new2'],['l6','w1','t1','a','won1'],
      ['l7','w1',null,null,'new1'],
    ]) await q("INSERT INTO crm.leads(id,workspace_id,legacy_id,full_name,email,phone,assigned_team_id,assigned_agent_id,status_id,created_at,received_at,updated_at) VALUES($1,$2,$3,'private-lead-name','private@invalid','private-phone',$4,$5,$6,'2026-12-01','2026-12-01','2026-12-01')", [id[key],id[ws],key,team?id[team]:null,owner?id[owner]:null,id[status]]);
    await q("INSERT INTO crm.lead_assignment_history(id,lead_id,to_agent_id,created_at) VALUES($1,$2,$3,'2026-12-02')", [id.assignment,id.l6,id.a]);
    await q("INSERT INTO crm.lead_status_history(id,lead_id,from_status_id,to_status_id,created_at) VALUES($1,$2,$3,$4,'2026-12-03')",[id.transition,id.l6,id.new1,id.won1]);
    for (const [f,lead,actor,team] of [['f1','l1','a','t1'],['f2','l1','a','t1'],['closedF','l6','a','t1']]) {
      await q("INSERT INTO crm.follow_ups(id,workspace_id,lead_id,assigned_agent_id,assigned_team_id,follow_up_type,due_at,status,metadata,created_at,updated_at) VALUES($1,$2,$3,$4,$5,'Meeting','2026-12-05','Pending',$6,'2026-12-03','2026-12-03')", [id[f],id.w1,id[lead],id[actor],id[team],JSON.stringify(f==='f2'?{consolidated_into:id.f1}:{next_task_type:'Meeting',next_task_subtype:'Meet Client',notes:'private-note'})]);
    }
    await q("INSERT INTO crm.follow_up_command_receipts(id,workspace_id,follow_up_id,actor_user_id,command_type,idempotency_key,request_hash,status,response_status,response_body,completed_at) VALUES($1,$2,$3,$4,'task_centre_save','private-unique-key',$5,'completed',200,'{}','2026-12-03')", [id.receipt,id.w1,id.f1,id.a,'a'.repeat(64)]);
    const task = { command_id:id.receipt, task_type:'Call',task_subtype:'Answered',task_outcome:'Connected',next_task_type:'Meeting',next_task_subtype:'Meet Client',notes:'private-note',evidence_ids:['private-image'],manager_remarks:'private-remark' };
    for (const [act,lead,agent,metadata] of [
      ['act1','l1','a',task],['actReplay','l1','a',task],
      ['actOther','l5','other',{task_type:'Call'}],['actWrongTeam','l2','b',{task_type:'Call'}],
      ['actTerminal','l6','a',{task_type:'Meeting',terminal_status:'Not Interested'}],
    ]) await q("INSERT INTO crm.lead_activities(id,lead_id,actor_user_id,activity_type,description,metadata,created_at) VALUES($1,$2,$3,'Call','private-description',$4,'2026-12-03')", [id[act],id[lead],id[agent],JSON.stringify(metadata)]);
    // Another team's historical performer worked a lead currently in the
    // manager's team within the first 24 hours. It counts as lead-owner work
    // without disclosing that performer's identity or attributing a call.
    await q("INSERT INTO crm.lead_activities(id,lead_id,actor_user_id,activity_type,description,metadata,created_at) VALUES($1,$2,$3,'Call','private-description',$4,'2026-12-01T05:00:00Z')", [id.actPriorTeam,id.l6,id.b,JSON.stringify({task_type:'Call',task_subtype:'Answered'})]);
    // The manager's own agent previously worked a lead now in another team.
    // Actor totals retain their partial status and must not include this row.
    await q("INSERT INTO crm.lead_activities(id,lead_id,actor_user_id,activity_type,description,metadata,created_at) VALUES($1,$2,$3,'Call','private-description',$4,'2026-12-02')", [id.actNowOutside,id.l2,id.a,JSON.stringify({task_type:'Call'})]);
    // This mirrored copy must never add an extra performed event.
    await q("INSERT INTO crm.follow_up_activities(follow_up_id,actor_user_id,activity_type,description,metadata,created_at) VALUES($1,$2,'Call','private-description',$3,'2026-12-03')", [id.f1,id.a,JSON.stringify(task)]);

    const statements = [];
    const client = { query: async (sql, params = []) => { statements.push(sql); return db.query(sql, params); }, release() {} };
    const sql = { query: async (...args) => (await client.query(...args)).rows, pool: { connect: async () => client } };
    const repo = createKpiReportRepository(sql);
    const range = { cutoffUtcExclusive:'2030-01-01T00:00:00.000Z',asOf:'2030-01-01T00:00:00.000Z' };
    const who = (key,role) => ({id:key,db_id:id[key],role,workspace_id:id.w1});
    const read = user => repo.loadFacts({workspaceId:id.w1,user,range});
    const manager = await read(who('manager','sales_manager'));
    assert.deepEqual(new Set(manager.leads.map(x=>x.id)),new Set([id.l1,id.l3,id.l6]));
    assert.deepEqual(new Set(manager.allowedAgentIds),new Set(['a','unassigned']));
    assert.equal(manager.events.length,3);
    assert.equal(manager.events.find(event=>event.id===id.actPriorTeam).actorId,null);
    assert.ok(!manager.events.some(event=>event.id===id.actNowOutside));
    assert.equal(manager.events.filter(e=>e.workEventId==='command:'+id.receipt).length,1);
    assert.equal(manager.plans.length,1);
    assert.equal(manager.currentPlans.length,1);
    assert.equal(manager.currentPlans[0].id,id.f1);
    assert.equal(manager.transitions[0].ownerId,'a');
    assert.equal(manager.availability.historicalPending,false);
    assert.equal(manager.availability.historicalLeadState,false);
    assert.equal(manager.availability.sales,false);
    assert.equal(manager.availability.targets,false);
    assert.equal(manager.availability.events,'partial');
    assert.equal(manager.availability.workEvents,true);
    assert.equal(manager.availability.currentLeadState,true);
    assert.equal(manager.availability.currentPending,true);
    assert.equal(manager.aggregateOnly,false);
    const serialized=JSON.stringify(manager);
    for(const secret of ['private-lead-name','private@invalid','private-phone','private-hash','private-description','private-note','private-image','private-remark','private-unique-key',id.l2,id.l4,id.l5,id.l7,id.b,id.actNowOutside]) assert.ok(!serialized.includes(secret),secret);
    const nonSnapshot = createKpiReportRepository({query:sql.query});
    const uncertain = await nonSnapshot.loadFacts({workspaceId:id.w1,user:who('manager','sales_manager'),range});
    assert.equal(uncertain.availability.workEvents,'partial');
    assert.equal(uncertain.availability.currentLeadState,'partial');
    assert.deepEqual(manager, await read(who('manager','sales_manager')), 'same range/facts produce same fingerprint');
    assert.deepEqual((await read(who('project','project_manager'))).leads,manager.leads);
    const admin = await read(who('admin','super_admin'));
    assert.equal(admin.leads.length,6);
    assert.ok(!admin.leads.some(x=>x.id===id.l5));
    const hr = await read(who('hr','hr'));
    assert.equal(hr.aggregateOnly,true);
    assert.deepEqual(hr.allowedAgentIds,[]);
    assert.equal(hr.leads.length,6);
    const personal = await read({...who('a','sales_agent'), screen_access:['company-data']});
    assert.deepEqual(personal.allowedAgentIds,['a']);
    assert.deepEqual(personal.agents.map(x=>x.id),['a']);
    assert.deepEqual(new Set(personal.leads.map(x=>x.id)),new Set([id.l1,id.l6]));
    assert.ok(personal.events.every(x=>x.actorId==='a'));
    for (const foreign of [id.l2,id.l3,id.l4,id.l5,id.l7,id.actPriorTeam,id.actNowOutside,id.b]) assert.ok(!JSON.stringify(personal).includes(foreign),foreign);
    assert.deepEqual(personal.currentPlans.map(x=>x.id),[id.f1]);
    await assert.rejects(()=>read({...who('manager','sales_manager'),workspace_id:id.w2}),e=>e.status===403);
    // Exercise the public route contract against the same real schema and
    // projection (no stubbed summary totals/evidence/export contents).
    const { createKpiReportApi } = require('../../../backend/kpi-report-api');
    const now = () => new Date('2026-12-21T13:00:00.000Z');
    const api = createKpiReportApi({
      repository: { loadKpiFacts: repo.loadFacts }, workspaceId: id.w1, now,
      json(res,status,body) { res.status=status; res.body=body; return true; },
      readBodyLimited: async req => req.body,
    });
    async function request(user, route, method='GET', body) {
      const res = {
        headers:{},setHeader(k,v){this.headers[k]=v;},writeHead(status,headers){this.status=status; Object.assign(this.headers,headers);},
        end(content){this.body=content;},
      };
      assert.equal(await api.handle({method,body},res,new URL(route,'https://example.invalid'),user),true);
      return res;
    }
    const managerUser=who('manager','sales_manager');
    const adminUser=who('admin','super_admin');
    const summaryRoute='/api/reports/kpi?startDate=2026-12-01&endDate=2026-12-21&dateRange=custom';
    const agentUser={...who('a','sales_agent'),screen_access:[]};
    const personalSummary=await request(agentUser,summaryRoute);
    assert.equal(personalSummary.status,200,JSON.stringify(personalSummary.body));
    assert.deepEqual(personalSummary.body.data.agents.map(a=>a.id),['a']);
    const personalSnapshot=personalSummary.body.data.snapshotId;
    for(const requested of ['b','unassigned','a,b']) {
      assert.equal((await request(agentUser,summaryRoute+'&agentIds='+requested)).status,403);
    }
    const personalEvidence='/api/reports/kpi/drill-down?snapshotId='+personalSnapshot+'&metric=total&agentId=';
    const personalAll=await request(agentUser,personalEvidence+'all');
    assert.equal(personalAll.status,200,JSON.stringify(personalAll.body));
    for(const deniedId of [id.l2,id.l3,id.l5,id.actPriorTeam,id.actNowOutside]) assert.ok(!JSON.stringify(personalAll.body).includes(deniedId));
    assert.equal((await request(agentUser,personalEvidence+'b')).status,403);
    const personalCsv=await request(agentUser,'/api/reports/kpi/export','POST',{snapshotId:personalSnapshot});
    assert.equal(personalCsv.status,200);
    assert.equal(personalCsv.body.split('\r\n').length,3,'header, self and own-only total');
    assert.equal((await request(who('b','sales_agent'),'/api/reports/kpi/export','POST',{snapshotId:personalSnapshot})).status,403);
    const summary=await request(managerUser,summaryRoute);
    assert.equal(summary.status,200,JSON.stringify(summary.body));
    const selected=summary.body.data;
    assert.equal(selected.range.asOf,now().toISOString());
    assert.equal(selected.range.startUtc,'2026-11-30T19:00:00.000Z');
    assert.equal(selected.range.cutoffUtcExclusive,now().toISOString());
    assert.equal(selected.totals.total.value,3);
    assert.equal(selected.totals.calling.value,1);
    assert.equal(selected.totals.calling.status,'partial');
    assert.equal(selected.charts.trend.reduce((sum, bucket)=>sum+bucket.metrics.calling,0),selected.totals.calling.value);
    assert.equal(selected.availability.workEvents,true);
    assert.equal(selected.availability.events,'partial');
    assert.equal(selected.totals.eligiblePool.value,3);
    assert.equal(selected.totals.workedInception.value,2);
    assert.equal(selected.totals.workedInception.status,'available');
    assert.equal(selected.totals.workedPct.status,'available');
    assert.ok(Math.abs(selected.totals.workedPct.value-200/3)<1e-8);
    assert.equal(selected.totals.art.status,'available');
    assert.equal(selected.totals.art.value,50);
    assert.equal(selected.totals.art.numerator,1);
    assert.equal(selected.totals.art.denominator,2);
    assert.equal(selected.rows.find(row=>row.agentId==='a').metrics.workedPct.value,100);
    assert.ok(!JSON.stringify(selected).includes(id.b));
    assert.equal(selected.totals.salesValue.status,'unavailable');
    assert.equal(selected.totals.salesValue.value,null);
    const historical=await request(managerUser,summaryRoute.replace('endDate=2026-12-21','endDate=2026-12-02'));
    assert.equal(historical.status,200);
    assert.equal(historical.body.data.totals.workedPct.status,'unavailable');
    assert.equal(historical.body.data.totals.workedPct.value,null);
    assert.equal(historical.body.data.totals.art.status,'unavailable');
    assert.equal(historical.body.data.totals.art.value,null);
    const art=await request(managerUser,'/api/reports/kpi/drill-down?snapshotId='+selected.snapshotId+'&metric=art&agentId=a');
    assert.equal(art.status,200);
    assert.equal(art.body.data.value,50);
    assert.equal(art.body.data.total,2);
    assert.ok(art.body.data.records.some(e=>e.leadId===id.l6&&e.agentId==='a'&&e.state==='within24h'));
    for(const secret of [id.b,id.actPriorTeam,id.actNowOutside,id.l2]) assert.ok(!JSON.stringify(art.body).includes(secret),secret);
    const drillRoute='/api/reports/kpi/drill-down?snapshotId='+selected.snapshotId+'&metric=calling&agentId=a';
    const drill=await request(managerUser,drillRoute);
    assert.equal(drill.status,200,JSON.stringify(drill.body));
    assert.equal(drill.body.data.value,selected.totals.calling.value);
    assert.equal(drill.body.data.total,1);
    assert.equal(drill.body.data.records[0].leadId,id.l1);
    assert.ok(!JSON.stringify(drill.body).includes('private-'));
    const exported=await request(managerUser,'/api/reports/kpi/export','POST',{snapshotId:selected.snapshotId});
    assert.equal(exported.status,200);
    assert.equal(exported.headers['X-Report-Snapshot-Id'],selected.snapshotId);
    assert.ok(exported.body.includes(selected.range.asOf));
    assert.ok(exported.body.includes('"Total"'));
    assert.ok(!exported.body.includes('private-'));
    assert.equal((await request(managerUser,drillRoute.replace('agentId=a','agentId=b'))).status,403);
    assert.equal((await request({...managerUser,workspace_id:id.w2},summaryRoute)).status,403);
    assert.equal((await request(adminUser,drillRoute)).status,403);
    const hrSummary=await request(who('hr','hr'),summaryRoute);
    assert.equal(hrSummary.status,200,JSON.stringify(hrSummary.body));
    assert.equal(hrSummary.body.data.totals.total.value,6);
    assert.equal(hrSummary.body.data.totals.calling.value,4);
    assert.deepEqual(hrSummary.body.data.rows,[]);
    assert.deepEqual(hrSummary.body.data.agents,[]);
    assert.deepEqual(hrSummary.body.data.charts.coverage,[]);
    assert.equal(hrSummary.body.data.canDrilldown,false);
    assert.equal((await request(who('hr','hr'),drillRoute)).status,403);
    // A changed source fact makes the old snapshot stale, not a silently
    // mixed view of yesterday's report and today's queue.
    await q("UPDATE crm.follow_ups SET due_at='2026-12-22' WHERE id=$1",[id.f1]);
    assert.equal((await request(managerUser,drillRoute)).status,409);
    await q("UPDATE crm.users SET screen_access='[]' WHERE id=$1",[id.manager]);
    await assert.rejects(()=>read(who('manager','sales_manager')),e=>e.status===403);
    assert.ok(statements.includes('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'));
    assert.ok(statements.includes('COMMIT'));
    assert.ok(statements.includes('ROLLBACK'));
    assert.ok(statements.every(sql=>!/\b(?:INSERT|UPDATE|DELETE|ALTER)\s+(?:INTO\s+|FROM\s+|TABLE\s+)?crm\./i.test(sql)));
  } finally {
    await db.close();
  }
});
