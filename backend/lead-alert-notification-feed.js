'use strict';

// Optional operational reminders are isolated from the ordinary notification
// feed. Only an exact durable row of a known kind can reach either validator.
const {listOpenResponseNotifications,markOpenResponseNotificationRead}=require('./lead-response-alerts');
const {listOpenAttentionNotifications,markOpenAttentionNotificationRead}=require('./lead-attention-alerts');
const kinds=Object.freeze({
  lead_assignment_response:{
    list:listOpenResponseNotifications,mark:markOpenResponseNotificationRead
  },
  lead_attention:{
    list:listOpenAttentionNotifications,mark:markOpenAttentionNotificationRead
  }
});
const reservedPredicate=`((related_entity_type='lead_assignment_response'
      AND event_key IN ('lead_response_due_soon','lead_response_overdue'))
      OR (related_entity_type='lead_attention' AND event_key='lead_needs_attention'))`;

function createLeadReminderFeed(sql,{onError=()=>{},handlers=kinds}={}){
  const lastError=new Map();
  const report=(kind,error)=>{
    // A database outage must not generate one log per user per bell poll.
    const now=Date.now();
    if(now-(lastError.get(kind)||0)<60_000)return;
    lastError.set(kind,now);
    try{onError(kind,error);}catch{/* independent from ordinary notifications */}
  };
  return {
    async list({workspaceId,userId}){
      if(!sql?.pool?.connect)return [];
      let rows;
      try{
        rows=await sql.query(`SELECT DISTINCT related_entity_type FROM crm.notifications
          WHERE user_id=$1 AND ${reservedPredicate}`,[userId]);
      }catch(error){report('lookup',error);return [];}
      const active=[...new Set((rows||[]).map(row=>row.related_entity_type))]
        .filter(kind=>Object.hasOwn(handlers,kind));
      // Usually zero additional transactions; never scan workspace leads here.
      // A failed/stale reminder is withheld, not returned without authorization.
      const output=await Promise.all(active.map(async kind=>{
        try{return await handlers[kind].list(sql,{workspaceId,userId});}
        catch(error){report(kind,error);return [];}
      }));
      return output.flat();
    },
    async mark({workspaceId,userId,identifier}){
      if(!sql?.pool?.connect)return false;
      const rows=await sql.query(`SELECT related_entity_type FROM crm.notifications
        WHERE user_id=$1 AND (id::text=$2 OR dedupe_key=$2) AND ${reservedPredicate}
        LIMIT 2`,[userId,identifier]);
      if(rows?.length!==1||!Object.hasOwn(handlers,rows[0].related_entity_type))return false;
      // The kind is a routing hint, never authority. The handler locks and
      // rechecks workspace, ownership, access, preference and current state.
      return handlers[rows[0].related_entity_type].mark(sql,{workspaceId,userId,identifier});
    }
  };
}

module.exports={createLeadReminderFeed};
