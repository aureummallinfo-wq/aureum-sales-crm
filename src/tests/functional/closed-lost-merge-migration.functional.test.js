const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

test('Page 1 merges live Closed Lost statuses and tags without deleting history', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const load = file => fs.readFileSync(path.join(__dirname, '../../../db/migrations', file), 'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', '');
  const query = async (text, params) => (await db.query(text, params)).rows;

  await db.exec(load('002_production_crm_schema.sql'));
  await db.exec(load('008_customer_statuses.sql'));
  await db.exec(load('012_opportunity_closure.sql'));
  await db.exec(load('016_closed_won_followup_lifecycle.sql'));
  await db.exec(load('017_staff_positions.sql'));

  const [workspace] = await query("INSERT INTO crm.workspaces (name, legacy_id) VALUES ('Merge test', 'merge-test') RETURNING id");
  const [team] = await query("INSERT INTO crm.teams (workspace_id, legacy_id, name) VALUES ($1, 'sales', 'Sales') RETURNING id", [workspace.id]);
  const [user] = await query("INSERT INTO crm.users (workspace_id, legacy_id, email, full_name, password_hash, role_key, team_id) VALUES ($1, 'admin', 'admin@test', 'Admin', 'test', 'super_admin', $2) RETURNING id", [workspace.id, team.id]);
  for (const name of ['New', 'Closed Lost', 'Not Interested']) await query("INSERT INTO crm.lead_statuses (workspace_id, name, slug) VALUES ($1, $2, $3)", [workspace.id, name, name.toLowerCase().replaceAll(' ', '-')]);
  for (const name of ['Closed Lost', 'Not Interested']) await query("INSERT INTO crm.lead_tags (workspace_id, name, slug) VALUES ($1, $2, $3)", [workspace.id, name, name.toLowerCase().replaceAll(' ', '-')]);

  const [lead] = await query("INSERT INTO crm.leads (workspace_id, legacy_id, full_name, status_id, assigned_agent_id, assigned_team_id, metadata) VALUES ($1, 'legacy-lead', 'Legacy lead', (SELECT id FROM crm.lead_statuses WHERE workspace_id=$1 AND name='New'), $2, $3, $4::jsonb) RETURNING id", [workspace.id, user.id, team.id, JSON.stringify({ tags: ['Closed Lost', 'Not Interested', 'VIP'], followup_tags: ['Closed Lost'], followup_tag: 'Closed Lost' })]);
  const [customer] = await query("INSERT INTO crm.customers (workspace_id, legacy_id, lead_id, full_name, customer_status, assigned_agent_id, assigned_team_id, metadata) VALUES ($1, 'legacy-customer', $2, 'Legacy lead', 'Active', $3, $4, $5::jsonb) RETURNING id", [workspace.id, lead.id, user.id, team.id, JSON.stringify({ tags: ['Closed Lost', 'VIP'] })]);
  const [deletedLead] = await query("INSERT INTO crm.leads (workspace_id, legacy_id, full_name, status_id, assigned_agent_id, assigned_team_id) VALUES ($1, 'deleted-lead', 'Deleted legacy lead', (SELECT id FROM crm.lead_statuses WHERE workspace_id=$1 AND name='New'), $2, $3) RETURNING id", [workspace.id, user.id, team.id]);
  await query("UPDATE crm.leads SET deleted_at=now() WHERE id=$1", [deletedLead.id]);
  const [standaloneCustomer] = await query("INSERT INTO crm.customers (workspace_id, legacy_id, lead_id, full_name, customer_status, assigned_agent_id, assigned_team_id, metadata) VALUES ($1, 'standalone-customer', $2, 'Standalone legacy customer', 'Closed Lost', $3, $4, $5::jsonb) RETURNING id", [workspace.id, deletedLead.id, user.id, team.id, JSON.stringify({ tags: ['Closed Lost', 'VIP'] })]);
  await query("INSERT INTO crm.lead_tag_assignments (lead_id, tag_id) VALUES ($1, (SELECT id FROM crm.lead_tags WHERE workspace_id=$2 AND name='Closed Lost'))", [lead.id, workspace.id]);
  await query("INSERT INTO crm.lead_notes (lead_id, author_user_id, note) VALUES ($1, $2, 'Keep the original lead context')", [lead.id, user.id]);
  await query("INSERT INTO crm.lead_activities (lead_id, actor_user_id, activity_type, description) VALUES ($1, $2, 'Note added', 'Original activity')", [lead.id, user.id]);
  await query("INSERT INTO crm.audit_events (workspace_id, actor_user_id, action, entity_type, entity_id) VALUES ($1, $2, 'legacy_event', 'lead', $3)", [workspace.id, user.id, lead.id]);
  await query("INSERT INTO crm.follow_ups (workspace_id, legacy_id, lead_id, customer_id, assigned_agent_id, assigned_team_id, follow_up_type, due_at, status) VALUES ($1, 'merge-followup', $2, $3, $4, $5, 'Call', now(), 'Overdue')", [workspace.id, lead.id, customer.id, user.id, team.id]);

  await db.exec(load('040_merge_closed_lost_into_not_interested.sql'));

  const [current] = await query("SELECT s.name AS lead_status, l.metadata->'tags' AS lead_tags, l.metadata->'followup_tags' AS followup_tags, l.metadata->>'followup_tag' AS followup_tag, c.customer_status, c.metadata->'tags' AS customer_tags, f.status AS followup_status FROM crm.leads l JOIN crm.lead_statuses s ON s.id=l.status_id JOIN crm.customers c ON c.lead_id=l.id LEFT JOIN crm.follow_ups f ON f.legacy_id='merge-followup' WHERE l.id=$1", [lead.id]);
  assert.equal(current.lead_status, 'Not Interested');
  assert.equal(current.customer_status, 'Not Interested');
  assert.deepEqual(current.lead_tags, ['Not Interested', 'VIP']);
  assert.deepEqual(current.customer_tags, ['Not Interested', 'VIP']);
  assert.deepEqual(current.followup_tags, ['Not Interested']);
  assert.equal(current.followup_tag, 'Not Interested');
  assert.equal(current.followup_status, 'Cancelled');
  const [standalone] = await query("SELECT customer_status, metadata->'tags' AS tags FROM crm.customers WHERE id=$1", [standaloneCustomer.id]);
  assert.equal(standalone.customer_status, 'Not Interested');
  assert.deepEqual(standalone.tags, ['Not Interested', 'VIP']);

  const [counts] = await query("SELECT (SELECT count(*) FROM crm.lead_notes WHERE lead_id=$1 AND deleted_at IS NULL) AS notes, (SELECT count(*) FROM crm.lead_activities WHERE lead_id=$1) AS activities, (SELECT count(*) FROM crm.audit_events WHERE entity_id=$1) AS audits, (SELECT count(*) FROM crm.lead_status_history WHERE lead_id=$1) AS status_history, (SELECT count(*) FROM crm.lead_tag_assignments a JOIN crm.lead_tags t ON t.id=a.tag_id WHERE a.lead_id=$1 AND t.name='Closed Lost') AS closed_lost_assignments", [lead.id]);
  assert.equal(Number(counts.notes), 1);
  assert.equal(Number(counts.activities), 1);
  assert.equal(Number(counts.audits), 1);
  assert.equal(Number(counts.status_history), 1);
  assert.equal(Number(counts.closed_lost_assignments), 0);

  const [liveCounts] = await query("SELECT (SELECT count(*) FROM crm.leads l JOIN crm.lead_statuses s ON s.id=l.status_id WHERE l.deleted_at IS NULL AND s.name='Closed Lost') AS leads, (SELECT count(*) FROM crm.customers WHERE deleted_at IS NULL AND customer_status='Closed Lost') AS customers");
  assert.equal(Number(liveCounts.leads), 0);
  assert.equal(Number(liveCounts.customers), 0);

  const [projectManager] = await query("INSERT INTO crm.users (workspace_id, legacy_id, email, full_name, password_hash, role_key, team_id) VALUES ($1, 'pm', 'pm@test', 'Project Manager', 'test', 'project_manager', $2) RETURNING id", [workspace.id, team.id]);
  const [sameTeamLead] = await query("INSERT INTO crm.leads (workspace_id, legacy_id, full_name, status_id, assigned_agent_id, assigned_team_id) VALUES ($1, 'pm-lead', 'PM team lead', (SELECT id FROM crm.lead_statuses WHERE workspace_id=$1 AND name='New'), $2, $3) RETURNING id", [workspace.id, user.id, team.id]);
  const [otherTeam] = await query("INSERT INTO crm.teams (workspace_id, legacy_id, name) VALUES ($1, 'other-sales', 'Other sales') RETURNING id", [workspace.id]);
  const [otherLead] = await query("INSERT INTO crm.leads (workspace_id, legacy_id, full_name, status_id, assigned_agent_id, assigned_team_id) VALUES ($1, 'other-lead', 'Other team lead', (SELECT id FROM crm.lead_statuses WHERE workspace_id=$1 AND name='New'), $2, $3) RETURNING id", [workspace.id, user.id, otherTeam.id]);
  const [allowed] = await query("SELECT crm.transition_opportunity($1,$2,$3,'Not Interested','No interest','{}'::jsonb,'lead') AS changed", [workspace.id, sameTeamLead.id, projectManager.id]);
  assert.equal(allowed.changed, true);
  await assert.rejects(
    query("SELECT crm.transition_opportunity($1,$2,$3,'Not Interested','No interest','{}'::jsonb,'lead')", [workspace.id, otherLead.id, projectManager.id]),
    /outside your ownership scope/
  );
});
