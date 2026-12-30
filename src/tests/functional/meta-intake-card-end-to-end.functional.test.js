'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { PGlite } = require('@electric-sql/pglite');
const { createNeonRepository } = require('../../../backend/db/neon-repository');
const { createRelationalApi } = require('../../../backend/db/relational-api');

const migration = name => fs.readFileSync(path.join(__dirname, '../../../db/migrations', name), 'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', '');
const frontend = fs.readFileSync(path.join(__dirname, '../../../frontend/meta-intake-runtime.js'), 'utf8');

test('Meta Intake card events drive the real API and database results', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  for (const name of ['002_production_crm_schema.sql','003_workspace_settings.sql','004_crm_integration_metadata.sql','012_opportunity_closure.sql','014_edit_saved_notes.sql','015_meta_crm_feedback.sql','023_lead_received_at.sql','027_meta_lead_staging.sql','028_meta_lead_attribution.sql','029_meta_lead_final_fields.sql','038_meta_duplicate_phone_quality.sql','045_lead_multi_phone_storage.sql']) await db.exec(migration(name));
  const sql = { query: async (text, params=[]) => (await db.query(text,params)).rows };
  const repo = createNeonRepository(sql);
  const [workspace] = await sql.query("INSERT INTO crm.workspaces(name,legacy_id) VALUES('Card integration','card-integration') RETURNING id");
  const cases = [
    ['pending', 'Pending review', 'Not queued', 'Unique', 'Not required'],
    ['sent', 'Sent to CRM', 'Ready for Meta', 'Unique', 'Not required'],
    ['ready', 'Reviewed', 'Queued', 'Unique', 'Not required', 'incomplete'],
    ['duplicate', 'Reviewed', 'Not queued', 'Possible duplicate', 'Confirmed duplicate'],
    ['excluded', 'Reviewed', 'Not queued', 'Duplicate', 'Not a duplicate']
  ];
  for (const [name,status,feedback,classification,decision,phoneStatus] of cases) await sql.query("INSERT INTO crm.meta_lead_staging(workspace_id,idempotency_key,full_name,review_status,feedback_status,duplicate_status,duplicate_review_status,phone_validation_status,form_id,submitted_at) VALUES($1,$2,$2,$3,$4,$5,$6,$7,'form-a','2026-12-01')",[workspace.id,name,status,feedback,classification,decision,phoneStatus||'valid']);
  await sql.query("INSERT INTO crm.meta_lead_staging(workspace_id,idempotency_key,full_name,review_status,form_id) VALUES($1,'other-form','other-form','Pending review','form-b')",[workspace.id]);
  const actor = { id:'admin', role:'super_admin', workspace_id:workspace.id, status:'active' };
  const api = createRelationalApi({ repository:repo, workspaceId:workspace.id, sql, json:(res,status,body)=>{res.status=status;res.body=body;return true;}, readBody:async()=>({}), readBodyLimited:async()=>({}), safeText:v=>String(v||''), leadView:v=>v, customerView:v=>v, followUpView:v=>v, publicUser:v=>v, userManagementView:(_actor,v)=>v, notificationView:v=>v, rolePermissions:{} });
  const handlers = new Map();
  const controls = ['pending','sent','ready','duplicate'].map(key => ({ dataset:{metaCard:key}, addEventListener(type,fn){handlers.set(`${key}:${type}`,fn);} }));
  const control=key=>({addEventListener(type,fn){handlers.set(`${key}:${type}`,fn);}});
  const status=control('status'), quality=control('quality'), clearCard=control('clear-card'), clear=control('clear');
  const document = { activeElement:null, visibilityState:'visible', querySelectorAll:selector=>selector==='[data-meta-card]'?controls:selector==='[data-meta-card-clear]'?[clearCard]:selector==='[data-meta-intake-clear]'?[clear]:[], querySelector:selector=>selector==='[data-meta-intake-status]'?status:selector==='[data-meta-intake-quality]'?quality:selector==='[data-meta-card-clear]'?clearCard:selector==='[data-meta-intake-clear]'?clear:null, addEventListener(){} };
  const state = { authUser:null, ready:false, screen:'meta-inbox', role:'SUPER_ADMIN', drawer:null, metaInbox:{filters:{formId:'form-a'},pagination:{page:1,pageSize:10},selectedIds:[],items:[],summary:{}} };
  let latest;
  const apiFetch = url => {
    latest = (async()=>{ const res={}; await api.handle({method:'GET'},res,new URL(url,'http://crm.test'),actor); if(res.status!==200) throw Error(`HTTP ${res.status}`); return res.body; })();
    return latest;
  };
  const context = vm.createContext({ state,document,URLSearchParams,Date,setTimeout,clearTimeout,icons:{search:''},window:{addEventListener(){},setTimeout(){},clearTimeout(){},setInterval(){}},pageHeader:()=>'',render:()=>{},renderDrawer:()=>'',bind:()=>{},apiFetch });
  vm.runInContext(frontend,context);
  state.authUser={id:'admin'}; state.ready=true; context.bind();
  await context.window.loadMetaIntake();
  const expected = {pending:['pending'],sent:['sent'],ready:['sent','ready'],duplicate:['duplicate']};
  const summaryKeys = {pending:'pendingReview',sent:'sentToCrm',ready:'readyForMeta',duplicate:'duplicateCount'};
  const settle=async()=>{await latest;await new Promise(resolve=>setImmediate(resolve));};
  for(const key of ['pending','sent','ready','duplicate']) {
    const before=state.metaInbox.summary[summaryKeys[key]];
    state.metaInbox.selectedIds=['previous-selection'];
    handlers.get(`${key}:click`)();
    await settle();
    assert.equal(state.metaInbox.filters.cardFilter,key);
    assert.equal(state.metaInbox.filters.formId,'form-a',key);
    assert.equal(state.metaInbox.selectedIds.length,0,key);
    assert.equal(state.metaInbox.meta.total,expected[key].length,key);
    assert.equal(state.metaInbox.meta.total,before,`${key}: displayed preview equals API filtered rows`);
    assert.equal(state.metaInbox.summary[summaryKeys[key]],expected[key].length,key);
    assert.deepEqual(new Set(Array.from(state.metaInbox.items,row=>row.full_name)),new Set(expected[key]),key);
    assert.match(context.window.renderMetaIntake(),new RegExp(`data-meta-card="${key}" aria-pressed="true"`));
    handlers.get(`${key}:click`)();
    await settle();
    assert.equal(state.metaInbox.filters.cardFilter,'');
    assert.equal(state.metaInbox.meta.total,cases.length);
  }

  handlers.get('status:change')({target:{value:'Sent to CRM'}}); await settle();
  assert.equal(state.metaInbox.meta.total,1);
  assert.equal(state.metaInbox.summary.pendingReview,1,'pending remains useful while another status is selected');
  handlers.get('pending:click')();
  assert.equal(state.metaInbox.filters.cardFilter,'pending');
  await settle();
  assert.equal(state.metaInbox.filters.status,'');
  assert.deepEqual(Array.from(state.metaInbox.items,row=>row.full_name),['pending']);
  handlers.get('clear-card:click')(); await settle();
  assert.equal(state.metaInbox.filters.formId,'form-a');
  handlers.get('status:change')({target:{value:'Reviewed'}}); await settle();
  handlers.get('quality:change')({target:{value:'invalid_phone'}}); await settle();
  assert.equal(state.metaInbox.meta.total,1);
  assert.equal(state.metaInbox.summary.duplicateCount,1,'duplicate previews replacing quality only');
  handlers.get('duplicate:click')(); await settle();
  assert.equal(state.metaInbox.filters.status,'Reviewed');
  assert.equal(state.metaInbox.filters.quality,'');
  assert.deepEqual(Array.from(state.metaInbox.items,row=>row.full_name),['duplicate']);
  handlers.get('clear:click')(); await settle();
  assert.equal(state.metaInbox.meta.total,cases.length+1,'Clear restores all forms and cards');
  assert.ok(!state.metaInbox.filters.formId);
});
