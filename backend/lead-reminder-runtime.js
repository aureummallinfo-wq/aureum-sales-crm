'use strict';

const {generateLeadResponseAlerts,startLeadResponseAlertWorker}=require('./lead-response-alerts');
const {generateLeadAttentionAlerts}=require('./lead-attention-alerts');

// Explicit production policy. A safe local/preview/default deployment never
// writes reminders as a side effect of enabling reports or loading a page.
function leadReminderPolicy(env=process.env){
  return Object.freeze({
    response:env.CRM_LEAD_RESPONSE_ALERTS_ENABLED==='true',
    attention:env.CRM_LEAD_ATTENTION_ALERTS_ENABLED==='true'
  });
}

// Both workloads share a dedicated one-connection pool but run serially, not
// alongside one another. Each has independent cursor/retry state. Verified
// response reminders take priority; legacy generic reminders run every other
// minute, capped at ten inserts. No customer data leaves job metrics.
function startLeadReminderRuntime({
  loadContext,policy=leadReminderPolicy(),onError=()=>{},onTick=()=>{},
  runResponse=generateLeadResponseAlerts,runAttention=generateLeadAttentionAlerts,
  intervalMs=60_000
}={}){
  let attentionCursor=null,workspace=null,sequence=0;
  const reportError=(kind,error)=>{try{onError(kind,error);}catch{/* never stop the worker */}};
  const reportTick=(kind,result,started)=>{
    const stats={created:Number(result?.created||0),scanned:Number(result?.scanned||0),
      skipped:result?.skipped===true,failed:result?.failed===true,
      durationMs:Math.max(0,Date.now()-started)};
    try{onTick(kind,stats);}catch{/* telemetry cannot stop reminders */}
  };
  return startLeadResponseAlertWorker({
    loadContext,intervalMs,limit:25,scanLimit:250,
    onError:error=>reportError('context',error),
    run:async(sql,args)=>{
      if(workspace!==args.workspaceId){workspace=args.workspaceId;attentionCursor=null;sequence=0;}
      const runLegacy=sequence++%2===0;
      let response={nextCursor:args.cursor,skipped:true,reason:'response_disabled'};
      if(policy.response){
        const started=Date.now();
        try{response=await runResponse(sql,args);}
        catch(error){reportError('response',error);response={failed:true};}
        reportTick('response',response,started);
      }
      if(policy.attention&&runLegacy){
        const started=Date.now();
        try{
          const legacy=await runAttention(sql,{workspaceId:args.workspaceId,cursor:attentionCursor,
            limit:250,writeLimit:10});
          if(legacy&&!legacy.skipped&&!legacy.failed&&Object.hasOwn(legacy,'nextCursor'))attentionCursor=legacy.nextCursor;
          reportTick('attention',legacy,started);
        }catch(error){reportError('attention',error);reportTick('attention',{failed:true},started);}
      }
      return response;
    }
  });
}

module.exports={leadReminderPolicy,startLeadReminderRuntime};
