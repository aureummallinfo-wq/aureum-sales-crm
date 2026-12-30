const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { createNeonRepository } = require('../../../backend/db/neon-repository');
const { sqlLeadIsNew } = require('../../../backend/lead-new-lifecycle-sql');

// Exercise actual SQL against legacy and current schema, not a query mock.
test('relational New is lifetime-work-derived, scoped, paged and not a writable tag', async t => {
  const db = new PGlite(); t.after(() => db.close());
  for (const filename of ['002_production_crm_schema.sql','003_workspace_settings.sql','005_tasks.sql',
    '012_opportunity_closure.sql','014_edit_saved_notes.sql','036_lead_reassignment_acknowledgement.sql',
    '037_meta_assignment_needs_action.sql','043_followup_task_centre_v2.sql','045_lead_multi_phone_storage.sql']) {
    await db.exec(fs.readFileSync(path.join(__dirname,'../../../db/migrations',filename),'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', ''));
  }
  const sql = { query: async(statement,params) => (await db.query(statement,params)).rows };
  const repo = createNeonRepository(sql);
  const [ws] = await sql.query("INSERT INTO crm.workspaces(name,legacy_id) VALUES('New lifecycle','new-lifecycle') RETURNING id");
  const [outside] = await sql.query("INSERT INTO crm.workspaces(name,legacy_id) VALUES('Other','other-workspace') RETURNING id");
  const [team] = await sql.query("INSERT INTO crm.teams(workspace_id,legacy_id,name) VALUES($1,'team','Team') RETURNING id", [ws.id]);
  const user = async id => (await sql.query("INSERT INTO crm.users(workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES($1,$2,$3,$2,'test','sales_agent',$4) RETURNING id",[ws.id,id,`${id}@test.invalid`,team.id]))[0];
  const agent = await user('agent'); const other = await user('other');
  const actor = { id:'agent',role:'sales_agent',team_id:'team',full_name:'Agent',workspace_id:ws.id };
  await sql.query("INSERT INTO crm.lead_statuses(workspace_id,legacy_id,name,slug) VALUES($1,'new','New','new'),($1,'contacted','Contacted','contacted'),($1,'qualified','Qualified','qualified'),($1,'lost','Not Interested','not-interested')",[ws.id]);
  const lead = async (id,{status='New',tags=[],source=null,owner=agent,workspace=ws.id,contact=null}={}) => (await sql.query(`INSERT INTO crm.leads(workspace_id,legacy_id,full_name,status_id,assigned_agent_id,assigned_team_id,external_source,metadata,last_contacted_at)
    VALUES($1,$2,$2,(SELECT id FROM crm.lead_statuses WHERE workspace_id=$1 AND name=$3),$4,$5,$6,$7::jsonb,$8::timestamptz) RETURNING id`,[workspace,id,status,workspace===ws.id?owner.id:null,workspace===ws.id?team.id:null,source,JSON.stringify({tags}),contact]))[0];
  const activity = (record,type,description='QA saved work') => sql.query('INSERT INTO crm.lead_activities(lead_id,actor_user_id,activity_type,description) VALUES($1,$2,$3,$4)',[record.id,agent.id,type,description]);
  const customer = async (record,id,{status='New',workspace=ws.id}={}) => (await sql.query(`INSERT INTO crm.customers(workspace_id,legacy_id,lead_id,full_name,customer_status,assigned_agent_id,assigned_team_id,metadata)
    VALUES($1,$2,$3,$2,$4,$5,$6,'{"tags":["New","VIP"]}'::jsonb) RETURNING id`,[workspace,id,record.id,status,workspace===ws.id?agent.id:null,workspace===ws.id?team.id:null]))[0];
  // Ingestion and reassignments do not create work. New does not require an
  // agent to select a tag, even when the historical raw status tag is absent.
  const freshMeta = await lead('fresh-meta',{source:'meta'});
  await activity(freshMeta,'Lead created'); await activity(freshMeta,'Lead assigned');
  const freshBank = await lead('fresh-bank',{source:'lead-bank'});
  const freshManual = await lead('fresh-manual',{tags:['Qualified','Active','NEW','VIP']});
  await activity(freshManual,'Follow-up scheduled'); await activity(freshManual,'Note added',' \t\n ');
  await sql.query("INSERT INTO crm.lead_assignment_history(lead_id,to_agent_id,event_type,requires_action,first_action_at) VALUES($1,$2,'reassigned',true,now())",[freshBank.id,agent.id]);
  const worked = await lead('old-call',{tags:['New','Contacted','VIP']}); await activity(worked,'Call','Busy / No answer');
  const note = await lead('old-note',{tags:['New','VIP']}); await sql.query("INSERT INTO crm.lead_notes(lead_id,author_user_id,note,deleted_at) VALUES($1,$2,'Genuine historical sales note',now())",[note.id,agent.id]);
  const contact = await lead('legacy-contacted',{contact:'2026-12-28T10:00:00Z',tags:['New']});
  const progressed = await lead('old-qualified',{status:'Qualified',tags:['New','Qualified']});
  const terminal = await lead('old-terminal',{status:'Not Interested',tags:['Active','New','No Response','Not Interested']});
  const taggedTerminal = await lead('old-terminal-tag',{tags:['New','closed lost']});
  const linked = await lead('old-client-work',{tags:['New']}); const client = await customer(linked,'worked-client');
  await sql.query("INSERT INTO crm.customer_activities(customer_id,actor_user_id,activity_type,description) VALUES($1,$2,'WhatsApp','Sent catalogue')",[client.id,agent.id]);
  const progressedClientLead = await lead('old-progressed-client',{tags:['New']}); await customer(progressedClientLead,'progressed-client',{status:'Qualified'});
  const freshCustomer = await customer(freshMeta,'fresh-client');
  const followupLead = await lead('old-reminder'); const followupCustomer = await customer(followupLead,'reminder-client');
  const [followup] = await sql.query("INSERT INTO crm.follow_ups(workspace_id,legacy_id,lead_id,customer_id,assigned_agent_id,assigned_team_id,follow_up_type,due_at) VALUES($1,'saved-reminder',$2,$3,$4,$5,'Call','2099-01-01T10:00:00Z') RETURNING id",[ws.id,followupLead.id,followupCustomer.id,agent.id,team.id]);
  await sql.query("INSERT INTO crm.follow_up_activities(follow_up_id,actor_user_id,activity_type,description) VALUES($1,$2,'Call','Not answered')",[followup.id,agent.id]);
  const taskLead = await lead('old-generic-task'); await sql.query("INSERT INTO crm.tasks(workspace_id,legacy_id,title,created_by,lead_id,deleted_at) VALUES($1,'task','Saved task',$2,$3,now())",[ws.id,agent.id,taskLead.id]);
  await lead('other-agent-new',{owner:other}); await lead('other-workspace-new',{workspace:outside.id});
  const [otherTeam]=await sql.query("INSERT INTO crm.teams(workspace_id,legacy_id,name) VALUES($1,'other-team','Other Team') RETURNING id",[ws.id]);
  const [otherTeamAgent]=await sql.query("INSERT INTO crm.users(workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES($1,'other-team-agent','other-team-agent@test.invalid','Other Team Agent','test','sales_agent',$2) RETURNING id",[ws.id,otherTeam.id]);
  const otherTeamLead=await lead('other-team-new',{owner:otherTeamAgent,tags:['Cold','Cold']});
  await sql.query('UPDATE crm.leads SET assigned_team_id=$2 WHERE id=$1',[otherTeamLead.id,otherTeam.id]);
  // A foreign workspace referencing an ID must not contribute work evidence.
  const foreignClient = await customer(freshBank,'foreign-client',{workspace:outside.id,status:'Not Interested'});
  await sql.query("INSERT INTO crm.customer_activities(customer_id,activity_type,description) VALUES($1,'Call','Other workspace')",[foreignClient.id]);
  const list = (options={}) => repo.listLeads({workspaceId:ws.id,user:actor,pagination:{page:1,pageSize:50,offset:0},...options});
  const unfiltered = await list(); assert.equal(unfiltered.meta.newCount,3); assert.equal(unfiltered.meta.statusTagCounts.New,3);
  const managerRegistry=await list({user:{...actor,role:'sales_manager'}});
  const adminRegistry=await list({user:{...actor,role:'super_admin'}});
  assert.equal(managerRegistry.meta.statusTagCounts.New,4);
  assert.equal(managerRegistry.meta.statusTagCounts.Cold,0);
  assert.equal(adminRegistry.meta.statusTagCounts.New,5);
  assert.equal(adminRegistry.meta.statusTagCounts.Cold,1,'duplicate tag stays one lead');
  assert.ok(!managerRegistry.rows.some(row=>row.id==='other-team-new'));
  assert.ok(adminRegistry.rows.some(row=>row.id==='other-team-new'));
  assert.ok(!adminRegistry.rows.some(row=>row.id==='other-workspace-new'));
  // The extra fixture is isolated to these role/facet assertions.
  await sql.query('DELETE FROM crm.leads WHERE id=$1',[otherTeamLead.id]);
  const preTag=await list({search:'fresh',statusTag:'Qualified'});
  assert.equal(preTag.meta.total,1);
  assert.equal(preTag.meta.statusTagCounts.New,3,'separate tag filter must not narrow pre-tag facet counts');
  const filtered = await list({statusTag:'New',pagination:{page:1,pageSize:2,offset:0}});
  assert.equal(filtered.meta.total,3); assert.equal(filtered.meta.newCount,3); assert.equal(filtered.meta.statusTagCounts.New,3); assert.equal(filtered.rows.length,2);
  const ids = rows => rows.map(item=>item.id).sort();
  const genuineNew = ['fresh-bank','fresh-manual','fresh-meta'];
  assert.deepEqual(ids((await list({statusTag:'New'})).rows),genuineNew);
  assert.deepEqual(ids((await list({status:'New'})).rows),genuineNew);
  assert.deepEqual(ids((await list({statusTag:['New','Qualified']})).rows),[...genuineNew,'old-qualified'].sort());
  assert.ok(unfiltered.rows.filter(row => row.is_new).every(row => row.tags[0] === 'New'));
  assert.ok(unfiltered.rows.filter(row => !row.is_new).every(row => !row.tags.some(tag => ['new','active'].includes(tag.toLowerCase()))));
  assert.equal((await repo.getLead(ws.id,'old-call')).status,'Contacted');
  assert.equal((await repo.getLead(ws.id,'old-terminal')).status,'Not Interested');
  assert.equal((await repo.getLead(ws.id,'old-terminal-tag')).status,'Not Interested');
  assert.equal((await repo.getLead(ws.id,'old-progressed-client')).status,'Qualified');
  assert.equal((await repo.getCustomer(ws.id,'worked-client')).customer_status,'Contacted');
  assert.equal((await repo.getCustomer(ws.id,'fresh-client')).is_new,true);
  assert.deepEqual(ids(await repo.listCustomers({workspaceId:ws.id,user:actor,status:'New'})),['fresh-client']);
  assert.equal((await repo.getFollowUp(ws.id,'saved-reminder')).lead_status,'Contacted');
  const followups = await repo.listFollowUps({workspaceId:ws.id,user:actor,notify:false,leadStatus:'Contacted',pagination:{page:1,pageSize:10,offset:0}});
  assert.deepEqual(ids(followups.rows),['saved-reminder']);
  assert.ok(followups.meta.facets.leadStatuses.some(item=>item.value==='Contacted'));
  // Intentionally overwrite tags through the regular API repository, including
  // legacy aliases. The reserved marker cannot return on a worked lead.
  await repo.updateLead(ws.id,'old-call',actor,{tags:['New','Active','VIP','Qualified']});
  assert.deepEqual((await repo.getLead(ws.id,'old-call')).tags,['VIP','Qualified']);
  await assert.rejects(repo.changeLeadStatus(ws.id,'old-call',actor,'New'),/system-managed/);
  const before = await repo.getLead(ws.id,'fresh-manual'); assert.equal(before.is_new,true);
  await repo.addLeadActivity(ws.id,'fresh-manual',actor,'Call','No answer');
  const after = await repo.getLead(ws.id,'fresh-manual'); assert.equal(after.is_new,false); assert.equal(after.status,'Contacted');
  assert.deepEqual(after.tags,['Qualified','VIP','Contacted']);
  const [raw] = await sql.query("SELECT ls.name AS status,l.metadata->'tags' AS tags FROM crm.leads l LEFT JOIN crm.lead_statuses ls ON ls.id=l.status_id WHERE l.id=$1",[freshManual.id]);
  assert.equal(raw.status,'Contacted'); assert.deepEqual(raw.tags,['Qualified','VIP','Contacted']);
  const projected = await sql.query(`SELECT l.legacy_id,${sqlLeadIsNew('l','ls.name')} AS is_new FROM crm.leads l LEFT JOIN crm.lead_statuses ls ON ls.id=l.status_id WHERE l.workspace_id=$1`,[ws.id]);
  assert.deepEqual(projected.filter(row=>row.is_new).map(row=>row.legacy_id).sort(),['fresh-bank','fresh-meta','other-agent-new']);

  // Legacy future scheduling activity must not masquerade as saved work.
  const syntheticMetadata = JSON.stringify({task_type:'Meeting',task_action:'Arrange Meeting',task_subtype:'Meet Client'});
  for (const kind of ['lead','customer','follow_up']) {
    const scheduled = await lead('synthetic-'+kind,{tags:['New','VIP']});
    const c = await customer(scheduled,'synthetic-client-'+kind);
    if (kind === 'lead') await sql.query("INSERT INTO crm.lead_activities(lead_id,actor_user_id,activity_type,description,metadata) VALUES($1,$2,'Meeting','Next only',$3::jsonb)",[scheduled.id,agent.id,syntheticMetadata]);
    else if (kind === 'customer') await sql.query("INSERT INTO crm.customer_activities(customer_id,actor_user_id,activity_type,description,metadata) VALUES($1,$2,'Meeting','Next only',$3::jsonb)",[c.id,agent.id,syntheticMetadata]);
    else {
      const [f] = await sql.query("INSERT INTO crm.follow_ups(workspace_id,legacy_id,lead_id,customer_id,assigned_agent_id,assigned_team_id,follow_up_type,due_at) VALUES($1,'synthetic-follow-up',$2,$3,$4,$5,'Meeting','2099-01-01T10:00:00Z') RETURNING id",[ws.id,scheduled.id,c.id,agent.id,team.id]);
      await sql.query("INSERT INTO crm.follow_up_activities(follow_up_id,actor_user_id,activity_type,description,metadata) VALUES($1,$2,'Meeting','Next only',$3::jsonb)",[f.id,agent.id,syntheticMetadata]);
      assert.equal((await repo.getFollowUp(ws.id,'synthetic-follow-up')).lead_status,'New');
    }
    assert.equal((await repo.getLead(ws.id,'synthetic-'+kind)).is_new,true,kind);
    assert.equal((await repo.getCustomer(ws.id,'synthetic-client-'+kind)).is_new,true,kind);
  }
  const direct = await lead('synthetic-direct',{tags:['New','VIP']});
  await sql.query("INSERT INTO crm.lead_assignment_history(lead_id,to_agent_id,event_type,requires_action) VALUES($1,$2,'assigned',true)",[direct.id,agent.id]);
  await repo.addLeadActivity(ws.id,'synthetic-direct',actor,'Meeting','Next only',JSON.parse(syntheticMetadata));
  assert.equal((await repo.getLead(ws.id,'synthetic-direct')).is_new,true);
  const [rawScheduled] = await sql.query("SELECT ls.name status,l.metadata->'tags' tags,h.first_action_at FROM crm.leads l JOIN crm.lead_statuses ls ON ls.id=l.status_id JOIN crm.lead_assignment_history h ON h.lead_id=l.id WHERE l.id=$1",[direct.id]);
  assert.equal(rawScheduled.status,'New'); assert.deepEqual(rawScheduled.tags,['New','VIP']); assert.equal(rawScheduled.first_action_at,null);
  await repo.addLeadActivity(ws.id,'synthetic-direct',actor,'Meeting','Actual meeting attempt',{task_type:'Meeting',task_action:'Meeting',task_subtype:'Company',task_outcome:'Attempt'});
  assert.equal((await repo.getLead(ws.id,'synthetic-direct')).is_new,false);
  const noteWithSchedule = await lead('genuine-note-with-schedule',{tags:['New','VIP']});
  await sql.query("INSERT INTO crm.lead_activities(lead_id,actor_user_id,activity_type,description,metadata) VALUES($1,$2,'Note added','Genuine historic note',$3::jsonb)",[noteWithSchedule.id,agent.id,syntheticMetadata]);
  assert.equal((await repo.getLead(ws.id,'genuine-note-with-schedule')).is_new,false);
  for (const [index, timestamp, worked] of [
    [0,'2026-12-30Tinvalid',false], [1,'2026-02-29',false], [2,'2025-09-31',false],
    [3,'0000-01-01',false], [4,'2024-02-29',true], [5,'2026-12-30T01:23:00Z',true],
    [6,'2026-12-30 01:23:00.123456+05:00',true], [7,'2026-12-30 01:23:00+05',true],
    [8,'  2026-12-30  ',true], [9,'2026-12-30T24:00:00Z',false],
    [10,'2026-13-30',false], [11,'2026-12-30T10:00:00+0530',true]
  ]) {
    const record = await lead('legacy-date-'+index,{tags:['New']});
    await sql.query("UPDATE crm.leads SET metadata=metadata || jsonb_build_object('last_contacted_at',$2::text) WHERE id=$1",[record.id,timestamp]);
    assert.equal((await repo.getLead(ws.id,'legacy-date-'+index)).is_new,!worked,timestamp);
    assert.equal(require('../../../backend/lead-new-lifecycle').isLegacyContactTimestamp(timestamp),worked,timestamp);
  }
  const deletedClientLead = await lead('deleted-client-contact',{tags:['New']});
  const deletedClient = await customer(deletedClientLead,'deleted-contact-client',{status:'Qualified'});
  await sql.query("UPDATE crm.customers SET deleted_at=now(),metadata=metadata || jsonb_build_object('last_contacted_at','2024-02-29'::text) WHERE id=$1",[deletedClient.id]);
  const deletedContact = await repo.getLead(ws.id,'deleted-client-contact');
  assert.equal(deletedContact.is_new,false);
  assert.equal(deletedContact.status,'Contacted'); // Do not import deleted client's current lifecycle status.

  // New dashboard KPI must drill into the same registry count at a Karachi
  // midnight boundary, including permitted unassigned leads but not outsiders.
  const received = await lead('dashboard-received',{tags:['New']});
  const unassigned = await lead('dashboard-unassigned',{tags:['New']});
  const otherAgent = await lead('dashboard-other',{owner:other});
  const priorDay = await lead('dashboard-prior-day');
  const workedToday = await lead('dashboard-worked-today'); await activity(workedToday,'Call','Busy');
  const fallbackCreated = await lead('dashboard-created-fallback');
  await sql.query("UPDATE crm.leads SET created_at='2035-01-01T00:00:00Z',received_at='2035-01-02T19:01:00Z' WHERE id=ANY($1::uuid[])",[[received.id,unassigned.id,otherAgent.id,workedToday.id]]);
  await sql.query("UPDATE crm.leads SET assigned_agent_id=NULL WHERE id=$1",[unassigned.id]);
  await sql.query("UPDATE crm.leads SET received_at='2035-01-02T18:59:00Z' WHERE id=$1",[priorDay.id]);
  await sql.query("UPDATE crm.leads SET received_at=NULL,created_at='2035-01-03T08:00:00Z' WHERE id=$1",[fallbackCreated.id]);
  const admin = {...actor,role:'super_admin'};
  const manager = {...actor,role:'sales_manager'};
  const request = async (url,user) => {
    const response = {};
    const api = require('../../../backend/db/relational-api').createRelationalApi({repository:repo,workspaceId:ws.id,crmTimezone:'Asia/Karachi',
      json:(_,status,payload)=>{response.status=status;response.body=payload;return true;},
      leadView:row=>row,customerView:row=>row,followUpView:row=>row});
    await api.handle({method:'GET',headers:{}},response,new URL(url,'http://crm.test'),user);
    assert.equal(response.status,200,JSON.stringify(response.body));
    return response.body;
  };
  for (const [user,count,route] of [[admin,4,'/api/leads'],[manager,4,'/api/leads'],[actor,2,'/api/leads/my']]) {
    const registry = await request(route+'?statusTag=New&dateFrom=2035-01-03&dateTo=2035-01-03&page=1&pageSize=10',user);
    assert.equal(registry.meta.total,count,user.role);
    const range = '?dateRange=custom&startDate=2035-01-03&endDate=2035-01-03';
    const summary = await request('/api/dashboard/summary'+range,user);
    assert.equal(summary.data.newLeads,registry.meta.total,user.role);
    const initial = await request('/api/dashboard/initial'+range,user);
    assert.equal(initial.data.summary.newLeads,registry.meta.total,user.role);
    assert.equal(initial.data.meta.startDate,'2035-01-03');
    assert.equal(initial.data.meta.endDate,'2035-01-03');
  }
});
