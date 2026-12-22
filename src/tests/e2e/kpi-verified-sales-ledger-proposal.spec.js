'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');

test('candidate verified-sales ledger is additive, tenant scoped, atomic, append-only and default empty', async () => {
  const db = new PGlite();
  await db.waitReady;
  try {
    const root = path.resolve(__dirname, '../../..');
    const read = name => fs.readFileSync(path.join(root, name), 'utf8');
    await db.exec(read('db/migrations/002_production_crm_schema.sql').replace(/CREATE EXTENSION IF NOT EXISTS pgcrypto;/i, ''));
    await db.exec(read('db/migrations/017_staff_positions.sql'));
    await db.exec(read('db/proposals/verified-sales-ledger.sql'));
    const ids = Object.fromEntries([
      'w','foreignW','team','foreignTeam','admin','rec','ver','agent','foreignAdmin','foreignAgent',
      'lead','anotherLead','foreignLead','customer','foreignCustomer','unit','altUnit','foreignUnit',
    ].map(k=>[k,randomUUID()]));
    const q = (sql,p=[]) => db.query(sql,p);
    const rows = async(sql,p=[]) => (await q(sql,p)).rows;
    const count = async(table)=>Number((await rows('SELECT count(*) AS ct FROM crm.'+table))[0].ct);
    for(const key of ['w','foreignW']) await q('INSERT INTO crm.workspaces(id,name) VALUES($1,$2)',[ids[key],key]);
    for(const [key,w] of [['team','w'],['foreignTeam','foreignW']])
      await q('INSERT INTO crm.teams(id,workspace_id,name) VALUES($1,$2,$3)',[ids[key],ids[w],key]);
    for(const [key,w,role,team] of [
      ['admin','w','super_admin',null],['rec','w','sales_manager','team'],['ver','w','sales_manager','team'],
      ['agent','w','sales_agent','team'],['foreignAdmin','foreignW','super_admin',null],['foreignAgent','foreignW','sales_agent','foreignTeam'],
    ]) await q("INSERT INTO crm.users(id,workspace_id,email,full_name,password_hash,role_key,team_id) VALUES($1,$2,$3,$4,'dummy-fixture',$5,$6)",
      [ids[key],ids[w],key+'@example.invalid',key,role,team?ids[team]:null]);
    for(const [key,w] of [['lead','w'],['anotherLead','w'],['foreignLead','foreignW']])
      await q('INSERT INTO crm.leads(id,workspace_id,full_name) VALUES($1,$2,$3)',[ids[key],ids[w],key]);
    for(const [key,w,lead] of [['customer','w','lead'],['foreignCustomer','foreignW','foreignLead']])
      await q('INSERT INTO crm.customers(id,workspace_id,lead_id,full_name) VALUES($1,$2,$3,$4)',[ids[key],ids[w],ids[lead],key]);
    assert.equal(await count('kpi_verified_sales'),0);
    assert.equal(await count('kpi_verified_sale_events'),0);
    assert.equal(await count('kpi_sales_coverage'),0);
    assert.equal(await count('kpi_sales_admin_grants'),0);

    const then='2024-01-01T00:00:00Z', proof='2024-01-02T00:00:00Z';
    const grant = (user,cap='recorder',by='admin',w='w')=>q(
      "INSERT INTO crm.kpi_sales_admin_grants(workspace_id,user_id,capability,granted_by,provenance_ref) VALUES($1,$2,$3,$4,'fixture-approval')",
      [ids[w],ids[user],cap,ids[by]]);
    const mapUnit=(unit,recordedBy='rec',verifiedBy='ver',w='w',externalKey=unit)=>q(
      "INSERT INTO crm.kpi_sale_unit_identities(id,workspace_id,canonical_system,external_unit_key,registered_by,verified_by,verified_at,provenance_ref) VALUES($1,$2,'verified_fixture',$3,$4,$5,$6,'fixture-mapping')",
      [ids[unit],ids[w],externalKey,ids[recordedBy],ids[verifiedBy],proof]);
    await assert.rejects(()=>mapUnit('unit'));
    await assert.rejects(()=>grant('agent'));
    await assert.rejects(()=>grant('rec','recorder','foreignAdmin'));
    await grant('rec');
    await grant('ver','verifier');
    await assert.rejects(()=>mapUnit('unit','rec','rec'));
    await mapUnit('unit');
    await assert.rejects(()=>mapUnit('altUnit','rec','ver','w','unit'),'duplicate source identity');
    await mapUnit('altUnit');
    assert.equal(await count('kpi_sale_unit_states'),2);

    const record = async(overrides={})=>{
      const a={workspace:ids.w,unit:ids.unit,lead:ids.lead,customer:ids.customer,
        agent:ids.agent,team:ids.team,recorder:ids.rec,verifier:ids.ver,
        effective:then,verified:proof,amount:'2450000.01',credit:'fixture-credit',provenance:'fixture-contract',key:'sale-1',...overrides};
      return (await rows('SELECT crm.kpi_record_verified_sale($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::numeric,$12,$13,$14) AS id',
        Object.values(a)))[0].id;
    };
    const badPayloads=[
      {amount:null},{amount:'0'},{amount:'-1'},{amount:'1.001'},{amount:'NaN'},{amount:'100000000000000.00'},
      {customer:ids.foreignCustomer},{lead:ids.anotherLead},{agent:ids.foreignAgent},{team:ids.foreignTeam},
      {recorder:ids.agent},{verifier:ids.rec},{effective:'2024-01-03T00:00:00Z'}, {effective:'2024-01-01T00:00:00.000001Z'}, {verified:'2099-01-01T00:00:00Z'},
      {credit:''},{provenance:''},{key:''},
    ];
    for(const payload of badPayloads){
      await assert.rejects(()=>record(payload),JSON.stringify(payload));
      assert.equal(await count('kpi_verified_sales'),0,'failed booking leaves no sale header');
      assert.equal(await count('kpi_verified_sale_events'),0,'failed booking leaves no verified event');
    }
    const sale = await record();
    assert.equal(await record(),sale,'exact idempotency replay returns same sale');
    await assert.rejects(()=>record({amount:'2400000.01'}),'idempotency key payload conflict');
    await assert.rejects(()=>record({amount:'2450000.010'}),'replay does not bypass exact scale validation');
    await assert.rejects(()=>record({key:'active-duplicate'}),'active unit cannot be sold twice');
    assert.equal(await count('kpi_verified_sales'),1);
    let events=await rows('SELECT sequence,type,amount_pkr::text,recorded_at,actor_id,verifier_id FROM crm.kpi_verified_sale_events WHERE sale_id=$1',[sale]);
    assert.equal(events[0].amount_pkr,'2450000.01');
    assert.equal(events[0].actor_id,ids.rec);
    assert.equal(events[0].verifier_id,ids.ver);
    assert.ok(new Date(events[0].recorded_at)>=new Date(proof));
    const event=async(type,opts={})=>{
      const a={workspace:ids.w,sale,type,effective:'2024-01-03T00:00:00Z',verified:'2024-01-04T00:00:00Z',
        actor:ids.rec,verifier:ids.ver,amount:'2425000.50',provenance:'fixture-event',key:'amend-1',...opts};
      return (await rows('SELECT crm.kpi_record_verified_sale_event($1,$2,$3,$4,$5,$6,$7,$8::numeric,$9,$10) AS id',Object.values(a)))[0].id;
    };
    await assert.rejects(()=>event('amend',{effective:'2023-01-01T00:00:00Z'}));
    const amend=await event('amend');
    assert.equal(await event('amend'),amend);
    await assert.rejects(()=>event('amend',{amount:'2425000.51'}),'amend idempotency mismatch');
    await assert.rejects(()=>event('void',{key:'void-w-amount'}),'void cannot contain sales price');
    const voidOpts={effective:'2024-01-05T00:00:00Z',verified:'2024-01-06T00:00:00Z',amount:null,key:'void-1'};
    const voidId=await event('void',voidOpts);
    assert.equal(await event('void',voidOpts),voidId);
    await assert.rejects(()=>event('amend',{key:'after-void',effective:'2024-01-07T00:00:00Z',verified:'2024-01-08T00:00:00Z'}));
    await assert.rejects(()=>record({key:'invalid-backdate-rebook'}),'booking before verified void effective time');
    const rebook=await record({key:'rebook-1',effective:'2024-01-07T00:00:00Z',verified:'2024-01-08T00:00:00Z'});
    assert.notEqual(rebook,sale);
    assert.equal(await count('kpi_verified_sales'),2);
    events=await rows('SELECT sequence,type,amount_pkr::text FROM crm.kpi_verified_sale_events WHERE sale_id=$1 ORDER BY sequence',[sale]);
    assert.deepEqual(events.map(e=>[e.sequence,e.type,e.amount_pkr]),[[1,'booking','2450000.01'],[2,'amend','2425000.50'],[3,'void',null]]);
    const unitState=(await rows('SELECT active_sale_id,state_version FROM crm.kpi_sale_unit_states WHERE unit_id=$1',[ids.unit]))[0];
    assert.equal(unitState.active_sale_id,rebook);
    assert.equal(Number(unitState.state_version),4);

    // A direct orphan header is rejected by the deferred constraint at commit.
    await assert.rejects(()=>q(
      "INSERT INTO crm.kpi_verified_sales(workspace_id,unit_id,lead_id,customer_id,credited_agent_id,credited_team_id,booked_effective_at,recorded_by,verified_by,credit_provenance_ref) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'proof')",
      [ids.w,ids.altUnit,ids.lead,ids.customer,ids.agent,ids.team,then,ids.rec,ids.ver]));
    assert.equal(await count('kpi_verified_sales'),2);
    for(const sql of [
      'UPDATE crm.kpi_verified_sale_events SET amount_pkr=1',
      'DELETE FROM crm.kpi_verified_sale_events',
      'UPDATE crm.kpi_verified_sales SET credited_agent_id=recorded_by',
      'DELETE FROM crm.kpi_sale_unit_identities',
      'TRUNCATE crm.kpi_verified_sale_events',
    ]) await assert.rejects(()=>q(sql));

    // No automatic certification from schema/transactions: separate proof required.
    assert.equal(await count('kpi_sales_coverage'),0);
    const coverage=(complete,verifier=ids.ver,verified=proof)=>q(
      "INSERT INTO crm.kpi_sales_coverage(workspace_id,start_utc,end_utc_exclusive,complete,recorded_by,verified_by,verified_at,provenance_ref) VALUES($1,'2024-01-01T00:00:00Z','2024-01-02T00:00:00Z',$2,$3,$4,$5,'recon-fixture')",
      [ids.w,complete,ids.rec,verifier,verified]);
    await assert.rejects(()=>coverage(true,ids.rec),'independent verifier mandatory');
    await assert.rejects(()=>coverage(true,ids.ver,then),'cannot certify future unchecked period');
    await coverage(true);
    await coverage(false); // later negative certificate is itself an immutable fact
    await assert.rejects(()=>q('DELETE FROM crm.kpi_sales_coverage'));
    assert.equal(await count('kpi_sales_coverage'),2);

    // Current approval revocation is audited and blocks all further writes including replays.
    await q("UPDATE crm.kpi_sales_admin_grants SET revoked_by=$1 WHERE user_id=$2 AND capability='verifier'",[ids.admin,ids.ver]);
    await assert.rejects(()=>record({key:'revoked',unit:ids.altUnit}));
    const revoked=await rows('SELECT revoked_by,revoked_at FROM crm.kpi_sales_admin_grants WHERE user_id=$1',[ids.ver]);
    assert.equal(revoked[0].revoked_by,ids.admin);
    assert.ok(revoked[0].revoked_at);
    assert.equal(await count('kpi_verified_sales'),2);
    assert.equal(await count('kpi_verified_sale_events'),4);
  } finally { await db.close(); }
});
