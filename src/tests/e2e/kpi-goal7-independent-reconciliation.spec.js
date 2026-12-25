'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const approved=require('../helpers/kpi-approved-visible');
const {createKpiVerifiedFinanceFixture}=require('../helpers/kpi-verified-finance-fixture');
const {createKpiReportRepository}=require('../../../backend/db/kpi-report-repository');
const {createKpiReportApi}=require('../../../backend/kpi-report-api');

// Deliberately independent oracle: query raw relational rows, not KPI facts,
// KPI domain normalizers, business helpers or the fixture's `expected` object.
const SOURCE=String.raw`
WITH leads AS (
 SELECT l.id,l.created_at,l.received_at,l.assigned_agent_id,coalesce(u.legacy_id,'unassigned') AS owner,s.name AS status
 FROM crm.leads l JOIN crm.lead_statuses s ON s.id=l.status_id AND s.workspace_id=l.workspace_id
 LEFT JOIN crm.users u ON u.id=l.assigned_agent_id
 WHERE l.workspace_id=$1 AND l.deleted_at IS NULL AND l.created_at<$3::timestamptz
), qualifying AS (
 SELECT DISTINCT ON (coalesce(a.metadata->>'command_id',a.id::text)) a.id,a.lead_id,a.created_at,a.actor_user_id,a.activity_type,a.metadata
 FROM crm.lead_activities a JOIN leads l ON l.id=a.lead_id
 WHERE a.activity_type IN ('Call','Meeting','Message') AND a.metadata->>'terminal_status' IS NULL
 AND a.created_at >= l.created_at AND a.created_at<$3::timestamptz
 ORDER BY coalesce(a.metadata->>'command_id',a.id::text),a.created_at,a.id
), worked AS (
 SELECT lead_id,min(created_at) AS first_work FROM qualifying GROUP BY lead_id
), scoped AS (
 SELECT l.*,w.first_work FROM leads l LEFT JOIN worked w ON w.lead_id=l.id
 WHERE ($4::text IS NULL OR l.owner=$4)
), actions AS (
 SELECT q.*,u.legacy_id AS actor FROM qualifying q JOIN crm.users u ON u.id=q.actor_user_id
 WHERE q.created_at >= $2::timestamptz AND ($4::text IS NULL OR u.legacy_id=$4)
)
SELECT
 (SELECT count(*) FROM scoped WHERE status NOT IN ('Not Interested','Closed Lost'))::int AS "eligiblePool",
 (SELECT count(*) FROM scoped WHERE status NOT IN ('Not Interested','Closed Lost') AND first_work IS NOT NULL)::int AS "workedInception",
 (SELECT count(*) FROM scoped)::int AS total,
 (SELECT count(*) FROM scoped WHERE owner<>'unassigned')::int AS assigned,
 (SELECT count(*) FROM scoped WHERE owner<>'unassigned' AND first_work IS NOT NULL)::int AS worked,
 (SELECT count(*) FROM scoped WHERE created_at >= $2::timestamptz AND owner<>'unassigned' AND first_work>=received_at)::int AS measurable,
 (SELECT count(*) FROM scoped WHERE created_at >= $2::timestamptz AND owner<>'unassigned' AND first_work BETWEEN received_at AND received_at+INTERVAL '24 hours')::int AS timely,
 (SELECT count(*) FROM scoped WHERE created_at >= $2::timestamptz AND owner<>'unassigned' AND first_work IS NULL)::int AS unworked,
 (SELECT count(*) FROM actions WHERE activity_type='Call')::int AS calling,
 (SELECT count(*) FROM actions WHERE activity_type='Call' AND metadata->>'task_subtype'='Answered')::int AS connected,
 (SELECT count(*) FROM actions WHERE activity_type='Call' AND metadata->>'task_subtype'='Not Answered')::int AS "attemptCalls",
 (SELECT count(*) FROM actions WHERE activity_type='Call' AND metadata->>'task_subtype' NOT IN ('Answered','Not Answered'))::int AS "unknownCall",
 (SELECT count(*) FROM actions WHERE activity_type='Call' AND metadata->>'task_purpose'='Initial Attempt')::int AS "initialCall",
 (SELECT count(*) FROM actions WHERE activity_type='Call' AND metadata->>'task_purpose'='Follow-up Call')::int AS "followupCall",
 (SELECT count(*) FROM actions WHERE activity_type='Call' AND metadata->>'task_purpose' IS NULL)::int AS "unknownPurpose",
 (SELECT count(*) FROM actions WHERE activity_type='Meeting')::int AS "totalMeeting",
 (SELECT count(*) FROM actions WHERE activity_type='Meeting' AND metadata->>'task_outcome'='Done')::int AS done,
 (SELECT count(*) FROM actions WHERE activity_type='Meeting' AND metadata->>'task_outcome'='Attempt')::int AS "attemptMeeting",
 (SELECT count(*) FROM actions WHERE activity_type='Meeting' AND metadata->>'task_outcome'='Done' AND metadata->>'task_subtype'='Company')::int AS company,
 (SELECT count(*) FROM actions WHERE activity_type='Meeting' AND metadata->>'task_outcome'='Done' AND metadata->>'task_subtype'='Outside')::int AS outside,
 (SELECT count(*) FROM actions WHERE activity_type='Meeting' AND metadata->>'task_outcome'='Done' AND metadata->>'task_subtype'='Video')::int AS video,
 (SELECT count(*) FROM actions WHERE activity_type='Message')::int AS "messageTotal",
 (SELECT count(*) FROM actions WHERE activity_type='Message' AND metadata->>'task_channel'='WhatsApp')::int AS whatsapp,
 (SELECT count(*) FROM actions WHERE activity_type='Message' AND metadata->>'task_channel'='SMS')::int AS sms,
 (SELECT count(*) FROM actions WHERE activity_type='Message' AND metadata->>'task_channel'='Email')::int AS email,
 (SELECT count(*) FROM actions WHERE activity_type='Message' AND metadata->>'task_outcome'='Replied')::int AS "messageReply",
 (SELECT count(*) FROM actions WHERE activity_type='Message' AND metadata->>'task_outcome'='Failed')::int AS "messageFail",
 (SELECT count(*) FROM actions WHERE activity_type='Message' AND metadata->>'task_outcome'='Sent')::int AS "messageOther"
`;
const CUT='2026-12-21T13:00:00.000Z';
const START='2026-11-30T19:00:00.000Z';
function endpoint(f,now,financial=false) {
 const repo=createKpiReportRepository(f.sql,{enableVerifiedFinancialCandidates:financial});
 const api=createKpiReportApi({repository:{loadKpiFacts:repo.loadFacts},workspaceId:f.id.w1,now,
  enableVerifiedFinancialCandidates:financial,json(res,status,body){res.status=status;res.body=body;return true;},readBodyLimited:async req=>req.body});
 return async (route,method='GET',body,user=f.who('admin','super_admin'))=>{
  const r={headers:{},setHeader(k,v){this.headers[k]=v;},writeHead(s,h){this.status=s;Object.assign(this.headers,h);},end(b){this.body=b;}};
  assert.equal(await api.handle({method,body},r,new URL(route,'https://fixture.invalid'),user),true);
  return r;
 };
}
const parseCsvLine=line=>(line.match(/"(?:[^"]|"")*"/g)||[]).map(x=>x.slice(1,-1).replace(/""/g,'"'));
function verifyCsv(r,report){
 assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.headers['X-Report-Snapshot-Id'],report.snapshotId);
 const rows=String(r.body).split('\r\n').map(parseCsvLine),columns=rows[0];
 assert.equal(rows.length,report.rows.length+2);
 assert.equal(columns.length,72);
 assert.deepEqual(columns,approved.csvColumns);
 for(const key of approved.hidden)assert.ok(!columns.some(x=>x.endsWith(`[${key}]`)),key);
 for(const row of [...report.rows,{name:'Total',metrics:report.totals}]){
  const actual=rows.find(x=>x[0]===row.name);assert.ok(actual,`CSV row ${row.name}`);
  for(const key of approved.keys){
   const metric=row.metrics[key];
   const c=columns.findIndex(x=>x.endsWith(`[${key}]`));assert.ok(c>=0,key);
   assert.equal(actual[c],metric.value==null?'':String(metric.value),`${row.name}: ${key} CSV`);
   assert.equal(actual[c+1],metric.status,`${row.name}: ${key} status`);
  }
 }
}
async function getReport(req,start,end,agent){
 const r=await req(`/api/reports/kpi?startDate=${start}&endDate=${end}&dateRange=custom${agent?'&agentIds='+agent:''}`);
 assert.equal(r.status,200,JSON.stringify(r.body));return r.body.data;
}
function compare(metrics,oracle){
 for(const [key,expected] of Object.entries(oracle))if(!['timely','measurable','unworked'].includes(key))assert.equal(metrics[key].value,expected,key);
 assert.deepEqual([metrics.art.numerator,metrics.art.denominator,metrics.art.unworked],[oracle.timely,oracle.measurable,oracle.unworked],'ART inputs');
 if(oracle.measurable)assert.equal(metrics.art.value,100*oracle.timely/oracle.measurable,JSON.stringify(metrics.art));
 assert.equal(metrics.workedPct.value,100*oracle.workedInception/oracle.eligiblePool,JSON.stringify(metrics.workedPct));
}
async function drill(req,report,key,agent='all'){
 const r=await req(`/api/reports/kpi/drill-down?snapshotId=${report.snapshotId}&metric=${key}&agentId=${agent}&pageSize=50`);
 assert.equal(r.status,200,JSON.stringify(r.body));return r.body.data;
}

test('Goal 7 independently reconciles CRM operational totals, lead cohort/SLA, actor attribution, mirrors, chart buckets, evidence and CSV',async t=>{
 const f=await createKpiVerifiedFinanceFixture({proposals:false});const {db,q,id}=f;
 const added={};const statuses={ni:randomUUID(),legacy:randomUUID()};
 async function lead(key,owner,created,status='new1',deleted=false){
  const lid=added[key]=randomUUID(); const user=owner?id[owner]:null,team=owner==='b'?id.t2:id.t1;
  await q(`INSERT INTO crm.leads(id,workspace_id,legacy_id,full_name,assigned_team_id,assigned_agent_id,status_id,created_at,received_at,updated_at,deleted_at) VALUES($1,$2,$3,'qa-only',$4,$5,$6,$7,$7,$7,$8)`,[lid,id.w1,key,team,user,id[status]||statuses[status],created,deleted?'2026-12-10T00:00:00Z':null]);
  await q('INSERT INTO crm.lead_assignment_history(lead_id,to_agent_id,created_at) VALUES($1,$2,$3)',[lid,user,created]);return lid;
 }
 async function act(key,actor,at,type,metadata={}){
  const aid=randomUUID(); await q("INSERT INTO crm.lead_activities(id,lead_id,actor_user_id,activity_type,description,metadata,created_at) VALUES($1,$2,$3,$4,'private-description',$5,$6)",[aid,added[key],id[actor],type,JSON.stringify({task_type:type,...metadata}),at]);return aid;
 }
 async function transition(key,from,to,at){await q('INSERT INTO crm.lead_status_history(lead_id,from_status_id,to_status_id,created_at) VALUES($1,$2,$3,$4)',[added[key],id[from]||statuses[from],id[to]||statuses[to],at]);}
 async function pending(key,owner,due,metadata={},created='2026-12-10T00:00:00Z'){
  const fid=randomUUID();await q("INSERT INTO crm.follow_ups(id,workspace_id,lead_id,assigned_agent_id,assigned_team_id,follow_up_type,due_at,status,metadata,created_at,updated_at) VALUES($1,$2,$3,$4,$5,'Meeting',$6,'Pending',$7,$8,$8)",[fid,id.w1,added[key],id[owner],id[owner==='b'?'t2':'t1'],due,JSON.stringify({next_task_type:'Meeting',next_task_subtype:'Meet Client',...metadata}),created]);return fid;
 }
 try {
  await q("INSERT INTO crm.lead_statuses(id,workspace_id,name,slug) VALUES($1,$3,'Not Interested','ni'),($2,$3,'Closed Lost','legacy')",[statuses.ni,statuses.legacy,id.w1]);
  await lead('old','a','2026-11-10T00:00:00Z');await act('old','a','2026-11-10T08:00:00Z','Call',{task_subtype:'Answered',task_purpose:'Initial Attempt'});
  await lead('boundary','b',START);await q('UPDATE crm.lead_assignment_history SET to_agent_id=$2 WHERE lead_id=$1',[added.boundary,id.a]);
  await q('INSERT INTO crm.lead_assignment_history(lead_id,from_agent_id,to_agent_id,created_at) VALUES($1,$2,$3,$4)',[added.boundary,id.a,id.b,'2026-12-03T00:00:00Z']);
  const receipt=randomUUID(),fup=await pending('boundary','a','2026-12-22T11:00:00Z',{},'2026-12-01T19:00:00Z');
  await q("INSERT INTO crm.follow_up_command_receipts(id,workspace_id,follow_up_id,actor_user_id,command_type,idempotency_key,request_hash,status,response_status,response_body,completed_at) VALUES($1,$2,$3,$4,'task_centre_save','qa-command',$5,'completed',200,'{}','2026-12-01T19:00:00Z')",[receipt,id.w1,fup,id.a,'e'.repeat(64)]);
  const call={command_id:receipt,task_subtype:'Answered',task_purpose:'Initial Attempt',next_task_type:'Meeting',next_task_subtype:'Meet Client'};
  await act('boundary','a','2026-12-01T19:00:00Z','Call',call);await act('boundary','a','2026-12-01T19:00:00Z','Call',call);
  await q("INSERT INTO crm.follow_up_activities(follow_up_id,actor_user_id,activity_type,description,metadata,created_at) VALUES($1,$2,'Call','private-mirror',$3,'2026-12-01T19:00:00Z')",[fup,id.a,JSON.stringify(call)]);
  // Distinct, verified non-command events at the same instant are two actual calls.
  await act('boundary','a','2026-12-01T19:00:00Z','Call',{task_subtype:'Answered',task_purpose:'Follow-up Call'});
  await act('boundary','a','2026-12-01T19:00:00Z','Call',{task_subtype:'Answered',task_purpose:'Follow-up Call'});
  await lead('late','b','2026-12-02T00:00:00Z');await act('late','b','2026-12-03T01:00:00Z','Call',{task_subtype:'Not Answered',task_purpose:'Follow-up Call'});await pending('late','b','2026-12-22T00:00:00Z');
  await lead('unworked','a','2026-12-03T00:00:00Z');await act('unworked','a','2026-12-03T01:00:00Z','Scheduled',{task_type:'Meeting',task_subtype:'Arrange Meeting',next_task_type:'Call'});const overdue=await pending('unworked','a','2026-12-20T00:00:00Z');
  await pending('unworked','a','2026-12-19T00:00:00Z',{consolidated_into:overdue});
  await lead('lost','a','2026-12-04T00:00:00Z','ni');await act('lost','a','2026-12-04T02:00:00Z','Call',{task_subtype:'Answered',task_purpose:'Initial Attempt'});await transition('lost','new1','legacy','2026-12-05T00:00:00Z');await transition('lost','legacy','ni','2026-12-06T00:00:00Z');
  await lead('legacy','b','2026-12-05T00:00:00Z','legacy');await act('legacy','b','2026-12-05T01:00:00Z','Call',{task_subtype:'unclassified'});await transition('legacy','new1','legacy','2026-12-06T00:00:00Z');await pending('legacy','b','2026-12-20T00:00:00Z');
  await lead('reopened','a','2026-12-06T00:00:00Z','won1');await act('reopened','a','2026-12-06T02:00:00Z','Meeting',{task_subtype:'Company',task_outcome:'Done'});
  await transition('reopened','new1','ni','2026-12-07T00:00:00Z');await transition('reopened','ni','new1','2026-12-08T00:00:00Z');await transition('reopened','new1','won1','2026-12-09T00:00:00Z');
  await act('reopened','a','2026-12-09T00:01:00Z','Meeting',{terminal_status:'Closed Won',task_subtype:'Company',task_outcome:'Done'});
  await lead('unassigned',null,'2026-12-07T00:00:00Z');await act('unassigned','a','2026-12-07T01:00:00Z','Call',{task_subtype:'Answered'});
  await lead('message','b','2026-12-08T00:00:00Z');for(const [channel,out] of [['WhatsApp','Replied'],['SMS','Failed'],['Email','Sent']])await act('message','b','2026-12-08T01:00:00Z','Message',{task_channel:channel,task_outcome:out});
  await lead('meeting','b','2026-12-09T00:00:00Z');for(const [mode,out] of [['Outside','Done'],['Video','Done'],['Company','Attempt']])await act('meeting','b','2026-12-09T01:00:00Z','Meeting',{task_subtype:mode,task_outcome:out});
  await act('meeting','b',CUT,'Meeting',{task_subtype:'Company',task_outcome:'Done'});
  await lead('future','b','2026-12-21T14:00:00Z');await act('future','b','2026-12-21T14:01:00Z','Call',{task_subtype:'Answered'});
  await lead('deleted','a','2026-12-04T00:00:00Z','new1',true);await act('deleted','a','2026-12-04T01:00:00Z','Call',{task_subtype:'Answered'});
  const req=endpoint(f,()=>new Date(CUT));
  const report=await getReport(req,'2026-12-01','2026-12-21');
  const counts=(await q(SOURCE,[id.w1,START,CUT,null])).rows[0];compare(report.totals,counts);
  assert.equal(report.totals.total.value,12,'all leads through cutoff, excluding future and deleted records');
  assert.equal(report.totals.lost.value,3,'distinct transitions including reopened and alias history');
  assert.equal(report.totals.won.value,1,'Closed Won stays operational only');
  assert.equal(report.totals.nextTasks.value,2,'performed+next and schedule-only, excluding receipt replay');
  assert.equal(report.totals.meetClient.value,1);assert.equal(report.totals.callScheduled.value,1);
  assert.equal(report.totals.openNext.value,3);assert.equal(report.totals.overdue.value,1);assert.equal(report.totals.overdueTasks.value,1);
  const overdueEvidence=await drill(req,report,'overdueTasks');assert.equal(overdueEvidence.total,1);
  assert.equal(report.totals.salesValue.status,'unavailable');
  for(const agent of ['a','b']){
   const r=await getReport(req,'2026-12-01','2026-12-21',agent),oracle=(await q(SOURCE,[id.w1,START,CUT,agent])).rows[0];
   assert.equal(r.rows.length,1);compare(r.totals,oracle);compare(r.rows[0].metrics,oracle);
  }
  const shifted=await getReport(req,'2026-12-09','2026-12-21');
  for(const key of ['eligiblePool','workedInception','workedPct'])assert.equal(shifted.totals[key].value,report.totals[key].value,'lifetime does not restart at filter start');
  assert.equal(shifted.totals.total.value,report.totals.total.value,'lead totals include prior months');
  const ledger=await drill(req,report,'calling');assert.equal(ledger.total,counts.calling);assert.equal(new Set(ledger.records.map(x=>x.id)).size,counts.calling);
  assert.equal(ledger.records.filter(r=>r.leadId===added.boundary).length,3);
  assert.ok(ledger.records.filter(r=>r.leadId===added.boundary).every(r=>r.agentId==='a'),'performed credited to historical actor');
  const coverage=await drill(req,report,'workedPct');assert.equal(coverage.total,counts.eligiblePool);
  assert.equal(coverage.records.filter(x=>x.numerator).length,counts.workedInception);
  assert.ok(!coverage.records.some(x=>[added.lost,added.legacy].includes(x.leadId)));
  assert.equal(coverage.records.find(x=>x.leadId===added.boundary).agentId,'b','coverage credited to current owner');
  const art=await drill(req,report,'art');assert.equal(art.records.find(x=>x.leadId===added.boundary).state,'within24h');assert.equal(art.records.find(x=>x.leadId===added.late).state,'over24h');
  for(const key of ['calling','connected','done','attemptMeeting','messageTotal','won'])assert.equal(report.charts.trend.reduce((sum,row)=>sum+row.metrics[key],0),report.totals[key].value,`${key} additive chart`);
  verifyCsv(await req('/api/reports/kpi/export','POST',{snapshotId:report.snapshotId}),report);
  assert.doesNotMatch(JSON.stringify([report,ledger,coverage,art]),/private-description|private-mirror|private-phone|private-hash/);
  t.diagnostic(`Independent SQL reconciled ${counts.eligiblePool} eligible and ${counts.workedInception} worked leads, ${counts.calling} calls, ART ${counts.timely}/${counts.measurable}; read-only scoped evidence/CSV matched.`);
 } finally {await db.close();}
});

test('Goal 7 independently reconciles verified sale ledger, half-up paisa rounding and weighted partial-period targets',async t=>{
 const f=await createKpiVerifiedFinanceFixture();const {db,id,q}=f;
 try{
  const unit=randomUUID(),customer=randomUUID();
  await q("INSERT INTO crm.customers(id,workspace_id,lead_id,full_name,assigned_team_id,assigned_agent_id) VALUES($1,$2,$3,'private-customer',$4,$5)",[customer,id.w1,id.l2,id.t2,id.b]);
  await q("INSERT INTO crm.kpi_sale_unit_identities(id,workspace_id,canonical_system,external_unit_key,registered_by,verified_by,verified_at,provenance_ref) VALUES($1,$2,'fixture','private-unit-b',$3,$4,'2024-12-01','private-unit-proof')",[unit,id.w1,id.recorder,id.admin]);
  await q("SELECT crm.kpi_record_verified_sale($1,$2,$3,$4,$5,$6,$7,$8,'2025-01-05T10:00:00Z','2025-01-06T10:00:00Z',$9,'private-credit','private-provenance',$10) AS id",[id.w1,unit,id.l2,customer,id.b,id.t2,id.recorder,id.admin,'250000.02','goal7-second-unit']);
  const amendment=(await q("SELECT crm.kpi_record_sales_target_event($1,$2,'amend','2024-12-21T10:00:00Z',$3,$4,4,4000000.00,'private-amend','goal7-target-amend') AS id",[id.w1,id.target_b,id.recorder,id.admin])).rows[0].id;
  // Only this disposable synthetic fixture's clock: emulate an amendment actually
  // recorded before the selected historical cutoff, then restore immutability.
  await q('ALTER TABLE crm.kpi_verified_sales_target_events DISABLE TRIGGER kpi_sales_target_event_immutable');
  await q("UPDATE crm.kpi_verified_sales_target_events SET recorded_at='2024-12-21T10:00:00Z' WHERE id=$1",[amendment]);
  await q('ALTER TABLE crm.kpi_verified_sales_target_events ENABLE TRIGGER kpi_sales_target_event_immutable');
  const req=endpoint(f,f.now,true);
  const stale=await getReport(req,'2025-01-01','2025-01-15');
  assert.equal(stale.totals.salesCount.status,'unavailable','new booking invalidates earlier coverage certificate');
  await q("INSERT INTO crm.kpi_sales_coverage(workspace_id,start_utc,end_utc_exclusive,complete,recorded_by,verified_by,verified_at,provenance_ref) VALUES($1,$2,$3,true,$4,$5,date_trunc('milliseconds',clock_timestamp()),'private-reconciliation')",[id.w1,f.range.startUtc,f.range.cutoffUtcExclusive,id.recorder,id.admin]);
  const report=await getReport(req,'2025-01-01','2025-01-15');
  const bounds=[id.w1,'2024-12-31T19:00:00Z','2025-01-15T19:00:00Z',f.range.asOf];
  const salesSql=String.raw`
    WITH last AS (
      SELECT DISTINCT ON(sale_id) sale_id,type,amount_pkr FROM crm.kpi_verified_sale_events
      WHERE workspace_id=$1 AND verified_at<$3::timestamptz AND effective_at<$3::timestamptz AND recorded_at<=$4::timestamptz
      ORDER BY sale_id,sequence DESC
    )
    SELECT u.legacy_id AS agent,count(*)::int AS n,sum(last.amount_pkr*100)::bigint::text AS minor
    FROM last JOIN crm.kpi_verified_sales s ON s.id=last.sale_id JOIN crm.users u ON u.id=s.credited_agent_id
    JOIN crm.kpi_verified_sale_events first ON first.sale_id=s.id AND first.sequence=1
    WHERE last.type<>'void' AND u.role_key='sales_agent' AND u.status='active' AND first.verified_at>=$2::timestamptz AND first.verified_at<$3::timestamptz GROUP BY u.legacy_id
  `;
  const targetSql=String.raw`
    WITH last AS (
      SELECT DISTINCT ON(target_id) target_id,type,quantity_target,value_target_pkr FROM crm.kpi_verified_sales_target_events
      WHERE workspace_id=$1 AND verified_at<$2::timestamptz AND recorded_at<$2::timestamptz ORDER BY target_id,sequence DESC
    )
    SELECT u.legacy_id AS agent,last.quantity_target AS qty,(last.value_target_pkr*100)::bigint::text AS minor,
      cardinality(c.working_dates) AS days,
      (SELECT count(*) FROM unnest(c.working_dates) AS d(day) WHERE d.day BETWEEN DATE '2025-01-01' AND DATE '2025-01-15')::int AS allocation
    FROM last JOIN crm.kpi_verified_sales_targets t ON t.id=last.target_id JOIN crm.users u ON u.id=t.agent_id
    JOIN crm.kpi_sales_target_calendars c ON c.id=t.calendar_id WHERE last.type<>'void' AND u.role_key='sales_agent' AND u.status='active'
  `;
  const sales=(await q(salesSql,bounds)).rows,targets=(await q(targetSql,[id.w1,bounds[2]])).rows;
  assert.equal(sales.length,2);assert.equal(targets.length,2);assert.ok(targets.every(r=>r.days===31&&r.allocation===15));
  const actual=sales.reduce((n,r)=>n+r.n,0),minor=sales.reduce((n,r)=>n+BigInt(r.minor),0n);
  const quantityNumerator=targets.reduce((n,r)=>n+BigInt(r.qty*r.allocation),0n);
  const valueNumerator=targets.reduce((n,r)=>n+BigInt(r.minor)*BigInt(r.allocation),0n),days=31n;
  const equalFraction=(f,n,d)=>assert.equal(BigInt(f.numerator)*d,n*BigInt(f.denominator));
  const rounded=(n,d)=>(n*2n+d)/(d*2n),near=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,`${a} != ${b}`);
  const metrics=report.totals;
  assert.equal(metrics.total.status,'unavailable','historical lead state remains fail closed');
  assert.equal(metrics.salesCount.value,actual,JSON.stringify({metric:metrics.salesCount,diagnostics:report.diagnostics,availability:report.availability}));assert.equal(metrics.salesValue.value,Number(minor)/100);
  equalFraction(metrics.salesValue.exactMinor,minor,1n);equalFraction(metrics.averageSale.exactMinor,minor,BigInt(actual));
  assert.equal(metrics.averageSale.value,Number(rounded(minor,BigInt(actual)))/100);
  equalFraction(metrics.targetQty.exact,quantityNumerator,days);equalFraction(metrics.targetValue.exactMinor,valueNumerator,days);
  near(metrics.targetQty.value,Number(quantityNumerator)/Number(days));
  assert.equal(metrics.targetValue.value,Number(rounded(valueNumerator,days))/100);
  near(metrics.targetQtyPct.value,100*actual*Number(days)/Number(quantityNumerator));
  near(metrics.targetValuePct.value,100*Number(minor)*Number(days)/Number(valueNumerator));
  assert.equal(metrics.targetAchieved.value,'Below target');
  for(const {agent,qty,minor:targetMinor,allocation} of targets){
   const scoped=await getReport(req,'2025-01-01','2025-01-15',agent),a=sales.find(s=>s.agent===agent);
   assert.equal(scoped.totals.salesCount.value,a?.n??0);
   equalFraction(scoped.totals.targetQty.exact,BigInt(qty*allocation),days);
   near(scoped.totals.targetQtyPct.value,100*(a?.n??0)*Number(days)/(qty*allocation));
   near(scoped.totals.targetValuePct.value,100*Number(a?.minor??0)*Number(days)/(Number(targetMinor)*allocation));
  }
  const mean=report.rows.filter(r=>targets.some(t=>t.agent===r.agentId)).reduce((sum,r)=>sum+r.metrics.targetQtyPct.value,0)/targets.length;
  assert.ok(mean>0);assert.notEqual(metrics.targetQtyPct.value,mean,'company % is weighted, not arithmetic mean');
  assert.equal(report.charts.trend.reduce((sum,row)=>sum+row.metrics.salesCount,0),actual);
  const ev=await drill(req,report,'salesValue');assert.equal(ev.total,actual);assert.equal(ev.records.reduce((n,r)=>n+BigInt(Math.round(Number(r.amountPkr)*100)),0n),minor);
  verifyCsv(await req('/api/reports/kpi/export','POST',{snapshotId:report.snapshotId}),report);
  assert.doesNotMatch(JSON.stringify([report,ev]),/99999999\.99|private-credit|private-provenance|private-unit/);
  t.diagnostic(`Independent SQL reconciled ${actual} verified sales, PKR ${Number(minor)/100}, ${quantityNumerator}/${days} prorated target units, exact weighted ratios and CSV.`);
 }finally{await db.close();}
});
