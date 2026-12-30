const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { createNeonRepository } = require('../../../backend/db/neon-repository');
const { createRelationalApi } = require('../../../backend/db/relational-api');
const { startApiServer } = require('../helpers/api-test-server');

const recentCall = (state = 'Answered', outcome = 'Connected') => ({
  task_type: 'Call', task_subtype: state, task_outcome: outcome, notes: 'Recorded a real contact attempt.'
});
const recentMeeting = (outcome = 'Done') => ({
  task_type: 'Meeting', task_action: 'Meeting', task_subtype: 'Company', task_outcome: outcome, notes: 'Recorded an actual office meeting.'
});
const recentMessage = {
  task_type: 'Message', task_subtype: 'SMS', task_channel: 'SMS', task_outcome: 'Sent', notes: 'Sent the client an actual SMS.'
};
const nextMeeting = (subtype, due) => ({
  task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: subtype,
  notes: 'Plan the next contact.', due_date: due, due_time: '14:30'
});
const query = options => new URLSearchParams({ page: '1', pageSize: '10', activeList: '1', ...options });
const sum = counts => Object.values(counts || {}).reduce((total, count) => total + count, 0);
const facetCount = (result, group, value) => result.meta.facets.recordedTasks[group][value] ?? 0;

function assertFacets(result, total, types, subtypes = {}, outcomes = {}) {
  const f = result.meta.facets.recordedTasks;
  assert.ok(f, 'recordedTasks facet is part of the authoritative result');
  assert.equal(f.total, total);
  assert.equal(sum(f.types), total, 'type buckets reconcile with the eligible contextual total');
  for (const [key, expected] of Object.entries(types)) assert.equal(f.types[key], expected, 'type: ' + key);
  assert.equal(sum(f.subtypes), sum(subtypes), 'subtype buckets reconcile with the selected type');
  for (const [key, expected] of Object.entries(subtypes)) assert.equal(f.subtypes[key], expected, 'subtype: ' + key);
  assert.equal(sum(f.outcomes), sum(outcomes), 'outcome buckets reconcile with the selected type and subtype');
  for (const [key, expected] of Object.entries(outcomes)) assert.equal(f.outcomes[key], expected, 'outcome: ' + key);
}

test('memory recorded task filters and contextual facet counts share real current-event semantics, role scope, and pagination', async t => {
  const api = await startApiServer(t);
  const cookies = {
    own: await api.login('adan@aureum.com'), peer: await api.login('saqib@aureum.com'),
    manager: await api.login('dua@aureum.com'), admin: await api.login('waqas@aureum.com')
  };
  const request = (scope, route, method = 'GET', body, key) => api.request(route, {
    method, headers: { cookie: cookies[scope], 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const list = async (scope, options = {}, route = (scope === 'own' || scope === 'peer') ? '/api/follow-ups/my' : '/api/follow-ups') => {
    const result = await request(scope, route + '?' + query({ q: 'Recorded QA', sortKey: 'dueDate', sortDirection: 'asc', ...options }));
    assert.equal(result.response.status, 200, result.text);
    return result.body;
  };
  let index = 0;
  async function fixture(scope, label, recent, { city = 'Lahore', temperature = 'Hot', stage = 'Arrange Meeting', due } = {}) {
    const suffix = String(index++).padStart(3, '0');
    const created = await request(scope, '/api/leads', 'POST', {
      full_name: 'Recorded QA ' + label, phone: '+923145678' + suffix, interested_in: 'Shop', city,
      ...(!recent ? { tags: ['Contacted'] } : {})
    });
    assert.equal(created.response.status, 201, created.text);
    let saved;
    if (recent) saved = await request(scope, '/api/leads/' + created.body.data.id + '/task-centre', 'POST',
      { recent, next: nextMeeting(stage, due), temperature }, 'recorded-qa-' + suffix);
    else saved = await request(scope, '/api/follow-ups', 'POST', {
      customer_id: created.body.data.customer_id, assigned_agent_id: 'usr_003', follow_up_type: 'Call',
      priority: 'Medium', due_date: due, due_time: '10:00', notes: 'Scheduled only; no recorded work.'
    });
    assert.equal(saved.response.status, 201, saved.text);
    return { id: saved.body.data.id, lead: created.body.data.id };
  }
  const connected = [];
  for (let i = 0; i < 11; i++) connected.push(await fixture('own', 'Connected ' + i, recentCall(), {
    due: '2099-12-' + (10 + i), ...(i === 0 ? { city: 'Karachi', temperature: 'Cold' } : {})
  }));
  const interested = await fixture('own', 'Interested', recentCall('Answered', 'Interested'), { due: '2099-12-21' });
  const busy = await fixture('own', 'Busy', recentCall('Not answered', 'Busy'), { due: '2099-12-22', stage: 'Meet Client', temperature: 'Cold' });
  const noAnswer = await fixture('own', 'No answer', recentCall('Not answered', 'No answer'), { due: '2099-12-23', stage: 'Follow-up', temperature: 'Cold' });
  const meeting = await fixture('own', 'Office meeting', recentMeeting(), { due: '2099-12-24', stage: 'Meet Client' });
  const message = await fixture('own', 'Text message', recentMessage, { due: '2099-12-25', stage: 'Follow-up' });
  const unrecorded = await fixture('own', 'Pending only', null, { due: '2099-12-26' });
  const peer = await fixture('peer', 'Peer only', recentCall(), { due: '2099-12-27' });
  const ownTypes = { Call: 14, Meeting: 1, Message: 1, 'Closed Won': 0, Unrecorded: 1 };

  const all = await list('own', { pageSize: '100' });
  assert.equal(all.meta.total, 17);
  assertFacets(all, 17, ownTypes);
  assert.deepEqual(all.meta.facets.recordedTasks.subtypes, {});
  assert.deepEqual(all.meta.facets.recordedTasks.outcomes, {});
  assert.ok(!all.data.some(row => row.id === peer.id));

  const original = (await request('own', '/api/follow-ups/' + connected[0].id)).body;
  const call = await list('own', { recordedTaskType: 'Call', pageSize: '100' });
  assert.equal(call.meta.total, 14);
  assertFacets(call, 17, ownTypes, { Answered: 12, 'Not answered': 2, Unspecified: 0 },
    { Connected: 11, Interested: 1, Busy: 1, 'No answer': 1 });
  const first = await list('own', { recordedTaskType: 'Call', recordedTaskSubtype: 'Answered', recordedTaskOutcome: 'Connected' });
  const second = await list('own', { recordedTaskType: 'Call', recordedTaskSubtype: 'Answered', recordedTaskOutcome: 'Connected', page: '2' });
  for (const result of [first, second]) {
    assert.equal(result.meta.total, 11);
    assertFacets(result, 17, ownTypes, { Answered: 12, 'Not answered': 2, Unspecified: 0 }, { Connected: 11, Interested: 1 });
  }
  assert.deepEqual([first.data.length, second.data.length], [10, 1]);
  assert.deepEqual([...first.data, ...second.data].map(row => row.id), connected.map(item => item.id));
  assert.ok([...first.data, ...second.data].every(row => row.recorded_task_type === 'Call' && row.recorded_task_subtype === 'Answered' && row.recorded_task_outcome === 'Connected'));

  const failed = await list('own', { recordedTaskType: 'Call', recordedTaskSubtype: 'Not answered', recordedTaskOutcome: 'Busy' });
  assert.deepEqual(failed.data.map(row => row.id), [busy.id]);
  assertFacets(failed, 17, ownTypes, { Answered: 12, 'Not answered': 2, Unspecified: 0 }, { Busy: 1, 'No answer': 1 });
  const impossiblePair = await list('own', { recordedTaskType: 'Call', recordedTaskSubtype: 'Answered', recordedTaskOutcome: 'Busy' });
  assert.equal(impossiblePair.meta.total, 0, 'outcome must come from the very same recorded event as subtype');
  assert.equal(facetCount(impossiblePair, 'outcomes', 'Busy'), 0);
  for (const [options, expectedId] of [
    [{ recordedTaskType: 'Meeting', recordedTaskSubtype: 'Company', recordedTaskOutcome: 'Done' }, meeting.id],
    [{ recordedTaskType: 'Message', recordedTaskSubtype: 'SMS', recordedTaskOutcome: 'Sent' }, message.id],
    [{ recordedTaskType: 'Unrecorded' }, unrecorded.id],
    [{ recordedTaskType: 'Call', recordedTaskSubtype: 'Answered', recordedTaskOutcome: 'Interested' }, interested.id],
    [{ recordedTaskType: 'Call', recordedTaskSubtype: 'Not answered', recordedTaskOutcome: 'No answer' }, noAnswer.id]
  ]) {
    const result = await list('own', options);
    assert.deepEqual(result.data.map(row => row.id), [expectedId]);
    assert.equal(result.meta.total, 1);
    const expectedFacet = options.recordedTaskOutcome ? facetCount(result, 'outcomes', options.recordedTaskOutcome) : facetCount(result, 'types', options.recordedTaskType);
    assert.equal(expectedFacet, 1);
    if (options.recordedTaskType === 'Unrecorded') {
      assert.equal(result.data[0].recorded_task_type, '');
      assert.deepEqual(result.meta.facets.recordedTasks.subtypes, {});
      assert.deepEqual(result.meta.facets.recordedTasks.outcomes, {});
    }
  }
  assert.equal((await list('own', { recordedTaskType: 'Closed Won' })).meta.total, 0);
  const context = await list('own', { workflowStatus: 'meet_client', recordedTaskType: 'Call', recordedTaskSubtype: 'Not answered', recordedTaskOutcome: 'Busy' });
  assert.deepEqual(context.data.map(row => row.id), [busy.id]);
  assertFacets(context, 2, { Call: 1, Meeting: 1, Message: 0, Unrecorded: 0 }, { 'Not answered': 1 }, { Busy: 1 });
  const city = await list('own', { city: 'Karachi', temperature: 'cold', recordedTaskType: 'Call', recordedTaskSubtype: 'Answered' });
  assert.deepEqual(city.data.map(row => row.id), [connected[0].id]);
  assertFacets(city, 1, { Call: 1 }, { Answered: 1 }, { Connected: 1 });
  const date = await list('own', { selectedDate: '2099-12-10', recordedTaskType: 'Call' });
  assert.deepEqual(date.data.map(row => row.id), [connected[0].id]);
  assertFacets(date, 1, { Call: 1 }, { Answered: 1 }, { Connected: 1 });
  const search = await list('own', { q: 'Recorded QA Office meeting', recordedTaskType: 'Call' });
  assert.equal(search.meta.total, 0);
  assertFacets(search, 1, { Meeting: 1, Call: 0 });

  const peerList = await list('peer', { recordedTaskType: 'Call' });
  assert.deepEqual(peerList.data.map(row => row.id), [peer.id]);
  assertFacets(peerList, 1, { Call: 1 }, { Answered: 1 }, { Connected: 1 });
  const forged = await list('own', { agentId: 'usr_004', recordedTaskType: 'Call' });
  assert.equal(forged.meta.total, 0);
  assertFacets(forged, 0, { Call: 0 });
  for (const scope of ['manager', 'admin']) {
    const result = await list(scope, { recordedTaskType: 'Call', pageSize: '100' });
    assert.equal(result.meta.total, 15);
    assertFacets(result, 18, { Call: 15, Meeting: 1, Message: 1, Unrecorded: 1 },
      { Answered: 13, 'Not answered': 2 }, { Connected: 12, Interested: 1, Busy: 1, 'No answer': 1 });
  }
  for (const options of [
    { recordedTaskType: 'Unknown' }, { recordedTaskSubtype: 'Answered' }, { recordedTaskOutcome: 'Connected' },
    { recordedTaskType: 'Meeting', recordedTaskSubtype: 'Answered' },
    { recordedTaskType: 'Unrecorded', recordedTaskSubtype: 'Unspecified' },
    { recordedTaskType: 'Unrecorded', recordedTaskOutcome: 'Unspecified' },
    { recordedTaskType: 'Meeting', recordedTaskSubtype: 'Company', recordedTaskOutcome: 'Busy' },
    { recordedTaskType: 'Message', recordedTaskSubtype: 'SMS', recordedTaskOutcome: 'Won' }
  ]) {
    const result = await request('own', '/api/follow-ups/my?' + query(options));
    assert.equal(result.response.status, 422, result.text + JSON.stringify(options));
  }
  const afterQueries = (await request('own', '/api/follow-ups/' + connected[0].id)).body;
  assert.deepEqual(afterQueries.activity, original.activity, 'filtering must not write history');
  assert.deepEqual(afterQueries.notes, original.notes);

  const transition = await request('own', '/api/follow-ups/' + connected[0].id + '/task-centre', 'PATCH', {
    recent: recentMeeting('Attempt'), next: nextMeeting('Arrange Meeting', '2099-12-29')
  });
  assert.equal(transition.response.status, 200, transition.text);
  const oldMatch = await list('own', { q: 'Recorded QA Connected 0', recordedTaskType: 'Call' });
  assert.equal(oldMatch.meta.total, 0, 'older matching Call history must not match after a new real meeting');
  assertFacets(oldMatch, 1, { Meeting: 1, Call: 0 });
  const newMatch = await list('own', { q: 'Recorded QA Connected 0', recordedTaskType: 'Meeting', recordedTaskSubtype: 'Company', recordedTaskOutcome: 'Attempt' });
  assert.deepEqual(newMatch.data.map(row => row.id), [connected[0].id]);
  assert.equal(newMatch.data[0].recorded_task_outcome, 'Attempt');
  assertFacets(newMatch, 1, { Meeting: 1 }, { Company: 1 }, { Attempt: 1 });
});

test('PGlite recorded filter projection, independent current status, contextual facets and exact latest event parity', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const migration = name => fs.readFileSync(path.join(__dirname, '../../../db/migrations', name), 'utf8');
  await db.exec(migration('002_production_crm_schema.sql').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', ''));
  await db.exec(migration('003_workspace_settings.sql'));
  await db.exec(migration('012_opportunity_closure.sql'));
  const sql = { query: async (text, params) => (await db.query(text, params)).rows };
  const repository = createNeonRepository(sql);
  const [workspace] = await sql.query("INSERT INTO crm.workspaces (name,legacy_id) VALUES ('Recorded QA','recorded-qa') RETURNING id");
  const [team] = await sql.query("INSERT INTO crm.teams (workspace_id,legacy_id,name) VALUES ($1,'recorded-team','Recorded team') RETURNING id", [workspace.id]);
  const [newStatus] = await sql.query("INSERT INTO crm.lead_statuses (workspace_id,legacy_id,name,slug) VALUES ($1,'new','New','new') RETURNING id", [workspace.id]);
  const agents = [];
  for (const label of ['owner','peer']) {
    const [row] = await sql.query("INSERT INTO crm.users (workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES ($1,$2,$3,$2,'test','sales_agent',$4) RETURNING id", [workspace.id, label, label + '@example.test', team.id]);
    agents.push(row);
  }
  const event = (type, metadata = {}) => ({type, metadata});
  const synthetic = event('Meeting', { task_action: 'Arrange Meeting', task_subtype: 'Meet Client' });
  const schedule = event('Meeting scheduled', { task_type: 'Meeting', task_subtype: 'Arrange Meeting' });
  const savedCall = event('Call', { task_subtype: 'Answered', task_outcome: 'Connected' });
  const cases = [
    { id: 'legacy-busy', events: [event('SMS', { task_outcome: 'Sent' }), event('Phone call', { task_subtype: 'Busy' }), synthetic, schedule], expected: ['Call','Not answered','Busy'], city: 'Karachi', stage: 'Meet Client' },
    { id: 'call-connected', events: [event('Call', { task_subtype: 'Not answered', task_outcome: 'Busy' }), savedCall], expected: ['Call','Answered','Connected'] },
    { id: 'meeting-latest', events: [savedCall, event('Meeting', { task_action: 'Meeting', task_subtype: 'Company', task_outcome: 'Done' }), synthetic], expected: ['Meeting','Company','Done'], stage: 'Meet Client' },
    { id: 'legacy-meeting', events: [event('Meeting', { task_subtype: 'outdoor visit', task_outcome: 'Visit completed' })], expected: ['Meeting','Outside','Visit completed'] },
    { id: 'sms', events: [event('SMS', { task_outcome: 'Sent' })], expected: ['Message','SMS','Sent'] },
    { id: 'whatsapp', events: [event('Message', { task_channel: 'WhatsApp', task_outcome: 'Sent' })], expected: ['Message','WhatsApp','Sent'] },
    { id: 'unknown-call', events: [event('Call', { task_subtype: 'Unknown custom state', task_outcome: 'Unknown custom outcome' })], expected: ['Call','Unspecified','Unspecified'] },
    { id: 'missing-message', events: [event('Message')], expected: ['Message','Unspecified','Unspecified'] },
    { id: 'scheduled-only', events: [synthetic, schedule], expected: ['Unrecorded','',''] },
    { id: 'closed-history', events: [event('Closed Won', { task_outcome: 'Won' })], expected: ['Closed Won','Unspecified','Won'] },
    { id: 'completed', events: [savedCall], expected: ['Call','Answered','Connected'], status: 'Completed' },
    { id: 'peer', ownerIndex: 1, events: [savedCall], expected: ['Call','Answered','Connected'] }
  ];
  for (let i = 0; i < 10; i++) cases.push({ id: 'connected-' + i, events: [savedCall], expected: ['Call','Answered','Connected'] });
  const rows = new Map();
  for (const [i,item] of cases.entries()) {
    const owner = agents[item.ownerIndex || 0].id;
    const phone = '0301' + String(i).padStart(7,'0');
    const city = item.city || 'Lahore';
    const [lead] = await sql.query("INSERT INTO crm.leads (workspace_id,legacy_id,full_name,phone,city,status_id,priority,assigned_agent_id,assigned_team_id) VALUES ($1,$2,$2,$3,$4,$5,'Medium',$6,$7) RETURNING id", [workspace.id,'lead-'+item.id,phone,city,newStatus.id,owner,team.id]);
    const [customer] = await sql.query("INSERT INTO crm.customers (workspace_id,legacy_id,lead_id,full_name,phone,assigned_agent_id,assigned_team_id) VALUES ($1,$2,$3,$2,$4,$5,$6) RETURNING id", [workspace.id,'customer-'+item.id,lead.id,phone,owner,team.id]);
    const [followup] = await sql.query("INSERT INTO crm.follow_ups (workspace_id,legacy_id,lead_id,customer_id,assigned_agent_id,assigned_team_id,follow_up_type,due_at,priority,status,metadata,completed_at) VALUES ($1,$2,$3,$4,$5,$6,'Meeting',$7,'Medium',$8,$9::jsonb,$10) RETURNING *", [workspace.id,item.id,lead.id,customer.id,owner,team.id,'2099-12-'+String(i+1).padStart(2,'0')+'T10:00:00+05:00',item.status || 'Pending',JSON.stringify({ task_type:'Meeting',task_subtype:'Company',next_task_type:'Meeting',next_task_subtype:item.stage || 'Arrange Meeting' }),item.status === 'Completed' ? '2026-01-01T10:00:00Z' : null]);
    rows.set(item.id, followup);
    for (const [eventIndex,activity] of item.events.entries()) {
      await sql.query("INSERT INTO crm.follow_up_activities (follow_up_id,actor_user_id,activity_type,description,metadata,created_at) VALUES ($1,$2,$3,'Actual or synthetic fixture',$4::jsonb,$5)", [followup.id,owner,activity.type,JSON.stringify(activity.metadata),'2030-01-01T'+String(10+eventIndex).padStart(2,'0')+':00:00Z']);
    }
  }
  const canonical = rows.get('call-connected');
  const [duplicate] = await sql.query("INSERT INTO crm.follow_ups (workspace_id,legacy_id,lead_id,customer_id,assigned_agent_id,assigned_team_id,follow_up_type,due_at,priority,status,metadata) VALUES ($1,'duplicate-later',$2,$3,$4,$5,'Meeting','2099-12-31T10:00:00+05:00','Medium','Pending','{}') RETURNING id", [workspace.id,canonical.lead_id,canonical.customer_id,canonical.assigned_agent_id,canonical.assigned_team_id]);
  await sql.query("INSERT INTO crm.follow_up_activities (follow_up_id,actor_user_id,activity_type,description,metadata,created_at) VALUES ($1,$2,'Call','Duplicate later reminder',$3::jsonb,'2031-01-01T00:00:00Z')", [duplicate.id,canonical.assigned_agent_id,JSON.stringify({ task_subtype:'Not answered',task_outcome:'Busy' })]);

  const admin = { role:'super_admin', id:'admin', workspace_id:workspace.id };
  const owner = { role:'sales_agent', id:'owner', workspace_id:workspace.id, team_id:'recorded-team' };
  const list = (user, options = {}) => repository.listFollowUps({ workspaceId:workspace.id, user, notify:false,
    activeList:true, includeCompleted:false, pagination:{page:1,pageSize:100,offset:0}, ...options });
  const active = cases.filter(item => item.status !== 'Completed');
  const countBy = (source, dimension) => source.reduce((out,item) => {
    const key = item.expected[dimension];
    if (key) out[key] = (out[key] || 0) + 1;
    return out;
  },{});
  const expectedTypes = countBy(active,0);
  const all = await list(admin);
  assert.equal(all.meta.total, active.length);
  assert.equal(all.rows.length, active.length);
  assertFacets(all,active.length,expectedTypes);
  assert.deepEqual(all.meta.facets.recordedTasks.subtypes,{});
  assert.deepEqual(all.meta.facets.recordedTasks.outcomes,{});
  assert.ok(!all.rows.some(row=>row.id==='duplicate-later' || row.id==='completed'));

  for (const type of Object.keys(expectedTypes)) {
    const selected = active.filter(item=>item.expected[0]===type);
    const result = await list(admin,{recordedTaskType:type});
    assert.deepEqual(result.rows.map(row=>row.id).sort(),selected.map(item=>item.id).sort(),type);
    assert.equal(result.meta.total,selected.length,type);
    assertFacets(result,active.length,expectedTypes,countBy(selected,1),countBy(selected,2));
    if (type==='Unrecorded') continue;
    for (const subtype of Object.keys(countBy(selected,1))) {
      const selectedSubtype = selected.filter(item=>item.expected[1]===subtype);
      const nested = await list(admin,{recordedTaskType:type,recordedTaskSubtype:subtype});
      assert.equal(nested.meta.total,selectedSubtype.length,type+'/'+subtype);
      assertFacets(nested,active.length,expectedTypes,countBy(selected,1),countBy(selectedSubtype,2));
      for (const outcome of Object.keys(countBy(selectedSubtype,2))) {
        const selectedOutcome = selectedSubtype.filter(item=>item.expected[2]===outcome);
        const exact = await list(admin,{recordedTaskType:type,recordedTaskSubtype:subtype,recordedTaskOutcome:outcome});
        assert.equal(exact.meta.total,selectedOutcome.length,type+'/'+subtype+'/'+outcome);
        assert.deepEqual(exact.rows.map(row=>row.id).sort(),selectedOutcome.map(item=>item.id).sort());
        assert.equal(facetCount(exact,'outcomes',outcome),exact.meta.total,'option count matches exact query');
      }
    }
  }
  const first = await list(admin,{recordedTaskType:'Call',recordedTaskSubtype:'Answered',recordedTaskOutcome:'Connected',pagination:{page:1,pageSize:10,offset:0}});
  const second = await list(admin,{recordedTaskType:'Call',recordedTaskSubtype:'Answered',recordedTaskOutcome:'Connected',pagination:{page:2,pageSize:10,offset:10}});
  assert.deepEqual([first.rows.length,second.rows.length],[10,2]);
  assert.equal(first.meta.total,12);
  assert.equal(second.meta.total,12);
  assert.deepEqual(first.meta.facets.recordedTasks,second.meta.facets.recordedTasks);
  assert.equal(new Set([...first.rows,...second.rows].map(row=>row.id)).size,12);
  const stale = await list(admin,{recordedTaskType:'Call',recordedTaskOutcome:'Busy'});
  assert.deepEqual(stale.rows.map(row=>row.id),['legacy-busy'],'older actual Call or matching nonrepresentative reminder must not match');
  assert.deepEqual([stale.rows[0].recorded_task_type,stale.rows[0].recorded_task_subtype,stale.rows[0].recorded_task_outcome],['Call','Not answered','Busy']);
  const context = await list(admin,{workflowStatus:'meet_client',city:'Karachi',recordedTaskType:'Call',recordedTaskSubtype:'Not answered',recordedTaskOutcome:'Busy'});
  assert.deepEqual(context.rows.map(row=>row.id),['legacy-busy']);
  assertFacets(context,1,{Call:1},{'Not answered':1},{Busy:1});
  const selectedDate = await list(admin,{selectedDate:'2099-12-03',recordedTaskType:'Meeting'});
  assert.deepEqual(selectedDate.rows.map(row=>row.id),['meeting-latest']);
  assertFacets(selectedDate,1,{Meeting:1},{Company:1},{Done:1});
  const own = await list(owner,{recordedTaskType:'Call'});
  assert.equal(own.meta.total,active.filter(item=>item.expected[0]==='Call' && !item.ownerIndex).length);
  assertFacets(own,active.length-1,countBy(active.filter(item=>!item.ownerIndex),0),
    countBy(active.filter(item=>item.expected[0]==='Call'&&!item.ownerIndex),1),countBy(active.filter(item=>item.expected[0]==='Call'&&!item.ownerIndex),2));
  const forged = await list(owner,{recordedTaskType:'Call',agentId:'peer'});
  assert.equal(forged.meta.total,0);
  assertFacets(forged,0,{Call:0});
  const api = createRelationalApi({repository,workspaceId:workspace.id,json:(res,status,body)=>{Object.assign(res,{status,body});return true;},followUpView:row=>row});
  for (const options of [{recordedTaskType:'Unknown'},{recordedTaskSubtype:'Company'},{recordedTaskOutcome:'Done'},
    {recordedTaskType:'Meeting',recordedTaskSubtype:'SMS'},{recordedTaskType:'Unrecorded',recordedTaskSubtype:'Unspecified'},
    {recordedTaskType:'Message',recordedTaskSubtype:'SMS',recordedTaskOutcome:'Won'}]) {
    const invalid={};
    await api.handle({method:'GET'},invalid,new URL('http://crm.test/api/follow-ups?'+query(options)),admin);
    assert.equal(invalid.status,422,JSON.stringify(options));
  }
  const valid = {};
  await api.handle({method:'GET'},valid,new URL('http://crm.test/api/follow-ups?'+query({recordedTaskType:'Call',recordedTaskSubtype:'Not answered',recordedTaskOutcome:'Busy'})),admin);
  assert.equal(valid.status,200);
  assert.deepEqual(valid.body.data.map(row=>row.id),['legacy-busy']);
  assert.equal(valid.body.meta.facets.recordedTasks.outcomes.Busy,1);
});
