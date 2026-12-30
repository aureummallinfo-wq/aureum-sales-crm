const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.resolve(__dirname, '../../../backend/db/neon-repository.js'), 'utf8');
const { classifyQualifyingResponse } = require(process.env.CRM_ACCOUNTABILITY_CLASSIFIER_PATH || path.resolve(__dirname, '../../../backend/lead-response-accountability.js'));
function functions(start, end) {
  return source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
}
const helperSource = functions('  async function insertAssignmentEpoch(', '  // Deactivation must be')
  + functions('  async function lockCurrentAssignment(', '  async function insertAudit(');
const at = '2026-12-30T10:01:00.000Z';
const started = '2026-12-30T10:00:00.000Z';
function createFixture({ current = { assigned_agent_id: 'A', assigned_team_id: 'T' },
  latest = { id: 'new', to_agent_id: 'A', requires_action: true, event_type: 'reassigned', created_at: started, acknowledged_at: null, first_action_at: null } } = {}) {
  const statements = [];
  const tx = { query: async (q, args) => {
    statements.push({ q, args });
    if (/SELECT assigned_agent_id FROM|SELECT assigned_agent_id,assigned_team_id FROM/.test(q)) return current ? [current] : [];
    if (/SELECT id,to_agent_id,event_type/.test(q)) {
      assert.match(q, /WHERE lead_id=\$1 ORDER BY created_at DESC,id DESC LIMIT 1 FOR UPDATE/);
      assert.doesNotMatch(q, /WHERE[^]*first_action_at IS NULL/);
      return latest ? [latest] : [];
    }
    if (/INSERT INTO crm\.lead_assignment_history/.test(q)) return [{id:'new-epoch'}];
    if (/SET first_action_at/.test(q)) return latest.first_action_at ? [] : [{id:latest.id}];
    if (/SET acknowledged_at/.test(q)) return latest.acknowledged_at ? [] : [{id:latest.id}];
    return [];
  }};
  const context = vm.createContext({
    classifyQualifyingResponse,
    repositoryTransaction: async work => work(tx),
    resolveLeadId: async () => 'lead',
    resolveUserId: async (_, id) => id
  });
  const api = vm.runInContext(helperSource + '\n({insertAssignmentEpoch,moveLeadAssignment,lockCurrentAssignment,recordAssignmentResponse,acknowledgeLeadReassignment})', context);
  const audit = action => statements.filter(item => item.q.includes("'" + action + "'")).map(item => JSON.parse(item.args[3]));
  return { ...api, tx, statements, audit };
}
const call = {task_type:'Call',task_action:'Call',task_outcome:'Not Answered'};
const activity = {id:'activity',created_at:at};
test('owner recorded validated recent call stamps exact latest assignment and audit activity ID', async () => {
  assert.equal(classifyQualifyingResponse({ type:'Call',metadata:call }), 'call');
  const f = createFixture();
  assert.equal(await f.recordAssignmentResponse(f.tx, 'W', 'lead', 'A', activity, call, 'task_centre_saved'), true);
  assert.deepEqual(f.audit('lead_assignment_response_recorded'), [{assignment_history_id:'new',activity_id:'activity',trigger:'task_centre_saved'}]);
  assert.deepEqual(f.audit('lead_first_action_recorded'), f.audit('lead_assignment_response_recorded'));
  assert.equal(f.audit('lead_reassignment_acknowledged')[0].assignment_history_id, 'new');
  const written = f.statements.find(item => item.q.includes('SET first_action_at'));
  assert.equal(written.args[0], 'new');
  assert.equal(written.args[1], 'A');
  assert.equal(written.args[2], at);
});
test('manager, former owner, older event, unassigned and mismatching latest row cannot stamp', async () => {
  for (const [fixture, actor, actual] of [
    [{}, 'manager', activity],
    [{current:{assigned_agent_id:'B'}}, 'A', activity],
    [{current:{assigned_agent_id:null}}, 'A', activity],
    [{latest:{id:'prior',to_agent_id:'B',requires_action:true,created_at:started}}, 'A', activity],
    [{}, 'A', {...activity,created_at:'2026-12-30T09:59:59.000Z'}]
  ]) {
    const f=createFixture(fixture);
    assert.equal(await f.recordAssignmentResponse(f.tx,'W','lead',actor,actual,call,'task_centre_saved'),false);
    assert.equal(f.audit('lead_assignment_response_recorded').length,0);
  }
});
test('plain note, future schedule and generic manager remark cannot count as response', async () => {
  for (const recent of [{task_type:'Note added'}, {task_type:'Follow-ups'}, {task_type:'Manager Remarks'}]) {
    const f=createFixture();
    assert.equal(await f.recordAssignmentResponse(f.tx,'W','lead','A',activity,recent,'task_centre_saved'),false);
    assert.equal(f.statements.length,0);
  }
});
test('earlier first response remains immutable while later actual response gets audit evidence', async () => {
  const f=createFixture({latest:{id:'new',to_agent_id:'A',event_type:'reassigned',requires_action:true,created_at:started,first_action_at:started,acknowledged_at:started}});
  assert.equal(await f.recordAssignmentResponse(f.tx,'W','lead','A',activity,call,'task_centre_saved'),true);
  assert.equal(f.audit('lead_assignment_response_recorded').length,1);
  assert.equal(f.audit('lead_first_action_recorded').length,0);
  assert.equal(f.audit('lead_reassignment_acknowledged').length,0);
});
test('assignment history insertion has explicit source, required-action and epoch marker', async () => {
  const f=createFixture();
  assert.equal(await f.insertAssignmentEpoch(f.tx,'W',{leadId:'lead',agentId:'B',teamId:'T',actorId:'manager',eventType:'initial_assignment',source:'manual'}),'new-epoch');
  const row=f.statements.find(item=>/INSERT INTO crm\.lead_assignment_history/.test(item.q));
  assert.match(row.q,/clock_timestamp\(\)/);
  assert.equal(row.args[8],true);
  assert.equal(row.args[9],'manual');
  assert.deepEqual(f.audit('lead_assignment_epoch_started'),[{assignment_history_id:'new-epoch',event_type:'initial_assignment',source:'manual',requires_action:true}]);
});
test('owner transfer locks first, moves relationship and starts exactly one epoch', async () => {
  const f=createFixture();
  const result=await f.moveLeadAssignment('W',{leadId:'lead',observedAgentId:'A',observedTeamId:'T',agentId:'B',teamId:'U',followUpAgentId:'B',actorId:'manager',source:'manual'});
  assert.equal(result.eventType,'reassigned');
  assert.match(f.statements[0].q,/FOR UPDATE/);
  assert.match(f.statements[1].q,/moved_customers/);
  assert.equal(f.audit('lead_assignment_epoch_started').length,1);
});
test('same-agent team-only move and idempotent assignment do not reset first-response SLA', async () => {
  for (const target of ['T','U']) {
    const f=createFixture();
    const result=await f.moveLeadAssignment('W',{leadId:'lead',observedAgentId:'A',observedTeamId:'T',agentId:'A',teamId:target,followUpAgentId:'A',actorId:'manager',source:'manual'});
    assert.equal(result.eventType,null);
    assert.equal(f.audit('lead_assignment_epoch_started').length,0);
    assert.equal(f.statements.length,target==='T'?1:2);
  }
});
test('stale authorized owner snapshot cannot overwrite concurrent ownership', async () => {
  const f=createFixture({current:{assigned_agent_id:'C',assigned_team_id:'Z'}});
  assert.equal(await f.moveLeadAssignment('W',{leadId:'lead',observedAgentId:'A',observedTeamId:'T',agentId:'B',teamId:'U',followUpAgentId:'B',actorId:'manager',source:'manual'}),null);
  assert.equal(f.statements.length,1);
});
test('explicit unassignment closes old epoch without new response obligation', async () => {
  const f=createFixture();
  const result=await f.moveLeadAssignment('W',{leadId:'lead',observedAgentId:'A',observedTeamId:'T',agentId:null,teamId:'T',followUpAgentId:'manager',actorId:'manager',source:'manual'});
  assert.equal(result.eventType,'unassigned');
  assert.deepEqual(f.audit('lead_assignment_epoch_started'),[{assignment_history_id:'new-epoch',event_type:'unassigned',source:'manual',requires_action:false}]);
});
test('acknowledgement alone never counts as work', async () => {
  const f=createFixture();
  assert.equal(await f.acknowledgeLeadReassignment('W','lead',{id:'A'}),true);
  assert.equal(f.audit('lead_reassignment_acknowledged').length,1);
  assert.equal(f.audit('lead_assignment_response_recorded').length,0);
  assert.equal(f.statements.some(item=>item.q.includes('SET first_action_at')),false);
});
test('only persisted Task Centre actual recent activity calls response writer; intake paths use audited epochs', () => {
  assert.equal((source.match(/\bawait recordAssignmentResponse\(/g)||[]).length,1);
  assert.doesNotMatch(source,/markLeadAssignmentActioned|createMetaInitialAssignment/);
  assert.match(source,/responseActivity = \(await tx\.query\('INSERT INTO crm\.lead_activities[^']*clock_timestamp\(\)\) RETURNING id,created_at'/);
  assert.match(source,/recordAssignmentResponse\(tx,workspace,relationshipLeadId,actorId,responseActivity,recent/);
  assert.match(functions('  async function createLead(', '  function closureRequested('),/repositoryTransaction[^]*insertAssignmentEpoch\(tx,workspace/);
  assert.match(functions('  async function assignLead(', '  async function bulkAssignLeads('),/moveLeadAssignment/);
  assert.match(functions('  async function bulkAssignLeads(', '  async function changeLeadStatus('),/moveLeadAssignment/);
  assert.match(functions('  async function assignExistingMetaLead(', '  async function promoteMetaLeadStaging('),/moveLeadAssignment/);
  assert.match(source,/if \(inserted\[0\] && connection\.default_assigned_agent_id\) await insertAssignmentEpoch/);
  assert.match(source,/source:'user_deactivated'/);
});

