'use strict';
// Local, synthetic browser QA only. This server cannot connect to the CRM VPS or any live database.
// Use: node src/tests/helpers/kpi-browser-qa-server.js
// It serves the actual report module and uses the actual relational KPI API with a disposable PGlite fixture.
const http=require('node:http');
const path=require('node:path');
const fs=require('node:fs');
const {randomUUID}=require('node:crypto');
const {createNeonRepository}=require('../../../backend/db/neon-repository');
const {createRelationalApi}=require('../../../backend/db/relational-api');
const {createKpiVerifiedFinanceFixture}=require('./kpi-verified-finance-fixture');
const root=path.resolve(__dirname,'../../..');
const routes=new Map([
  ['/reports/kpi',[path.join(__dirname,'kpi-browser-qa.html'),'text/html; charset=utf-8']],
  ['/aureum-design-system.css',[path.join(root,'frontend/aureum-design-system.css'),'text/css; charset=utf-8']],
  ['/features/reports/kpi-report-module.js',[path.join(root,'frontend/features/reports/kpi-report-module.js'),'application/javascript; charset=utf-8']],
  ['/features/reports/kpi-report.css',[path.join(root,'frontend/features/reports/kpi-report.css'),'text/css; charset=utf-8']]
]);
const json=(res,status,data)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data));return true;};
async function readBodyLimited(req,max){let body='';for await(const chunk of req){body+=chunk;if(Buffer.byteLength(body)>max){const e=new Error('Fixture body too large');e.status=413;throw e;}}return JSON.parse(body||'{}');}
async function seedVisualOperational(fx){
  const {q,id}=fx;
  const names=[['a','Agent A'],['b','Agent B'],['manager','Team Manager'],['project','Project Manager']];
  for(const [key,name] of names)await q('UPDATE crm.users SET full_name=$2 WHERE id=$1',[id[key],name]);
  const leadAt=new Date();leadAt.setUTCDate(leadAt.getUTCDate()-24);
  for(const [agentIndex,agent] of ['a','b','manager','project'].entries()){
    const team=agent==='b'?'t2':'t1', count=34-agentIndex*6;
    for(let i=0;i<count;i++){
      const leadId=randomUUID(),created=new Date(leadAt.getTime()+(i%13)*86400000).toISOString();
      await q("INSERT INTO crm.leads(id,workspace_id,legacy_id,full_name,assigned_team_id,assigned_agent_id,status_id,created_at,received_at,updated_at) VALUES($1,$2,$3,'Synthetic QA lead',$4,$5,$6,$7,$7,$7)",[leadId,id.w1,`ui-${agent}-${i}`,id[team],id[agent],id.new1,created]);
      await q('INSERT INTO crm.lead_assignment_history(id,lead_id,to_agent_id,created_at) VALUES($1,$2,$3,$4)',[randomUUID(),leadId,id[agent],created]);
      if(i>=count-agentIndex*3-4)continue;
      const when=new Date(Date.parse(created)+(i%9)*86400000+3600000).toISOString();
      const metadata={task_type:'Call',task_subtype:i%3?'Answered':'Not answered',task_outcome:i%3?'Connected':'Not Answered'};
      await q("INSERT INTO crm.lead_activities(id,lead_id,actor_user_id,activity_type,description,metadata,created_at) VALUES($1,$2,$3,'Call','Synthetic QA activity',$4,$5)",[randomUUID(),leadId,id[agent],JSON.stringify(metadata),when]);
      if(i%5===0){
        // Cycle through completed modes and unsuccessful attempts for the synthetic meeting pie chart.
        const meetings=[['Company','Done'],['Outside','Done'],['Video Meeting','Done'],['Company','Attempt']];
        const [task_subtype,task_outcome]=meetings[(Math.floor(i/5)+agentIndex)%meetings.length];
        await q("INSERT INTO crm.lead_activities(id,lead_id,actor_user_id,activity_type,description,metadata,created_at) VALUES($1,$2,$3,'Meeting','Synthetic QA activity',$4,$5)",[randomUUID(),leadId,id[agent],JSON.stringify({task_type:'Meeting',task_subtype,task_outcome}),when]);
      }
    }
  }
}
async function main(){
 const fx=await createKpiVerifiedFinanceFixture();await seedVisualOperational(fx);
 const make=enabled=>createRelationalApi({repository:createNeonRepository(fx.sql,{enableVerifiedFinancialCandidates:enabled}),workspaceId:fx.id.w1,enableVerifiedFinancialCandidates:enabled,json,readBodyLimited});
 const regular=make(false),verified=make(true),users={admin:fx.who('admin','super_admin'),manager:fx.who('manager','sales_manager'),hr:fx.who('hr','hr'),agent:fx.who('a','sales_agent')};
 let queue=Promise.resolve();
 const server=http.createServer((req,res)=>{
   const url=new URL(req.url,'http://127.0.0.1');
   if(req.method==='GET'&&routes.has(url.pathname)){
     const [f,type]=routes.get(url.pathname);res.writeHead(200,{'Content-Type':type,'Cache-Control':'no-store'});res.end(fs.readFileSync(f));return;
   }
   if(url.pathname==='/api/reports/kpi'||['/api/reports/kpi/drill-down','/api/reports/kpi/export'].includes(url.pathname)){
     // Serialize fixture DB reads (PGlite has a single in-process connection).
     // These synthetic actor/finance headers belong ONLY to this loopback test helper.
     queue=queue.then(async()=>{
       if(req.headers['x-qa-network']==='offline')return json(res,503,{error:{message:'Synthetic network failure'}});
       const user=users[req.headers['x-qa-role']]||users.admin;
       const api=req.headers['x-qa-finance']==='verified'?verified:regular;
       const result=await api.handle(req,res,url,user);
       if(result===false&&!res.headersSent)json(res,404,{error:{message:'Fixture route unavailable'}});
     }).catch(e=>{console.error(e.message);if(!res.headersSent)json(res,500,{error:{message:'Fixture failure'}});});return;
   }
   res.writeHead(404);res.end('Fixture page not found');
 });
 const port=Number(process.env.KPI_QA_PORT||47536);
 server.listen(port,'127.0.0.1',()=>console.log('KPI_BROWSER_QA_READY http://127.0.0.1:'+port+'/reports/kpi'));
 const shutdown=()=>server.close(()=>fx.db.close().then(()=>process.exit(0)));
 process.on('SIGINT',shutdown);process.on('SIGTERM',shutdown);
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
