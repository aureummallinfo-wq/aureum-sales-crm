'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {PGlite}=require('@electric-sql/pglite');

test('Goal 4 target proposal is empty, independently authorized, tenant scoped, exact, immutable and overlap safe',async()=>{
  const db=new PGlite();
  await db.waitReady;
  try{
    const root=path.resolve(__dirname,'../../..');
    const read=name=>fs.readFileSync(path.join(root,name),'utf8');
    await db.exec(read('db/migrations/002_production_crm_schema.sql').replace(/CREATE EXTENSION IF NOT EXISTS pgcrypto;/i,''));
    await db.exec(read('db/migrations/017_staff_positions.sql'));
    await db.exec(read('db/proposals/verified-sales-ledger.sql'));
    await db.exec(read('db/proposals/verified-sales-targets.sql'));
    const ids=Object.fromEntries(['w','foreignW','team','otherTeam','foreignTeam','admin','rec','ver','agent','agentTwo','foreignAdmin','foreignAgent','cal','cal2','adjacentCal','foreignCal','overlapCal'].map(k=>[k,randomUUID()]));
    const q=(sql,p=[])=>db.query(sql,p);
    const rows=async(sql,p=[]) => (await q(sql,p)).rows;
    const count=async(table)=>Number((await rows('SELECT count(*) AS ct FROM crm.'+table))[0].ct);
    for(const key of ['w','foreignW'])await q('INSERT INTO crm.workspaces(id,name) VALUES($1,$2)',[ids[key],key]);
    for(const [key,w] of [['team','w'],['otherTeam','w'],['foreignTeam','foreignW']])
      await q('INSERT INTO crm.teams(id,workspace_id,name) VALUES($1,$2,$3)',[ids[key],ids[w],key]);
    for(const [key,w,role,team] of [
      ['admin','w','super_admin',null],['rec','w','sales_manager','team'],['ver','w','sales_manager','team'],
      ['agent','w','sales_agent','team'],['agentTwo','w','sales_agent','team'],
      ['foreignAdmin','foreignW','super_admin',null],['foreignAgent','foreignW','sales_agent','foreignTeam']
    ])await q("INSERT INTO crm.users(id,workspace_id,email,full_name,password_hash,role_key,team_id) VALUES($1,$2,$3,$4,'fixture-only',$5,$6)",
      [ids[key],ids[w],key+'@example.invalid',key,role,team?ids[team]:null]);
    for(const name of ['kpi_sales_target_calendars','kpi_verified_sales_targets','kpi_verified_sales_target_events','kpi_sales_target_admin_grants','kpi_sales_target_agent_states'])
      assert.equal(await count(name),0);

    const grant=(user,cap='recorder',by='admin',w='w',table='kpi_sales_target_admin_grants')=>q(
      'INSERT INTO crm.'+table+"(workspace_id,user_id,capability,granted_by,provenance_ref) VALUES($1,$2,$3,$4,'fixture-approval')",
      [ids[w],ids[user],cap,ids[by]]);
    const mkCal=async(overrides={})=>{
      const a={id:ids.cal,workspace:ids.w,start:'2024-01-01',end:'2024-02-01',
        working:['2024-01-01','2024-01-03','2024-01-05','2024-01-21','2024-01-31'],version:1,
        actor:ids.rec,verifier:ids.ver,verified:'2023-12-30T00:00:00Z',provenance:'fixture-calendar',...overrides};
      return q('INSERT INTO crm.kpi_sales_target_calendars(id,workspace_id,start_date,end_date_exclusive,working_dates,version,recorded_by,verified_by,verified_at,provenance_ref) VALUES($1,$2,$3::date,$4::date,$5::date[],$6,$7,$8,$9,$10)',
        Object.values(a));
    };
    await assert.rejects(()=>mkCal(),'no target authority');
    // Booking-issuer capability cannot silently authorize targets.
    await grant('rec','recorder','admin','w','kpi_sales_admin_grants');
    await grant('ver','verifier','admin','w','kpi_sales_admin_grants');
    await assert.rejects(()=>mkCal(),'Goal3 grants are insufficient');
    await assert.rejects(()=>grant('agent'));
    await assert.rejects(()=>grant('rec','recorder','foreignAdmin'));
    await assert.rejects(()=>grant('admin'));
    await grant('rec','recorder');
    await grant('ver','verifier');
    for(const payload of [{working:[]},{working:['2024-01-02','2024-01-02']},
      {working:['2024-01-03','2024-01-01']},{working:['2023-12-31']},{working:['2024-02-01']},
      {working:[null]},{end:'2024-01-01'},{start:'2022-01-01'},{version:0},
      {verifier:ids.rec},{verified:'2099-01-01T00:00:00Z'},{verified:'2023-12-30T00:00:00.000001Z'},
      {provenance:''},{workspace:ids.foreignW}]) {
      await assert.rejects(()=>mkCal(payload),JSON.stringify(payload));
      assert.equal(await count('kpi_sales_target_calendars'),0);
    }
    await mkCal();
    await assert.rejects(()=>mkCal({id:ids.cal2}));
    await mkCal({id:ids.cal2,version:2,working:['2024-01-02','2024-01-04']});
    await mkCal({id:ids.adjacentCal,start:'2024-02-01',end:'2024-03-01',working:['2024-02-02','2024-02-18']});
    await mkCal({id:ids.overlapCal,start:'2024-01-15',end:'2024-02-10',working:['2024-01-16','2024-02-02']});

    const approve=async(overrides={})=>{
      const a={workspace:ids.w,agent:ids.agent,team:ids.team,start:'2024-01-01',end:'2024-02-01',
        cal:ids.cal,actor:ids.rec,verifier:ids.ver,verified:'2023-12-31T00:00:00Z',
        quantity:5,value:'1234567.01',provenance:'fixture-target',key:'initial-1',...overrides};
      return (await rows('SELECT crm.kpi_approve_sales_target($1,$2,$3,$4::date,$5::date,$6,$7,$8,$9,$10,$11::numeric,$12,$13) AS id',Object.values(a)))[0].id;
    };
    for(const payload of [{quantity:null},{quantity:-1},{value:null},{value:'-0.01'},{value:'1.001'},
      {value:'NaN'},{value:'Infinity'},{value:'100000000000000.00'},{agent:ids.foreignAgent},
      {agent:ids.admin},{team:ids.otherTeam},{team:ids.foreignTeam},{cal:ids.foreignCal},
      {cal:ids.adjacentCal},{verified:'2023-12-29T00:00:00Z'},{verified:'2099-01-01T00:00:00Z'},
      {verified:'2023-12-31T00:00:00.000001Z'},{verifier:ids.rec},{agent:ids.rec},
      {provenance:''},{key:''}]) {
      await assert.rejects(()=>approve(payload),JSON.stringify(payload));
      assert.equal(await count('kpi_verified_sales_targets'),0,'invalid command cannot leave a target header');
      assert.equal(await count('kpi_verified_sales_target_events'),0,'invalid command cannot leave a revision');
    }
    await assert.rejects(()=>q('INSERT INTO crm.kpi_verified_sales_targets(workspace_id,agent_id,credited_team_id,start_date,end_date_exclusive,calendar_id,recorded_by,verified_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [ids.w,ids.agent,ids.team,'2024-01-01','2024-02-01',ids.cal,ids.rec,ids.ver]),'no header without approval');

    const target=await approve();
    assert.equal(await approve(),target,'exact initial replay is idempotent');
    await assert.rejects(()=>approve({value:'1234567.02'}));
    await assert.rejects(()=>approve({value:'1234567.010'}));
    await assert.rejects(()=>approve({key:'same-period-active'}),'active overlapping target blocked');
    await assert.rejects(()=>approve({key:'partial-overlap',start:'2024-01-15',end:'2024-02-10',cal:ids.overlapCal}));
    const adjacent=await approve({cal:ids.adjacentCal,start:'2024-02-01',end:'2024-03-01',key:'adjacent',quantity:0,value:'0.00'});
    const other=await approve({agent:ids.agentTwo,key:'another-agent',quantity:10,value:'0.00'});
    assert.notEqual(adjacent,target);assert.notEqual(other,target);
    assert.equal(await count('kpi_verified_sales_targets'),3);
    const approved=(await rows("SELECT sequence,type,quantity_target,value_target_pkr::text,actor_id,verifier_id,recorded_at FROM crm.kpi_verified_sales_target_events WHERE target_id=$1",[target]))[0];
    assert.equal(approved.sequence,1);assert.equal(approved.type,'approve');
    assert.equal(approved.quantity_target,5);assert.equal(approved.value_target_pkr,'1234567.01');
    assert.equal(approved.actor_id,ids.rec);assert.equal(approved.verifier_id,ids.ver);
    assert.ok(new Date(approved.recorded_at)>=new Date('2023-12-31T00:00:00Z'));

    const event=async(type,overrides={})=>{
      const a={workspace:ids.w,target,type,verified:'2024-01-15T00:00:00Z',
        actor:ids.rec,verifier:ids.ver,quantity:7,value:'2500000.99',provenance:'fixture-amend',key:'amend-1',...overrides};
      return (await rows('SELECT crm.kpi_record_sales_target_event($1,$2,$3,$4,$5,$6,$7,$8::numeric,$9,$10) AS id',Object.values(a)))[0].id;
    };
    await assert.rejects(()=>event('approve'));
    await assert.rejects(()=>event('amend',{verified:'2023-12-30T00:00:00Z'}));
    await assert.rejects(()=>event('amend',{workspace:ids.foreignW}));
    await assert.rejects(()=>event('void'));
    const amend=await event('amend'); assert.equal(await event('amend'),amend);
    await assert.rejects(()=>event('amend',{quantity:8}));
    await assert.rejects(()=>event('amend',{value:'2500000.990'}));
    // Prior approved versions remain unchanged. No target header/calendar overwrite.
    const history=await rows('SELECT sequence,type,quantity_target,value_target_pkr::text FROM crm.kpi_verified_sales_target_events WHERE target_id=$1 ORDER BY sequence',[target]);
    assert.deepEqual(history.map(e=>[e.sequence,e.type,e.quantity_target,e.value_target_pkr]),[[1,'approve',5,'1234567.01'],[2,'amend',7,'2500000.99']]);
    const voidPayload={verified:'2024-01-20T00:00:00Z',quantity:null,value:null,provenance:'fixture-void',key:'void-1'};
    const voided=await event('void',voidPayload); assert.equal(await event('void',voidPayload),voided);
    await assert.rejects(()=>event('amend',{key:'amend-voided',verified:'2024-01-21T00:00:00Z'}));
    await assert.rejects(()=>event('void',{...voidPayload,key:'double-void'}));
    await assert.rejects(()=>approve({key:'backdated-replacement',cal:ids.cal2,verified:'2024-01-19T00:00:00Z'}));
    await assert.rejects(()=>approve({key:'same-instant-replacement',cal:ids.cal2,verified:'2024-01-20T00:00:00Z'}));
    const replacement=await approve({key:'approved-replacement',cal:ids.cal2,verified:'2024-01-21T00:00:00Z'});
    assert.notEqual(replacement,target);
    assert.equal(await count('kpi_verified_sales_targets'),4);
    const original=(await rows('SELECT calendar_id FROM crm.kpi_verified_sales_targets WHERE id=$1',[target]))[0];
    assert.equal(original.calendar_id,ids.cal);
    for(const [sql,args] of [
      ['UPDATE crm.kpi_verified_sales_targets SET calendar_id=$1 WHERE id=$2',[ids.cal2,target]],
      ['UPDATE crm.kpi_sales_target_calendars SET working_dates=ARRAY[DATE \'2024-01-01\'] WHERE id=$1',[ids.cal]],
      ['DELETE FROM crm.kpi_sales_target_calendars WHERE id=$1',[ids.cal]],
      ['DELETE FROM crm.kpi_verified_sales_target_events WHERE id=$1',[amend]],
      ['DELETE FROM crm.kpi_verified_sales_targets WHERE id=$1',[target]],
      ['DELETE FROM crm.kpi_sales_target_agent_states WHERE workspace_id=$1 AND agent_id=$2',[ids.w,ids.agent]],
      ['TRUNCATE crm.kpi_verified_sales_target_events',[]]
    ]) await assert.rejects(()=>q(sql,args),sql);
    await q("UPDATE crm.kpi_sales_target_admin_grants SET revoked_by=$1 WHERE workspace_id=$2 AND user_id=$3 AND capability='verifier'",[ids.admin,ids.w,ids.ver]);
    await assert.rejects(()=>approve({key:'revoked-approval'}));
    await assert.rejects(()=>event('amend',{target:replacement,key:'revoked-amend',verified:'2024-01-22T00:00:00Z'}));
    assert.equal(await count('kpi_verified_sales_targets'),4);
    assert.equal(await count('kpi_verified_sales_target_events'),6);
  }finally{await db.close();}
});
