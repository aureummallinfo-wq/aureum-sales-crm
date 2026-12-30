const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { createNeonRepository } = require('../../../backend/db/neon-repository');
const { startApiServer } = require('../helpers/api-test-server');

const schedule = { schedule_followup: true, note: 'Discuss the payment plan next week.', next_due_date: '2099-10-24', next_due_time: '14:35', followup_tag: 'Follow-up' };

test('only assigned leads with a valid tag create customer profiles', async t => {
  const api = await startApiServer(t);
  const cookie = await api.login('adan@aureum.com');
  const request = (url, method = 'GET', body, auth = cookie) => api.request(url, { method, headers: { cookie: auth, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const normal = await request('/api/leads', 'POST', { full_name: 'New relationship', phone: '+923001234567', email: 'new@example.test', interested_in: 'Commercial', city: 'Lahore', tags: ['Contacted'] });
  assert.equal(normal.response.status, 201);
  const lead = normal.body.data;
  assert.ok(lead.customer_id);
  const profile = (await request(`/api/customers/${lead.customer_id}`)).body;
  assert.equal(profile.data.lead_id, lead.id);
  assert.equal(profile.data.city, 'Lahore');
  assert.deepEqual(profile.data.tags, ['New', 'Contacted'], 'a manual Contacted tag without recorded work does not clear system New');
  const duplicate = await request('/api/leads', 'POST', { full_name: 'New relationship', phone: '+923001234567', email: 'new@example.test', interested_in: 'Commercial' });
  assert.equal(duplicate.response.status, 409);
  assert.equal(duplicate.body.code, 'DUPLICATE_CONTACT');
  assert.equal(duplicate.body.existingCustomer.id, lead.customer_id);
  assert.ok(duplicate.body.error.includes('assigned to'));
  const retry = await request(`/api/leads/${lead.id}/customer`, 'POST', { schedule_followup: false });
  assert.equal(retry.response.status, 200);
  assert.equal(retry.body.created, false);
  assert.equal(retry.body.data.id, lead.customer_id);

  const manager = await api.login('dua@aureum.com');
  const createdUnassigned = await request('/api/leads', 'POST', { full_name: 'Tag before assignment', phone: '+923001234579', email: 'tag-first@example.test', interested_in: 'Commercial' }, manager);
  assert.equal(createdUnassigned.response.status, 201);
  assert.equal(createdUnassigned.body.data.customer_id, null);
  const taggedUnassigned = await request(`/api/leads/${createdUnassigned.body.data.id}/tags`, 'POST', { tags: ['Contacted'] }, manager);
  assert.equal(taggedUnassigned.response.status, 201);
  assert.equal(taggedUnassigned.body.data.customer_id, null);
  const assignedTagged = await request(`/api/leads/${createdUnassigned.body.data.id}/assign`, 'PATCH', { assigned_agent_id: 'usr_003' }, manager);
  assert.equal(assignedTagged.response.status, 200);
  assert.ok(assignedTagged.body.data.customer_id);
  const assignedAgain = await request(`/api/leads/${createdUnassigned.body.data.id}/assign`, 'PATCH', { assigned_agent_id: 'usr_003' }, manager);
  assert.equal(assignedAgain.body.data.customer_id, assignedTagged.body.data.customer_id);
  const managerCustomers = await request('/api/customers', 'GET', null, manager);
  assert.equal(managerCustomers.body.data.filter(item => item.lead_id === createdUnassigned.body.data.id).length, 1);

  for (const [index, status] of ['Not Interested', 'Invalid'].entries()) {
    const closed = await request('/api/leads', 'POST', { full_name: `Closed intake ${index}`, phone: `+9230012345${80 + index}`, interested_in: 'Commercial', status, tags: ['Follow-up', status] });
    assert.equal(closed.response.status, 201);
    assert.equal(closed.body.data.customer_id, null);
    const blocked = await request(`/api/leads/${closed.body.data.id}/customer`, 'POST', {});
    assert.equal(blocked.response.status, 422);
    assert.equal((await request('/api/follow-ups/my')).body.data.some(item => item.lead_id === closed.body.data.id), false);
  }
  const retired = await request('/api/leads', 'POST', { full_name: 'Retired status intake', phone: '+923001234589', interested_in: 'Commercial', status: 'Closed Lost', tags: ['Closed Lost'] });
  assert.equal(retired.response.status, 422);
});

test('Neon lead intake auto-links normal leads and skips terminal statuses/tags', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(fs.readFileSync(path.join(__dirname, '../../../db/migrations/002_production_crm_schema.sql'), 'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', ''));
  await db.exec(fs.readFileSync(path.join(__dirname, '../../../db/migrations/012_opportunity_closure.sql'), 'utf8'));
  await db.exec(fs.readFileSync(path.join(__dirname, '../../../db/migrations/014_edit_saved_notes.sql'), 'utf8'));
  const sql = { query: async (text, params) => (await db.query(text, params)).rows };
  const repository = createNeonRepository(sql);
  const [workspace] = await sql.query("INSERT INTO crm.workspaces (name,legacy_id) VALUES ('Intake test','intake') RETURNING id");
  const [team] = await sql.query("INSERT INTO crm.teams (workspace_id,legacy_id,name) VALUES ($1,'team','Team') RETURNING id", [workspace.id]);
  await sql.query("INSERT INTO crm.users (workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES ($1,'agent','agent@example.test','Advisor','test','sales_agent',$2)", [workspace.id, team.id]);
  const actor = { id: 'agent', role: 'sales_agent', team_id: 'team', full_name: 'Advisor', workspace_id: workspace.id };
  const create = input => repository.createLead({ workspaceId: workspace.id, actor, lead: { full_name: input.full_name, phone: input.phone, interested_in: 'Commercial', status: input.status || 'New', tags: input.tags || [], lead_source: 'Manual Entry', assigned_agent_id: 'agent', assigned_team_id: 'team' } });
  const normal = await create({ full_name: 'Auto customer', phone: '+923001234590', tags: ['Contacted'] });
  assert.ok(normal.customer_id);
  const tagClosed = await create({ full_name: 'Terminal tag', phone: '+923001234591', tags: ['Not Interested'] });
  assert.equal(tagClosed.customer_id, null);
  await assert.rejects(create({ full_name: 'Retired terminal status', phone: '+923001234592', status: 'Closed Lost' }), /Invalid lead status/);
  await assert.rejects(repository.createCustomerFromLead(workspace.id, tagClosed.id, actor), /Closed opportunities/);
});

test('all CRM portals create one linked customer from an owned lead', async t => {
  const api = await startApiServer(t);
  const roleCases = [
    { identifier: 'waqas@aureum.com', assigned_agent_id: 'usr_003', listRoute: '/api/customers' },
    { identifier: 'dua@aureum.com', assigned_agent_id: 'usr_003', listRoute: '/api/customers' },
    { identifier: 'adan@aureum.com', listRoute: '/api/customers/my' }
  ];

  for (const [index, roleCase] of roleCases.entries()) {
    const cookie = await api.login(roleCase.identifier);
    const request = (url, method = 'GET', body) => api.request(url, {
      method,
      headers: { cookie, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    const leadResult = await request('/api/leads', 'POST', {
      full_name: `Portal conversion ${index}`,
      phone: `+9230012345${70 + index}`,
      interested_in: 'Commercial',
      tags: ['Contacted'],
      ...(roleCase.assigned_agent_id ? { assigned_agent_id: roleCase.assigned_agent_id } : {})
    });
    assert.equal(leadResult.response.status, 201);
    const lead = leadResult.body.data;
    const endpoint = `/api/leads/${lead.id}/customer`;
    assert.ok(lead.customer_id);

    const created = await request(endpoint, 'POST', { schedule_followup: false });
    assert.equal(created.response.status, 200);
    assert.equal(created.body.created, false);
    assert.equal(created.body.data.lead_id, lead.id);
    assert.equal(created.body.data.id, lead.customer_id);

    const retry = await request(endpoint, 'POST', { full_name: 'Must not duplicate', schedule_followup: false });
    assert.equal(retry.response.status, 200);
    assert.equal(retry.body.created, false);
    assert.equal(retry.body.data.id, created.body.data.id);
    assert.equal(retry.body.data.full_name, created.body.data.full_name);

    const visibleCustomers = await request(roleCase.listRoute);
    assert.equal(visibleCustomers.response.status, 200);
    assert.equal(visibleCustomers.body.data.filter(item => item.lead_id === lead.id).length, 1);
    const linkedLead = await request(`/api/leads/${lead.id}`);
    assert.equal(linkedLead.response.status, 200);
    assert.equal(linkedLead.body.data.customer_id, created.body.data.id);
  }
});

test('full Lead-to-Customer reconciliation preserves Leads and balances only unassigned active records', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  for (const file of ['002_production_crm_schema.sql', '003_workspace_settings.sql', '012_opportunity_closure.sql', '014_edit_saved_notes.sql']) {
    await db.exec(fs.readFileSync(path.join(__dirname, '../../../db/migrations', file), 'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', ''));
  }
  const sql = { query: async (text, params) => (await db.query(text, params)).rows };
  const repository = createNeonRepository(sql);
  const [workspace] = await sql.query("INSERT INTO crm.workspaces (name,legacy_id) VALUES ('Reconciliation test','reconcile') RETURNING id");
  const [team] = await sql.query("INSERT INTO crm.teams (workspace_id,legacy_id,name) VALUES ($1,'team','Team') RETURNING id", [workspace.id]);
  await sql.query("INSERT INTO crm.users (workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES ($1,'agent-one','agent-one@example.test','Agent One','test','sales_agent',$2), ($1,'agent-two','agent-two@example.test','Agent Two','test','sales_agent',$2), ($1,'manager','manager@example.test','Manager','test','sales_manager',$2)", [workspace.id, team.id]);
  const manager = { id: 'manager', role: 'sales_manager', team_id: 'team', full_name: 'Manager', workspace_id: workspace.id };
  const create = input => repository.createLead({ workspaceId: workspace.id, actor: manager, lead: { full_name: input.full_name, phone: input.phone, interested_in: 'Commercial', lead_source: 'Manual Entry', status: input.status || 'New', ...(input.assigned_agent_id ? { assigned_agent_id: input.assigned_agent_id, assigned_team_id: 'team' } : {}) } });
  const assigned = await create({ full_name: 'Already owned', phone: '+923001234701', assigned_agent_id: 'agent-one' });
  const firstUnassigned = await create({ full_name: 'Unassigned one', phone: '+923001234702' });
  const secondUnassigned = await create({ full_name: 'Unassigned two', phone: '+923001234703' });
  const legacyTerminal = await create({ full_name: 'Closed opportunity', phone: '+923001234704' });
  const [legacyClosedStatus] = await sql.query("INSERT INTO crm.lead_statuses (workspace_id,legacy_id,name,slug,is_active) VALUES ($1,'legacy-closed-lost','Closed Lost','closed-lost',false) RETURNING id", [workspace.id]);
  await sql.query('UPDATE crm.leads SET status_id=$1 WHERE workspace_id=$2 AND legacy_id=$3', [legacyClosedStatus.id, workspace.id, legacyTerminal.id]);
  const terminal = await create({ full_name: 'Not interested opportunity', phone: '+923001234705', status: 'Not Interested' });
  const requestedAgents = ['agent-one@example.test', 'agent-two@example.test'];

  const preview = await repository.reconcileTaggedLeadCustomers(workspace.id, manager, { mode: 'all', dryRun: true, agentIdentifiers: requestedAgents });
  assert.equal(preview.eligible, 3);
  assert.equal(preview.wouldAssign.length, 2);
  assert.deepEqual(preview.missingAgents, []);
  assert.deepEqual(preview.agents.map(item => item.email), requestedAgents);
  assert.equal(preview.createdCount, 0);
  assert.equal((await repository.getLead(workspace.id, firstUnassigned.id)).assigned_agent_id, null);

  const applied = await repository.reconcileTaggedLeadCustomers(workspace.id, manager, { mode: 'all', agentIdentifiers: requestedAgents });
  assert.equal(applied.createdCount, 3);
  assert.equal(applied.assigned.length, 2);
  assert.equal(applied.failedCount, 0);
  assert.ok(applied.assigned.some(item => item.leadId === firstUnassigned.id));
  assert.ok(applied.assigned.some(item => item.leadId === secondUnassigned.id));
  assert.equal((await repository.getLead(workspace.id, assigned.id)).assigned_agent_id, 'agent-one');
  assert.equal((await repository.getLead(workspace.id, legacyTerminal.id)).customer_id, null);
  assert.equal((await repository.getLead(workspace.id, terminal.id)).customer_id, null);
  for (const leadId of [assigned.id, firstUnassigned.id, secondUnassigned.id, legacyTerminal.id, terminal.id]) {
    assert.ok(await repository.getLead(workspace.id, leadId), `Lead ${leadId} must be preserved`);
  }
  const customers = await repository.listCustomers({ workspaceId: workspace.id, user: { ...manager, role: 'super_admin' } });
  assert.equal(customers.filter(item => [assigned.id, firstUnassigned.id, secondUnassigned.id].includes(item.lead_id)).length, 3);
});

test('reconciliation routes an unassigned linked Lead and keeps the Customer owner consistent', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  for (const file of ['002_production_crm_schema.sql', '003_workspace_settings.sql', '012_opportunity_closure.sql', '014_edit_saved_notes.sql']) {
    await db.exec(fs.readFileSync(path.join(__dirname, '../../../db/migrations', file), 'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', ''));
  }
  const sql = { query: async (text, params) => (await db.query(text, params)).rows };
  const repository = createNeonRepository(sql);
  const [workspace] = await sql.query("INSERT INTO crm.workspaces (name,legacy_id) VALUES ('Consistency test','consistency') RETURNING id");
  const [team] = await sql.query("INSERT INTO crm.teams (workspace_id,legacy_id,name) VALUES ($1,'team','Team') RETURNING id", [workspace.id]);
  await sql.query("INSERT INTO crm.users (workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES ($1,'agent-one','agent-one@example.test','Agent One','test','sales_agent',$2), ($1,'agent-two','agent-two@example.test','Agent Two','test','sales_agent',$2), ($1,'manager','manager@example.test','Manager','test','sales_manager',$2)", [workspace.id, team.id]);
  const manager = { id: 'manager', role: 'super_admin', team_id: 'team', full_name: 'Manager', workspace_id: workspace.id };
  const lead = await repository.createLead({ workspaceId: workspace.id, actor: manager, lead: { full_name: 'Existing customer owner mismatch', phone: '+923001234799', interested_in: 'Commercial', lead_source: 'Manual Entry', assigned_agent_id: 'agent-one', assigned_team_id: 'team', tags: ['Contacted'] } });
  const customer = await repository.convertLeadToCustomer(workspace.id, lead.id, manager);
  assert.ok(customer?.id);
  const [cleared] = await sql.query(`UPDATE crm.leads SET assigned_agent_id=NULL, assigned_team_id=NULL,
      metadata=metadata || '{"assigned_team_id":"team","assigned_team_name":"Stale Team"}'::jsonb
      WHERE workspace_id=$1 AND legacy_id=$2 RETURNING id, assigned_agent_id, assigned_team_id, metadata`, [workspace.id, lead.id]);
  assert.equal(cleared.assigned_agent_id, null);
  assert.equal(cleared.assigned_team_id, null);
  assert.equal(cleared.metadata.assigned_team_id, 'team');
  const unassigned = await repository.getLead(workspace.id, lead.id);
  assert.equal(unassigned.assigned_agent_id, null);
  assert.equal(unassigned.assigned_team_id, null, 'relational NULL cannot be overwritten by legacy metadata');
  assert.equal(unassigned.assigned_team_name, '', 'a stale team name cannot appear after relational team clearance');
  const beforeHistory = await sql.query('SELECT * FROM crm.lead_assignment_history WHERE lead_id=$1 ORDER BY created_at,id', [cleared.id]);
  assert.equal(beforeHistory.length, 1);
  const requestedAgents = ['agent-two@example.test'];
  const preview = await repository.reconcileTaggedLeadCustomers(workspace.id, manager, { mode: 'all', dryRun: true, agentIdentifiers: requestedAgents });
  assert.equal(preview.eligible, 1);
  assert.equal(preview.wouldAssign.length, 1);
  assert.equal(preview.wouldAssign[0].agentId, 'agent-two');
  assert.deepEqual(await sql.query('SELECT * FROM crm.lead_assignment_history WHERE lead_id=$1 ORDER BY created_at,id', [cleared.id]), beforeHistory, 'preview must not create an assignment epoch');
  const applied = await repository.reconcileTaggedLeadCustomers(workspace.id, manager, { mode: 'all', agentIdentifiers: requestedAgents });
  assert.equal(applied.createdCount, 0);
  assert.equal(applied.matchedCount, 1);
  assert.equal(applied.assigned.length, 1);
  assert.equal(applied.failedCount, 0);
  const updatedLead = await repository.getLead(workspace.id, lead.id);
  const updatedCustomer = await repository.getCustomer(workspace.id, customer.id);
  assert.equal(updatedLead.assigned_agent_id, 'agent-two');
  assert.equal(updatedCustomer.assigned_agent_id, 'agent-two');
  assert.equal(updatedCustomer.lead_id, lead.id);
  assert.equal(updatedLead.assigned_team_id, 'team');
  assert.equal(updatedLead.assigned_team_name, 'Team');
  assert.equal(updatedCustomer.assigned_team_id, 'team');
  assert.equal(updatedLead.customer_id, customer.id, 'the same linked Client must remain connected');
  const [agentTwo] = await sql.query("SELECT id FROM crm.users WHERE workspace_id=$1 AND legacy_id='agent-two'", [workspace.id]);
  const [rawOwnership] = await sql.query(`SELECT l.assigned_agent_id AS lead_agent, l.assigned_team_id AS lead_team,
      c.assigned_agent_id AS customer_agent, c.assigned_team_id AS customer_team, c.legacy_id AS customer_legacy_id
      FROM crm.leads l JOIN crm.customers c ON c.lead_id=l.id AND c.workspace_id=l.workspace_id
      WHERE l.workspace_id=$1 AND l.id=$2 AND c.deleted_at IS NULL`, [workspace.id, cleared.id]);
  assert.deepEqual(rawOwnership, {lead_agent:agentTwo.id, lead_team:team.id, customer_agent:agentTwo.id, customer_team:team.id, customer_legacy_id:customer.id});
  const afterHistory = await sql.query('SELECT * FROM crm.lead_assignment_history WHERE lead_id=$1 ORDER BY created_at,id', [cleared.id]);
  assert.equal(afterHistory.length, beforeHistory.length+1);
  assert.deepEqual(afterHistory.slice(0,-1), beforeHistory, 'prior assignment proof must remain unchanged');
  const epoch = afterHistory.at(-1);
  assert.equal(epoch.from_agent_id,null);assert.equal(epoch.from_team_id,null);
  assert.equal(epoch.to_agent_id,agentTwo.id);assert.equal(epoch.to_team_id,team.id);
  assert.equal(epoch.event_type,'initial_assignment');assert.equal(epoch.requires_action,true);assert.equal(epoch.first_action_at,null);
  const proof = await sql.query(`SELECT after_data FROM crm.audit_events WHERE workspace_id=$1 AND entity_id=$2
      AND action='lead_assignment_epoch_started' AND after_data->>'assignment_history_id'=$3`, [workspace.id, cleared.id, epoch.id]);
  assert.deepEqual(proof.map(r=>r.after_data), [{assignment_history_id:epoch.id,event_type:'initial_assignment',source:'manual',requires_action:true}]);

  // A valid UUID-only team has no legacy ID, while a cross-workspace team is
  // never eligible as the Lead's visible team and must not bypass the lock.
  const [uuidTeam] = await sql.query("INSERT INTO crm.teams(workspace_id,name) VALUES($1,'UUID-only team') RETURNING id", [workspace.id]);
  await sql.query('UPDATE crm.leads SET assigned_team_id=$1 WHERE id=$2', [uuidTeam.id,cleared.id]);
  const uuidOnly = await repository.getLead(workspace.id,lead.id);
  assert.equal(uuidOnly.assigned_team_id,uuidTeam.id);
  assert.equal(uuidOnly.assigned_team_name,'UUID-only team');
  const [otherWorkspace] = await sql.query("INSERT INTO crm.workspaces(name,legacy_id) VALUES('Foreign workspace','foreign-consistency-test') RETURNING id");
  const [foreignTeam] = await sql.query("INSERT INTO crm.teams(workspace_id,legacy_id,name) VALUES($1,'team','Foreign team secret') RETURNING id", [otherWorkspace.id]);
  await sql.query('UPDATE crm.leads SET assigned_team_id=$1 WHERE id=$2', [foreignTeam.id,cleared.id]);
  const invalidTeam = await repository.getLead(workspace.id,lead.id);
  assert.equal(invalidTeam.assigned_team_id,null);
  assert.equal(invalidTeam.assigned_team_name,'');
  assert.equal(await repository.assignLead(workspace.id,lead.id,manager,'agent-one'),null,'lock must reject a foreign raw team rather than rewriting it');
  assert.deepEqual(await sql.query('SELECT * FROM crm.lead_assignment_history WHERE lead_id=$1 ORDER BY created_at,id', [cleared.id]),afterHistory);
});

test('unused Lead cleanup previews and preserves all Meta Leads', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  for (const file of ['002_production_crm_schema.sql', '003_workspace_settings.sql', '012_opportunity_closure.sql', '014_edit_saved_notes.sql', '045_lead_multi_phone_storage.sql']) {
    await db.exec(fs.readFileSync(path.join(__dirname, '../../../db/migrations', file), 'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', ''));
  }
  await db.exec(`CREATE OR REPLACE FUNCTION crm.normalize_phone_for_match(input_value text)
    RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
    DECLARE cleaned text; digits text;
    BEGIN
      cleaned := btrim(coalesce(input_value, ''));
      IF cleaned = '' OR cleaned ~ '[A-Za-z]' THEN RETURN NULL; END IF;
      digits := regexp_replace(cleaned, '[^0-9]', '', 'g');
      IF digits LIKE '00%' THEN digits := substr(digits, 3); END IF;
      IF digits ~ '^03[0-9]{9}$' THEN RETURN '92' || substr(digits, 2); END IF;
      IF cleaned !~ '^\\s*\\+' AND digits ~ '^3[0-9]{9}$' THEN RETURN '92' || digits; END IF;
      IF digits ~ '^923[0-9]{9}$' THEN RETURN digits; END IF;
      IF digits ~ '^0[0-9]{8,10}$' THEN RETURN '92' || substr(digits, 2); END IF;
      IF digits ~ '^[1-9][0-9]{6,14}$' THEN RETURN digits; END IF;
      RETURN NULL;
    END; $$;`);
  const sql = { query: async (text, params) => (await db.query(text, params)).rows };
  const repository = createNeonRepository(sql);
  const [workspace] = await sql.query("INSERT INTO crm.workspaces (name,legacy_id) VALUES ('Cleanup test','cleanup') RETURNING id");
  const [team] = await sql.query("INSERT INTO crm.teams (workspace_id,legacy_id,name) VALUES ($1,'team','Team') RETURNING id", [workspace.id]);
  await sql.query("INSERT INTO crm.users (workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES ($1,'manager','manager@example.test','Manager','test','sales_manager',$2), ($1,'agent','agent@example.test','Agent','test','sales_agent',$2)", [workspace.id, team.id]);
  const manager = { id: 'manager', role: 'super_admin', team_id: 'team', full_name: 'Manager', workspace_id: workspace.id };
  const create = input => repository.createLead({ workspaceId: workspace.id, actor: manager, lead: { full_name: input.full_name, phone: input.phone, interested_in: 'Commercial', lead_source: input.lead_source || 'Manual Entry', tags: input.tags || [], ...(input.assigned_agent_id ? { assigned_agent_id: input.assigned_agent_id, assigned_team_id: 'team' } : {}) } });
  const canonical = await create({ full_name: 'Duplicate CRM lead', phone: '+923001235001' });
  const duplicate = await create({ full_name: 'Duplicate CRM lead', phone: '+923001235001' });
  const meta = await create({ full_name: 'Meta lead protected', phone: '+923001235002', lead_source: 'Meta Lead Ads', tags: ['Meta Leads'] });
  const noted = await create({ full_name: 'Lead with note', phone: '+923001235003' });
  await repository.addLeadActivity(workspace.id, noted.id, manager, 'Note added', 'Keep this record');
  const assigned = await create({ full_name: 'Assigned lead', phone: '+923001235004', assigned_agent_id: 'agent' });

  const preview = await repository.cleanupUnusedLeads(workspace.id, manager, { dryRun: true, targetCount: 4 });
  assert.equal(preview.activeCount, 5);
  assert.equal(preview.targetCount, 4);
  assert.equal(preview.excess, 1);
  assert.equal(preview.candidateCount, 1);
  assert.equal(preview.selectedCount, 1);
  assert.equal(preview.candidates[0].id, duplicate.id);
  assert.equal(preview.deletedCount, 0);

  const applied = await repository.cleanupUnusedLeads(workspace.id, manager, { targetCount: 4, candidateIds: preview.selectedCandidateIds, expectedActiveCount: preview.activeCount });
  assert.equal(applied.deletedCount, 1);
  assert.equal(applied.finalActiveCount, 4);
  assert.equal(applied.targetReached, true);
  assert.equal((await sql.query('SELECT deleted_at FROM crm.leads WHERE legacy_id=$1', [canonical.id]))[0].deleted_at, null);
  assert.equal((await sql.query('SELECT deleted_at FROM crm.leads WHERE legacy_id=$1', [duplicate.id]))[0].deleted_at !== null, true);
  assert.equal((await sql.query('SELECT deleted_at FROM crm.leads WHERE legacy_id=$1', [meta.id]))[0].deleted_at, null);
  assert.equal((await sql.query('SELECT deleted_at FROM crm.leads WHERE legacy_id=$1', [noted.id]))[0].deleted_at, null);
  assert.equal((await sql.query('SELECT deleted_at FROM crm.leads WHERE legacy_id=$1', [assigned.id]))[0].deleted_at, null);
});

test('PostgreSQL creates the linked customer and pending reminder atomically', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(fs.readFileSync(path.join(__dirname, '../../../db/migrations/002_production_crm_schema.sql'), 'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', ''));
  await db.exec(fs.readFileSync(path.join(__dirname, '../../../db/migrations/003_workspace_settings.sql'), 'utf8'));
  await db.exec(fs.readFileSync(path.join(__dirname,'../../../db/migrations/012_opportunity_closure.sql'),'utf8'));
  await db.exec(fs.readFileSync(path.join(__dirname,'../../../db/migrations/014_edit_saved_notes.sql'),'utf8'));
  const sql = { query: async (text, params) => (await db.query(text, params)).rows };
  const repository = createNeonRepository(sql);
  const [workspace] = await sql.query("INSERT INTO crm.workspaces (name,legacy_id) VALUES ('Customer test','test') RETURNING id");
  const [team] = await sql.query("INSERT INTO crm.teams (workspace_id,legacy_id,name) VALUES ($1,'team','Team') RETURNING id", [workspace.id]);
  const [user] = await sql.query("INSERT INTO crm.users (workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES ($1,'agent','agent@example.test','Advisor','test','sales_agent',$2) RETURNING id", [workspace.id, team.id]);
  await sql.query("INSERT INTO crm.users (workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES ($1,'manager','manager@example.test','Manager','test','sales_manager',$2)", [workspace.id, team.id]);
  const actor = { id: 'agent', role: 'sales_agent', team_id: 'team', full_name: 'Advisor', workspace_id: workspace.id };
  const manager = { id: 'manager', role: 'sales_manager', team_id: 'team', full_name: 'Manager', workspace_id: workspace.id };
  const newLead = async id => (await sql.query("INSERT INTO crm.leads (workspace_id,legacy_id,full_name,phone,assigned_agent_id,assigned_team_id,metadata) VALUES ($1,$2,'New customer','+923001234567',$3,$4,'{\"tags\":[\"Investor\"]}') RETURNING id", [workspace.id, id, user.id, team.id]))[0];
  await newLead('lead');
  assert.equal((await repository.getLead(workspace.id, 'lead')).customer_id, null);
  const result = await repository.createCustomerFromLead(workspace.id, 'lead', actor, { ...schedule, city: 'Lahore', full_name: 'Reviewed name' });
  assert.equal(result.created, true);
  const customer = result.customer;
  assert.equal(customer.full_name, 'Reviewed name');
  assert.equal(customer.city, 'Lahore');
  assert.equal(customer.last_contacted_at, null);
  assert.equal(customer.assigned_agent_id, 'agent');
  assert.deepEqual(customer.tags, ['Investor', 'Follow-up']);
  const lead = await repository.getLead(workspace.id, 'lead');
  assert.equal(lead.customer_id, customer.id);
  assert.equal(lead.last_contacted_at, null);
  assert.ok(lead.next_follow_up_at);
  assert.equal(lead.full_name, 'New customer');
  const [reminder] = await repository.listCustomerFollowUps(workspace.id, customer.id, actor);
  assert.equal(reminder.status, 'Pending');
  assert.equal(reminder.due_date, schedule.next_due_date);
  assert.equal(reminder.due_time, schedule.next_due_time);
  assert.equal(reminder.followup_tag, schedule.followup_tag);
  assert.equal(reminder.notes, schedule.note);
  assert.equal((await repository.listCustomerNotes(workspace.id, customer.id))[0].note, schedule.note);
  assert.ok((await repository.listLeadActivities(workspace.id, 'lead')).some(item => item.activity_type === 'Follow-up scheduled'));
  const retry = await repository.createCustomerFromLead(workspace.id, 'lead', actor, schedule);
  assert.equal(retry.created, false);
  assert.equal(retry.customer.id, customer.id);
  assert.equal((await sql.query('SELECT * FROM crm.follow_ups')).length, 1);
  assert.equal((await sql.query('SELECT * FROM crm.customer_notes')).length, 1);
  await newLead('plain');
  const plain = await repository.createCustomerFromLead(workspace.id, 'plain', actor);
  assert.equal(plain.created, true);
  assert.equal(plain.follow_up_id, null);
  assert.equal((await repository.listCustomerNotes(workspace.id, plain.customer.id)).length, 0);
  assert.equal((await repository.listCustomerFollowUps(workspace.id, plain.customer.id, actor)).length, 0);
  await newLead('tagged');
  assert.equal((await repository.getLead(workspace.id, 'tagged')).customer_id, null);
  const taggedLead = await repository.updateLead(workspace.id, 'tagged', actor, { tags: ['Contacted'] });
  assert.ok(taggedLead.customer_id);
  assert.equal((await sql.query("SELECT count(*)::integer AS count FROM crm.customers WHERE lead_id=(SELECT id FROM crm.leads WHERE legacy_id='tagged')"))[0].count, 1);
  await repository.updateLead(workspace.id, 'tagged', actor, { tags: ['Contacted', 'Qualified'] });
  assert.equal((await sql.query("SELECT count(*)::integer AS count FROM crm.customers WHERE lead_id=(SELECT id FROM crm.leads WHERE legacy_id='tagged')"))[0].count, 1);
  await sql.query("INSERT INTO crm.leads (workspace_id,legacy_id,full_name,phone,assigned_agent_id,assigned_team_id,metadata) VALUES ($1,'reconcile-me','Reconcile me','+923001234599',$2,$3,'{\"tags\":[\"Contacted\"]}'::jsonb)", [workspace.id, user.id, team.id]);
  const reconciliation = await repository.reconcileTaggedLeadCustomers(workspace.id, actor);
  assert.equal(reconciliation.created.some(item => item.leadId === 'reconcile-me'), true);
  const secondReconciliation = await repository.reconcileTaggedLeadCustomers(workspace.id, actor);
  assert.equal(secondReconciliation.created.some(item => item.leadId === 'reconcile-me'), false);

  await sql.query("INSERT INTO crm.leads (workspace_id,legacy_id,full_name,phone,assigned_team_id,metadata) VALUES ($1,'tag-before-assign','Tag before assign','+923001234600',$2,'{\"tags\":[\"Contacted\"]}'::jsonb)", [workspace.id, team.id]);
  assert.equal((await repository.getLead(workspace.id, 'tag-before-assign')).customer_id, null);
  const assignedTagged = await repository.assignLead(workspace.id, 'tag-before-assign', manager, 'agent');
  assert.ok(assignedTagged.customer_id);
  assert.equal((await repository.getCustomer(workspace.id, assignedTagged.customer_id)).assigned_agent_id, 'agent');
  await repository.assignLead(workspace.id, 'tag-before-assign', manager, 'agent');
  assert.equal((await sql.query("SELECT count(*)::integer AS count FROM crm.customers WHERE lead_id=(SELECT id FROM crm.leads WHERE legacy_id='tag-before-assign')"))[0].count, 1);

  await sql.query("INSERT INTO crm.leads (workspace_id,legacy_id,full_name,phone,assigned_team_id,metadata) VALUES ($1,'bulk-tagged-1','Bulk tagged one','+923001234601',$2,'{\"tags\":[\"Qualified\"]}'::jsonb), ($1,'bulk-tagged-2','Bulk tagged two','+923001234602',$2,'{\"tags\":[\"Follow-up\"]}'::jsonb)", [workspace.id, team.id]);
  const bulkAssigned = await repository.bulkAssignLeads(workspace.id, ['bulk-tagged-1', 'bulk-tagged-2'], manager, { assignedAgent: 'agent' });
  assert.equal(bulkAssigned.length, 2);
  assert.equal(bulkAssigned.every(item => Boolean(item.customer_id)), true);

  await sql.query("INSERT INTO crm.leads (workspace_id,legacy_id,full_name,phone,assigned_team_id,metadata) VALUES ($1,'terminal-tag-before-assign','Terminal tagged','+923001234603',$2,'{\"tags\":[\"Invalid\"]}'::jsonb)", [workspace.id, team.id]);
  const terminalAssigned = await repository.assignLead(workspace.id, 'terminal-tag-before-assign', manager, 'agent');
  assert.equal(terminalAssigned.customer_id, null);

  const closedTagged = await repository.createLead({ workspaceId: workspace.id, actor: manager, lead: { full_name: 'Reactivated tagged lead', phone: '+923001234604', interested_in: 'Commercial', status: 'Not Interested', tags: ['Contacted'], lead_source: 'Manual Entry', assigned_agent_id: 'agent', assigned_team_id: 'team' } });
  assert.equal(closedTagged.customer_id, null);
  await assert.rejects(repository.changeLeadStatus(workspace.id, closedTagged.id, manager, 'New'), /system-managed/);
  const reactivated = await repository.changeLeadStatus(workspace.id, closedTagged.id, manager, 'Contacted');
  assert.ok(reactivated.customer_id);
  await newLead('invalid');
  await assert.rejects(repository.createCustomerFromLead(workspace.id, 'invalid', actor, { ...schedule, next_due_date: '2099-02-30' }), /valid follow-up date/);
  assert.equal((await repository.getLead(workspace.id, 'invalid')).customer_id, null);
  await db.exec("ALTER TABLE crm.follow_ups ADD CONSTRAINT test_rollback CHECK (notes <> 'Force rollback')");
  await assert.rejects(repository.createCustomerFromLead(workspace.id, 'invalid', actor, { ...schedule, note: 'Force rollback' }), /test_rollback/);
  const rollback = await repository.getLead(workspace.id, 'invalid');
  assert.equal(rollback.customer_id, null);
  assert.equal(rollback.next_follow_up_at, null);
  assert.equal((await sql.query('SELECT * FROM crm.customers')).length, 8);
  assert.equal((await sql.query('SELECT * FROM crm.follow_ups')).length, 2);
  await assert.rejects(repository.createCustomerFromLead(workspace.id, 'invalid', { ...actor, id: 'colleague' }, schedule), /ownership scope/);
});
