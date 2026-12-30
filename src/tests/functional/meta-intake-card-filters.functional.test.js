'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { createNeonRepository } = require('../../../backend/db/neon-repository');
const { createRelationalApi } = require('../../../backend/db/relational-api');

const migration = name => fs.readFileSync(path.join(__dirname, '../../../db/migrations', name), 'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', '');

test('Meta Intake cards use the same scoped database predicates for counts, pages, and API versions', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  for (const file of ['002_production_crm_schema.sql', '003_workspace_settings.sql', '004_crm_integration_metadata.sql', '012_opportunity_closure.sql', '014_edit_saved_notes.sql', '015_meta_crm_feedback.sql', '023_lead_received_at.sql', '027_meta_lead_staging.sql', '028_meta_lead_attribution.sql', '029_meta_lead_final_fields.sql', '038_meta_duplicate_phone_quality.sql', '045_lead_multi_phone_storage.sql']) await db.exec(migration(file));
  const sql = { query: async (text, args = []) => (await db.query(text, args)).rows };
  const repo = createNeonRepository(sql);
  const [workspace] = await sql.query("INSERT INTO crm.workspaces(name,legacy_id) VALUES('Cards A','cards-a') RETURNING id");
  const [other] = await sql.query("INSERT INTO crm.workspaces(name,legacy_id) VALUES('Cards B','cards-b') RETURNING id");
  const [lead] = await sql.query("INSERT INTO crm.leads(workspace_id,legacy_id,full_name) VALUES($1,'existing','Existing') RETURNING id", [workspace.id]);
  const cases = [
    { id:'pending', status:'Pending review', feedback:'Not queued', quality:'Unique', review:'Not required', city:'Lahore' },
    { id:'status-sent', status:'Sent to CRM', feedback:'Ready for Meta', quality:'Unique', review:'Not required', city:'Lahore' },
    { id:'linked-sent', status:'Reviewed', feedback:'Queued', quality:'Unique', review:'Not required', city:'Lahore', lead:lead.id, phoneStatus:'too_long', source:'instagram' },
    { id:'both-sent', status:'Sent to CRM', feedback:'Sent', quality:'Unique', review:'Not required', city:'Lahore', lead:lead.id },
    { id:'auto-duplicate', status:'Reviewed', feedback:'Failed', quality:'Duplicate', review:'Pending review', city:'Lahore', phoneStatus:'incomplete' },
    { id:'false-positive', status:'Reviewed', feedback:'Not queued', quality:'Duplicate', review:'Not a duplicate', city:'Lahore' },
    { id:'manual-confirmed', status:'Reviewed', feedback:'Not queued', quality:'Possible duplicate', review:'Confirmed duplicate', city:'Lahore' },
    { id:'merged', status:'Reviewed', feedback:'Not queued', quality:'Unique', review:'Merged', city:'Lahore' },
    { id:'possible', status:'Reviewed', feedback:'Not queued', quality:'Possible duplicate', review:'Pending review', city:'Lahore' },
    { id:'other-city', status:'Reviewed', feedback:'Ready for Meta', quality:'Unique', review:'Not required', city:'Karachi', form:'form-b', source:'instagram', submitted:'2026-12-03' },
    ...Array.from({ length: 11 }, (_, i) => ({id:`pending-extra-${i}`, status:'Pending review', feedback:'Not queued', quality:'Unique', review:'Not required', city:'Lahore'}))
  ];
  for (const c of cases) await sql.query(`INSERT INTO crm.meta_lead_staging(workspace_id,idempotency_key,full_name,city,form_id,source_channel,submitted_at,review_status,feedback_status,duplicate_status,duplicate_review_status,crm_lead_id,phone_validation_status,updated_at) VALUES($1,$2,$2,$3,$4,$5,$6::date,$7,$8,$9,$10,$11,$12,'2026-12-01')`, [workspace.id,c.id,c.city,c.form || 'form-a',c.source || 'facebook',c.submitted || '2026-12-01',c.status,c.feedback,c.quality,c.review,c.lead || null,c.phoneStatus || 'valid']);
  await sql.query("INSERT INTO crm.meta_lead_staging(workspace_id,idempotency_key,full_name,review_status) VALUES($1,'other-workspace','Other workspace','Pending review')", [other.id]);
  const admin = { id:'admin', role:'super_admin', workspace_id:workspace.id, status:'active' };
  const agent = { id:'agent', role:'sales_agent', workspace_id:workspace.id, status:'active' };
  const manager = { id:'manager', role:'sales_manager', workspace_id:workspace.id, status:'active' };
  const foreignAdmin = { ...admin, workspace_id:other.id };
  const api = createRelationalApi({repository:repo, workspaceId:workspace.id, sql, json:(res,status,body)=>{res.status=status;res.body=body;return true;}, readBody:async()=>({}), readBodyLimited:async()=>({}), safeText:v=>String(v||''), leadView:v=>v, customerView:v=>v, followUpView:v=>v, publicUser:v=>v, userManagementView:(_a,v)=>v, notificationView:v=>v, rolePermissions:{}});
  const request = async (route, actor=admin) => { const res={}; await api.handle({method:'GET'},res,new URL(route,'http://crm.test'),actor); return res; };
  const baseline = await request('/api/meta/staging?pageSize=10');
  assert.equal(baseline.status,200);
  assert.equal(baseline.body.meta.total,cases.length);
  assert.equal(baseline.body.summary.pendingReview,12);
  assert.equal(baseline.body.summary.sentToCrm,3);
  assert.equal(baseline.body.summary.readyForMeta,3);
  assert.equal(baseline.body.summary.duplicateCount,3);
  for (const [card, total, summaryKey] of [['pending',12,'pendingReview'],['sent',3,'sentToCrm'],['ready',3,'readyForMeta'],['duplicate',3,'duplicateCount']]) {
    const response=await request(`/api/meta/staging?cardFilter=${card}&page=1&pageSize=10`);
    assert.equal(response.status,200,card);
    assert.equal(response.body.meta.total,total,card);
    assert.equal(response.body.summary[summaryKey],total,card);
    assert.equal(response.body.summary.total,cases.length,card);
    for (const metric of ['pendingReview','sentToCrm','readyForMeta','duplicateCount']) assert.equal(response.body.summary[metric],baseline.body.summary[metric],`${card}: ${metric} remains available`);
    assert.equal(response.body.summary.version,response.body.meta.version,card);
    const second=await request(`/api/meta/staging?cardFilter=${card}&page=2&pageSize=10`);
    assert.equal(response.body.data.length+second.body.data.length,total,card);
    assert.equal(new Set([...response.body.data,...second.body.data].map(x=>x.id)).size,total,card);
    const version=await request(`/api/meta/staging/version?cardFilter=${card}`);
    assert.equal(version.body.data.version,response.body.meta.version,card);
  }
  const duplicates=await request('/api/meta/staging?cardFilter=duplicate');
  assert.deepEqual(new Set(duplicates.body.data.map(row=>row.full_name)),new Set(['auto-duplicate','manual-confirmed','merged']));
  const quality=await request('/api/meta/staging?quality=duplicate');
  assert.equal(quality.body.meta.total,duplicates.body.meta.total,'generic duplicate filter shares the effective definition');
  assert.deepEqual(new Set(quality.body.data.map(row=>row.full_name)),new Set(duplicates.body.data.map(row=>row.full_name)));
  const sent=await request('/api/meta/staging?cardFilter=sent');
  assert.deepEqual(new Set(sent.body.data.map(row=>row.full_name)),new Set(['status-sent','linked-sent','both-sent']));
  const legacy=await request('/api/meta/staging?status=Sent+to+CRM');
  assert.equal(legacy.body.meta.total,2,'existing status dropdown remains exact status');
  const filtered=await request('/api/meta/staging?cardFilter=ready&city=Karachi');
  assert.equal(filtered.body.meta.total,1);
  assert.equal(filtered.body.summary.readyForMeta,1);
  const restricted=await request('/api/meta/staging?cardFilter=ready&formId=form-a&source=facebook&city=Lahore&dateFrom=2026-12-01&dateTo=2026-12-01&q=status-sent');
  assert.equal(restricted.body.meta.total,1,'unrelated form, source, date, city and search filters remain applied');
  assert.deepEqual(restricted.body.data.map(row=>row.full_name),['status-sent']);

  // Each displayed card count previews the result of activating that card.
  // A manually selected status remains in force for Ready/Duplicate; Pending
  // and Sent replace it. Duplicate alone replaces the manual quality filter.
  const conflict='status=Reviewed&quality=invalid_phone';
  const prospective=await request(`/api/meta/staging?${conflict}`);
  assert.equal(prospective.body.meta.total,2);
  assert.equal(prospective.body.summary.total,2);
  assert.equal(prospective.body.summary.pendingReview,0);
  assert.equal(prospective.body.summary.sentToCrm,1);
  assert.equal(prospective.body.summary.readyForMeta,1);
  assert.equal(prospective.body.summary.duplicateCount,3);
  for (const [card,metric] of [['pending','pendingReview'],['sent','sentToCrm'],['ready','readyForMeta'],['duplicate','duplicateCount']]) {
    const next=await request(`/api/meta/staging?${conflict}&cardFilter=${card}`);
    assert.equal(next.status,200,card);
    assert.equal(next.body.meta.total,prospective.body.summary[metric],`${card}: preview equals complete result count, even with conflicting controls`);
    assert.equal(next.body.summary[metric],next.body.meta.total,`${card}: active card agrees with selected result count`);
    assert.equal((await request(`/api/meta/staging/version?${conflict}&cardFilter=${card}`)).body.data.version,next.body.meta.version);
  }
  const rejected=await request('/api/meta/staging?status=Rejected');
  assert.equal(rejected.body.meta.total,0);
  assert.equal(rejected.body.summary.pendingReview,12,'pending previews clearing status');
  assert.equal(rejected.body.summary.sentToCrm,3,'sent previews clearing status');
  assert.equal(rejected.body.summary.readyForMeta,0,'ready preserves status');
  assert.equal(rejected.body.summary.duplicateCount,0,'duplicate preserves status');

  assert.equal((await request('/api/meta/staging?cardFilter=invalid')).status,400);
  for (const route of ['/api/meta/staging','/api/meta/staging/version']) {
    assert.equal((await request(`${route}?cardFilter=__proto__`)).status,400);
    assert.equal((await request(`${route}?cardFilter=pending`,agent)).status,403);
    assert.equal((await request(`${route}?cardFilter=pending`,foreignAdmin)).status,403);
    assert.equal((await request(`${route}?cardFilter=pending`,manager)).status,200);
  }
  const untouched=await sql.query('SELECT count(*)::int AS count FROM crm.meta_lead_staging WHERE workspace_id=$1',[workspace.id]);
  assert.equal(untouched[0].count,cases.length,'filtering never removes staging records');

  const prospectiveBefore=(await request(`/api/meta/staging?${conflict}&cardFilter=ready`)).body;
  await sql.query("UPDATE crm.meta_lead_staging SET duplicate_review_status='Not a duplicate',updated_at='2030-01-01' WHERE workspace_id=$1 AND idempotency_key='manual-confirmed'",[workspace.id]);
  const prospectiveAfter=(await request(`/api/meta/staging?${conflict}&cardFilter=ready`)).body;
  assert.equal(prospectiveAfter.meta.total,prospectiveBefore.meta.total,'update is outside active filtered records');
  assert.equal(prospectiveAfter.summary.duplicateCount,prospectiveBefore.summary.duplicateCount-1);
  assert.notEqual(prospectiveAfter.meta.version,prospectiveBefore.meta.version,'prospective count changes outside active results invalidate polling');
  assert.equal((await request(`/api/meta/staging/version?${conflict}&cardFilter=ready`)).body.data.version,prospectiveAfter.meta.version);
  const before=(await request('/api/meta/staging?cardFilter=pending')).body.meta.version;
  await sql.query("UPDATE crm.meta_lead_staging SET feedback_status='Ready for Meta',updated_at='2030-01-02' WHERE workspace_id=$1 AND idempotency_key='auto-duplicate'",[workspace.id]);
  const after=await request('/api/meta/staging?cardFilter=pending');
  assert.notEqual(after.body.meta.version,before,'changes outside selected card refresh summary');
  assert.equal(after.body.meta.version,(await request('/api/meta/staging/version?cardFilter=pending')).body.data.version);
  assert.equal((await repo.getMetaLeadStagingSummary(other.id)).total,1,'separate workspace remains separate');
});
