'use strict';

// Synthetic schema-backed test fixture only. Never use this helper to seed
// deployment data. It deliberately models a past approved reporting period
// so both independent proposals can be exercised without waiting for month end.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

async function createKpiVerifiedFinanceFixture({proposals=true}={}) {
  const db = new PGlite();
  await db.waitReady;
  const q = (statement, args=[]) => db.query(statement,args);
  const schema = name => fs.readFileSync(path.resolve(__dirname,'../../../db',name),'utf8');
  const id=Object.fromEntries(['w1','w2','t1','t2','t3','admin','admin2','recorder','recorder2','grantor','grantor2','manager','project','hr','a','b','other','l1','l2','l3','customer','customer2','unit','unit2','new1','new2','won1','assignment','transition','activity','calendar','calendar2'].map(k=>[k,randomUUID()]));
  const statements=[];
  const connectionStats={opens:0,releases:0,active:0,connections:[]};
  const sql={
    query:async (statement,args=[])=>{statements.push(statement);return (await q(statement,args)).rows;},
    pool:{connect:async ()=>{
      assert.equal(connectionStats.active,0,'KPI financial facts must reuse the operational snapshot, not open another connection');
      const token=++connectionStats.opens;
      connectionStats.active++;
      return {
        async query(statement,args=[]) {statements.push(statement); connectionStats.connections.push(token);return q(statement,args);},
        release(){connectionStats.active--;connectionStats.releases++;},
      };
    }},
  };
  const who=(key,role,workspace='w1')=>({id:key,db_id:id[key],role,workspace_id:id[workspace]});
  const range={startDate:'2025-01-01',endDate:'2025-01-31',startUtc:'2024-12-31T19:00:00.000Z',endUtcExclusive:'2025-01-31T19:00:00.000Z',cutoffUtcExclusive:'2025-01-31T19:00:00.000Z',asOf:null};
  const now=()=>new Date(range.asOf);
  let seeded=false;
  async function seedVerifiedFinance(){
    if(seeded)throw new Error('Synthetic verified finance fixture is already seeded.');
    await db.exec(schema('proposals/verified-sales-ledger.sql'));
    await db.exec(schema('proposals/verified-sales-targets.sql'));
    for(const [ws,rec,ad,grant] of [['w1','recorder','admin','grantor'],['w2','recorder2','admin2','grantor2']]){
      for(const table of ['kpi_sales_admin_grants','kpi_sales_target_admin_grants']){
        await q("INSERT INTO crm."+table+"(workspace_id,user_id,capability,granted_by,provenance_ref) VALUES($1,$2,'recorder',$4,'private-test-grant'),($1,$3,'verifier',$4,'private-test-grant')",[id[ws],id[rec],id[ad],id[grant]]);
      }
      const calendar=ws==='w1'?'calendar':'calendar2';
      const days=Array.from({length:31},(_,i)=>new Date(Date.UTC(2025,0,i+1)).toISOString().slice(0,10));
      await q("INSERT INTO crm.kpi_sales_target_calendars(id,workspace_id,start_date,end_date_exclusive,working_dates,version,recorded_by,verified_by,verified_at,provenance_ref) VALUES($1,$2,'2025-01-01','2025-02-01',$3::date[],1,$4,$5,'2024-12-15T10:00:00Z','private-approved-calendar')",
        [id[calendar],id[ws],days,id[rec],id[ad]]);
      for(const [agent,team] of ws==='w1'?[['a','t1'],['b','t2'],['manager','t1'],['project','t1']]:[['other','t3']]){
        const target=await q("SELECT crm.kpi_approve_sales_target($1,$2,$3,'2025-01-01','2025-02-01',$4,$5,$6,'2024-12-20T10:00:00Z',2,$7,'private-approved-target',$8) AS id",
          [id[ws],id[agent],id[team],id[calendar],id[rec],id[ad],ws==='w1'?'2000000.00':'99999999.99','target-'+agent]);
        id['target_'+agent]=target.rows[0].id;
      }
    }
    // The immutable recorded_at timestamps in the real proposal come from
    // the real database clock. These test-only updates simulate records that
    // genuinely existed before the 2025 period, as needed by true historical
    // cutoff behavior. Only the synthetic disposable PGlite fixture is touched;
    // approval authorization and chronology are still tested through the real
    // proposal functions, and append-only triggers are immediately restored.
    await db.exec("ALTER TABLE crm.kpi_sales_target_calendars DISABLE TRIGGER kpi_sales_target_calendar_immutable; UPDATE crm.kpi_sales_target_calendars SET recorded_at='2024-12-15T10:00:00Z'; ALTER TABLE crm.kpi_sales_target_calendars ENABLE TRIGGER kpi_sales_target_calendar_immutable;");
    await db.exec("ALTER TABLE crm.kpi_verified_sales_target_events DISABLE TRIGGER kpi_sales_target_event_immutable; UPDATE crm.kpi_verified_sales_target_events SET recorded_at='2024-12-20T10:00:00Z'; ALTER TABLE crm.kpi_verified_sales_target_events ENABLE TRIGGER kpi_sales_target_event_immutable;");
    for(const [ws,unit,rec,ad,lead,customer,agent,team,amount] of [
      ['w1','unit','recorder','admin','l1','customer','a','t1','1250000.09'],
      ['w2','unit2','recorder2','admin2','l3','customer2','other','t3','99999999.99'],
    ]){
      await q("INSERT INTO crm.kpi_sale_unit_identities(id,workspace_id,canonical_system,external_unit_key,registered_by,verified_by,verified_at,provenance_ref) VALUES($1,$2,'fixture','private-unit-'||$3,$4,$5,'2024-12-01','private-unit-proof')",[id[unit],id[ws],unit,id[rec],id[ad]]);
      const sale=await q("SELECT crm.kpi_record_verified_sale($1,$2,$3,$4,$5,$6,$7,$8,'2025-01-03T10:00:00Z','2025-01-04T10:00:00Z',$9,'private-credit','private-provenance',$10) AS id",
        [id[ws],id[unit],id[lead],id[customer],id[agent],id[team],id[rec],id[ad],amount,'sale-'+unit]);
      id['sale_'+ws]=sale.rows[0].id;
      await q("INSERT INTO crm.kpi_sales_coverage(workspace_id,start_utc,end_utc_exclusive,complete,recorded_by,verified_by,verified_at,provenance_ref) VALUES($1,$2,$3,true,$4,$5,date_trunc('milliseconds',clock_timestamp()),'private-reconciliation')",
        [id[ws],range.startUtc,range.cutoffUtcExclusive,id[rec],id[ad]]);
    }
    // Known current snapshot includes the synthetic backfilled ledger and its
    // reconciled coverage; the PKT historical cutoff is still frozen in range.
    range.asOf=new Date(Date.parse((await q('SELECT clock_timestamp()::text AS current')).rows[0].current)+600_000).toISOString();
    seeded=true;
  }
  try {
    await db.exec(schema('migrations/002_production_crm_schema.sql').replace(/CREATE EXTENSION IF NOT EXISTS pgcrypto;/i,''));
    await db.exec(schema('migrations/017_staff_positions.sql'));
    const closureColumn=schema('migrations/012_opportunity_closure.sql').match(/ALTER TABLE crm\.follow_ups ADD COLUMN IF NOT EXISTS cancelled_by_closure boolean NOT NULL DEFAULT false;/i);
    assert.ok(closureColumn);
    await db.exec(closureColumn[0]);
    await db.exec(schema('migrations/044_followup_command_receipts.sql'));
    for(const ws of ['w1','w2']) await q('INSERT INTO crm.workspaces(id,legacy_id,name) VALUES($1,$2,$2)',[id[ws],ws]);
    for(const [team,ws] of [['t1','w1'],['t2','w1'],['t3','w2']]) await q('INSERT INTO crm.teams(id,workspace_id,legacy_id,name) VALUES($1,$2,$3,$3)',[id[team],id[ws],team]);
    for(const [key,ws,team,role] of [
      ['admin','w1',null,'super_admin'],['admin2','w2',null,'super_admin'],
      ['recorder','w1',null,'super_admin'],['recorder2','w2',null,'super_admin'],
      ['grantor','w1',null,'super_admin'],['grantor2','w2',null,'super_admin'],
      ['manager','w1','t1','sales_manager'],['project','w1','t1','project_manager'],['hr','w1',null,'hr'],
      ['a','w1','t1','sales_agent'],['b','w1','t2','sales_agent'],['other','w2','t3','sales_agent']
    ]) await q("INSERT INTO crm.users(id,workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES($1,$2,$3,$4,$3,'private-hash',$5,$6)",[id[key],id[ws],key,key+'@example.invalid',role,team?id[team]:null]);
    for(const [status,ws,name] of [['new1','w1','New'],['won1','w1','Closed Won'],['new2','w2','New']]) await q('INSERT INTO crm.lead_statuses(id,workspace_id,name,slug) VALUES($1,$2,$3,$4)',[id[status],id[ws],name,status]);
    for(const [key,ws,team,agent,status] of [['l1','w1','t1','a','won1'],['l2','w1','t2','b','new1'],['l3','w2','t3','other','new2']]) await q("INSERT INTO crm.leads(id,workspace_id,legacy_id,full_name,email,phone,budget,assigned_team_id,assigned_agent_id,status_id,created_at,received_at,updated_at) VALUES($1,$2,$3,'private-lead-name','private@invalid','private-phone','99999999',$4,$5,$6,'2025-01-01T03:00:00Z','2025-01-01T03:00:00Z','2025-01-03T10:00:00Z')",[id[key],id[ws],key,id[team],id[agent],id[status]]);
    await q("INSERT INTO crm.lead_assignment_history(id,lead_id,to_agent_id,created_at) VALUES($1,$2,$3,'2025-01-02T10:00:00Z')",[id.assignment,id.l1,id.a]);
    await q("INSERT INTO crm.lead_status_history(id,lead_id,from_status_id,to_status_id,created_at) VALUES($1,$2,$3,$4,'2025-01-03T10:00:00Z')",[id.transition,id.l1,id.new1,id.won1]);
    await q("INSERT INTO crm.lead_activities(id,lead_id,actor_user_id,activity_type,description,metadata,created_at) VALUES($1,$2,$3,'Call','private-description',$4,'2025-01-02T11:00:00Z')",[id.activity,id.l1,id.a,JSON.stringify({task_type:'Call',task_subtype:'Answered',task_outcome:'Connected'})]);
    for(const [key,ws,lead,team,agent] of [['customer','w1','l1','t1','a'],['customer2','w2','l3','t3','other']]) await q("INSERT INTO crm.customers(id,workspace_id,lead_id,full_name,assigned_team_id,assigned_agent_id) VALUES($1,$2,$3,'private-customer',$4,$5)",[id[key],id[ws],id[lead],id[team],id[agent]]);
    range.asOf=new Date(Date.parse((await q('SELECT clock_timestamp()::text AS current')).rows[0].current)+600_000).toISOString();
    if(proposals)await seedVerifiedFinance();
    // Historical lead state is intentionally unavailable; activity and financial history remain usable.
    const expected=Object.freeze({total:null,calling:1,won:1,salesCount:1,salesValue:1250000.09,averageSale:1250000.09,
      targetQty:8,targetValue:8000000,targetQtyPct:12.5,targetValuePct:15.625001125,targetAchieved:'Below target'});
    return {db,q,sql,id,who,range,now,statements,connectionStats,seedVerifiedFinance,expected};
  } catch(e){
    await db.close();
    throw e;
  }
}

module.exports={createKpiVerifiedFinanceFixture};
