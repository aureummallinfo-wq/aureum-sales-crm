'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const {createVerifiedSalesTargetReportRepository}=require('../../../backend/db/verified-sales-target-report-repository');

test('candidate verified target repository is approval-backed, exact, tenant-safe, as-of and read-only',async()=>{
  const db=new PGlite();
  await db.waitReady;
  try {
    const schema=name=>fs.readFileSync(path.resolve(__dirname,'../../../db',name),'utf8');
    await db.exec(schema('migrations/002_production_crm_schema.sql').replace(/CREATE EXTENSION IF NOT EXISTS pgcrypto;/i,''));
    await db.exec(schema('migrations/017_staff_positions.sql'));
    const keyNames=['w1','w2','admin1','admin2','grantor1','grantor2','rec1','rec2','agent1','agent2','zeroAgent','project1','hr1','team1','team2','calendar1','calendar2','calendarMar'];
    const id=Object.fromEntries(keyNames.map(k=>[k,randomUUID()]));
    const q=(statement,args=[])=>db.query(statement,args);
    for(const [w,t] of [['w1','team1'],['w2','team2']]){
      await q('INSERT INTO crm.workspaces(id,legacy_id,name) VALUES($1,$2,$2)',[id[w],w]);
      await q('INSERT INTO crm.teams(id,workspace_id,legacy_id,name) VALUES($1,$2,$3,$3)',[id[t],id[w],t]);
    }
    for(const [key,workspace,team,role] of [
      ['admin1','w1',null,'super_admin'],['admin2','w2',null,'super_admin'],['grantor1','w1',null,'super_admin'],['grantor2','w2',null,'super_admin'],
      ['rec1','w1','team1','sales_manager'],['rec2','w2','team2','sales_manager'],
      ['agent1','w1','team1','sales_agent'],['agent2','w2','team2','sales_agent'],['zeroAgent','w1','team1','sales_agent'],
      ['project1','w1','team1','project_manager'],['hr1','w1',null,'hr'],
    ]){
      await q("INSERT INTO crm.users(id,workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES($1,$2,$3,$4,$5,'synthetic-only-hash',$6,$7)",
        [id[key],id[workspace],key,key+'@example.invalid','private-target-'+key,role,team?id[team]:null]);
    }
    const statements=[];
    const connection={query:async(statement,args=[])=>{statements.push(statement);return q(statement,args);},release(){}};
    const sql={pool:{connect:async()=>connection}};
    const clock=async()=>Date.parse((await q('SELECT clock_timestamp()::text AS t')).rows[0].t);
    // Use genuine PKT midnights, with a separately supplied as-of timestamp.
    const dayMs=86400000;
    const pkDate=t=>new Date(t+5*3600000).toISOString().slice(0,10);
    const shift=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*dayMs).toISOString().slice(0,10);
    const pkMidnight=d=>new Date(Date.parse(d+'T00:00:00+05:00')).toISOString();
    const today=pkDate(await clock()), periodStart=shift(today,-14), periodEndExclusive=shift(today,15), periodEnd=shift(periodEndExclusive,-1);
    const dateRange=(from,to,asOf)=>({startDate:from,endDate:to,startUtc:pkMidnight(from),endUtcExclusive:pkMidnight(shift(to,1)),
      asOf:new Date(asOf).toISOString(),cutoffUtcExclusive:new Date(Math.min(asOf,Date.parse(pkMidnight(shift(to,1))))).toISOString()});
    const range=dateRange(periodStart,today,await clock()+600000);
    const who=(key,role,workspace='w1')=>({id:key,db_id:id[key],role,workspace_id:id[workspace]});
    const admin=who('admin1','super_admin');
    const req=(user=admin,workspace='w1',dateRange=range)=>({workspaceId:id[workspace],user,range:dateRange});
    const disabled=createVerifiedSalesTargetReportRepository(sql);
    const repo=createVerifiedSalesTargetReportRepository(sql,{enabled:true});
    assert.equal((await disabled.loadFacts(req())).availability,'unavailable');
    assert.deepEqual(statements,[]);
    for(const [key,role] of [['rec1','sales_manager'],['project1','project_manager'],['hr1','hr'],['agent1','sales_agent']]){
      await assert.rejects(()=>repo.loadFacts(req(who(key,role))),e=>e.status===403);
    }
    await assert.rejects(()=>repo.loadFacts(req(admin,'w2')),e=>e.status===403);
    await assert.rejects(()=>repo.loadFacts(req({...admin,must_change_password:true})),e=>e.status===403);
    await assert.rejects(()=>repo.loadFacts(req(admin,'w1',{...range,startDate:shift(range.startDate,1)})),e=>e.status===400);
    await assert.rejects(()=>repo.loadFacts(req(admin,'w1',{...range,startUtc:new Date(Date.parse(range.startUtc)+3600000).toISOString()})),e=>e.status===400);
    await assert.rejects(()=>repo.loadFacts(req(admin,'w1',{...range,cutoffUtcExclusive:new Date(Date.parse(range.cutoffUtcExclusive)+dayMs).toISOString()})),e=>e.status===400);
    assert.deepEqual(statements,[]);
    assert.equal((await createVerifiedSalesTargetReportRepository({}, {enabled:true}).loadFacts(req())).availability,'unavailable');
    assert.equal((await repo.loadFacts(req())).availability,'unavailable');

    await db.exec(schema('proposals/verified-sales-ledger.sql'));
    await db.exec(schema('proposals/verified-sales-targets.sql'));
    const missing=await repo.loadFacts(req());
    assert.equal(missing.availability,'unavailable');
    assert.deepEqual(missing.targets,[]);

    for(const [w,rec,ad,grantor] of [['w1','rec1','admin1','grantor1'],['w2','rec2','admin2','grantor2']]){
      await q("INSERT INTO crm.kpi_sales_target_admin_grants(workspace_id,user_id,capability,granted_by,provenance_ref) VALUES($1,$2,'recorder',$4,'private-target-grant'),($1,$3,'verifier',$4,'private-target-grant')",
        [id[w],id[rec],id[ad],id[grantor]]);
    }
    // Calendar is explicit, including a working Friday override and holiday.
    const dates=[];
    let openedFriday=false,holiday=null;
    for(let d=periodStart;d<periodEndExclusive;d=shift(d,1)){
      if(new Date(d+'T00:00:00Z').getUTCDay()===5){if(!openedFriday){dates.push(d);openedFriday=true;}continue;}
      if(holiday===null){holiday=d;continue;}
      dates.push(d);
    }
    async function calendar(key,w,rec,ad,from,to,workdays,version=1){
      await q("INSERT INTO crm.kpi_sales_target_calendars(id,workspace_id,start_date,end_date_exclusive,working_dates,version,recorded_by,verified_by,verified_at,provenance_ref) VALUES($1,$2,$3,$4,$5::date[],$6,$7,$8,'2024-12-15T08:00:00Z','private-approved-work-calendar')",
        [id[key],id[w],from,to,workdays,version,id[rec],id[ad]]);
    }
    await calendar('calendar1','w1','rec1','admin1',periodStart,periodEndExclusive,dates);
    await calendar('calendar2','w2','rec2','admin2',periodStart,periodEndExclusive,dates);
    async function approve(n,cal,from,to,qty,value,idem,approved='2024-12-20T10:00:00Z',agent='agent'+n){
      const r=await q('SELECT crm.kpi_approve_sales_target($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) AS id',
        [id['w'+n],id[agent],id['team'+n],from,to,id[cal],id['rec'+n],id['admin'+n],approved,qty,value,'private-approved-target',idem]);
      return r.rows[0].id;
    }
    const foreign=await approve(2,'calendar2',periodStart,periodEndExclusive,999,'99999999.99','foreign-approval');
    assert.equal((await repo.loadFacts(req())).availability,'unavailable'); // no own target, never cross-tenant
    const target=await approve(1,'calendar1',periodStart,periodEndExclusive,10,'31000000.01','own-approval');
    const original=await repo.loadFacts(req());
    assert.equal(original.availability,true,JSON.stringify(original));
    assert.deepEqual(original.targets,[{id:target,agentId:'agent1',periodStart,periodEnd,quantity:10,valuePkr:'31000000.01',workingDates:dates,verified:true}]);
    // An approved target for one agent is not a full-company target; explicit
    // coverage flags are needed and the report domain must withhold aggregate.
    assert.deepEqual(original.coverage,{eligible:4,configured:1,missing:3});
    assert.ok(original.sourceFingerprint);
    assert.deepEqual(await repo.loadFacts(req()),original);
    const serialized=JSON.stringify(original);
    for(const forbidden of ['private-target','private-approved','@example.invalid',id.admin1,id.rec1,id.calendar1,id.agent1,id.team1,foreign]){
      assert.ok(!serialized.includes(forbidden),'private/cross-tenant data leaked');
    }
    const across=await repo.loadFacts(req(who('admin2','super_admin','w2'),'w2'));
    assert.equal(across.availability,true);
    assert.deepEqual(across.targets.map(t=>[t.id,t.agentId,t.quantity,t.valuePkr]),[[foreign,'agent2',999,'99999999.99']]);
    // Approval timestamp is backdated by documentary evidence, but the
    // recording clock is today: a closed historical report must not be
    // rewritten to include today's approval of an overlapping target.
    const yesterday=dateRange(periodStart,shift(today,-1),Date.parse(range.asOf));
    const frozen=await repo.loadFacts(req(admin,'w1',yesterday));
    assert.equal(frozen.availability,'unavailable');
    assert.deepEqual(frozen.targets,[]);

    // Historically requested as-of is a separate snapshot, not editable
    // progress. Capture before the amendment, then wait for a distinct DB ms.
    const beforeAmend=new Date(await clock()).toISOString();
    const beforeRange=dateRange(periodStart,today,Date.parse(beforeAmend));
    const earlier=await repo.loadFacts(req(admin,'w1',beforeRange));
    assert.equal(earlier.availability,true,JSON.stringify(earlier));
    await q('SELECT pg_sleep(0.005)');
    async function event(type,qty,value,idem,verifiedAt){
      await q('SELECT crm.kpi_record_sales_target_event($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
        [id.w1,target,type,verifiedAt,id.rec1,id.admin1,qty,value,'private-approved-revision',idem]);
    }
    await event('amend',12,'41000000.09','own-amend','2025-01-10T08:00:00Z');
    const revised=await repo.loadFacts(req());
    assert.equal(revised.availability,true,JSON.stringify(revised));
    assert.equal(revised.targets[0].quantity,12);
    assert.equal(revised.targets[0].valuePkr,'41000000.09');
    assert.notEqual(revised.sourceFingerprint,original.sourceFingerprint);
    const historical=await repo.loadFacts(req(admin,'w1',beforeRange));
    assert.equal(historical.availability,true,JSON.stringify(historical));
    assert.equal(historical.targets[0].quantity,10);
    assert.equal(historical.targets[0].valuePkr,'31000000.01');
    assert.deepEqual(historical,earlier); // same frozen cutoff, same source fingerprint
    await event('void',null,null,'own-void','2025-01-20T08:00:00Z');
    assert.equal((await repo.loadFacts(req())).availability,'unavailable');
    const replacement=await approve(1,'calendar1',periodStart,periodEndExclusive,5,'15000000.00','own-replace','2025-01-21T08:00:00Z');
    assert.deepEqual((await repo.loadFacts(req())).targets.map(t=>t.id),[replacement]);
    const zeroId=await approve(1,'calendar1',periodStart,periodEndExclusive,0,'0.00','approved-zero','2025-01-21T08:00:00Z','zeroAgent');
    const zero=await repo.loadFacts(req());
    assert.equal(zero.availability,true);
    const configuredZero=zero.targets.find(t=>t.id===zeroId);
    assert.equal(configuredZero.quantity,0);
    assert.match(configuredZero.valuePkr,/^0\.00$/);
    assert.deepEqual(zero.coverage,{eligible:4,configured:2,missing:2});

    // Revocation and historical ownership are rechecked from the actual DB.
    await q('UPDATE crm.users SET deleted_at=now() WHERE id=$1',[id.agent1]);
    assert.equal((await repo.loadFacts(req())).availability,'unavailable');
    await q('UPDATE crm.users SET deleted_at=NULL WHERE id=$1',[id.agent1]);
    await q("UPDATE crm.users SET status='suspended' WHERE id=$1",[id.admin1]);
    await assert.rejects(()=>repo.loadFacts(req()),e=>e.status===403);
    await q("UPDATE crm.users SET status='active',role_key='sales_manager' WHERE id=$1",[id.admin1]);
    await assert.rejects(()=>repo.loadFacts(req()),e=>e.status===403);
    await q("UPDATE crm.users SET role_key='super_admin',must_change_password=true WHERE id=$1",[id.admin1]);
    await assert.rejects(()=>repo.loadFacts(req()),e=>e.status===403);
    await q('UPDATE crm.users SET must_change_password=false WHERE id=$1',[id.admin1]);
    assert.ok(statements.includes('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'));
    assert.ok(statements.every(s=>/^(BEGIN |COMMIT|ROLLBACK|SET LOCAL |SELECT )/.test(s)));
    assert.ok(statements.every(s=>!/\bgoals\b|current_value|budget|phone|email/i.test(s)));
  } finally {await db.close();}
});
