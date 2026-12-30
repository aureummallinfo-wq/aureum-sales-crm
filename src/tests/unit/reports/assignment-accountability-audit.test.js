'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const { PGlite }=require('@electric-sql/pglite');

test('read-only legacy audit reconciles one workspace and does not report ART from old markers',async()=>{
  const db=new PGlite();
  const workspace='00000000-0000-0000-0000-000000000001';
  try{
    await db.exec(`CREATE SCHEMA crm;
      CREATE TABLE crm.leads(id int PRIMARY KEY,workspace_id uuid,assigned_agent_id int,source_id int,deleted_at timestamptz);
      CREATE TABLE crm.lead_sources(id int,workspace_id uuid,name text);
      CREATE TABLE crm.lead_assignment_history(id int PRIMARY KEY,lead_id int,to_agent_id int,created_at timestamptz,requires_action bool,first_action_at timestamptz);
      INSERT INTO crm.lead_sources VALUES (1,'${workspace}','Meta Lead Ads');
      INSERT INTO crm.leads VALUES (1,'${workspace}',10,1,NULL),(2,'${workspace}',10,1,NULL),(3,'${workspace}',10,1,NULL),(4,'${workspace}',10,1,NULL),(5,'${workspace}',NULL,1,NULL),(6,'00000000-0000-0000-0000-000000000002',10,1,NULL),(7,'${workspace}',10,1,now());
      INSERT INTO crm.lead_assignment_history VALUES (1,1,10,now()-interval '25 hours',true,NULL),(2,2,20,now()-interval '25 hours',true,NULL),(3,3,10,now()-interval '25 hours',false,now()-interval '26 hours'),(4,6,10,now()-interval '25 hours',true,NULL),(5,7,10,now()-interval '25 hours',true,NULL);`);
    const sql=fs.readFileSync(path.resolve(__dirname,'../../../../scripts/audit-lead-accountability.sql'),'utf8');
    assert.match(sql,/BEGIN READ ONLY;/);
    assert.match(sql,/ROLLBACK;/);
    const query=sql.slice(sql.indexOf('WITH scoped AS ('),sql.indexOf('ORDER BY grouping(source_bucket) DESC, source_bucket;')+'ORDER BY grouping(source_bucket) DESC, source_bucket;'.length).replace(":'workspace_id'",`'${workspace}'`);
    await db.exec('BEGIN READ ONLY;');
    const {rows}=await db.query(query);
    await db.exec('ROLLBACK;');
    const total=rows.find(row=>row.acquisition_bucket==='All scoped leads');
    assert.equal(Number(total.total_active_records),5);
    assert.equal(Number(total.currently_assigned),4);
    assert.equal(Number(total.missing_assignment_history),1);
    assert.equal(Number(total.latest_history_owner_mismatch),1);
    assert.equal(Number(total.legacy_pending_older_than_24h),1);
    assert.equal(Number(total.legacy_not_required),1);
    assert.equal(Number(total.invalid_stamp_clock),1);
    assert.equal(Number(total.legacy_first_action_stamp_present),1);
    assert.ok(!Object.keys(total).some(key=>/rate|pct|phone|name|email/.test(key)));
  }finally{await db.close();}
});
