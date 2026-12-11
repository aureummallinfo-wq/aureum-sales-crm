const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { createNeonRepository } = require('../../../backend/db/neon-repository');

const migration = file => fs.readFileSync(path.join(__dirname, '../../../db/migrations', file), 'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', '');

test('Not Interested notifications are canonical, scoped, idempotent, and migration-safe', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  for (const file of ['002_production_crm_schema.sql', '003_workspace_settings.sql', '008_customer_statuses.sql', '012_opportunity_closure.sql', '019_mobile_push_notifications.sql', '020_web_push_notifications.sql']) await db.exec(migration(file));
  const sql = { query: async (text, params) => (await db.query(text, params)).rows };
  const repo = createNeonRepository(sql);
  const [workspace] = await sql.query("INSERT INTO crm.workspaces(name,legacy_id) VALUES('Notification test','notification-test') RETURNING id");
  const [team] = await sql.query("INSERT INTO crm.teams(workspace_id,legacy_id,name) VALUES($1,'sales','Sales') RETURNING id", [workspace.id]);
  const users = {};
  for (const role of ['super_admin', 'sales_manager', 'sales_agent']) {
    const [user] = await sql.query("INSERT INTO crm.users(workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES($1,$2,$3,$2,'fixture',$2,$4) RETURNING id", [workspace.id, role, `${role}@example.test`, team.id]);
    users[role] = { id: role, role, team_id: 'sales', full_name: role };
    users[role].dbId = user.id;
  }
  for (const name of ['New', 'Closed Lost', 'Not Interested']) await sql.query('INSERT INTO crm.lead_statuses(workspace_id,name,slug) VALUES($1,$2,$3)', [workspace.id, name, name.toLowerCase().replaceAll(' ', '-')]);

  const [legacyLead] = await sql.query("INSERT INTO crm.leads(workspace_id,legacy_id,full_name,status_id,assigned_agent_id,assigned_team_id,metadata) VALUES($1,'legacy-closed','Legacy closed',(SELECT id FROM crm.lead_statuses WHERE workspace_id=$1 AND name='Closed Lost'),$2,$3,'{}') RETURNING id", [workspace.id, users.sales_agent.dbId, team.id]);
  await db.exec(migration('040_merge_closed_lost_into_not_interested.sql'));
  assert.equal((await sql.query("SELECT count(*)::int AS n FROM crm.notifications WHERE event_key='opportunity_not_interested'"))[0].n, 0, 'Page 1 migration must not ring users');

  await sql.query("INSERT INTO crm.notification_definitions(event_key,event_name,is_active) VALUES('deal_closed_lost','Deal closed lost',true) ON CONFLICT DO NOTHING");
  const [legacyNotification] = await sql.query("INSERT INTO crm.notifications(user_id,event_key,title,message,related_entity_type,related_entity_id,dedupe_key) VALUES($1,'deal_closed_lost','Deal closed lost','Legacy Closed Lost event','lead',$2,'legacy-closed-lost') RETURNING id", [users.sales_agent.dbId, legacyLead.id]);
  await db.exec(migration('041_canonical_not_interested_notifications.sql'));

  const [newLead] = await sql.query("INSERT INTO crm.leads(workspace_id,legacy_id,full_name,status_id,assigned_agent_id,assigned_team_id,metadata) VALUES($1,'new-opportunity','New opportunity',(SELECT id FROM crm.lead_statuses WHERE workspace_id=$1 AND name='New'),$2,$3,'{}') RETURNING id", [workspace.id, users.sales_agent.dbId, team.id]);
  await repo.updateLead(workspace.id, 'new-opportunity', users.sales_agent, { status: 'Not Interested', closure_reason: 'No longer buying' });
  const [created] = await sql.query("SELECT count(*)::int AS n FROM crm.notifications WHERE event_key='opportunity_not_interested' AND related_entity_id=$1", [newLead.id]);
  assert.equal(created.n, 3, 'assigned agent, team manager, and Super Admin should receive the outcome ring');
  assert.equal((await sql.query("SELECT count(*)::int AS n FROM crm.notifications WHERE event_key='deal_closed_lost' AND id=$1", [legacyNotification.id]))[0].n, 1, 'legacy notification history must remain stored');

  const visible = await repo.listNotifications(workspace.id, 'sales_agent');
  assert.ok(visible.some(item => item.id === legacyNotification.id && item.event_type === 'opportunity_not_interested' && item.title === 'Lead marked Not Interested'));
  assert.ok(visible.some(item => item.related_entity_id === newLead.id && item.event_type === 'opportunity_not_interested'));

  await repo.changeLeadStatus(workspace.id, 'new-opportunity', users.sales_agent, 'Not Interested');
  const [afterRetry] = await sql.query("SELECT count(*)::int AS n FROM crm.notifications WHERE event_key='opportunity_not_interested' AND related_entity_id=$1", [newLead.id]);
  assert.equal(afterRetry.n, 3, 'repeated saves must not create duplicate rings');
  assert.equal((await sql.query("SELECT is_active FROM crm.notification_definitions WHERE event_key='deal_closed_lost'"))[0].is_active, false);
  assert.equal((await sql.query("SELECT is_active FROM crm.notification_definitions WHERE event_key='opportunity_not_interested'"))[0].is_active, true);
});
