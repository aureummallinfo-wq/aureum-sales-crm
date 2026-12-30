const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { createNeonRepository } = require('../../../backend/db/neon-repository');
const { createRelationalApi } = require('../../../backend/db/relational-api');
const { startApiServer } = require('../helpers/api-test-server');

const filters = 'q=Checkbox+Filter+QA&recentTaskType=Call&recentTaskType=Meeting&recentTaskSubtype=Answered&recentTaskSubtype=Company&temperature=Hot&temperature=Cold';
const hotFilters = 'q=Checkbox+Filter+QA&recentTaskType=Call&recentTaskType=Meeting&recentTaskSubtype=Answered&recentTaskSubtype=Company&temperature=Hot';

async function verifyFilters(get, route, ids) {
  const rows = async filter => (await get(`${route}?${filter}`)).data.map(item => item.id);
  assert.deepEqual(new Set(await rows(filters)), new Set(ids.all));
  assert.deepEqual(new Set(await rows(hotFilters)), new Set(ids.hot));
  assert.deepEqual(new Set(await rows(`${filters}&city=Islamabad&city=Lahore`)), new Set(ids.all));
  assert.deepEqual(new Set(await rows(`${filters}&city=Lahore`)), new Set(ids.all.filter(id => id !== ids.islamabad)));
  assert.deepEqual(new Set(await rows(`${filters}&source=Website&source=Manual+Entry`)), new Set(ids.all));
  assert.deepEqual(await rows(`${filters}&source=Website`), [ids.islamabad]);
  assert.deepEqual(new Set(await rows(`${filters}&origin=meta&origin=manual`)), new Set(ids.all));
  assert.deepEqual(new Set(await rows(`${filters}&assignment=unassigned&assignment=assigned`)), new Set(ids.all));
  assert.deepEqual(new Set(await rows(`${filters}&statusTag=Qualified&statusTag=Cold`)), new Set([ids.islamabad, ids.meetings[0]]));
  assert.deepEqual(new Set(await rows('q=Checkbox+Filter+QA&recentTaskType=Call&recentTaskSubtype=Answered')), new Set(ids.answered));
  assert.deepEqual(new Set(await rows('q=Checkbox+Filter+QA&recentTaskType=Meeting&recentTaskSubtype=Company')), new Set(ids.meetings));
  const page = await get(`${route}?${filters}&page=1&pageSize=10`);
  const nextPage = await get(`${route}?${filters}&page=2&pageSize=10`);
  assert.equal(page.meta.total, ids.all.length);
  assert.equal(nextPage.meta.total, ids.all.length);
  assert.equal(page.meta.assignedCount, ids.all.length);
  assert.equal(page.meta.newCount, ids.newCount);
  assert.equal(page.meta.statusTagCounts.Qualified, 1);
  assert.equal(page.meta.statusTagCounts.Cold, 1);
  assert.equal(nextPage.meta.statusTagCounts.Qualified, 1);
  assert.equal(page.data.length, 10);
  assert.equal(nextPage.data.length, ids.all.length - 10);
  assert.deepEqual(new Set([...page.data, ...nextPage.data].map(item => item.id)), new Set(ids.all));
  const tagged = await get(`${route}?${filters}&statusTag=Qualified&page=1&pageSize=10`);
  assert.equal(tagged.meta.total, 1);
  assert.equal(tagged.meta.assignedCount, 1);
  assert.equal(tagged.meta.statusTagCounts.Qualified, 1);
  assert.equal(tagged.meta.statusTagCounts.Cold, 1, 'facet must ignore its own selected tag');
  const twoTags = await get(`${route}?${filters}&statusTag=Qualified&statusTag=Cold&page=1&pageSize=10`);
  assert.equal(twoTags.meta.total, 2);
  assert.equal(twoTags.meta.statusTagCounts.Qualified, 1);
  assert.equal(twoTags.meta.statusTagCounts.Cold, 1);
  const cityFacet = await get(`${route}?${filters}&city=Islamabad&statusTag=Cold&page=1&pageSize=10`);
  assert.equal(cityFacet.meta.total, 0);
  assert.equal(cityFacet.meta.newCount, 0);
  assert.equal(cityFacet.meta.assignedCount, 0);
  assert.equal(cityFacet.meta.statusTagCounts.Qualified, 1, 'other filters constrain tag facets');
  assert.equal(cityFacet.meta.statusTagCounts.Cold, 0);
  const empty = await get(`${route}?${filters}&city=Unknown+City&page=1&pageSize=10`);
  assert.equal(empty.meta.total, 0);
  assert.equal(empty.meta.newCount, 0);
  assert.equal(empty.meta.assignedCount, 0);
  assert.ok(Object.values(empty.meta.statusTagCounts).every(value => value === 0));
  assert.deepEqual(empty.meta.filters.statuses, page.meta.filters.statuses, 'scope status facet must not depend on selected filters');
  assert.deepEqual(empty.meta.filters.sources, page.meta.filters.sources, 'source facet must not depend on selected filters');
  assert.ok(page.meta.filters.sources.includes('Website'));
  assert.ok(page.meta.filters.sources.includes('Manual Entry'));
  assert.ok(!page.meta.filters.sources.includes('Partner Portal'), 'another agent source must not leak');
}

test('memory API combines repeated lead filters across all permitted results', async t => {
  const api = await startApiServer(t, { env: { DATABASE_URL_UNPOOLED: '', EXPO_PUSH_ENABLED: 'false', CRM_READINESS: '0' } });
  const user = await api.login('adan@aureum.com');
  const other = await api.login('saqib@aureum.com');
  const admin = await api.login('waqas@aureum.com');
  const request = (route, cookie = user, method = 'GET', body, key) => api.request(route, {
    method,
    headers: { cookie, 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const get = async route => { const reply = await request(route); assert.equal(reply.response.status, 200, reply.text); return reply.body; };
  const addedSource = await request('/api/settings/lead-sources', admin, 'POST', { name: 'Partner Portal' });
  assert.equal(addedSource.response.status, 201, addedSource.text);
  const addedMetaSource = await request('/api/settings/lead-sources', admin, 'POST', { name: 'meta_lead_ads' });
  assert.ok([201, 409].includes(addedMetaSource.response.status), addedMetaSource.text);
  async function create(index, task, temperature, cookie = user) {
    const created = await request('/api/leads', cookie, 'POST', { full_name: `Checkbox Filter QA ${index}`, phone: `+92309541${String(index).padStart(4, '0')}`, city: index === 1 ? 'Islamabad' : 'Lahore', lead_source: index === 1 ? 'Website' : index === 6 || index === 19 ? 'Partner Portal' : index === 20 ? 'meta_lead_ads' : 'Manual Entry', interested_in: 'Apartment', tags: index === 1 ? ['Qualified'] : index === 2 ? ['Cold'] : [] });
    assert.equal(created.response.status, 201, created.text);
    const id = created.body.data.id;
    const result = await request(`/api/leads/${id}/task-centre`, cookie, 'POST', {
      recent: { ...task, notes: 'QA task.' },
      next: { task_type: 'Message', task_subtype: 'SMS', task_channel: 'SMS', task_outcome: 'Sent', notes: 'Future reminder.', due_date: '2099-12-30', due_time: '14:30' },
      temperature
    }, `checkbox-filter-${id}`);
    assert.ok([200, 201].includes(result.response.status), result.text);
    if (index === 1 || index === 2 || index === 6) {
      const tagged = await request(`/api/leads/${id}`, cookie, 'PATCH', { tags: [index === 1 ? 'Qualified' : 'Cold'] });
      assert.equal(tagged.response.status, 200, tagged.text);
    }
    return { id, reminder: result.body.data?.id };
  }
  const answered = await create(1, { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected' }, 'hot');
  const meeting = await create(2, { task_type: 'Meeting', task_subtype: 'Company', task_outcome: 'Done' }, 'hot');
  const cold = await create(3, { task_type: 'Meeting', task_subtype: 'Company', task_outcome: 'Done' }, 'cold');
  const unanswered = await create(4, { task_type: 'Call', task_subtype: 'Not answered', task_outcome: 'Busy' }, 'hot');
  const switched = await create(5, { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected' }, 'hot');
  const change = await request(`/api/follow-ups/${switched.reminder}/task-centre`, user, 'PATCH', {
    recent: { task_type: 'Message', task_subtype: 'WhatsApp', task_channel: 'WhatsApp', task_outcome: 'Customer replied', notes: 'Latest recorded task.' },
    next: { task_type: 'Message', task_subtype: 'SMS', task_channel: 'SMS', task_outcome: 'Sent', notes: 'Future reminder.', due_date: '2099-12-30', due_time: '14:30' },
    temperature: 'hot'
  });
  assert.equal(change.response.status, 200, change.text);
  const moreAnswered = [];
  for (let index = 10; index < 19; index++) {
    moreAnswered.push((await create(index, { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected' }, 'hot')).id);
  }
  const otherLead = await create(6, { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected' }, 'hot', other);
  await verifyFilters(get, '/api/leads/my', { all: [answered.id, meeting.id, cold.id, ...moreAnswered], hot: [answered.id, meeting.id, ...moreAnswered], answered: [answered.id, ...moreAnswered], meetings: [meeting.id, cold.id], islamabad: answered.id, newCount: 0 });
  const customLead = await create(19, { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected' }, 'hot');
  const customFacet = await get('/api/leads/my?q=Checkbox+Filter+QA&source=Partner+Portal&page=1&pageSize=10');
  assert.ok(customFacet.meta.filters.sources.includes('Partner Portal'));
  assert.deepEqual(customFacet.data.map(row => row.id), [customLead.id]);
  const metaLead = await create(20, { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected' }, 'hot');
  const metaFacet = await get('/api/leads/my?q=Checkbox+Filter+QA&source=meta_lead_ads&page=1&pageSize=10');
  assert.ok(metaFacet.meta.filters.sources.includes('meta_lead_ads'));
  assert.deepEqual(metaFacet.data.map(row => row.id), [metaLead.id]);
  assert.ok(unanswered.id);
  // The memory path accepts the new society query but never matches non-bank
  // records simply because their source is a familiar marketing channel.
  const noBankSociety = await get('/api/leads/my?q=Checkbox+Filter+QA&societySource=bahria_town_lahore&page=1&pageSize=10');
  assert.equal(noBankSociety.meta.total, 0);
  assert.deepEqual(noBankSociety.data, []);
  assert.ok(Array.isArray(noBankSociety.meta.filters.societySources));
  const preservedManual = await get('/api/leads/my?q=Checkbox+Filter+QA&origin=manual&origin=lead_bank&societySource=bahria_town_lahore&source=Partner+Portal&page=1&pageSize=10');
  assert.deepEqual(preservedManual.data.map(row => row.id), [customLead.id]);
  assert.equal((await request('/api/leads/my?societySource=bad%20key&page=1&pageSize=10')).response.status, 400);
  const invalid = await request('/api/leads/my?recentTaskType=Call&recentTaskSubtype=Company');
  assert.equal(invalid.response.status, 400);
  const unassign = await request('/api/leads/bulk-assign', admin, 'PATCH', { lead_ids: [answered.id], clear_agent: true });
  assert.equal(unassign.response.status, 200, unassign.text);
  const assignmentUnion = await request(`/api/leads?${filters}&assignment=unassigned&assignment=assigned`, admin);
  assert.equal(assignmentUnion.response.status, 200, assignmentUnion.text);
  assert.deepEqual(new Set(assignmentUnion.body.data.map(item => item.id)), new Set([answered.id, meeting.id, cold.id, ...moreAnswered, otherLead.id, customLead.id, metaLead.id]));
});

test('relational API uses repeated filters before scoped counts and pagination', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  for (const migration of ['002_production_crm_schema.sql', '003_workspace_settings.sql', '012_opportunity_closure.sql', '014_edit_saved_notes.sql', '036_lead_reassignment_acknowledgement.sql', '037_meta_assignment_needs_action.sql', '043_followup_task_centre_v2.sql', '045_lead_multi_phone_storage.sql']) {
    await db.exec(fs.readFileSync(path.join(__dirname, '../../../db/migrations', migration), 'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', ''));
  }
  const sql = { query: async (statement, params) => (await db.query(statement, params)).rows };
  const repository = createNeonRepository(sql);
  const [ws] = await sql.query("INSERT INTO crm.workspaces(name,legacy_id) VALUES('Checkbox Filter QA','checkbox-qa') RETURNING id");
  const [otherWs] = await sql.query("INSERT INTO crm.workspaces(name,legacy_id) VALUES('Other Workspace','checkbox-other') RETURNING id");
  const [team] = await sql.query("INSERT INTO crm.teams(workspace_id,legacy_id,name) VALUES($1,'team','Sales') RETURNING id", [ws.id]);
  const [website] = await sql.query("INSERT INTO crm.lead_sources(workspace_id,name,slug) VALUES($1,'Website','website') RETURNING id", [ws.id]);
  const [manual] = await sql.query("INSERT INTO crm.lead_sources(workspace_id,name,slug) VALUES($1,'Manual Entry','manual-entry') RETURNING id", [ws.id]);
  const [custom] = await sql.query("INSERT INTO crm.lead_sources(workspace_id,name,slug) VALUES($1,'Partner Portal','partner-portal') RETURNING id", [ws.id]);
  const [metaSource] = await sql.query("INSERT INTO crm.lead_sources(workspace_id,name,slug) VALUES($1,'meta_lead_ads','meta-lead-ads') RETURNING id", [ws.id]);
  const makeUser = async name => (await sql.query("INSERT INTO crm.users(workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES($1,$2,$3,$2,'test','sales_agent',$4) RETURNING id", [ws.id, name, `${name}@example.test`, team.id]))[0];
  const owner = await makeUser('owner');
  const other = await makeUser('other');
  async function makeLead(index, type, subtype, temperature, user = owner, workspace = ws.id) {
    const legacyId = `checkbox-qa-${index}`;
    const [lead] = await sql.query("INSERT INTO crm.leads(workspace_id,legacy_id,full_name,phone,assigned_agent_id,assigned_team_id,city,lead_temperature,metadata,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,'2025-01-02T00:00:00Z') RETURNING id", [workspace, legacyId, `Checkbox Filter QA ${index}`, `+92309542${String(index).padStart(4, '0')}`, workspace === ws.id ? user.id : null, workspace === ws.id ? team.id : null, index === 1 ? 'Islamabad' : 'Lahore', temperature, JSON.stringify({ tags: index === 1 ? ['Qualified'] : index === 2 || index === 6 ? ['Cold'] : [] })]);
    if (workspace === ws.id) await sql.query('UPDATE crm.leads SET source_id=$2 WHERE id=$1', [lead.id, index === 1 ? website.id : index === 6 ? custom.id : manual.id]);
    await sql.query("INSERT INTO crm.lead_activities(lead_id,actor_user_id,activity_type,description,metadata,created_at) VALUES($1,$2,$3,'QA activity',$4::jsonb,'2025-01-02T09:00:00Z')", [lead.id, owner.id, type, JSON.stringify({ task_subtype: subtype })]);
    return { id: legacyId, dbId: lead.id };
  }
  const answered = await makeLead(1, 'Call', 'Answered', 'hot');
  const meeting = await makeLead(2, 'Meeting', 'Company', 'hot');
  const cold = await makeLead(3, 'Meeting', 'Company', 'cold');
  await makeLead(4, 'Call', 'Busy', 'hot');
  const switched = await makeLead(5, 'Call', 'Answered', 'hot');
  await sql.query("INSERT INTO crm.lead_activities(lead_id,actor_user_id,activity_type,description,metadata,created_at) VALUES($1,$2,'WhatsApp','Latest task','{}'::jsonb,'2025-01-03T09:00:00Z')", [switched.dbId, owner.id]);
  const moreAnswered = [];
  for (let index = 10; index < 19; index++) {
    moreAnswered.push((await makeLead(index, 'Call', 'Answered', 'hot')).id);
  }
  const otherLead = await makeLead(6, 'Call', 'Answered', 'hot', other);
  await makeLead(7, 'Call', 'Answered', 'hot', owner, otherWs.id);
  const [negotiation] = await sql.query("INSERT INTO crm.lead_statuses(workspace_id,name,slug) VALUES($1,'Negotiation','negotiation') RETURNING id", [ws.id]);
  await sql.query('UPDATE crm.leads SET status_id=$2 WHERE id=$1', [otherLead.dbId, negotiation.id]);
  const actor = { id: 'owner', role: 'sales_agent', team_id: 'team', workspace_id: ws.id };
  const api = createRelationalApi({ repository, workspaceId: ws.id, json: (res, status, body) => { res.status = status; res.body = body; return true; }, leadView: row => row });
  async function send(route, user = actor) { const res = {}; await api.handle({ method: 'GET' }, res, new URL(route, 'http://crm.test'), user); return res; }
  const get = async route => { const res = await send(route); assert.equal(res.status, 200, JSON.stringify(res.body)); return res.body; };
  await verifyFilters(get, '/api/leads/my', { all: [answered.id, meeting.id, cold.id, ...moreAnswered], hot: [answered.id, meeting.id, ...moreAnswered], answered: [answered.id, ...moreAnswered], meetings: [meeting.id, cold.id], islamabad: answered.id, newCount: 0 });
  const scopedFacet = await get(`/api/leads/my?${filters}&page=1&pageSize=10`);
  assert.deepEqual(scopedFacet.meta.filters.statuses, ['Contacted'], 'recorded tasks project Contacted; another agent status is not exposed');
  const emptyOwner = await makeUser('no-leads');
  assert.ok(emptyOwner.id);
  const noLeads = await send('/api/leads/my?page=1&pageSize=10', { ...actor, id: 'no-leads' });
  assert.deepEqual(noLeads.body.meta.filters.sources, []);
  await sql.query('UPDATE crm.leads SET source_id=$2 WHERE id=$1', [cold.dbId, custom.id]);
  const ownCustom = await get(`/api/leads/my?${filters}&source=Partner+Portal&page=1&pageSize=10`);
  assert.ok(ownCustom.meta.filters.sources.includes('Partner Portal'));
  assert.deepEqual(ownCustom.data.map(row => row.id), [cold.id]);
  await sql.query('UPDATE crm.leads SET source_id=$2 WHERE id=$1', [meeting.dbId, metaSource.id]);
  const ownMeta = await get(`/api/leads/my?${filters}&source=meta_lead_ads&page=1&pageSize=10`);
  assert.ok(ownMeta.meta.filters.sources.includes('meta_lead_ads'));
  assert.deepEqual(ownMeta.data.map(row => row.id), [meeting.id]);
  const [legacyStatus] = await sql.query("INSERT INTO crm.lead_statuses(workspace_id,name,slug,is_active) VALUES($1,'Closed Lost','closed-lost',false) RETURNING id", [ws.id]);
  await sql.query('UPDATE crm.leads SET status_id=$2 WHERE id=$1', [cold.dbId, legacyStatus.id]);
  await sql.query("UPDATE crm.leads SET metadata=$2::jsonb WHERE id=$1", [cold.dbId, JSON.stringify({ tags: ['Active', 'New', 'closed_lost', 'Follow-up Needed'] })]);
  const legacy = await get(`/api/leads/my?${filters}&statusTag=New&page=1&pageSize=10`);
  assert.equal(legacy.meta.total, 0, 'historic New/Active is not New on a terminal or worked lead');
  assert.equal(legacy.meta.newCount, 0);
  assert.ok(legacy.meta.filters.statuses.includes('Not Interested'), 'legacy status is shown canonically');
  assert.ok(!legacy.meta.filters.statuses.includes('Closed Lost'));
  assert.equal(legacy.meta.statusTagCounts.New, 0, 'legacy labels cannot override recorded work or terminal status');
  assert.equal(legacy.meta.statusTagCounts['Not Interested'], 1);
  assert.equal(legacy.meta.statusTagCounts['Follow-up'], 1);
  const legacyFilter = await get(`/api/leads/my?${filters}&statusTag=Follow-up&page=1&pageSize=10`);
  assert.equal(legacyFilter.meta.total, 1, 'legacy aliases must match the corresponding filter');
  const adminFacet = await send(`/api/leads?${filters}&page=1&pageSize=10`, { ...actor, role: 'super_admin' });
  assert.ok(adminFacet.body.meta.filters.statuses.includes('Negotiation'), 'admin facet includes another agent in the workspace');
  assert.equal((await send('/api/leads/my?recentTaskType=Call&recentTaskSubtype=Company')).status, 400);
  await sql.query("INSERT INTO crm.lead_assignment_history(lead_id,to_agent_id,event_type,requires_action,assignment_source) VALUES($1,$2,'initial_assignment',true,'meta_intake')", [meeting.dbId, owner.id]);
  const needsAction = await get(`/api/leads/my?${filters}&assignment=needs-action`);
  assert.deepEqual(needsAction.data.map(item => item.id), [meeting.id]);
  const pagedNeedsAction=await get(`/api/leads/my?${filters}&assignment=needs-action&page=1&pageSize=10`);
  assert.equal(pagedNeedsAction.meta.total,1);
  assert.equal(pagedNeedsAction.meta.statusTagCounts.Cold,1,'tag CTE retains the latest-assignment predicate');
  const assignmentOverlap = await get(`/api/leads/my?${filters}&assignment=needs-action&assignment=assigned`);
  assert.deepEqual(new Set(assignmentOverlap.data.map(item => item.id)), new Set([answered.id, meeting.id, cold.id, ...moreAnswered]));
  await sql.query('UPDATE crm.lead_assignment_history SET first_action_at=now() WHERE lead_id=$1', [meeting.dbId]);
  assert.deepEqual((await get(`/api/leads/my?${filters}&assignment=needs-action`)).data, []);
  await sql.query("UPDATE crm.leads SET assigned_agent_id=NULL, external_source='meta' WHERE id=$1", [answered.dbId]);
  const admin = { ...actor, role: 'super_admin' };
  const union = await send(`/api/leads?${filters}&origin=meta&origin=manual&assignment=unassigned&assignment=assigned`, admin);
  assert.equal(union.status, 200, JSON.stringify(union.body));
  assert.deepEqual(new Set(union.body.data.map(item => item.id)), new Set([answered.id, meeting.id, cold.id, ...moreAnswered, otherLead.id]));

  // The optional Lead Bank classification schema is deliberately absent in
  // this minimal migration fixture. A society choice must match no bank rows,
  // rather than broaden a query, and must leave another selected origin alone.
  const missingSchema = await get('/api/leads/my?societySource=bahria_town_lahore&page=1&pageSize=10');
  assert.deepEqual(missingSchema.meta.filters.societySources, []);
  assert.equal(missingSchema.meta.total, 0);
  const missingSchemaUnion = await send('/api/leads?origin=meta&origin=lead_bank&societySource=bahria_town_lahore&page=1&pageSize=10', admin);
  assert.equal(missingSchemaUnion.status, 200);
  assert.deepEqual(missingSchemaUnion.body.data.map(row => row.id), [answered.id]);

  // Use the classification relations' deployed read shape in the isolated
  // fixture so the actual repository joins and role predicates execute on SQL.
  await db.exec(`CREATE TABLE crm.society_source_tags (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, tag_key text NOT NULL, display_name text NOT NULL, active boolean NOT NULL DEFAULT true
    );
    CREATE TABLE crm.lead_bank_records (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, crm_lead_id uuid
    );
    CREATE TABLE crm.lead_bank_source_classifications (
      workspace_id uuid NOT NULL, lead_bank_record_id uuid NOT NULL, source_tag_id uuid NOT NULL
    );`);
  const tag = async (key, label, workspace = ws.id) => (await sql.query(
    'INSERT INTO crm.society_source_tags(workspace_id,tag_key,display_name) VALUES($1,$2,$3) RETURNING id', [workspace, key, label]
  ))[0];
  const bahriaTag = await tag('bahria_town_lahore', 'Bahria Town Lahore');
  const suiGasTag = await tag('sui_gas_housing_society', 'Sui Gas Housing Society');
  const otherAgentTag = await tag('other_agent_society', 'Other agent society');
  const unclaimedTag = await tag('unclaimed_society', 'Unclaimed society');
  const nonBankTag = await tag('non_bank_society', 'Non-bank record');
  const anotherWorkspaceTag = await tag('another_workspace_society', 'Other workspace society', otherWs.id);
  await tag('bahria_town_lahore', 'Other workspace Bahria label', otherWs.id);
  async function classify(lead, sourceTag, workspace = ws.id, externalSource = 'lead-bank') {
    if (lead && externalSource) await sql.query('UPDATE crm.leads SET external_source=$2 WHERE id=$1', [lead.dbId, externalSource]);
    const [record] = await sql.query('INSERT INTO crm.lead_bank_records(workspace_id,crm_lead_id) VALUES($1,$2) RETURNING id', [workspace, lead?.dbId || null]);
    await sql.query('INSERT INTO crm.lead_bank_source_classifications(workspace_id,lead_bank_record_id,source_tag_id) VALUES($1,$2,$3)', [workspace, record.id, sourceTag.id]);
  }
  const bahria = await makeLead(30, 'Call', 'Answered', 'hot');
  const suiGas = await makeLead(31, 'Call', 'Answered', 'cold');
  const otherAgentBank = await makeLead(32, 'Call', 'Answered', 'hot', other);
  const otherWorkspaceBank = await makeLead(33, 'Call', 'Answered', 'hot', owner, otherWs.id);
  await classify(suiGas, suiGasTag);
  await classify(otherAgentBank, otherAgentTag);
  await classify(otherWorkspaceBank, anotherWorkspaceTag, otherWs.id);
  await classify(null, unclaimedTag);
  await classify(meeting, nonBankTag, ws.id, null);

  const ownSocieties = [
    { key: 'bahria_town_lahore', label: 'Bahria Town Lahore' },
    { key: 'sui_gas_housing_society', label: 'Sui Gas Housing Society' }
  ];
  // Production can have a classified, available society without any CRM
  // assignments yet. Keep that approved choice visible but do not expose its
  // inventory, other-agent data, arbitrary tags, or another workspace label.
  await classify(null, bahriaTag);
  const beforeBahriaAssignment = await get('/api/leads/my?origin=lead_bank&page=1&pageSize=10');
  assert.equal(beforeBahriaAssignment.meta.total, 1);
  assert.deepEqual(beforeBahriaAssignment.data.map(row => row.id), [suiGas.id]);
  assert.deepEqual(beforeBahriaAssignment.meta.filters.societySources, ownSocieties);
  const noBahriaMatches = await get('/api/leads/my?origin=lead_bank&societySource=bahria_town_lahore&page=1&pageSize=10');
  assert.equal(noBahriaMatches.meta.total, 0);
  assert.deepEqual(noBahriaMatches.data, []);
  assert.deepEqual(noBahriaMatches.meta.filters.societySources, ownSocieties);
  const noAssignedBankLeads = await send('/api/leads/my?origin=lead_bank&page=1&pageSize=10', { ...actor, id: 'no-leads' });
  assert.equal(noAssignedBankLeads.status, 200);
  assert.deepEqual(noAssignedBankLeads.body.data, []);
  assert.deepEqual(noAssignedBankLeads.body.meta.filters.societySources, ownSocieties);

  await sql.query('UPDATE crm.society_source_tags SET active=false WHERE id=$1', [bahriaTag.id]);
  const inactiveUnassigned = await get('/api/leads/my?origin=lead_bank&page=1&pageSize=10');
  assert.deepEqual(inactiveUnassigned.meta.filters.societySources, [ownSocieties[1]], 'inactive catalog entries without scoped history are not offered');
  await sql.query('UPDATE crm.society_source_tags SET active=true WHERE id=$1', [bahriaTag.id]);
  await classify(bahria, bahriaTag);
  const ownBankPage = await get('/api/leads/my?origin=lead_bank&page=1&pageSize=10');
  assert.equal(ownBankPage.meta.total, 2);
  assert.deepEqual(new Set(ownBankPage.data.map(row => row.id)), new Set([bahria.id, suiGas.id]));
  assert.deepEqual(ownBankPage.meta.filters.societySources, ownSocieties);
  const matchingBahria = await get('/api/leads/my?societySource=bahria_town_lahore&page=1&pageSize=10');
  assert.deepEqual(matchingBahria.data.map(row => row.id), [bahria.id]);
  assert.equal(matchingBahria.meta.total, 1);
  assert.deepEqual(matchingBahria.meta.filters.societySources, ownSocieties, 'facet is independent of selection and page');
  const otherAgentBahria = await send('/api/leads/my?origin=lead_bank&societySource=bahria_town_lahore&page=1&pageSize=10', { ...actor, id: 'other' });
  assert.equal(otherAgentBahria.status, 200);
  assert.equal(otherAgentBahria.body.meta.total, 0, 'catalog vocabulary cannot widen agent lead scope');
  assert.deepEqual(otherAgentBahria.body.data, []);
  assert.ok(otherAgentBahria.body.meta.filters.societySources.some(source => source.key === 'bahria_town_lahore'));
  const repeatedSocieties = await get('/api/leads/my?origin=lead_bank&societySource=bahria_town_lahore&societySource=sui_gas_housing_society&page=1&pageSize=10');
  assert.deepEqual(new Set(repeatedSocieties.data.map(row => row.id)), new Set([bahria.id, suiGas.id]));
  const bankAndTemperature = await get('/api/leads/my?origin=lead_bank&societySource=bahria_town_lahore&temperature=Cold&page=1&pageSize=10');
  assert.equal(bankAndTemperature.meta.total, 0, 'other selected groups still intersect the origin/society group');
  assert.deepEqual(bankAndTemperature.meta.filters.societySources, ownSocieties);
  const legacySource = await get('/api/leads/my?origin=lead_bank&societySource=bahria_town_lahore&source=Manual+Entry&page=1&pageSize=10');
  assert.deepEqual(legacySource.data.map(row => row.id), [bahria.id], 'legacy detailed source filtering remains functional');
  const manualExcluded = await get('/api/leads/my?origin=lead_bank&societySource=non_bank_society&page=1&pageSize=10');
  assert.equal(manualExcluded.meta.total, 0);
  const roleExcluded = await get('/api/leads/my?origin=lead_bank&societySource=other_agent_society&page=1&pageSize=10');
  assert.equal(roleExcluded.meta.total, 0);
  const malformed = await send('/api/leads/my?societySource=bad%20key');
  assert.equal(malformed.status, 400);

  const combined = await send('/api/leads?origin=lead_bank&origin=meta&societySource=bahria_town_lahore&page=1&pageSize=10', admin);
  assert.equal(combined.status, 200, JSON.stringify(combined.body));
  assert.deepEqual(new Set(combined.body.data.map(row => row.id)), new Set([answered.id, bahria.id]), 'society narrows the Lead Bank origin branch only');
  assert.equal(combined.body.meta.total, 2);
  assert.deepEqual(new Set(combined.body.meta.filters.societySources.map(source => source.key)), new Set(['bahria_town_lahore', 'sui_gas_housing_society', 'other_agent_society']));
  const unknownSocietyUnion = await send('/api/leads?origin=lead_bank&origin=meta&societySource=unknown_society&page=1&pageSize=10', admin);
  assert.equal(unknownSocietyUnion.status, 200);
  assert.deepEqual(unknownSocietyUnion.body.data.map(row => row.id), [answered.id]);
});

