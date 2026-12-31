'use strict';

// Operational reminders for already-assigned, lifetime-NEW legacy leads.
// They deliberately do not estimate assignment time, deadline or ART. The
// ordinary lead lifecycle (shared with My Leads) is the authority for this
// reminder, not the stricter assignment-response KPI.
const {sqlLeadIsNew}=require('./lead-new-lifecycle-sql');
const {canAccessScreen}=require('./security-utils');

const ATTENTION_EVENT='lead_needs_attention';
const ATTENTION_TYPE='lead_attention';
const DEFAULT_SCAN_LIMIT=100;
const MAX_SCAN_LIMIT=250;
const DEFAULT_WRITE_LIMIT=10;
const MAX_WRITE_LIMIT=25;
const TITLE='Lead needs attention';
const MESSAGE='This lead has no recorded activity. Open it to review and record your follow-up.';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function uuid(value){
  if(typeof value!=='string'||!UUID.test(value))throw new TypeError('Valid workspace/user ID is required.');
  return value;
}
const scanLimit=value=>Number.isSafeInteger(value)&&value>=1&&value<=MAX_SCAN_LIMIT?value:DEFAULT_SCAN_LIMIT;
const writeLimitFor=value=>Number.isSafeInteger(value)&&value>=1&&value<=MAX_WRITE_LIMIT?value:DEFAULT_WRITE_LIMIT;
const activeAgent="u.workspace_id=$1 AND u.deleted_at IS NULL AND u.status='active' AND u.role_key='sales_agent' AND NOT u.must_change_password";
const dedupeSql="concat('lead-attention:',l.workspace_id::text,':',l.id::text)";
const selectedSettings=`JOIN crm.notification_definitions d ON d.event_key='${ATTENTION_EVENT}' AND d.is_active
    LEFT JOIN crm.notification_settings s ON s.user_id=u.id AND s.event_key=d.event_key`;
// Do not manufacture historical assignment epochs or run the full ART
// projection for legacy reminders. Exclude any modern assignment marker
// conservatively (even one that cannot be independently proven complete):
// the existing verified-assignment worker owns those obligations.
const isLegacyNew=`(${sqlLeadIsNew('l','ls.name',{includeTasks:true})}
    AND NOT EXISTS (SELECT 1 FROM crm.audit_events m
      WHERE m.workspace_id=l.workspace_id AND m.entity_id=l.id
        AND m.entity_type='lead' AND m.action='lead_assignment_epoch_started'))`;
const notificationIdentity=`n.event_key='${ATTENTION_EVENT}' AND n.related_entity_type='${ATTENTION_TYPE}'
    AND n.related_entity_id=l.id AND n.dedupe_key=${dedupeSql} AND n.user_id=l.assigned_agent_id`;

// One keyset page per tick, bounded before the expensive lifecycle predicate.
// The cursor is not evidence and can reset safely: durable uniqueness and
// current-state authorization provide idempotence and correct visibility.
async function generateLeadAttentionAlerts(sql,{workspaceId,cursor=null,limit=DEFAULT_SCAN_LIMIT,writeLimit=DEFAULT_WRITE_LIMIT,dryRun=false}={}){
  if(!sql?.pool?.connect)throw new TypeError('A transactional PostgreSQL client is required.');
  const workspace=uuid(workspaceId),after=cursor===null?null:uuid(cursor),max=scanLimit(limit),maxWrites=writeLimitFor(writeLimit);
  const connection=await sql.pool.connect();
  try{
    await connection.query(dryRun===true?'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY':'BEGIN');
    await connection.query("SET LOCAL statement_timeout = '8000ms'");
    await connection.query("SET LOCAL lock_timeout = '1000ms'");
    const lock=dryRun===true?{rows:[{locked:true}]}:await connection.query("SELECT pg_try_advisory_xact_lock(hashtext('crm.lead-attention'),hashtext($1::text)) AS locked",[workspace]);
    if(lock.rows?.[0]?.locked!==true){
      await connection.query('COMMIT');
      return {created:0,scanned:0,nextCursor:after,skipped:true,reason:'workspace_busy'};
    }
    const definition=await connection.query('SELECT is_active FROM crm.notification_definitions WHERE event_key=$1',[ATTENTION_EVENT]);
    if(definition.rows?.length!==1){
      throw Object.assign(new Error('Lead attention notification definition is not installed.'),{code:'LEAD_ATTENTION_DEFINITION_MISSING'});
    }
    if(!definition.rows[0].is_active){
      await connection.query('COMMIT');
      return {created:0,scanned:0,nextCursor:null,...(dryRun===true?{wouldCreate:0}:{})};
    }
    const actors=await connection.query(`SELECT u.id,u.role_key AS role,u.screen_access
      FROM crm.users u WHERE ${activeAgent} ORDER BY u.id LIMIT 5001`,[workspace]);
    if(!Array.isArray(actors.rows)||actors.rows.length>5000)throw new Error('Lead attention agent data limit exceeded.');
    const eligible=actors.rows.filter(actor=>canAccessScreen(actor,'my-leads')).map(actor=>actor.id);
    if(!eligible.length){
      await connection.query('COMMIT');
      return {created:0,scanned:0,nextCursor:null,...(dryRun===true?{wouldCreate:0}:{})};
    }
    // Scan all live workspace lead IDs deterministically, regardless of
    // ownership or current eligibility, so changing settings/assignment state
    // cannot trap the cursor. Only one bounded page receives the work lookup.
    const page=after===null
      ?await connection.query('SELECT id FROM crm.leads WHERE workspace_id=$1 AND deleted_at IS NULL ORDER BY id LIMIT $2',[workspace,max])
      :await connection.query('SELECT id FROM crm.leads WHERE workspace_id=$1 AND deleted_at IS NULL AND id>$2::uuid ORDER BY id LIMIT $3',[workspace,after,max]);
    const ids=(page.rows||[]).map(row=>row.id);
    if(!ids.length){
      await connection.query('COMMIT');
      return {created:0,scanned:0,nextCursor:null,...(dryRun===true?{wouldCreate:0}:{})};
    }
    const candidatesSql=`WITH page AS MATERIALIZED (
      SELECT l.id,l.assigned_agent_id FROM crm.leads l
      WHERE l.workspace_id=$1 AND l.deleted_at IS NULL AND l.id=ANY($2::uuid[])
        AND l.assigned_agent_id=ANY($3::uuid[])
    ), candidates AS MATERIALIZED (
      SELECT l.id AS lead_id,u.id AS user_id,${dedupeSql} AS dedupe_key
      FROM page p JOIN crm.leads l ON l.id=p.id AND l.workspace_id=$1 AND l.deleted_at IS NULL
      JOIN crm.users u ON u.id=l.assigned_agent_id AND u.id=p.assigned_agent_id
      LEFT JOIN crm.lead_statuses ls ON ls.id=l.status_id AND ls.workspace_id=l.workspace_id
      ${selectedSettings}
      WHERE ${activeAgent} AND coalesce(s.in_app_enabled,true)
        AND NOT EXISTS (SELECT 1 FROM crm.notifications n WHERE n.user_id=u.id AND n.dedupe_key=${dedupeSql})
        AND ${isLegacyNew}
      ${dryRun===true?'':'ORDER BY l.id LIMIT $8::integer'}
    )`;
    if(dryRun===true){
      const preview=await connection.query(`${candidatesSql} SELECT count(*)::int AS count FROM candidates`,[workspace,ids,eligible]);
      const wouldCreate=preview.rows?.[0]?.count;
      if(!Number.isSafeInteger(wouldCreate)||wouldCreate<0||wouldCreate>ids.length)throw new Error('Invalid lead attention preview count.');
      await connection.query('COMMIT');
      return {created:0,scanned:ids.length,wouldCreate,nextCursor:ids.length===max?ids[ids.length-1]:null};
    }
    const result=await connection.query(`${candidatesSql}
    INSERT INTO crm.notifications(user_id,event_key,title,message,related_entity_type,related_entity_id,dedupe_key,is_read)
    SELECT user_id,$4,$5,$6,$7,lead_id,dedupe_key,false FROM candidates
    ON CONFLICT (user_id,dedupe_key) DO NOTHING RETURNING id`,
      [workspace,ids,eligible,ATTENTION_EVENT,TITLE,MESSAGE,ATTENTION_TYPE,maxWrites]);
    await connection.query('COMMIT');
    const created=(result.rows||[]).length;
    // Drain a page in small batches before advancing; the dedupe key ensures
    // each subsequent pass can select the remaining candidates.
    return {created,scanned:ids.length,nextCursor:created===maxWrites?after:ids.length===max?ids[ids.length-1]:null};
  }catch(error){
    try{await connection.query('ROLLBACK');}catch{/* preserve original failure */}
    throw error;
  }finally{connection.release();}
}

// Private operational list: only durable rows for this exact owner, with the
// ordinary NEW lifecycle still true. A read/dismissal is not proof of work.
async function listOpenAttentionNotifications(sql,{workspaceId,userId}={}){
  const workspace=uuid(workspaceId),user=uuid(userId);
  if(!sql?.pool?.connect)return [];
  const connection=await sql.pool.connect();
  try{
    await connection.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await connection.query("SET LOCAL statement_timeout = '5000ms'");
    const actors=await connection.query(`SELECT u.id,u.role_key AS role,u.screen_access FROM crm.users u
      WHERE u.id=$2 AND ${activeAgent} AND EXISTS (SELECT 1 FROM crm.notifications n
        WHERE n.user_id=u.id AND n.event_key='${ATTENTION_EVENT}' AND n.related_entity_type='${ATTENTION_TYPE}')`,[workspace,user]);
    if(actors.rows?.length!==1||!canAccessScreen(actors.rows[0],'my-leads')){
      await connection.query('COMMIT');return [];
    }
    const result=await connection.query(`SELECT n.id,n.event_key AS event_type,$3::text AS title,$4::text AS message,
      n.related_entity_type,n.related_entity_id,n.dedupe_key,n.is_read,n.read_at,n.created_at,
      coalesce(nullif(l.legacy_id,''),l.id::text) AS lead_id,true AS action_required
      FROM crm.notifications n
      JOIN crm.leads l ON l.id=n.related_entity_id AND l.workspace_id=$1 AND l.deleted_at IS NULL AND l.assigned_agent_id=$2
      JOIN crm.users u ON u.id=l.assigned_agent_id
      LEFT JOIN crm.lead_statuses ls ON ls.id=l.status_id AND ls.workspace_id=l.workspace_id
      ${selectedSettings}
      WHERE n.user_id=$2 AND ${notificationIdentity} AND ${activeAgent} AND coalesce(s.in_app_enabled,true)
        AND ${isLegacyNew}
      ORDER BY n.created_at DESC,n.id DESC`,[workspace,user,TITLE,MESSAGE]);
    await connection.query('COMMIT');
    return result.rows||[];
  }catch(error){
    try{await connection.query('ROLLBACK');}catch{/* preserve original failure */}
    throw error;
  }finally{connection.release();}
}

// Scope and lock actor/lead before marking. A stale notification is never
// authority for access, and legacy generic notification update must exclude
// this event/type so a denied attempt cannot fall through.
async function markOpenAttentionNotificationRead(sql,{workspaceId,userId,identifier}={}){
  const workspace=uuid(workspaceId),user=uuid(userId);
  const key=typeof identifier==='string'?identifier:'';
  if(!key||key.length>512||/[\x00-\x1f\x7f]/.test(key)||!sql?.pool?.connect)return false;
  const connection=await sql.pool.connect();
  try{
    await connection.query('BEGIN');
    await connection.query("SET LOCAL statement_timeout = '5000ms'");
    await connection.query("SET LOCAL lock_timeout = '1000ms'");
    const actors=await connection.query(`SELECT u.id,u.role_key AS role,u.screen_access FROM crm.users u
      WHERE u.id=$2 AND ${activeAgent} AND EXISTS (SELECT 1 FROM crm.notifications n
        WHERE n.user_id=u.id AND (n.id::text=$3 OR n.dedupe_key=$3)
          AND n.event_key='${ATTENTION_EVENT}' AND n.related_entity_type='${ATTENTION_TYPE}')
      FOR SHARE OF u`,[workspace,user,key]);
    if(actors.rows?.length!==1||!canAccessScreen(actors.rows[0],'my-leads')){
      await connection.query('COMMIT');return false;
    }
    const locked=await connection.query(`SELECT l.id FROM crm.notifications n
      JOIN crm.leads l ON l.id=n.related_entity_id AND l.workspace_id=$1 AND l.deleted_at IS NULL AND l.assigned_agent_id=$2
      WHERE n.user_id=$2 AND (n.id::text=$3 OR n.dedupe_key=$3) AND ${notificationIdentity}
      FOR UPDATE OF l`,[workspace,user,key]);
    if(locked.rows?.length!==1){await connection.query('COMMIT');return false;}
    const updated=await connection.query(`UPDATE crm.notifications n SET is_read=true,read_at=coalesce(n.read_at,clock_timestamp())
      FROM crm.leads l JOIN crm.users u ON u.id=l.assigned_agent_id
      LEFT JOIN crm.lead_statuses ls ON ls.id=l.status_id AND ls.workspace_id=l.workspace_id
      ${selectedSettings}
      WHERE l.id=$4::uuid AND l.workspace_id=$1 AND l.deleted_at IS NULL AND l.assigned_agent_id=$2
        AND n.user_id=$2 AND (n.id::text=$3 OR n.dedupe_key=$3) AND ${notificationIdentity}
        AND ${activeAgent} AND coalesce(s.in_app_enabled,true) AND ${isLegacyNew}
      RETURNING n.id`,[workspace,user,key,locked.rows[0].id]);
    if(!Array.isArray(updated.rows)||updated.rows.length>1)throw new Error('Invalid lead attention alert read result.');
    await connection.query('COMMIT');
    return updated.rows.length===1;
  }catch(error){
    try{await connection.query('ROLLBACK');}catch{/* preserve original failure */}
    throw error;
  }finally{connection.release();}
}

module.exports={ATTENTION_EVENT,ATTENTION_TYPE,DEFAULT_SCAN_LIMIT,MAX_SCAN_LIMIT,DEFAULT_WRITE_LIMIT,MAX_WRITE_LIMIT,generateLeadAttentionAlerts,
  listOpenAttentionNotifications,markOpenAttentionNotificationRead};




