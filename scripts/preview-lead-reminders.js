'use strict';

// Operator diagnostic only: no notification inserts, no lead/ART history
// changes, no customer/agent identifiers in output. Default one small page of
// each workload. Read-only preview can be explicitly increased after observing
// server performance. Do not execute on production until rollout is approved.
const {createPostgresSql}=require('../backend/db/sql-client');
const {generateLeadResponseAlerts}=require('../backend/lead-response-alerts');
const {generateLeadAttentionAlerts}=require('../backend/lead-attention-alerts');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function previewLeadReminders(sql,{workspaceId,pages=1,scan=100,delayMs=1000,
  runResponse=generateLeadResponseAlerts,runAttention=generateLeadAttentionAlerts,
  pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))}={}){
  if(typeof workspaceId!=='string'||!UUID.test(workspaceId))throw new Error('A verified workspace UUID is required.');
  if(!Number.isSafeInteger(pages)||pages<1||pages>12||!Number.isSafeInteger(scan)||scan<1||scan>250)throw new Error('Preview pages must be 1–12 and scan size 1–250.');
  if(!Number.isSafeInteger(delayMs)||delayMs<0||delayMs>10_000)throw new Error('Invalid preview delay.');
  const results={};
  // Sequential only; no full-workspace projection and no writes.
  for(const [kind,run] of [['verified',runResponse],['legacy',runAttention]]){
    let cursor=null;
    const aggregate={pages:0,scanned:0,wouldCreate:0,complete:false,skipped:false,durationMs:0};
    if(kind==='verified'){aggregate.dueSoon=0;aggregate.overdue=0;}
    for(let i=0;i<pages;i++){
      const start=Date.now();
      const args=kind==='verified'
        ?{workspaceId,cursor,scanLimit:scan,limit:scan,dryRun:true}
        :{workspaceId,cursor,limit:scan,dryRun:true};
      const result=await run(sql,args);
      aggregate.durationMs+=Date.now()-start;
      if(result?.skipped){aggregate.skipped=true;break;}
      if(result?.created!==0||!Number.isSafeInteger(result.scanned)||result.scanned<0||
        !Number.isSafeInteger(result.wouldCreate??0)||(result.wouldCreate??0)<0)
        throw new Error('Unexpected read-only preview metrics.');
      aggregate.pages++;
      aggregate.scanned+=result.scanned;
      aggregate.wouldCreate+=result.wouldCreate||0;
      if(kind==='verified'){
        aggregate.dueSoon+=result.dueSoon||0;aggregate.overdue+=result.overdue||0;
      }
      if(result.capped)aggregate.capped=true;
      cursor=result.nextCursor;
      if(cursor===null){aggregate.complete=true;break;}
      if(i+1<pages)await pause(delayMs);
    }
    results[kind]=aggregate;
    if(kind==='verified')await pause(delayMs);
  }
  return {dryRun:true,...results};
}

async function main(){
  const [workspace,pages,scan,...extra]=process.argv.slice(2);
  if(workspace==='--help'||!workspace){
    console.log('Usage: node scripts/preview-lead-reminders.js WORKSPACE_UUID [PAGES=1] [SCAN=100]\nDATABASE_URL must be provided through the approved server environment. No writes; only aggregate counts.');
    if(!workspace)process.exitCode=1;
    return;
  }
  if(extra.length)throw new Error('Too many arguments.');
  if(!process.env.DATABASE_URL)throw new Error('DATABASE_URL is required in the process environment.');
  const sql=createPostgresSql(process.env.DATABASE_URL,{workload:'crm-oltp',isolatedWorker:true});
  try{console.log(JSON.stringify(await previewLeadReminders(sql,{workspaceId:workspace,pages:pages===undefined?1:Number(pages),scan:scan===undefined?100:Number(scan)}),null,2));}
  finally{await sql.end();}
}
if(require.main===module)main().catch(error=>{console.error('Read-only reminder preview failed:',error.code||error.name);process.exitCode=1;});
module.exports={previewLeadReminders};
