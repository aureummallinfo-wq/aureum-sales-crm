'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {PGlite}=require('@electric-sql/pglite');
const {classifyQualifyingResponse}=require('../../../backend/lead-response-accountability');
const root=path.resolve(__dirname,'../../..');

test('PostgreSQL assignment SQL persists ownership, immutable epoch and owner-only response atomically',async()=>{
  const db=new PGlite();
  const uid=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');
  const [w,team,a,b,lead]=[1,2,3,4,5].map(uid);
  const source=fs.readFileSync(path.join(root,'backend/db/neon-repository.js'),'utf8');
  const part=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));
  const schema=fs.readFileSync(path.join(root,'db/migrations/002_production_crm_schema.sql'),'utf8').replace(/^CREATE EXTENSION IF NOT EXISTS pgcrypto;\s*$/m,'');
  try{
    await db.exec(schema); // gen_random_uuid is built into this PostgreSQL engine
    await db.query('INSERT INTO crm.workspaces(id,name) VALUES($1,$2)',[w,'isolated test']);
    await db.query('INSERT INTO crm.teams(id,workspace_id,name) VALUES($1,$2,$3)',[team,w,'test team']);
    for(const [id,name] of [[a,'a'],[b,'b']]) await db.query("INSERT INTO crm.users(id,workspace_id,email,full_name,password_hash,role_key,team_id) VALUES($1,$2,$3,$4,'x','sales_agent',$5)",[id,w,name+'@example.invalid',name,team]);
    await db.query("INSERT INTO crm.leads(id,workspace_id,full_name) VALUES($1,$2,'synthetic lead')",[lead,w]);
    const transaction=work=>db.transaction(raw=>work({query:async (sql,args)=>(await raw.query(sql,args)).rows}));
    const ctx=vm.createContext({repositoryTransaction:transaction,classifyQualifyingResponse});
    const api=vm.runInContext(part('  async function insertAssignmentEpoch(','  // Deactivation must be')+part('  async function lockCurrentAssignment(','  async function insertAudit(')+'\n({moveLeadAssignment,recordAssignmentResponse})',ctx);
    const assign=(from,to)=>api.moveLeadAssignment(w,{leadId:lead,observedAgentId:from,observedTeamId:from?team:null,agentId:to,teamId:team,followUpAgentId:to,actorId:a,source:'manual'});
    assert.equal((await assign(null,a)).eventType,'initial_assignment');
    const old=(await db.query('SELECT id FROM crm.lead_assignment_history WHERE lead_id=$1',[lead])).rows[0].id;
    const recent={task_type:'Call',task_outcome:'Not Answered'};
    const log=actor=>transaction(async tx=>{
      const activity=(await tx.query("INSERT INTO crm.lead_activities(lead_id,actor_user_id,activity_type,metadata,created_at) VALUES($1,$2,'Call',$3::jsonb,clock_timestamp()) RETURNING id,created_at",[lead,actor,JSON.stringify(recent)]))[0];
      return api.recordAssignmentResponse(tx,w,lead,actor,activity,recent,'task_centre_saved');
    });
    assert.equal(await log(b),false);
    assert.equal(await log(a),true);
    assert.equal((await assign(a,b)).eventType,'reassigned');
    assert.equal(await log(a),false);
    assert.equal(await log(b),true);
    const states=(await db.query('SELECT id,to_agent_id,first_action_at,requires_action FROM crm.lead_assignment_history WHERE lead_id=$1 ORDER BY created_at,id',[lead])).rows;
    assert.equal(states.length,2);
    assert.equal(states[0].id,old);
    assert.equal(states[0].to_agent_id,a);
    assert.equal(states[1].to_agent_id,b);
    assert.ok(states.every(x=>x.first_action_at&&x.requires_action));
    const audited=(await db.query("SELECT actor_user_id,after_data FROM crm.audit_events WHERE workspace_id=$1 AND action='lead_assignment_response_recorded' ORDER BY created_at,id",[w])).rows;
    assert.equal(audited.length,2);
    assert.deepEqual(new Set(audited.map(x=>x.actor_user_id)),new Set([a,b]));
    assert.equal(audited.filter(x=>x.after_data.assignment_history_id===old).length,1);
    // Stale authorization cannot change ownership after the subsequent transfer.
    assert.equal(await assign(a,a),null);
    assert.equal((await db.query('SELECT assigned_agent_id FROM crm.leads WHERE id=$1',[lead])).rows[0].assigned_agent_id,b);
    assert.equal((await db.query('SELECT count(*)::int AS count FROM crm.lead_assignment_history WHERE lead_id=$1',[lead])).rows[0].count,2);
  }finally{await db.close();}
});
