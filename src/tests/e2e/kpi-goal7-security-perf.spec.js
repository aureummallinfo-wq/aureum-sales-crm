'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { PGlite } = require('@electric-sql/pglite');
const { createKpiReportRepository } = require('../../../backend/db/kpi-report-repository');
const { createKpiReportApi } = require('../../../backend/kpi-report-api');
const { createRelationalApi } = require('../../../backend/db/relational-api');

const json = (res,status,body) => { res.status=status;res.body=body;return true; };
async function request(api,user,route,method='GET',body) {
  const res={headers:{},setHeader(k,v){this.headers[k]=v;},
    writeHead(status,headers){this.status=status;Object.assign(this.headers,headers);},
    end(content){this.body=content;}};
  assert.notEqual(await api.handle({method,body},res,new URL(route,'https://synthetic.invalid'),user),false);
  return res;
}
const cells=line=>(line.match(/"(?:[^"]|"")*"/g)||[]).map(cell=>cell.slice(1,-1).replace(/""/g,'"'));

test('explicit KPI cannot be exported by the relational legacy handler',async()=>{
  // The forbidden route must not query any report facts (including legacy facts).
  const repository=new Proxy({}, {get(_target,key){if(key==='loadKpiFacts')return undefined;throw new Error('Unexpected legacy report read: '+String(key));}});
  const api=createRelationalApi({repository,workspaceId:'workspace-synthetic',json,
    readBody:async req=>req.body,readBodyLimited:async req=>req.body});
  const admin={id:'admin',role:'super_admin',workspace_id:'workspace-synthetic'};
  for(const [route,body] of [
    ['/api/reports/export',{reportSection:'kpi'}],
    ['/api/reports/export?reportSection=KPI',{}],
    ['/api/reports/export?reportSection=activity&reportSection=kpi',{reportSection:'activity'}]
  ]){
    const res=await request(api,admin,route,'POST',body);
    assert.equal(res.status,400,JSON.stringify(res.body));
    assert.equal(res.body.error.code,'KPI_SNAPSHOT_REQUIRED');
    assert.equal(res.headers['X-Report-Snapshot-Id'],undefined);
  }
});

test('local database-sized KPI: privacy, pagination, export, source revocation and bounded snapshot cost',async t=>{
  const db=new PGlite();
  await db.waitReady;
  try {
    const schema=name=>fs.readFileSync(path.resolve(__dirname,'../../../db/migrations',name),'utf8');
    await db.exec(schema('002_production_crm_schema.sql').replace(/CREATE EXTENSION IF NOT EXISTS pgcrypto;/i,''));
    await db.exec(schema('017_staff_positions.sql'));
    await db.exec(schema('012_opportunity_closure.sql').match(/ALTER TABLE crm.follow_ups ADD COLUMN IF NOT EXISTS cancelled_by_closure boolean NOT NULL DEFAULT false;/i)[0]);
    await db.exec(schema('044_followup_command_receipts.sql'));
    const q=(sql,params=[])=>db.query(sql,params);
    const id=Object.fromEntries(['w1','w2','team1','team2','new1','new2','admin','hr','foreign'].map(k=>[k,randomUUID()]));
    for(const key of ['w1','w2'])await q("INSERT INTO crm.workspaces(id,legacy_id,name) VALUES($1,$2,$2)",[id[key],key]);
    for(const [team,ws,status] of [['team1','w1','new1'],['team2','w2','new2']]){
      await q("INSERT INTO crm.teams(id,workspace_id,legacy_id,name) VALUES($1,$2,$3,$3)",[id[team],id[ws],team]);
      await q("INSERT INTO crm.lead_statuses(id,workspace_id,name,slug) VALUES($1,$2,'New',$3)",[id[status],id[ws],status]);
    }
    for(const [key,ws,role,team] of [['admin','w1','super_admin',null],['hr','w1','hr',null],['foreign','w2','sales_agent','team2']]){
      await q("INSERT INTO crm.users(id,workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES($1,$2,$3,$4,$3,'private-password-hash',$5,$6)",[id[key],id[ws],key,key+'@example.invalid',role,team?id[team]:null]);
    }
    await q("INSERT INTO crm.users(workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) SELECT $1,'agent-'||i,'agent-'||i||'@example.invalid',CASE WHEN i=1 THEN '=synthetic-formula' ELSE 'Synthetic agent '||i END,'private-password-hash','sales_agent',$2 FROM generate_series(1,16) AS s(i)",[id.w1,id.team1]);
    async function seed(first,last,callFirst,callLast){
      await q("INSERT INTO crm.leads(workspace_id,legacy_id,full_name,email,phone,assigned_team_id,assigned_agent_id,status_id,created_at,received_at,updated_at) SELECT $1,'lead-'||i,'private-lead-name','private@invalid','private-phone',$2,u.id,$3,'2026-12-01','2026-12-01','2026-12-01' FROM generate_series($4::int,$5::int) s(i) JOIN crm.users u ON u.workspace_id=$1 AND u.legacy_id='agent-'||(1+((i-1)%16))",[id.w1,id.team1,id.new1,first,last]);
      await q("INSERT INTO crm.lead_activities(lead_id,actor_user_id,activity_type,description,metadata,created_at) SELECT l.id,l.assigned_agent_id,'Call','private-description',jsonb_build_object('task_type','Call','task_subtype',CASE WHEN i%2=0 THEN 'Answered' ELSE 'No Answer' END,'task_outcome',CASE WHEN i%2=0 THEN 'Connected' ELSE 'No Answer' END,'notes','private-note'),'2026-12-02' FROM generate_series($2::int,$3::int) s(i) JOIN crm.leads l ON l.workspace_id=$1 AND l.legacy_id='lead-'||($4::int+((i-$2::int)%$5::int))",[id.w1,callFirst,callLast,first,last-first+1]);
    }
    await seed(1,912,1,2500);
    const alien=randomUUID();
    await q("INSERT INTO crm.leads(id,workspace_id,legacy_id,full_name,email,phone,assigned_team_id,assigned_agent_id,status_id,created_at,received_at,updated_at) VALUES($1,$2,'foreign-lead','foreign-private-name','alien@invalid','foreign-phone',$3,$4,$5,'2026-12-01','2026-12-01','2026-12-01')",[alien,id.w2,id.team2,id.foreign,id.new2]);
    await q("INSERT INTO crm.lead_activities(lead_id,actor_user_id,activity_type,description,metadata,created_at) VALUES($1,$2,'Call','foreign-private-description','{\"task_type\":\"Call\"}','2026-12-02')",[alien,id.foreign]);
    const statements=[];
    const client={query:async(sql,params=[])=>{statements.push(sql);return db.query(sql,params);},release(){}};
    const repository=createKpiReportRepository({query:async(...args)=>(await client.query(...args)).rows,pool:{connect:async()=>client}});
    let now=new Date('2026-12-21T14:00:00Z');
    const api=createKpiReportApi({repository:{loadKpiFacts:args=>repository.loadFacts(args)},workspaceId:id.w1,json,
      readBodyLimited:async req=>req.body,now:()=>now});
    const admin={id:'admin',db_id:id.admin,role:'super_admin',workspace_id:id.w1};
    const hr={id:'hr',db_id:id.hr,role:'hr',workspace_id:id.w1};
    const summaryRoute='/api/reports/kpi?dateRange=custom&startDate=2026-12-01&endDate=2026-12-21';
    const drill=(snap,extra='')=>'/api/reports/kpi/drill-down?snapshotId='+snap+'&metric=calling&agentId=all&pageSize=25'+extra;
    const exportRoute='/api/reports/kpi/export';
    const noPrivate=value=>{
      for(const secret of ['private-lead-name','private@invalid','private-phone','private-description','private-note','private-password-hash',id.w2,id.foreign,alien,'foreign-private-name','foreign-private-description','agent-1@example.invalid'])assert.ok(!String(value).includes(secret),secret);
    };
    const timed=async(label,user,route,method='GET',body)=>{
      const start=performance.now(),before=statements.length,res=await request(api,user,route,method,body);
      const elapsed=Math.round(performance.now()-start),segment=statements.slice(before);
      t.diagnostic(label+': '+elapsed+'ms, '+segment.length+' SQL statements, '+segment.filter(s=>/^SELECT/i.test(s)).length+' SELECTs, status '+res.status+', response '+Buffer.byteLength(typeof res.body==='string'?res.body:JSON.stringify(res.body))+' bytes');
      return res;
    };
    const summary=await timed('912 leads / 2,500 calls summary',admin,summaryRoute);
    assert.equal(summary.status,200,JSON.stringify(summary.body));
    const report=summary.body.data,snap=report.snapshotId;
    assert.equal(report.totals.total.value,912);
    assert.equal(report.totals.calling.value,2500);
    assert.equal(report.totals.connected.value,1250);
    assert.equal(report.totals.workedPct.value,100);
    assert.equal(report.totals.salesValue.status,'unavailable');
    assert.equal(report.rows.length,17);
    noPrivate(JSON.stringify(report));
    const first=await timed('First evidence page (25 of 2,500)',admin,drill(snap));
    assert.equal(first.status,200,JSON.stringify(first.body));
    assert.equal(first.body.data.total,2500);
    assert.equal(first.body.data.value,2500);
    assert.equal(first.body.data.records.length,25);
    const next=await timed('Second evidence page',admin,drill(snap,'&cursor='+first.body.data.nextCursor));
    assert.equal(next.status,200,JSON.stringify(next.body));
    assert.equal(next.body.data.records.length,25);
    const recordId=r=>r.eventId||r.id;
    assert.ok(first.body.data.records.every(r=>recordId(r)));
    assert.equal(new Set([...first.body.data.records,...next.body.data.records].map(recordId)).size,50);
    noPrivate(JSON.stringify(first.body));noPrivate(JSON.stringify(next.body));
    const beforeDeny=statements.length;
    const badPage=await request(api,admin,drill(snap).replace('pageSize=25','pageSize=51'));
    assert.equal(badPage.status,400);
    assert.equal((await request(api,{...admin,workspace_id:id.w2},drill(snap))).status,403);
    assert.equal((await request(api,hr,drill(snap))).status,403);
    assert.equal((await request(api,admin,drill(snap).replace('agentId=all','agentId=foreign'))).status,403);
    for(const extra of ['?startDate=2025-01-01','?snapshotId=invalid','?agentIds=agent-1&agentIds=agent-2']){
      const invalidExport=await request(api,admin,exportRoute+extra,'POST',{snapshotId:snap});
      assert.equal(invalidExport.status,400,JSON.stringify(invalidExport.body));
      assert.equal(invalidExport.body.error.code,'KPI_INVALID_FILTER');
      assert.equal(invalidExport.headers['X-Report-Snapshot-Id'],undefined);
    }
    assert.equal(statements.length,beforeDeny,'invalid filters, page and out-of-scope identity must not read the source');
    const exp=await timed('Matching CSV',admin,exportRoute,'POST',{snapshotId:snap});
    assert.equal(exp.status,200,JSON.stringify(exp.body));
    assert.equal(exp.headers['X-Report-Snapshot-Id'],snap);
    const csv=exp.body.split('\r\n').map(cells);
    assert.equal(csv.at(-1)[csv[0].findIndex(s=>s.endsWith('[calling]'))],'2500');
    assert.match(exp.body,/"'=synthetic-formula"/);
    noPrivate(exp.body);
    const hrSummary=await timed('HR company aggregate',hr,summaryRoute);
    assert.equal(hrSummary.status,200,JSON.stringify(hrSummary.body));
    assert.deepEqual(hrSummary.body.data.rows,[]);
    assert.deepEqual(hrSummary.body.data.agents,[]);
    const hrCsv=await request(api,hr,exportRoute,'POST',{snapshotId:hrSummary.body.data.snapshotId});
    assert.equal(hrCsv.status,200);assert.equal(hrCsv.body.split('\r\n').length,2);
    assert.ok(!hrCsv.body.includes('Synthetic agent'));
    const second=await request(api,admin,summaryRoute);
    assert.equal(second.status,200,JSON.stringify(second.body));
    await q("UPDATE crm.users SET must_change_password=true WHERE id=$1",[id.admin]);
    const revoked=await timed('DB password revocation (stale session) evidence',admin,drill(snap));
    assert.equal(revoked.status,403,JSON.stringify(revoked.body));
    assert.equal(revoked.body.error.code,'KPI_SCOPE_DENIED');
    const revokedExport=await timed('DB password revocation (stale session) export',admin,exportRoute,'POST',{snapshotId:second.body.data.snapshotId});
    assert.equal(revokedExport.status,403,JSON.stringify(revokedExport.body));
    assert.equal(revokedExport.headers['X-Report-Snapshot-Id'],undefined);
    await q("UPDATE crm.users SET must_change_password=false WHERE id=$1",[id.admin]);
    assert.equal((await request(api,admin,drill(snap))).status,409);
    const fresh=await request(api,admin,summaryRoute);
    assert.equal(fresh.status,200);
    now=new Date('2026-12-21T14:05:01Z');
    const expired=await request(api,admin,drill(fresh.body.data.snapshotId));
    assert.equal(expired.status,409);
    assert.equal(expired.body.error.code,'KPI_SNAPSHOT_EXPIRED');
    await seed(913,1400,2501,3800);
    const ceiling=await timed('1,400 leads / 3,800 calls',admin,summaryRoute);
    assert.equal(ceiling.status,200,JSON.stringify(ceiling.body).slice(0,700));
    assert.equal(ceiling.body.data.totals.total.value,1400);
    assert.equal(ceiling.body.data.totals.calling.value,3800);
    // Compact private evidence must still reconcile all unknown legacy epochs
    // at the original workload ceiling and retain the exact public projection.
    const ceilingReport=ceiling.body.data;
    assert.equal(ceilingReport.responseAccountability.unknown,1400);
    assert.equal(Object.hasOwn(ceilingReport,'responseEvidence'),false);
    const unknownRoute='/api/reports/kpi/assignment-responses?snapshotId='+ceilingReport.snapshotId+'&agentId=all&state=unknown&pageSize=25';
    const unknownPage=await request(api,admin,unknownRoute);
    assert.equal(unknownPage.status,200,JSON.stringify(unknownPage.body));
    assert.equal(unknownPage.body.data.total,1400);
    assert.equal(unknownPage.body.data.records.length,25);
    assert.ok(unknownPage.body.data.records.every(r=>r.leadId&&r.state==='unknown'&&r.assignedAt===null&&r.activeAtCutoff===null&&r.observedResponseAt===null));
    noPrivate(JSON.stringify(unknownPage.body));
    const agentEvidence=await request(api,admin,drill(ceilingReport.snapshotId).replace('agentId=all','agentId=agent-1'));
    assert.equal(agentEvidence.status,200,JSON.stringify(agentEvidence.body));
    assert.equal(agentEvidence.body.data.total,ceilingReport.rows.find(r=>r.agentId==='agent-1').metrics.calling.value);
    assert.ok(agentEvidence.body.data.records.length===25&&agentEvidence.body.data.records.every(r=>r.agentId==='agent-1'&&(r.eventId||r.id)));
    noPrivate(JSON.stringify(agentEvidence.body));
    await seed(1401,3648,3801,10000);
    const enlarged=await timed('4x workload: 3,648 leads / 10,000 calls',admin,summaryRoute);
    assert.equal(enlarged.status,413,JSON.stringify(enlarged.body).slice(0,700));
    assert.equal(enlarged.body.error.code,'KPI_REPORT_TOO_LARGE');
    const narrow=await timed('4x workload, one agent selected',admin,summaryRoute+'&agentIds=agent-1');
    assert.equal(narrow.status,200,JSON.stringify(narrow.body).slice(0,700));
    assert.equal(narrow.body.data.rows.length,1);
    assert.equal(narrow.body.data.totals.total.value,228);
    const narrowAll=await request(api,admin,drill(narrow.body.data.snapshotId));
    const narrowAgent=await request(api,admin,drill(narrow.body.data.snapshotId).replace('agentId=all','agentId=agent-1'));
    assert.equal(narrowAll.status,200);assert.equal(narrowAgent.status,200);
    assert.deepEqual(narrowAgent.body.data.records,narrowAll.body.data.records,'packed references preserve exact metric evidence projection/order');
    t.diagnostic('In-process PGlite on this development machine; no network, production data, concurrency/load or VPS timing.');
  } finally { await db.close(); }
});
