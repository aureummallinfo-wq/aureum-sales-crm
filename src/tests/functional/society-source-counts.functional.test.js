'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { PGlite } = require('@electric-sql/pglite');
const { getSocietySourceSummary } = require('../../../backend/db/society-source-summary');

test('source counts distinguish claimed records from actual current ownership and preserve tenant scope', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE SCHEMA crm;
    CREATE TABLE crm.lead_bank_import_batches(id uuid,workspace_id uuid,status text);
    CREATE TABLE crm.lead_bank_records(id uuid,workspace_id uuid,import_batch_id uuid,state text,qa_status text,crm_lead_id uuid);
    CREATE TABLE crm.leads(id uuid,workspace_id uuid,assigned_agent_id uuid,deleted_at timestamptz,assigned_team_id uuid);
    CREATE TABLE crm.users(id uuid,workspace_id uuid,deleted_at timestamptz);
    CREATE TABLE crm.society_source_tags(id uuid PRIMARY KEY,workspace_id uuid,tag_key text,display_name text,active boolean);
    CREATE TABLE crm.lead_bank_source_classifications(workspace_id uuid,lead_bank_record_id uuid,source_tag_id uuid);
  `);
  const w='10000000-0000-0000-0000-000000000001', other='10000000-0000-0000-0000-000000000002';
  const batch='20000000-0000-0000-0000-000000000001', otherBatch='20000000-0000-0000-0000-000000000002';
  const tag='30000000-0000-0000-0000-000000000001', otherTag='30000000-0000-0000-0000-000000000002';
  const team='70000000-0000-0000-0000-000000000001', otherTeam='70000000-0000-0000-0000-000000000002';
  const id=(prefix,n)=>`${prefix}0000000-0000-0000-0000-${String(n).padStart(12,'0')}`;
  const query=async(sql,params=[]) => (await db.query(sql,params)).rows;
  await query("INSERT INTO crm.lead_bank_import_batches VALUES ($1,$2,'published'),($3,$4,'published')",[batch,w,otherBatch,other]);
  await query("INSERT INTO crm.society_source_tags VALUES ($1,$2,'bahria_town_lahore','Bahria Town Lahore',true),($3,$4,'bahria_town_lahore','Other workspace',true)",[tag,w,otherTag,other]);
  const owner=id('6',1);
  await query('INSERT INTO crm.users VALUES ($1,$2,NULL),($3,$2,now()),($4,$5,NULL)',[owner,w,id('6',2),id('6',3),other]);
  await query('INSERT INTO crm.leads VALUES ($1,$2,$3,NULL,$8),($4,$2,NULL,NULL,$8),($5,$2,$3,now(),$8),($6,$7,$14,NULL,$9),($10,$2,$3,NULL,$9),($11,$2,$12,NULL,$8),($13,$2,$14,NULL,$8)',[id('5',1),w,owner,id('5',2),id('5',3),id('5',4),other,team,otherTeam,id('5',5),id('5',6),id('6',2),id('5',7),id('6',3)]);
  const records=[
    ['claimed','ready',id('5',1)], // linked lead has a current owner
    ['claimed','ready',id('5',2)], // linked lead is unassigned
    ['claimed','ready',id('5',99)], // missing link target
    ['claimed','ready',id('5',3)], // deleted lead
    ['claimed','ready',id('5',4)], // a lead from a different workspace
    ['available','ready',null],
    ['quarantined','review',null],
    ['staged','duplicate',null],
    ['claimed','ready',id('5',5)], // another team in the same workspace
    ['claimed','ready',id('5',6)], // deleted owner
    ['claimed','ready',id('5',7)], // owner from a different workspace
  ];
  for (let i=0;i<records.length;i++) {
    const record=id('4',i+1), [state,qa,lead]=records[i];
    await query('INSERT INTO crm.lead_bank_records VALUES ($1,$2,$3,$4,$5,$6)',[record,w,batch,state,qa,lead]);
    await query('INSERT INTO crm.lead_bank_source_classifications VALUES ($1,$2,$3)',[w,record,tag]);
  }
  await query("INSERT INTO crm.lead_bank_records VALUES ($1,$2,$3,'claimed','ready',$4)",[id('4',99),other,otherBatch,id('5',4)]);
  await query('INSERT INTO crm.lead_bank_source_classifications VALUES ($1,$2,$3)',[other,id('4',99),otherTag]);
  const summary=await getSocietySourceSummary({query},w);
  assert.deepEqual(summary.coverage,{eligible:10,classified:10,unclassified:0});
  const {total,claimed,assigned,owner_issues,available,under_review}=summary.tags[0];
  assert.deepEqual({total,claimed,assigned,owner_issues,available,under_review},
    {total:10,claimed:8,assigned:2,owner_issues:6,available:1,under_review:1});
  const teamSummary=await getSocietySourceSummary({query},w,{isManager:true,managerTeamId:team});
  assert.equal(teamSummary.scope,'team_and_bank');
  assert.deepEqual(teamSummary.coverage,{eligible:7,classified:7,unclassified:0});
  assert.deepEqual(Object.fromEntries(['total','claimed','assigned','owner_issues','available','under_review'].map(k=>[k,teamSummary.tags[0][k]])),
    {total:7,claimed:5,assigned:1,owner_issues:4,available:1,under_review:1});
  const otherTeamSummary=await getSocietySourceSummary({query},w,{isManager:true,managerTeamId:otherTeam});
  assert.equal(otherTeamSummary.tags[0].claimed,1);assert.equal(otherTeamSummary.tags[0].assigned,1);
  await assert.rejects(getSocietySourceSummary({query},w,{isManager:true}),/SOURCE_SUMMARY_FORBIDDEN/);
  await query('UPDATE crm.leads SET assigned_agent_id=$1 WHERE id=$2',[owner,id('5',2)]);
  const refreshed=await getSocietySourceSummary({query},w);
  assert.equal(refreshed.tags[0].assigned,3);
  assert.equal(refreshed.tags[0].owner_issues,5);
  assert.equal(refreshed.tags[0].claimed,8);
  const otherSummary=await getSocietySourceSummary({query},other);
  assert.equal(otherSummary.tags[0].total,1);
  assert.equal(otherSummary.tags[0].assigned,1);
});

test('source summary UI explains claimed, current owners and availability with a Pakistan-time timestamp', async () => {
  const source=fs.readFileSync(path.resolve(__dirname,'../../../frontend/features/lead-bank/lead-bank-module.js'),'utf8');
  const state={role:'SUPER_ADMIN',screen:'lead-bank'};
  const summary={tags:[{display_name:'Bahria Town Lahore',total:7,claimed:5,assigned:1,owner_issues:4,available:1,under_review:1}],coverage:{unclassified:0,eligible:7},observed_at:'2026-12-28T12:00:00.000Z'};
  const context={state,window:{},sessionStorage:{getItem:()=>null,removeItem(){},setItem(){}},document:{addEventListener(){}},
    pageHeader:()=>'',render(){},URLSearchParams,apiFetch:async url=>url.endsWith('/summary')?{data:summary}:{data:[]}};
  vm.runInNewContext(source,context);
  await context.window.loadLeadBank();
  const html=context.window.renderLeadBank();
  assert.match(html,/Claimed/);
  assert.match(html,/Assigned now/);
  assert.match(html,/Owner issues/);
  assert.match(html,/duplicate or shared phones/);
  assert.match(html,/PKT/);
  state.role='SALES_AGENT';
  assert.doesNotMatch(context.window.renderLeadBank(),/Lead Bank source counts/);
});
