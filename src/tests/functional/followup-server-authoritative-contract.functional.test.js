const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { createNeonRepository } = require('../../../backend/db/neon-repository');

const TIMEZONE = 'Asia/Karachi';

function pakistanDate(offsetDays = 0) {
  const instant = new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(instant);
  const values = Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function dueAt(offsetDays, time = '10:00') {
  return `${pakistanDate(offsetDays)}T${time}:00+05:00`;
}

test('follow-up pages expose stable database totals, complete facets, and computed status filters', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const migration = name => fs.readFileSync(path.join(__dirname, '../../../db/migrations', name), 'utf8');
  await db.exec(migration('002_production_crm_schema.sql').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', ''));
  await db.exec(migration('003_workspace_settings.sql'));
  await db.exec(migration('012_opportunity_closure.sql'));

  const sql = { query: async (text, params) => (await db.query(text, params)).rows };
  const repository = createNeonRepository(sql);
  const [workspace] = await sql.query("INSERT INTO crm.workspaces (name,legacy_id) VALUES ('Follow-up contract','followup-contract') RETURNING id");
  const [team] = await sql.query("INSERT INTO crm.teams (workspace_id,legacy_id,name) VALUES ($1,'sales','Sales') RETURNING id", [workspace.id]);
  const [newStatus] = await sql.query("INSERT INTO crm.lead_statuses (workspace_id,legacy_id,name,slug) VALUES ($1,'new','New','new') RETURNING id", [workspace.id]);
  const [contactedStatus] = await sql.query("INSERT INTO crm.lead_statuses (workspace_id,legacy_id,name,slug) VALUES ($1,'contacted','Contacted','contacted') RETURNING id", [workspace.id]);
  const statusIds = [newStatus.id, contactedStatus.id];
  const cities = ['Lahore', 'Karachi', 'Islamabad', 'Faisalabad'];
  const agentRows = [];
  for (let index = 0; index < 4; index += 1) {
    const [agent] = await sql.query(`INSERT INTO crm.users
      (workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id)
      VALUES ($1,$2,$3,$4,'test','sales_agent',$5) RETURNING id`,
    [workspace.id, `agent-${index + 1}`, `agent-${index + 1}@example.test`, `Agent ${index + 1}`, team.id]);
    agentRows.push(agent);
  }

  const priorities = ['Low', 'Medium', 'High', 'VIP'];
  const taskTypes = ['Call', 'Message', 'Meeting'];
  for (let index = 0; index < 68; index += 1) {
    const agentIndex = Math.floor(index / 17);
    const agent = agentRows[agentIndex];
    const legacySuffix = String(index).padStart(3, '0');
    const [lead] = await sql.query(`INSERT INTO crm.leads
      (workspace_id,legacy_id,full_name,phone,city,status_id,priority,assigned_agent_id,assigned_team_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [
      workspace.id,
      `lead-${legacySuffix}`,
      `Customer ${legacySuffix}`,
      `0300${String(index).padStart(7, '0')}`,
      cities[agentIndex],
      statusIds[index % statusIds.length],
      priorities[index % priorities.length],
      agent.id,
      team.id
    ]);
    const [customer] = await sql.query(`INSERT INTO crm.customers
      (workspace_id,legacy_id,lead_id,full_name,phone,assigned_agent_id,assigned_team_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [
      workspace.id,
      `customer-${legacySuffix}`,
      lead.id,
      `Customer ${legacySuffix}`,
      `0300${String(index).padStart(7, '0')}`,
      agent.id,
      team.id
    ]);

    let status = 'Pending';
    let completedAt = null;
    let schedule = dueAt(agentIndex + 1);
    let metadata = {};
    if (index === 0) schedule = dueAt(-1);
    if (index === 1) {
      status = 'Completed';
      schedule = dueAt(0, '12:00');
      completedAt = new Date().toISOString();
    }
    if (index === 2) {
      status = 'Rescheduled';
      schedule = dueAt(1, '14:30');
      metadata = { outcome: 'Contacted' };
    }
    const taskType = taskTypes[index % taskTypes.length];
    metadata = { task_type: taskType, ...metadata };
    await sql.query(`INSERT INTO crm.follow_ups
      (workspace_id,legacy_id,lead_id,customer_id,assigned_agent_id,assigned_team_id,follow_up_type,due_at,priority,status,metadata,completed_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12)`, [
      workspace.id,
      `followup-${legacySuffix}`,
      lead.id,
      customer.id,
      agent.id,
      team.id,
      taskType,
      schedule,
      priorities[index % priorities.length],
      status,
      JSON.stringify(metadata),
      completedAt
    ]);
  }

  const user = { id: 'super-admin', role: 'super_admin', workspace_id: workspace.id };
  const page = (pageNumber, options = {}) => repository.listFollowUps({
    workspaceId: workspace.id,
    user,
    notify: false,
    pagination: { page: pageNumber, pageSize: 25, offset: (pageNumber - 1) * 25 },
    ...options
  });

  const [pageOne, pageTwo, pageThree, tomorrowView, overdueView] = await Promise.all([
    page(1),
    page(2),
    page(3),
    page(1, { dateFilter: 'tomorrow' }),
    page(1, { dateFilter: 'overdue' })
  ]);

  assert.deepEqual([pageOne.rows.length, pageTwo.rows.length, pageThree.rows.length], [25, 25, 18]);
  assert.equal(pageOne.meta.total, 68);
  assert.equal(pageTwo.meta.total, 68);
  assert.equal(pageThree.meta.total, 68);

  const [truth] = await sql.query(`SELECT
    COUNT(*)::integer AS all_count,
    COUNT(*) FILTER (WHERE status NOT IN ('Completed','Cancelled') AND completed_at IS NULL AND due_at <= now())::integer AS overdue_count,
    COUNT(*) FILTER (WHERE (due_at AT TIME ZONE 'Asia/Karachi')::date=(now() AT TIME ZONE 'Asia/Karachi')::date AND status NOT IN ('Completed','Cancelled') AND completed_at IS NULL AND due_at > now())::integer AS today_count,
    COUNT(*) FILTER (WHERE (due_at AT TIME ZONE 'Asia/Karachi')::date=(now() AT TIME ZONE 'Asia/Karachi')::date+1 AND status NOT IN ('Completed','Cancelled') AND completed_at IS NULL)::integer AS tomorrow_count
    FROM crm.follow_ups WHERE workspace_id=$1 AND deleted_at IS NULL`, [workspace.id]);
  const expectedSummary = {
    all: truth.all_count,
    overdue: truth.overdue_count,
    today: truth.today_count,
    tomorrow: truth.tomorrow_count
  };
  for (const result of [pageOne, pageTwo, pageThree, tomorrowView, overdueView]) {
    assert.deepEqual(result.meta.summary, expectedSummary, 'hero totals must not depend on page or selected date bucket');
  }
  assert.equal(tomorrowView.meta.total, expectedSummary.tomorrow);
  assert.equal(overdueView.meta.total, expectedSummary.overdue);

  const pageOneAgentIds = new Set(pageOne.rows.map(row => row.assigned_agent_id));
  assert.equal(pageOneAgentIds.has('agent-4'), false, 'test fixture keeps Agent 4 outside page 1');
  const expectedAgentFacets = ['agent-1', 'agent-2', 'agent-3', 'agent-4'];
  assert.deepEqual(pageOne.meta.facets.agents.map(facet => facet.value), expectedAgentFacets);
  assert.deepEqual(pageOne.meta.facets.agents.map(facet => facet.count), [17, 17, 17, 17]);
  assert.deepEqual(pageOne.meta.facets.cities.map(facet => facet.value).sort(), [...cities].sort());
  for (const result of [pageThree, tomorrowView, overdueView]) {
    const { recordedTasks, ...scopeFacets } = result.meta.facets;
    const { recordedTasks: allRecordedTasks, ...allScopeFacets } = pageOne.meta.facets;
    assert.deepEqual(scopeFacets, allScopeFacets, 'existing facets must remain authorized-scope values, not current-page values');
    assert.equal(recordedTasks.total, result.meta.total, 'recorded task facets follow contextual date scope before pagination');
    assert.equal(allRecordedTasks.total, pageOne.meta.total);
    if (result === pageThree) assert.deepEqual(recordedTasks, allRecordedTasks, 'recorded task counts are independent of page');
  }
  for (const key of ['agents', 'cities', 'clientTypes', 'priorities', 'leadStatuses', 'statuses', 'taskGroups']) {
    assert.ok(Array.isArray(pageOne.meta.facets[key]), `missing ${key} facet`);
    assert.ok(pageOne.meta.facets[key].length > 0, `${key} facet should contain database values`);
  }

  // The active screen presents scheduled and rescheduled reminders as
  // Contacted, while preserving their lifecycle and excluding finished rows.
  const active = await page(1, { activeList: true, includeCompleted: false });
  const activeContacted = await page(1, { activeList: true, includeCompleted: false, status: 'Contacted' });
  const activeOverdue = await page(1, { activeList: true, includeCompleted: false, status: 'Overdue' });
  assert.equal(active.meta.total, 67);
  assert.equal(activeContacted.meta.total, 66);
  assert.equal(activeOverdue.meta.total, 1);
  assert.deepEqual(active.meta.facets.statuses.map(row => [row.value, row.count]).sort(), [['Contacted', 66], ['Overdue', 1]]);
  assert.equal(activeOverdue.rows[0].id, 'followup-000');
  assert.ok(activeContacted.rows.every(row => require('../../../backend/followup-workflow').activeFollowUpStatus(row) === 'Contacted'));
  assert.ok(activeContacted.rows.some(row => row.id === 'followup-002' && row.lifecycle_status === 'Rescheduled'));

  const { createRelationalApi } = require('../../../backend/db/relational-api');
  const api = createRelationalApi({
    repository, workspaceId: workspace.id,
    json: (res, status, body) => { Object.assign(res, { status, body }); return true; },
    followUpView: row => row
  });
  const response = {};
  await api.handle({ method: 'GET' }, response, new URL('http://crm.test/api/follow-ups?activeList=1&page=1&pageSize=100'), user);
  assert.equal(response.status, 200);
  assert.ok(response.body.data.every(row => ['Contacted', 'Overdue'].includes(row.status)));
  assert.ok(response.body.data.some(row => row.id === 'followup-002' && row.status === 'Contacted' && row.lifecycle_status === 'Rescheduled'));


  const overdueStatus = await page(1, { status: 'Overdue' });
  assert.equal(overdueStatus.meta.total, 1);
  assert.deepEqual(overdueStatus.rows.map(row => [row.id, row.lifecycle_status, row.status]), [
    ['followup-000', 'Pending', 'Overdue']
  ]);

  const contactedStatusResult = await page(1, { status: 'Contacted' });
  assert.equal(contactedStatusResult.meta.total, 1);
  assert.deepEqual(contactedStatusResult.rows.map(row => [row.id, row.lifecycle_status, row.status]), [
    ['followup-002', 'Rescheduled', 'Contacted']
  ]);

  // A scheduled row containing task_type is not a recorded activity. Add
  // a real event, a later generic update and an independent future type.
  const [canonical] = await sql.query("SELECT * FROM crm.follow_ups WHERE workspace_id=$1 AND legacy_id='followup-000'", [workspace.id]);
  await sql.query("UPDATE crm.follow_ups SET follow_up_type='Message',metadata='{\"task_type\":\"Call\",\"next_task_type\":\"Message\"}'::jsonb WHERE id=$1", [canonical.id]);
  await sql.query("INSERT INTO crm.follow_up_activities (follow_up_id,actor_user_id,activity_type,description,created_at) VALUES ($1,$2,'Meeting','Older meeting',now()-interval '2 days'),($1,$2,'Call','Recorded call',now()-interval '1 day'),($1,$2,'Follow-up updated','Generic update',now())", [canonical.id, canonical.assigned_agent_id]);
  // A completed duplicate must not replace the preferred open reminder
  // merely because its older recorded type matches the filter.
  const [older] = await sql.query(`INSERT INTO crm.follow_ups (workspace_id,legacy_id,lead_id,customer_id,assigned_agent_id,assigned_team_id,follow_up_type,due_at,priority,status,completed_at)
    VALUES ($1,'older-duplicate',$2,$3,$4,$5,'Meeting',$6,'Medium','Completed',now()) RETURNING id`,
    [workspace.id,canonical.lead_id,canonical.customer_id,canonical.assigned_agent_id,canonical.assigned_team_id,dueAt(-3)]);
  await sql.query("INSERT INTO crm.follow_up_activities (follow_up_id,actor_user_id,activity_type,description) VALUES ($1,$2,'Meeting','Older duplicate activity')", [older.id,canonical.assigned_agent_id]);
  const matched = await page(1, { recentTaskType: 'Call', nextTaskType: 'Message' });
  assert.deepEqual(matched.rows.map(row => [row.id,row.recorded_task_type,row.pending_task_type]), [['followup-000','Call','Message']]);
  assert.equal(matched.meta.total, 1);
  assert.equal(matched.meta.summary.all, 1);
  assert.equal((await page(1, { recentTaskType: 'Meeting' })).meta.total, 0);
  assert.equal((await page(1, { recentTaskType: 'Call', nextTaskType: 'Call' })).meta.total, 0);
  assert.equal((await page(1, { recentTaskType: 'Call', dateFilter: 'today' })).meta.summary.all, 1);
  assert.equal((await page(1, { recentTaskType: 'Call', dateFilter: 'today' })).meta.total, 0);
  assert.deepEqual(matched.meta.facets.recentTaskTypes, [{ value: 'Call', label: 'Call', count: 1 }]);
  assert.ok((await page(1, { taskGroup: 'Call', recentTaskType: 'Call' })).rows.some(row => row.id === 'followup-000'));
  assert.ok((await page(1, { taskGroup: 'Message', recentTaskType: 'Call' })).rows.some(row => row.id === 'followup-000'));
  assert.equal((await page(1, { nextTaskType: 'Message', status: 'Completed' })).meta.total, 0, 'Completed reminders are not pending');

  // A reminder earlier today belongs only to Overdue. Tomorrow's completed
  // reminder and a completed duplicate must not enter any command bucket.
  await sql.query(`UPDATE crm.follow_ups SET due_at =
    date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi'
    WHERE workspace_id=$1 AND legacy_id='followup-003'`, [workspace.id]);
  await sql.query(`UPDATE crm.follow_ups SET due_at = now() +
    (((date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') + interval '1 day') AT TIME ZONE 'Asia/Karachi') - now()) / 2
    WHERE workspace_id=$1 AND legacy_id='followup-004'`, [workspace.id]);
  await sql.query(`UPDATE crm.follow_ups SET status='Completed', completed_at=now()
    WHERE workspace_id=$1 AND legacy_id='followup-005'`, [workspace.id]);
  const [todayBucket, tomorrowBucket, overdueBucket] = await Promise.all([
    page(1, { dateFilter: 'today' }),
    page(1, { dateFilter: 'tomorrow' }),
    page(1, { dateFilter: 'overdue' })
  ]);
  assert.equal(todayBucket.meta.total, todayBucket.meta.summary.today);
  assert.equal(tomorrowBucket.meta.total, tomorrowBucket.meta.summary.tomorrow);
  assert.equal(overdueBucket.meta.total, overdueBucket.meta.summary.overdue);
  assert.ok(todayBucket.rows.some(row => row.id === 'followup-004'));
  assert.ok(overdueBucket.rows.some(row => row.id === 'followup-003'));
  assert.ok(!todayBucket.rows.some(row => ['followup-003', 'followup-001'].includes(row.id)));
  assert.ok(!tomorrowBucket.rows.some(row => row.id === 'followup-005'));
  assert.ok(!overdueBucket.rows.some(row => row.id === 'older-duplicate'));

  await db.exec(`CREATE TABLE crm.lead_phone_numbers (
    lead_id uuid, raw_number text, normalized_e164 text, deleted_at timestamptz
  )`);
  await sql.query(`UPDATE crm.follow_ups SET notes='Roof terrace follow-up'
    WHERE workspace_id=$1 AND legacy_id='followup-006'`, [workspace.id]);
  await sql.query(`UPDATE crm.customers SET metadata=coalesce(metadata,'{}'::jsonb) ||
    '{"last_activity_description":"Client requested floor plan","phone_numbers":[{"number":"+92 311 5557788"}]}'::jsonb
    WHERE workspace_id=$1 AND legacy_id='customer-006'`, [workspace.id]);
  for (const search of ['  ROOF   terrace ', 'requested floor', '03115557788', '+92 311 5557788']) {
    const result = await page(1, { search });
    assert.equal(result.meta.total, 1, search);
    assert.equal(result.rows[0].id, 'followup-006', search);
    assert.equal(result.meta.summary.all, 1, search);
  }
  assert.equal((await page(1, { search: 'Roof%terrace' })).meta.total, 0, 'search treats wildcard characters literally');
});
