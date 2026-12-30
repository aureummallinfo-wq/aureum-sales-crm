'use strict';

// Durable, in-app response SLA alerts. The action queue is the canonical
// operations projection; unread state is NEVER a response or SLA resolution.
const {currentActionProjectionSql,responseDueSoonHours}=require('./db/lead-action-queue-repository');
const {canAccessScreen}=require('./security-utils');
const ALERT_EVENTS=Object.freeze(['lead_response_due_soon','lead_response_overdue']);
const ALERT_TYPE='lead_assignment_response';
const DEFAULT_BATCH_SIZE=250;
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
const workerInterval=value=>Number.isSafeInteger(value)&&value>=30_000&&value<=3_600_000?value:DEFAULT_INTERVAL_MS;
const eventSql=alias=>"(CASE "+alias+".state WHEN 'due_soon' THEN 'lead_response_due_soon' WHEN 'overdue_untouched' THEN 'lead_response_overdue' END)";
const dedupeSql=alias=>"(concat('lead-response:', $1::text, ':', "+alias+".assignment_id::text, ':', "+alias+".state))";
const alertable='p.state IN (\'due_soon\',\'overdue_untouched\') AND p.assignment_id IS NOT NULL';
const activeAgent="u.workspace_id=$1 AND u.deleted_at IS NULL AND u.status='active' AND u.role_key='sales_agent' AND NOT u.must_change_password";

// Separate transactions with bounded DB statement/lock time keep the worker
// from monopolizing the online CRM. A single INSERT SELECT, constrained by
// the existing unique (user_id,dedupe_key), is safe under restart and overlap.
// The notification read path re-checks current owner, epoch and response state;
// no stale alert may be delivered by reading this table alone.
async function generateLeadResponseAlerts(sql,{workspaceId,asOf,warningHours,limit=DEFAULT_BATCH_SIZE}={}){
  if(!sql?.pool?.connect)throw new TypeError('A transactional PostgreSQL client is required.');
  const workspace=uuid(workspaceId),warning=responseDueSoonHours(warningHours),limitRows=batchSize(limit);
  const connection=await sql.pool.connect();
  try{
    await connection.query('BEGIN');
    await connection.query("SET LOCAL statement_timeout = '12000ms'");
    await connection.query("SET LOCAL lock_timeout = '2000ms'");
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
    if(!eligibleAgentIds.length){await connection.query('COMMIT');return {created:0,dueSoon:0,overdue:0};}
    const projection=currentActionProjectionSql({scopeSql:'l.assigned_agent_id=ANY($5::uuid[])'});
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
      INSERT INTO crm.notifications
        (user_id,event_key,title,message,related_entity_type,related_entity_id,dedupe_key,is_read)
      SELECT e.owner_id,e.event_key,
        CASE WHEN e.state='due_soon' THEN 'Lead response due soon' ELSE 'Lead response overdue' END,
        CASE WHEN e.state='due_soon' THEN 'Record your response before the 24-hour deadline.'
          ELSE 'The 24-hour response deadline has passed. Record your actual follow-up work.' END,
        '${ALERT_TYPE}',e.assignment_id,e.dedupe_key,false
      FROM eligible e
      ON CONFLICT (user_id,dedupe_key) DO NOTHING RETURNING event_key`;
    const result=await connection.query(statement,[workspace,now,warning,limitRows,eligibleAgentIds]);
    await connection.query('COMMIT');
    const rows=result.rows||[];
    return {created:rows.length,dueSoon:rows.filter(row=>row.event_key===ALERT_EVENTS[0]).length,
      overdue:rows.filter(row=>row.event_key===ALERT_EVENTS[1]).length};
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
    const projection=currentActionProjectionSql({scopeSql:`l.assigned_agent_id=$4::uuid AND EXISTS (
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
      WHERE ${alertable} AND ${activeAgent} AND p.owner_id=$4::uuid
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
    const projection=currentActionProjectionSql({scopeSql:'l.assigned_agent_id=$4::uuid AND l.id=$6::uuid'});
    const update=await connection.query(`WITH ${projection}
      UPDATE crm.notifications n SET is_read=true,read_at=coalesce(n.read_at,clock_timestamp())
      FROM action_projection p JOIN crm.users u ON u.id=p.owner_id
      WHERE ${alertable} AND ${activeAgent} AND p.owner_id=$4::uuid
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
  onError=()=>{},warningHours,limit=DEFAULT_BATCH_SIZE}={}){
  if(typeof loadContext!=='function'||typeof run!=='function')throw new TypeError('A worker context and runner are required.');
  let stopped=false,running=false;
  async function tick(){
    if(stopped||running)return {skipped:true};
    running=true;
    try{
      const context=await loadContext();
      if(stopped||!context?.sql||!context?.workspaceId)return {skipped:true};
      return await run(context.sql,{workspaceId:context.workspaceId,warningHours,limit});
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
module.exports={ALERT_EVENTS,ALERT_TYPE,DEFAULT_BATCH_SIZE,DEFAULT_INTERVAL_MS,
  generateLeadResponseAlerts,listOpenResponseNotifications,markOpenResponseNotificationRead,startLeadResponseAlertWorker};
