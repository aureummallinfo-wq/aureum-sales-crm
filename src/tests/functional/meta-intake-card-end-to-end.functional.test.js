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
    ['ready', 'Reviewed', 'Queued', 'Unique', 'Not required'],
    ['duplicate', 'Reviewed', 'Not queued', 'Possible duplicate', 'Confirmed duplicate'],
    ['excluded', 'Reviewed', 'Not queued', 'Duplicate', 'Not a duplicate']
  ];
  for (const [name,status,feedback,classification,decision] of cases) await sql.query("INSERT INTO crm.meta_lead_staging(workspace_id,idempotency_key,full_name,review_status,feedback_status,duplicate_status,duplicate_review_status,submitted_at) VALUES($1,$2,$2,$3,$4,$5,$6,'2026-12-01')",[workspace.id,name,status,feedback,classification,decision]);
  const actor = { id:'admin', role:'super_admin', workspace_id:workspace.id, status:'active' };
  const api = createRelationalApi({ repository:repo, workspaceId:workspace.id, sql, json:(res,status,body)=>{res.status=status;res.body=body;return true;}, readBody:async()=>({}), readBodyLimited:async()=>({}), safeText:v=>String(v||''), leadView:v=>v, customerView:v=>v, followUpView:v=>v, publicUser:v=>v, userManagementView:(_actor,v)=>v, notificationView:v=>v, rolePermissions:{} });
  const handlers = new Map();
  const controls = ['pending','sent','ready','duplicate'].map(key => ({ dataset:{metaCard:key}, addEventListener(type,fn){handlers.set(`${key}:${type}`,fn);} }));
  const document = { activeElement:null, visibilityState:'visible', querySelectorAll:selector=>selector==='[data-meta-card]'?controls:[], querySelector:()=>null, addEventListener(){} };
  const state = { authUser:null, ready:false, screen:'meta-inbox', role:'SUPER_ADMIN', drawer:null, metaInbox:{filters:{},pagination:{page:1,pageSize:10},selectedIds:[],items:[],summary:{}} };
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
  for(const key of ['pending','sent','ready','duplicate']) {
    handlers.get(`${key}:click`)();
    await latest;
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(state.metaInbox.filters.cardFilter,key);
    assert.equal(state.metaInbox.meta.total,expected[key].length,key);
    assert.equal(state.metaInbox.summary[summaryKeys[key]],expected[key].length,key);
    assert.deepEqual(new Set(Array.from(state.metaInbox.items,row=>row.full_name)),new Set(expected[key]),key);
    assert.match(context.window.renderMetaIntake(),new RegExp(`data-meta-card="${key}" aria-pressed="true"`));
    handlers.get(`${key}:click`)();
    await latest;
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(state.metaInbox.filters.cardFilter,'');
    assert.equal(state.metaInbox.meta.total,cases.length);
  }
});
