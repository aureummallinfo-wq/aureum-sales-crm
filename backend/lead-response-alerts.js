'use strict';

// Durable, in-app response SLA alerts. The action queue is the canonical
// operations projection; unread state is NEVER a response or SLA resolution.
const {currentActionProjectionSql,responseDueSoonHours}=require('./db/lead-action-queue-repository');
const {canAccessScreen}=require('./security-utils');
const {WINDOW_HOURS}=require('./lead-response-accountability');
const {sqlTerminalTag,normalizeStatus}=require('./lead-new-lifecycle-sql');
const ALERT_EVENTS=Object.freeze(['lead_response_due_soon','lead_response_overdue']);
const ALERT_TYPE='lead_assignment_response';
const DEFAULT_BATCH_SIZE=250;
const DEFAULT_SCAN_SIZE=250;
const DEFAULT_INTERVAL_MS=60_000;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid=value=>{
  if(typeof value!=='string'||!UUID.test(value))throw new TypeError('Valid workspace/user ID is required.');
  return value;
};
const cutoff=value=>{
  const ms=value instanceof Date?value.getTime():Date.parse(value);
  if(!Number.isFinite(ms))throw new TypeError('Valid response alert cutoff is required.');
  return new Date(ms).toISOString();
};
const batchSize=value=>Number.isSafeInteger(value)&&value>=1&&value<=500?value:DEFAULT_BATCH_SIZE;
const scanSize=value=>Number.isSafeInteger(value)&&value>=1&&value<=500?value:DEFAULT_SCAN_SIZE;
const workerInterval=value=>Number.isSafeInteger(value)&&value>=30_000&&value<=3_600_000?value:DEFAULT_INTERVAL_MS;
const eventSql=alias=>"(CASE "+alias+".state WHEN 'due_soon' THEN 'lead_response_due_soon' WHEN 'overdue_untouched' THEN 'lead_response_overdue' END)";
const dedupeSql=alias=>"(concat('lead-response:', $1::text, ':', "+alias+".assignment_id::text, ':', "+alias+".state))";
const alertable='p.state IN (\'due_soon\',\'overdue_untouched\') AND p.assignment_id IS NOT NULL';
const activeAgent="u.workspace_id=$1 AND u.deleted_at IS NULL AND u.status='active' AND u.role_key='sales_agent' AND NOT u.must_change_password";
// Closure affects operational notification visibility only, never the immutable
// ART classification. A converted customer profile can still be an open
// opportunity; only an active linked client's terminal status/tag suppresses
// the lead reminder. These aliases are the canonical projection's fixed
// server-side aliases, never request data.
const terminalStatuses="('Closed Won','Not Interested','Invalid')";
const openOpportunity=`(${normalizeStatus('s.name')} NOT IN ${terminalStatuses}
  AND ${sqlTerminalTag('l')} IS NULL
  AND NOT EXISTS (SELECT 1 FROM crm.customers rc
    WHERE rc.workspace_id=l.workspace_id AND rc.lead_id=l.id AND rc.deleted_at IS NULL
      AND (${normalizeStatus('rc.customer_status')} IN ${terminalStatuses} OR ${sqlTerminalTag('rc')} IS NOT NULL)))`;

// Bound examined leads as well as inserted notifications. The per-workspace
// keyset advances only after a committed page; a saturated write page is
// drained before advancing. The necessary-condition evidence prefilter excludes
// legacy or too-new leads without relaxing canonical epoch/work validation.
// A nonblocking transaction advisory lock prevents overlapping worker processes;
// unique (user_id,dedupe_key) remains the durable restart/idempotency boundary.
async function generateLeadResponseAlerts(sql,{workspaceId,asOf,warningHours,limit=DEFAULT_BATCH_SIZE,cursor=null,scanLimit=DEFAULT_SCAN_SIZE,dryRun=false}={}){
  if(!sql?.pool?.connect)throw new TypeError('A transactional PostgreSQL client is required.');
  const workspace=uuid(workspaceId),warning=responseDueSoonHours(warningHours),limitRows=batchSize(limit),scanRows=scanSize(scanLimit);
  const after=cursor===null?null:uuid(cursor);
  const preview=dryRun===true,started=Date.now();
  const metrics=(rows=[],scanned=0,nextCursor=null,extra={})=>({
    created:preview?0:rows.length,dueSoon:rows.filter(row=>row.event_key===ALERT_EVENTS[0]).length,
    overdue:rows.filter(row=>row.event_key===ALERT_EVENTS[1]).length,scanned,nextCursor,...extra,
    // This is the bounded count up to the configured write limit; if capped,
    // there may be further eligible rows in this scanned page. A preview
    // always advances, since it deliberately does not write dedupe keys.
    ...(preview?{dryRun:true,wouldCreate:rows.length,capped:rows.length>=limitRows&&rows.length<scanned,durationMs:Date.now()-started}:{})
  });
  const connection=await sql.pool.connect();
  try{
    await connection.query(preview?'BEGIN READ ONLY':'BEGIN');
    await connection.query("SET LOCAL statement_timeout = '4000ms'");
    await connection.query("SET LOCAL lock_timeout = '1000ms'");
    const lock=await connection.query("SELECT pg_try_advisory_xact_lock(hashtextextended('crm-lead-response-alerts:'||$1::text,0)) AS acquired",[workspace]);
    if(lock.rows?.[0]?.acquired!==true){
      await connection.query('COMMIT');
      return metrics([],0,after,{skipped:true,reason:'workspace_busy'});
    }
    // Use the database clock and preserve its full precision. Explicit cutoffs
    // are only supplied by internal test/replay callers; no request input.
    const now=asOf===undefined?(await connection.query('SELECT clock_timestamp()::text AS as_of')).rows[0]?.as_of:cutoff(asOf);
    if(!now)throw new Error('Response alert database clock unavailable.');
    const definitions=await connection.query('SELECT event_key FROM crm.notification_definitions WHERE event_key=ANY($1::text[])',[ALERT_EVENTS]);
    if(definitions.rows?.length!==ALERT_EVENTS.length){
      throw Object.assign(new Error('Response alert notification definitions are not installed.'),{code:'LEAD_RESPONSE_ALERT_DEFINITIONS_MISSING'});
    }
    const actors=await connection.query(`SELECT u.id,u.role_key AS role,u.screen_access
      FROM crm.users u WHERE ${activeAgent} ORDER BY u.id LIMIT 5001`,[workspace]);
    if(!Array.isArray(actors.rows)||actors.rows.length>5000)throw new Error('Response alert agent data limit exceeded.');
    const eligibleAgentIds=actors.rows.filter(actor=>canAccessScreen(actor,'my-leads')).map(actor=>actor.id);
    if(!eligibleAgentIds.length){await connection.query('COMMIT');return metrics();}
    const scanned=await connection.query(`SELECT l.id FROM crm.leads l
      WHERE l.workspace_id=$1 AND l.deleted_at IS NULL AND l.assigned_agent_id=ANY($2::uuid[])
        AND ($3::uuid IS NULL OR l.id>$3::uuid)
      ORDER BY l.id LIMIT $4::integer`,[workspace,eligibleAgentIds,after,scanRows]);
    const selected=scanned.rows||[];
    if(!selected.length){await connection.query('COMMIT');return metrics();}
    const selectedIds=selected.map(row=>row.id);
    const projection=currentActionProjectionSql({scopeSql:`l.id=ANY($5::uuid[]) AND l.assigned_agent_id=ANY($6::uuid[])
      AND ${openOpportunity}
      AND EXISTS (SELECT 1 FROM crm.lead_assignment_history h
        JOIN crm.audit_events m ON m.workspace_id=$1 AND m.entity_type='lead' AND m.entity_id=h.lead_id
          AND m.action='lead_assignment_epoch_started' AND m.after_data->>'assignment_history_id'=h.id::text
          AND m.created_at<$2::timestamptz
        WHERE h.lead_id=l.id AND h.to_agent_id=l.assigned_agent_id AND h.requires_action
          AND h.created_at<$2::timestamptz
          AND h.created_at<=$2::timestamptz-(${WINDOW_HOURS}-$3::numeric)*interval '1 hour')`});
    const statement=`WITH ${projection},
      alert_candidates AS (
        SELECT p.owner_id,p.assignment_id,p.deadline_at,p.state,
          ${eventSql('p')} AS event_key,${dedupeSql('p')} AS dedupe_key
        FROM action_projection p JOIN crm.users u ON u.id=p.owner_id
        WHERE ${alertable} AND ${activeAgent}
          AND NOT EXISTS (SELECT 1 FROM crm.notifications old
            WHERE old.user_id=p.owner_id AND old.dedupe_key=${dedupeSql('p')})
      ), eligible AS (
        SELECT c.* FROM alert_candidates c
        JOIN crm.notification_definitions d ON d.event_key=c.event_key AND d.is_active
        LEFT JOIN crm.notification_settings s ON s.user_id=c.owner_id AND s.event_key=c.event_key
        WHERE coalesce(s.in_app_enabled,true)
        ORDER BY CASE WHEN c.state='overdue_untouched' THEN 0 ELSE 1 END,c.deadline_at,c.assignment_id
        LIMIT $4::integer
      )
      ${preview?'SELECT event_key FROM eligible':`INSERT INTO crm.notifications
        (user_id,event_key,title,message,related_entity_type,related_entity_id,dedupe_key,is_read)
      SELECT e.owner_id,e.event_key,
        CASE WHEN e.state='due_soon' THEN 'Lead response due soon' ELSE 'Lead response overdue' END,
        CASE WHEN e.state='due_soon' THEN 'Record your response before the 24-hour deadline.'
          ELSE 'The 24-hour response deadline has passed. Record your actual follow-up work.' END,
        '${ALERT_TYPE}',e.assignment_id,e.dedupe_key,false
      FROM eligible e
      ON CONFLICT (user_id,dedupe_key) DO NOTHING RETURNING event_key`}`;
    const result=await connection.query(statement,[workspace,now,warning,limitRows,selectedIds,eligibleAgentIds]);
    await connection.query('COMMIT');
    const rows=result.rows||[];
    return metrics(rows,selected.length,
      // If the page filled the write budget there may be additional candidates
      // in this page. Replaying it is safe and avoids starving later candidates.
      !preview&&rows.length>=limitRows&&rows.length<selected.length?after:(selected.length<scanRows?null:selectedIds.at(-1)));
  }catch(error){
    try{await connection.query('ROLLBACK');}catch{/* preserve original failure */}
    throw error;
  }finally{connection.release();}
}

// This is deliberately fed into the existing per-user notification feed, not
// a second operational queue. Current visibility is re-authorized in SQL using
// workspace, active sales-agent role, exact owner, canonical state and epoch.
// Read alerts stay visible/action_required until genuine work or reassignment;
// warning rows are superseded by overdue rows even if the worker has not yet
// inserted the new overdue notification. The action queue remains available.
async function listOpenResponseNotifications(sql,{workspaceId,userId,asOf,warningHours}={}){
  const workspace=uuid(workspaceId),user=uuid(userId),warning=responseDueSoonHours(warningHours);
  // Stateless local/preview adapters are not allowed to serve accountability
  // notifications without a coherent authorized snapshot.
  if(!sql?.pool?.connect)return [];
  const connection=await sql.pool.connect();
  try{
    await connection.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await connection.query("SET LOCAL statement_timeout = '5000ms'");
    // Do not fan out the 10-second notification feed to all leads/agents, or
    // query the projection at all when no durable alerts have been generated.
    const allowed=await connection.query(`SELECT u.id,u.role_key AS role,u.screen_access,clock_timestamp()::text AS as_of FROM crm.users u
      WHERE u.id=$2 AND ${activeAgent} AND EXISTS (SELECT 1 FROM crm.notifications n
        WHERE n.user_id=u.id AND n.related_entity_type='${ALERT_TYPE}'
          AND n.event_key IN ('lead_response_due_soon','lead_response_overdue'))`,[workspace,user]);
    if(allowed.rows?.length!==1||!canAccessScreen(allowed.rows[0],'my-leads')){
      await connection.query('COMMIT');return [];
    }
    const now=asOf===undefined?allowed.rows[0].as_of:cutoff(asOf);
    if(!now)throw new Error('Response alert database clock unavailable.');
    const projection=currentActionProjectionSql({scopeSql:`l.assigned_agent_id=$4::uuid AND ${openOpportunity} AND EXISTS (
      SELECT 1 FROM crm.notifications candidate
      JOIN crm.lead_assignment_history history ON history.id=candidate.related_entity_id
      WHERE candidate.user_id=$4::uuid AND candidate.related_entity_type='${ALERT_TYPE}'
        AND candidate.event_key IN ('lead_response_due_soon','lead_response_overdue') AND history.lead_id=l.id)`});
    const result=await connection.query(`WITH ${projection}
      SELECT n.id,n.event_key AS event_type,
        CASE WHEN p.state='due_soon' THEN 'Lead response due soon' ELSE 'Lead response overdue' END AS title,
        CASE WHEN p.state='due_soon' THEN 'Record your response before the 24-hour deadline.'
          ELSE 'The 24-hour response deadline has passed. Record your actual follow-up work.' END AS message,
        n.related_entity_type,n.related_entity_id,
        n.dedupe_key,n.is_read,n.read_at,n.created_at,p.assignment_id,
        p.lead_public_id AS lead_id,p.deadline_at,p.assignment_at AS assigned_at,p.state AS response_state,
        true AS action_required
      FROM action_projection p JOIN crm.users u ON u.id=p.owner_id
      JOIN crm.notifications n ON n.user_id=p.owner_id AND n.related_entity_id=p.assignment_id
        AND n.related_entity_type='${ALERT_TYPE}' AND n.event_key=${eventSql('p')}
        AND n.dedupe_key=${dedupeSql('p')}
      JOIN crm.notification_definitions d ON d.event_key=n.event_key AND d.is_active
      LEFT JOIN crm.notification_settings s ON s.user_id=n.user_id AND s.event_key=n.event_key
      WHERE ${alertable} AND ${activeAgent} AND p.owner_id=$4::uuid AND coalesce(s.in_app_enabled,true)
      ORDER BY n.created_at DESC,n.id DESC`,[workspace,now,warning,user]);
    await connection.query('COMMIT');
    return result.rows||[];
  }catch(error){
    try{await connection.query('ROLLBACK');}catch{/* preserve original failure */}
    throw error;
  }finally{connection.release();}
}
// A single alert click is permission-sensitive: the durable row alone is
// not authority. Lock the scoped user and lead, then re-evaluate canonical
// current state in the UPDATE statement. The assignment/Task Centre writers
// use the same lead lock; even a concurrent work or reassignment cannot mark
// an obsolete reminder as a currently actionable alert after its commit.
async function markOpenResponseNotificationRead(sql,{workspaceId,userId,identifier,asOf,warningHours}={}){
  const workspace=uuid(workspaceId),user=uuid(userId),warning=responseDueSoonHours(warningHours);
  const key=typeof identifier==='string'?identifier:'';
  if(!key||key.length>512||/[\x00-\x1f\x7f]/.test(key)||!sql?.pool?.connect)return false;
  const connection=await sql.pool.connect();
  try{
    await connection.query('BEGIN');
    await connection.query("SET LOCAL statement_timeout = '5000ms'");
    await connection.query("SET LOCAL lock_timeout = '2000ms'");
    const actors=await connection.query(`SELECT u.id,u.role_key AS role,u.screen_access
      FROM crm.users u WHERE u.id=$2 AND ${activeAgent} AND EXISTS (
        SELECT 1 FROM crm.notifications n WHERE n.user_id=u.id
          AND (n.id::text=$3 OR n.dedupe_key=$3)
          AND n.related_entity_type='${ALERT_TYPE}'
          AND n.event_key IN ('lead_response_due_soon','lead_response_overdue'))
      FOR SHARE OF u`,[workspace,user,key]);
    if(actors.rows?.length!==1||!canAccessScreen(actors.rows[0],'my-leads')){
      await connection.query('COMMIT');return false;
    }
    const leads=await connection.query(`SELECT l.id AS lead_id
      FROM crm.notifications n JOIN crm.lead_assignment_history h ON h.id=n.related_entity_id
      JOIN crm.leads l ON l.id=h.lead_id
      WHERE n.user_id=$2 AND (n.id::text=$3 OR n.dedupe_key=$3)
        AND n.related_entity_type='${ALERT_TYPE}'
        AND n.event_key IN ('lead_response_due_soon','lead_response_overdue')
        AND l.workspace_id=$1 AND l.deleted_at IS NULL AND l.assigned_agent_id=$2
      FOR UPDATE OF l`,[workspace,user,key]);
    if(leads.rows?.length!==1){await connection.query('COMMIT');return false;}
    const now=asOf===undefined?(await connection.query('SELECT clock_timestamp()::text AS as_of')).rows[0]?.as_of:cutoff(asOf);
    if(!now)throw new Error('Response alert database clock unavailable.');
    const projection=currentActionProjectionSql({scopeSql:`l.assigned_agent_id=$4::uuid AND l.id=$6::uuid AND ${openOpportunity}`});
    const update=await connection.query(`WITH ${projection}
      UPDATE crm.notifications n SET is_read=true,read_at=coalesce(n.read_at,clock_timestamp())
      FROM action_projection p JOIN crm.users u ON u.id=p.owner_id
      JOIN crm.notification_definitions d ON d.event_key=${eventSql('p')} AND d.is_active
      LEFT JOIN crm.notification_settings s ON s.user_id=p.owner_id AND s.event_key=d.event_key
      WHERE ${alertable} AND ${activeAgent} AND p.owner_id=$4::uuid AND coalesce(s.in_app_enabled,true)
        AND n.user_id=p.owner_id AND n.related_entity_id=p.assignment_id
        AND (n.id::text=$5 OR n.dedupe_key=$5)
        AND n.related_entity_type='${ALERT_TYPE}' AND n.event_key=${eventSql('p')}
        AND n.dedupe_key=${dedupeSql('p')}
      RETURNING n.id`,[workspace,now,warning,user,key,leads.rows[0].lead_id]);
    if(!Array.isArray(update.rows)||update.rows.length>1)throw new Error('Invalid response alert read result.');
    await connection.query('COMMIT');
    return update.rows.length===1;
  }catch(error){
    try{await connection.query('ROLLBACK');}catch{/* preserve original failure */}
    throw error;
  }finally{connection.release();}
}
// Starts independently of page access. The production server explicitly
// opts in after startup; tests can drive the same functions with a local DB.
// No network delivery, no synthetic read status and no claims of push sending.
function startLeadResponseAlertWorker({loadContext,run=generateLeadResponseAlerts,intervalMs=DEFAULT_INTERVAL_MS,
  onError=()=>{},warningHours,limit=DEFAULT_BATCH_SIZE,scanLimit=DEFAULT_SCAN_SIZE}={}){
  if(typeof loadContext!=='function'||typeof run!=='function')throw new TypeError('A worker context and runner are required.');
  let stopped=false,running=false,cursor=null,workspace=null;
  async function tick(){
    if(stopped||running)return {skipped:true,reason:stopped?'stopped':'in_process_busy'};
    running=true;
    try{
      const context=await loadContext();
      if(stopped||!context?.sql||!context?.workspaceId)return {skipped:true,reason:stopped?'stopped':'context_unavailable'};
      if(workspace!==context.workspaceId){workspace=context.workspaceId;cursor=null;}
      const result=await run(context.sql,{workspaceId:workspace,warningHours,limit,scanLimit,cursor});
      if(result&&!result.skipped&&!result.failed&&Object.hasOwn(result,'nextCursor'))cursor=result.nextCursor;
      return result;
    }catch(error){
      try{onError(error);}catch{/* worker errors must not stop future ticks */}
      return {failed:true};
    }finally{running=false;}
  }
  const timer=setInterval(()=>{void tick();},workerInterval(intervalMs));
  timer.unref?.();
  const ready=tick();
  return {ready,tick,stop(){stopped=true;clearInterval(timer);}};
}
module.exports={ALERT_EVENTS,ALERT_TYPE,DEFAULT_BATCH_SIZE,DEFAULT_SCAN_SIZE,DEFAULT_INTERVAL_MS,
  generateLeadResponseAlerts,listOpenResponseNotifications,markOpenResponseNotificationRead,startLeadResponseAlertWorker};
