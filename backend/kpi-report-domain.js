
'use strict';
const {parseExactPkr}=require('./verified-sales-ledger-domain');
const {calculateTargetAchievement}=require('./verified-sales-target-domain');
const {projectAssignmentEpochs,buildAssignmentResponseFacts,summarizeAssignmentResponses}=require('./lead-response-accountability');

// KPI-only read model. Inputs are already workspace/authorization scoped by the repository.
// No reads, mutations, fabricated historical values, or sample records are performed here.
// Public/visible columns (including CSV) are intentionally a subset of the
// calculated/evidenced metrics. Keep underlying facts for reconciliation, charts
// and formula dependencies without displaying duplicate or unclassified columns.
const KPI_GROUPS = Object.freeze([
 {id:'leads',title:'Leads',metrics:['total','assigned','worked','workedPct','art','overdue','lost']},
 {id:'calls',title:'Calls',metrics:['calling','connected','attemptCalls']},
 {id:'meetings',title:'Meetings',metrics:['totalMeeting','done','attemptMeeting','company','outside','video','scheduled','meetClient']},
 {id:'messages',title:'Messages',metrics:['messageTotal','whatsapp','sms','email','catalogue']},
 {id:'followups',title:'Follow-ups',metrics:['nextTasks','followupScheduled','openNext','overdueTasks']},
 {id:'sales',title:'Closed Won',metrics:['salesCount','salesValue','targetQty','targetValue','targetQtyPct','targetValuePct','targetAchieved']}
].map(group=>Object.freeze({...group,metrics:Object.freeze(group.metrics)})));
const metric = (label,desc,format='count') => Object.freeze({label,desc,format});
const KPI_METRICS=Object.freeze({
 total:metric('Total Leads','Unique leads through the selected end date, by owner at the cutoff, including Not Interested.'),
 assigned:metric('Assigned Leads','Leads assigned through the selected end date.'),
 worked:metric('Worked Leads','Assigned leads with a recorded sales action through the selected end date.'),
 eligiblePool:metric('Leads excluding Not Interested','Total leads excluding Not Interested and legacy Closed Lost through the selected end date.'),
 workedInception:metric('Worked leads excluding Not Interested','Leads with a recorded sales action, excluding Not Interested.'),
 workedPct:metric('% Lead Worked','Worked leads excluding Not Interested divided by all leads excluding Not Interested, multiplied by 100.','percent'),
 art:metric('ART % on New Leads','First qualifying action within 24h of receipt divided by measurable first actions in assigned intake; unworked excluded.','percent'),
 overdue:metric('Overdue','Distinct open leads with their latest unresolved next task past its due time.'),
 lost:metric('Not Interested','Distinct opportunities transitioned to canonical Not Interested during the period.'),
 calling:metric('Total Call','All performed logged calls in the period, once per activity.'),
 connected:metric('Answered','Explicit answered call state or recognized answered outcome.'),
 attemptCalls:metric('Not Answered','Explicit unanswered state or recognized failed connection outcome.'),
 initialCall:metric('Initial Attempt','Explicit initial-attempt purpose, regardless of connection.'),
 followupCall:metric('Follow-up Call','Explicit follow-up call purpose, regardless of connection.'),
 unknownCall:metric('Unclassified Outcome','Calls lacking a reliable connection outcome.'),
 unknownPurpose:metric('Unclassified Purpose','Calls lacking a reliable initial/follow-up purpose.'),
 totalMeeting:metric('Total Meetings','All performed meeting tasks, including unknown outcomes.'),
 done:metric('Done','Completed performed meetings.'),
 attemptMeeting:metric('Attempt','Performed meeting attempts.'),
 company:metric('Company','Completed company or on-site meetings.'),
 outside:metric('Outside','Completed outside meetings.'),
 video:metric('Video Meeting','Completed video meetings.'),
 scheduled:metric('Meeting Scheduled','Arrange Meeting next-task scheduling events, not performed meetings.'),
 meetClient:metric('Meet Client','Meet Client next-task scheduling events, not performed meetings.'),
 meetingUnknownOutcome:metric('Unclassified Outcome','Performed meetings without a recognized Done/Attempt outcome.'),
 meetingUnknownMode:metric('Unclassified Mode','Completed meetings without a recognized mode.'),
 messageTotal:metric('Total Messages','All performed logged messages once per activity.'),
 whatsapp:metric('WhatsApp','Explicit WhatsApp channel.'),
 sms:metric('SMS','Explicit SMS channel.'),
 email:metric('Email','Explicit email channel.'),
 catalogue:metric('Catalogue','Explicit catalogue-sharing channel.'),
 messageReply:metric('Replied / Details','Recorded customer reply or request for details.'),
 messageFail:metric('Failed / Not Delivered','Recorded failure, delivery failure, bounce or not delivered.'),
 messageOther:metric('Sent / Other','Recognized sent/shared/delivered/read/opened/no reply outcomes.'),
 messageUnknownChannel:metric('Unclassified Channel','Unknown message channel.'),
 messageUnknownOutcome:metric('Unclassified Outcome','Unknown message delivery/response outcome.'),
 nextTasks:metric('Total Next Tasks','Distinct new schedule events, not performed activities.'),
 followupScheduled:metric('Follow-up Scheduled','Explicit Follow-up next-task scheduling events.'),
 callScheduled:metric('Call Scheduled','Explicit planned Call next-task scheduling events.'),
 messageScheduled:metric('Message Scheduled','Explicit planned Message next-task scheduling events.'),
 otherNext:metric('Other / Unclassified','Schedules with unclassified action/channel.'),
 openNext:metric('Pending Tasks','Distinct canonical latest unresolved scheduled next tasks at the cutoff; one active next task per open lead.'),
 overdueTasks:metric('Overdue Tasks','Canonical latest unresolved next tasks past their due time; the active queue has one task per open lead.'),
 won:metric('Closed Won','Distinct opportunities transitioned to Closed Won during period; separate from financial sales.'),
 salesCount:metric('No. of Sales','Distinct verified noncancelled unit sale transactions first independently approved in the period.'),
 salesValue:metric('Value of Sales (PKR)','Agreed PKR value of verified noncancelled sales.','money'),
 averageSale:metric('Avg. Sale Value (PKR)','Verified sale value divided by sale count, rounded once to PKR cents.','money'),
 targetQty:metric('Target Sales (No.)','Verified configured quantity target prorated over selected working days.','decimal'),
 targetValue:metric('Target Value (PKR)','Verified configured sales value target prorated over selected working days.','money'),
 targetQtyPct:metric('Target % (Sales)','Verified sale count divided by matched quantity target, uncapped.','percent'),
 targetValuePct:metric('Target % (Value)','Verified sale value divided by matched monetary target, uncapped.','percent'),
 targetAchieved:metric('Target Achieved','Achieved only when both applicable quantity and value targets are met.','status')
});
// All internal metrics, including hidden dependencies and audit counters.
const KEYS=Object.freeze(Object.keys(KPI_METRICS));
const LEAD_KEYS=['total','assigned','worked','eligiblePool','workedInception','workedPct','art'];
const WORK_KEYS=['worked','workedInception','workedPct','art'];
const ACTIVITY_KEYS=['calling','connected','attemptCalls','initialCall','followupCall','unknownCall','unknownPurpose','totalMeeting','done','attemptMeeting','company','outside','video','meetingUnknownOutcome','meetingUnknownMode','messageTotal','whatsapp','sms','email','catalogue','messageReply','messageFail','messageOther','messageUnknownChannel','messageUnknownOutcome'];
const PLAN_KEYS=['scheduled','meetClient','nextTasks','followupScheduled','callScheduled','messageScheduled','otherNext'];
const SALES_KEYS=['salesCount','salesValue','averageSale'];
const TARGET_KEYS=['targetQty','targetValue','targetQtyPct','targetValuePct','targetAchieved'];
const TREND_KEYS=['calling','connected','done','attemptMeeting','messageTotal','followupScheduled','won','salesCount'];
const UNASSIGNED='unassigned', DAY=86400000, HOUR=3600000, TIMEZONE='Asia/Karachi';
const ISO_DAY=/^\d{4}-\d{2}-\d{2}$/;
const norm = value=>typeof value==='string'?value.trim().toLowerCase().replace(/[\s_-]+/g,' '):'';
const id = val=> val==null||val===''?null:String(val);
const parseTime=value=> {if(value==null||value==='')return null; const t=value instanceof Date?value.getTime():typeof value==='number'?value:Date.parse(value); return Number.isFinite(t)?t:null;};
const iso=t=>new Date(t).toISOString();
const dateFormatter=new Intl.DateTimeFormat('en-CA',{timeZone:TIMEZONE,year:'numeric',month:'2-digit',day:'2-digit'});
const dateOnly=t=>dateFormatter.format(new Date(t));
const addDays=(value,n)=>iso(Date.parse(value+'T00:00:00Z')+n*DAY).slice(0,10);
function strictDay(value) {
 if(!ISO_DAY.test(String(value||''))) return false;
 const t=Date.parse(value+'T00:00:00Z');
 return Number.isFinite(t)&&iso(t).slice(0,10)===value;
}
function badRange(message, field='dateRange') {
 const error=new Error(message); error.code='KPI_FILTER_INVALID';error.field=field;throw error;
}
function parseKpiRange(filters={},serverNow=new Date()) {
 const now=parseTime(serverNow),requestedAsOf=filters.asOf==null?now:parseTime(filters.asOf);
 if(now==null||requestedAsOf==null)badRange('Invalid report snapshot time','asOf');
 // Server must supply filter asOf; defensive clamp to server clock.
 const asOf=Math.min(now,requestedAsOf), today=dateOnly(asOf), range=filters.dateRange||(filters.startDate||filters.endDate?'custom':'this_month');
 const presets=['today','yesterday','this_week','this_month','last_month','custom'];
 if(!presets.includes(range))badRange('Unknown KPI date range');
 let startDate=today,endDate=today;
 if(range==='yesterday')startDate=endDate=addDays(today,-1);
 else if(range==='this_week')startDate=addDays(today,-((new Date(today+'T00:00:00Z').getUTCDay()+6)%7));
 else if(range==='this_month')startDate=today.slice(0,7)+'-01';
 else if(range==='last_month'){endDate=addDays(today.slice(0,7)+'-01',-1);startDate=endDate.slice(0,7)+'-01';}
 else if(range==='custom'){
  startDate=filters.startDate;endDate=filters.endDate;
  if(!strictDay(startDate))badRange('A real start date (YYYY-MM-DD) is required','startDate');
  if(!strictDay(endDate))badRange('A real end date (YYYY-MM-DD) is required','endDate');
 }
 if(startDate>endDate)badRange('End date must not precede start date','endDate');
 if(endDate>today)badRange('KPI Report cannot use future dates','endDate');
 const start=Date.parse(startDate+'T00:00:00+05:00'),end=Date.parse(addDays(endDate,1)+'T00:00:00+05:00');
 if((end-start)/DAY>366)badRange('KPI activity period may span at most 366 days','endDate');
 const cutoff=Math.min(asOf,end);
 return {dateRange:range,startDate,endDate,startUtc:iso(start),endUtcExclusive:iso(end),asOf:iso(asOf),cutoffUtcExclusive:iso(cutoff),timezone:TIMEZONE};
}
const isNI=s=>['not interested','closed lost','not interested client','closed lost / not interested client'].includes(norm(s));
const isWon=s=>['closed won','won'].includes(norm(s));
const metaFor=e=>{if(!e?.metadata)return {};if(typeof e.metadata==='object'&&!Array.isArray(e.metadata))return e.metadata;try{const m=JSON.parse(e.metadata);return m&&typeof m==='object'&&!Array.isArray(m)?m:{};}catch{return {};}};
function pickType(raw){
 const x=norm(raw);
 if(['call','phone','phone call','answered call','call attempt'].includes(x))return 'call';
 if(['message','whatsapp','sms','email','catalogue','catalog','catalogue sent','catalogue shared'].includes(x))return 'message';
 if(['meeting','meet client','company meeting','outside meeting','video meeting','site visit','client visit','outdoor visit','company visit','visit completed'].includes(x))return 'meeting';
 if(['follow up','follow ups','customer contacted','payment plan follow up','follow up completed','payment plan discussion'].includes(x))return 'followup';
 return null;
}
function classifyPerformed(e){
 const m=metaFor(e),raw=e.type??e.activity_type??e.activityType,activity=norm(raw);
 // Explicit administrative/scheduling rows are never performed work. Combined recent/next
 // activities have their actual recent type in task_type and their schedule in a separate projection.
 if(m.terminal_status||e.terminalStatus||['closed won','not interested','closed lost'].includes(activity))return null;
 if(/\b(profile created|lead created|assigned|reassigned|tags? updated|status changed|status updated|imported|synced|note added|scheduled|reminder|booking|duplicate webhook received)\b/.test(activity)||
   /^(?:follow up|followup) (?:created|updated|combined|rescheduled|cancelled|canceled|missed|overdue|due|deleted|restored)$/.test(activity)||
   /^(?:lead|customer) (?:updated|imported|merged|deleted)$/.test(activity))return null;
 const task=pickType(m.task_type??e.taskType??raw);
 const action=norm(m.task_action??e.action),sub=norm(m.task_subtype??e.subtype),out=norm(m.task_outcome??e.outcome??m.outcome);
 if(task==='meeting'&&(action==='arrange meeting'||['arrange meeting','not interested client'].includes(sub)||isNI(out)||['rescheduled','cancelled','canceled'].includes(out)))return null;
 return task;
}
const ANSWERED=new Set(['connected','interested','needs more details','requested site visit','asked to call later','payment plan discussion','not interested']);
const ATTEMPTED=new Set(['not answered','no answer','busy','wrong number','phone switched off','call rejected']);
function callOutcomeKey(e,m){
 const state=norm(e.state??e.callState??m.call_state??m.task_state??m.task_subtype),out=norm(e.outcome??m.task_outcome??m.outcome);
 if(['answered','connected'].includes(state))return 'connected';
 if(['not answered','unanswered'].includes(state))return 'attemptCalls';
 if(ANSWERED.has(out))return 'connected';
 if(ATTEMPTED.has(out))return 'attemptCalls';
 return 'unknownCall';
}
function callPurposeKey(e,m){
 const p=norm(e.purpose??m.task_purpose??m.call_purpose);
 // task_action/subtype can carry historical explicit purpose only when the value itself is one of these terms.
 const explicit=[p,norm(m.task_action),norm(m.task_subtype)];
 if(explicit.some(v=>['initial attempt','initial call'].includes(v)))return 'initialCall';
 if(explicit.some(v=>['follow up call','follow up'].includes(v)))return 'followupCall';
 return 'unknownPurpose';
}
function meetingModeKey(e,m){
 const v=norm(e.mode??m.task_subtype);
 if(['company','company meeting','company/site visit','on site','onsite'].includes(v))return 'company';
 if(['outside','outdoor','outdoor visit'].includes(v))return 'outside';
 if(['video','video meeting','video call','online meeting'].includes(v))return 'video';
 return 'meetingUnknownMode';
}
function messageChannelKey(e,m){
 const raw=norm(e.channel??m.task_channel??m.task_subtype??m.task_type??e.type);
 if(['catalog','catalogue sent','catalogue shared'].includes(raw)) return 'catalogue';
 return ['whatsapp','sms','email','catalogue'].includes(raw)?raw:'messageUnknownChannel';
}
function messageOutcomeKey(e,m){
 const v=norm(e.outcome??m.task_outcome??m.outcome);
 if(['customer replied','customer requested details','replied','requested details'].includes(v))return 'messageReply';
 if(['failed','delivery failed','bounced','not delivered'].includes(v))return 'messageFail';
 if(['sent','delivered','read','opened','no reply','sent/shared','shared'].includes(v))return 'messageOther';
 return 'messageUnknownOutcome';
}
function planKey(p){
 const m=metaFor(p),sub=norm(p.subtype??m.next_task_subtype??m.task_subtype),raw=norm(p.type??m.next_task_action??m.next_task_type??m.task_type),v=sub||raw;
 if(isNI(v)||isWon(v)||isNI(raw)||isWon(raw))return null;
 if(['meeting scheduled','arrange meeting','booking follow up'].includes(v))return 'scheduled';
 if(['meet client','client meeting'].includes(v))return 'meetClient';
 if(['follow up','follow ups','followup'].includes(v))return 'followupScheduled';
 if(['call','call scheduled'].includes(v)||pickType(raw)==='call')return 'callScheduled';
 if(['message','message scheduled'].includes(v)||pickType(raw)==='message')return 'messageScheduled';
 return 'otherNext';
}
function canonicalRows(rows,keyFn) {
 const seen=new Set(),result=[];
 for(const row of rows||[]){const key=keyFn(row);if(key==null||seen.has(key))continue;seen.add(key);result.push(row);}
 return result;
}
const eventId=e=>id(e.workEventId??e.work_event_id)?'work:'+id(e.workEventId??e.work_event_id):id(e.id)?'activity:'+String(e.source??'lead')+':'+id(e.id):null;
const planId=p=>id(p.scheduleId??p.id);
const eventTime=e=>parseTime(e.at??e.occurredAt??e.created_at);
const leadId=e=>id(e.leadId??e.lead_id);
const actorId=e=>id(e.actorId??e.actor_id);
const ownerId=l=>id(l.ownerId??l.owner_id??l.assigned_agent_id)??UNASSIGNED;
const sortByTime=(a,b)=> (eventTime(a)??-Infinity)-(eventTime(b)??-Infinity)||String(a.id??'').localeCompare(String(b.id??''));
const withTime=(a,b)=>eventTime(a)<b;
function stateAt(lead,time,{current=false,complete=false}={}){
 if(current)return {ownerId:ownerId(lead),status:lead.status??null,known:lead.status!=null};
 if(!complete||lead.historyComplete===false)return {ownerId:null,status:null,known:false};
 let owner=Object.hasOwn(lead,'initialOwnerId')?id(lead.initialOwnerId)??UNASSIGNED:null;
 let status=lead.initialStatus??null;
 const assignmentHistory=[...(lead.assignments||[])].filter(e=>eventTime(e)!=null).sort(sortByTime);
 const statusHistory=[...(lead.statuses||[])].filter(e=>eventTime(e)!=null).sort(sortByTime);
 if(owner===null && assignmentHistory.length===0)owner=ownerId(lead);
 if(status===null && statusHistory.length===0)status=lead.status??null;
 // Complete histories can explicitly carry the preceding state of the first change.
 if(owner===null&&assignmentHistory[0]&&Object.hasOwn(assignmentHistory[0],'fromOwnerId'))owner=id(assignmentHistory[0].fromOwnerId)??UNASSIGNED;
 if(status===null&&statusHistory[0])status=statusHistory[0].fromStatus??null;
 for(const a of assignmentHistory)if(withTime(a,time))owner=id(a.ownerId??a.toOwnerId)??UNASSIGNED;
 for(const s of statusHistory)if(withTime(s,time))status=s.status??s.toStatus??null;
 return {ownerId:owner,status,known:owner!==null&&status!==null};
}
const available=(value,extras={})=>({value,status:'available',...extras});
const unavailable=reason=>({value:null,status:'unavailable',reason});
const na=(reason,extras={})=>({value:null,status:'na',reason,...extras});
const partial=(value,reason,extras={})=>({value,status:'partial',reason,...extras});
const pct=(n,d)=>d>0?100*n/d:null;
function ratio(n,d){
 if(n.status==='unavailable'||d.status==='unavailable')return unavailable(n.reason||d.reason||'Source unavailable');
 if(n.status==='partial'||d.status==='partial')return partial(null,'Incomplete numerator or denominator');
 if(n.value==null||d.value==null||d.value<=0)return na('No denominator',{numerator:n.value,denominator:d.value});
 return available(pct(n.value,d.value),{numerator:n.value,denominator:d.value});
}
function moneyMinor(value){
 const s=typeof value==='number'?String(value):typeof value==='string'?value:'';
 if(!/^\d+(?:\.\d{1,2})?$/.test(s))return null;
 const [whole,dec='']=s.split('.');
 try{return BigInt(whole)*100n+BigInt((dec+'00').slice(0,2));}catch{return null;}
}
function moneyNumber(minor){
 if(minor==null||minor>BigInt(Number.MAX_SAFE_INTEGER))return null;
 const value=Number(minor)/100;
 // Preserve cents through both JSON's shortest decimal and fixed-cent display.
 // Some distinct high values collapse to the same double despite safe integer cents.
 return moneyMinor(String(value))===minor&&moneyMinor(value.toFixed(2))===minor?value:null;
}
function asStateAvailability(a,k,defaultValue=true){return a[k]===undefined?defaultValue:a[k];}
function safeEvidence({id,leadId,agentId,at,category,state,amountPkr,quantity,numerator,denominator,quantityExact,amountMinorExact,periodStart,periodEnd,workingDays,allocatedWorkingDays}){
 // Return minimal record facts only. No names, free-text remarks, phone, address or email.
 const evidence={id:String(id),leadId:leadId??null,agentId,at:at==null?null:iso(at),category};
 if(state!==undefined)evidence.state=state;
 if(amountPkr!==undefined)evidence.amountPkr=amountPkr;
 if(quantity!==undefined)evidence.quantity=quantity;
 if(numerator!==undefined)evidence.numerator=numerator;
 if(denominator!==undefined)evidence.denominator=denominator;
 // Financial contribution fractions retain exact proration; the amounts and
 // quantities shown per contribution are display values, not a re-aggregation.
 if(quantityExact!==undefined)evidence.quantityExact={numerator:quantityExact.numerator,denominator:quantityExact.denominator};
 if(amountMinorExact!==undefined)evidence.amountMinorExact={numerator:amountMinorExact.numerator,denominator:amountMinorExact.denominator};
 if(periodStart!==undefined)evidence.periodStart=periodStart;
 if(periodEnd!==undefined)evidence.periodEnd=periodEnd;
 if(workingDays!==undefined)evidence.workingDays=workingDays;
 if(allocatedWorkingDays!==undefined)evidence.allocatedWorkingDays=allocatedWorkingDays;
 return evidence;
}


function buildKpiReport(facts={},filters={}) {
 const range=parseKpiRange(filters,filters.asOf??new Date());
 const cutoff=Date.parse(range.cutoffUtcExclusive),from=Date.parse(range.startUtc),current=cutoff===Date.parse(range.asOf);
 const av=facts.availability||{},diagnostics={duplicateActivities:0,unattributedActivities:0,unattributedPlans:0,unattributedTransitions:0,unknownLeadState:0,invalidTimestamps:0,unclassifiedActivities:0,invalidSales:0};
 const hasAllowed=!facts.aggregateOnly&&Array.isArray(facts.allowedAgentIds),allowed=hasAllowed?new Set(facts.allowedAgentIds.map(String)):null;
 const agents=canonicalRows(facts.agents,a=>id(a.id)).filter(a=>!allowed||allowed.has(String(a.id))).map(a=>({id:String(a.id),name:String(a.name??a.fullName??a.id),teamId:id(a.teamId)}));
 const includeUnassigned=hasAllowed?allowed.has(UNASSIGNED):facts.aggregateOnly===true||facts.includeUnassigned===true||agents.some(a=>a.id===UNASSIGNED);
 if(includeUnassigned&&!agents.some(a=>a.id===UNASSIGNED))agents.push({id:UNASSIGNED,name:'Unassigned',teamId:null});
 if(!includeUnassigned){const i=agents.findIndex(a=>a.id===UNASSIGNED);if(i>=0)agents.splice(i,1);}
 const selectedIds=Array.isArray(filters.agentIds)&&filters.agentIds.length?new Set(filters.agentIds.map(String)):null;
 const selected=agents.filter(a=>!selectedIds||selectedIds.has(a.id)||selectedIds.has('all'));
 const byAgent=new Map(selected.map(a=>[a.id,{...a,records:Object.fromEntries(KEYS.map(k=>[k,[]])),flags:new Map()}]));
 const selectedSet=new Set(selected.map(a=>a.id));
 const authorizedSet=new Set(agents.map(a=>a.id));
 const allRecords=Object.fromEntries(KEYS.map(k=>[k,[]]));
 const flags=new Map(),perLead=new Map(),work=new Map();
 function flag(keys,status,reason,agent=null){
  const priority={partial:1,unavailable:2}, M=agent?byAgent.get(agent)?.flags:flags;
  if(!M)return;
  for(const k of keys){if(!M.has(k)||priority[status]>priority[M.get(k).status])M.set(k,{status,reason});}
 }
 function flagAvailability(keys,v,reason){if(v===false||v==='unavailable')flag(keys,'unavailable',reason);else if(v==='partial')flag(keys,'partial',reason);}
 const leadStateAvailable=current?asStateAvailability(av,'currentLeadState',true):asStateAvailability(av,'historicalLeadState',false);
 flagAvailability(LEAD_KEYS,leadStateAvailable,'Lead ownership/status history is unavailable or incomplete for this cutoff');
 flagAvailability(ACTIVITY_KEYS,asStateAvailability(av,'events',Array.isArray(facts.events)),'Performed activity source is unavailable or incomplete');
 // Activity credits are actor-scoped; lead work coverage is based on the
 // canonical events of permitted leads. A repository can attest completeness
 // for lead work independently of completeness of the actor activity history.
 flagAvailability(WORK_KEYS,asStateAvailability(av,'workEvents',asStateAvailability(av,'events',Array.isArray(facts.events))),'Qualifying activity history is unavailable or incomplete');
 flagAvailability(PLAN_KEYS,asStateAvailability(av,'plans',Array.isArray(facts.plans)),'Scheduling event history is unavailable or incomplete');
 const pendingAvailable=current?asStateAvailability(av,'currentPending',Array.isArray(facts.currentPlans)||av.historicalPending===true):asStateAvailability(av,'historicalPending',false);
 flagAvailability(['openNext','overdue','overdueTasks'],pendingAvailable,'Latest pending-task history unavailable or incomplete at the cutoff');
 flagAvailability(['openNext','overdue','overdueTasks'],leadStateAvailable,'Lead lifecycle/ownership history unavailable or incomplete at the cutoff');
 flagAvailability(['lost','won'],asStateAvailability(av,'transitions',Array.isArray(facts.transitions)),'Terminal transition attribution/history unavailable or incomplete');
 // Defense in depth: an aggregate-only scope (e.g. HR) never receives any
 // financial output, even when supplied financial facts.
 flagAvailability(SALES_KEYS,facts.aggregateOnly===true?false:asStateAvailability(av,'sales',false),'Verified sales ledger is unavailable or incomplete');
 flagAvailability(TARGET_KEYS,facts.aggregateOnly===true?false:asStateAvailability(av,'targets',false),'Verified sales targets are unavailable or incomplete');
 function add(agent,key,record){
  if(!selectedSet.has(agent))return;
  const entry=safeEvidence({...record,agentId:agent});byAgent.get(agent).records[key].push(entry);allRecords[key].push(entry);
 }
 function relevantLead(idValue){return idValue!==null&&perLead.has(idValue);}
 const leads=canonicalRows(facts.leads,l=>id(l.id));
 for(const l of leads){
  const lid=id(l.id),created=parseTime(l.createdAt??l.created_at??l.receivedAt??l.received_at);
  if(created===null){diagnostics.invalidTimestamps++;flag(LEAD_KEYS,'partial','Some lead creation times are invalid');continue;}
  if(created>=cutoff)continue;
  const state=stateAt(l,cutoff,{current,complete:av.historicalLeadState===true||l.historyComplete===true});
  perLead.set(lid,{lead:l,created,state,received:parseTime(l.receivedAt??l.received_at??l.createdAt??l.created_at)});
 }
 const allEvents=facts.events||[];
 const events=canonicalRows(allEvents.filter(e=>classifyPerformed(e)),eventId).sort(sortByTime);
 diagnostics.duplicateActivities=allEvents.filter(e=>classifyPerformed(e)&&eventId(e)!==null).length-events.length;
 diagnostics.unclassifiedActivities=allEvents.filter(e=>leadId(e)&&!classifyPerformed(e)&&!metaFor(e).terminal_status).length;
 for(const e of events){
  const type=classifyPerformed(e);
  if(!type){if(leadId(e)&&!metaFor(e).terminal_status)diagnostics.unclassifiedActivities++;continue;}
  const at=eventTime(e),lid=leadId(e),actor=actorId(e);
  if(at===null){diagnostics.invalidTimestamps++;flag(ACTIVITY_KEYS,'partial','Some activity timestamps are invalid');flag(WORK_KEYS,'partial','Some qualifying activity timestamps are invalid');continue;}
  if(at>=cutoff||!relevantLead(lid))continue;
  const created=perLead.get(lid).created;
  if(at<created){diagnostics.invalidTimestamps++;flag(WORK_KEYS,'partial','Qualifying action predates lead receipt/creation');continue;}
  if(!work.has(lid))work.set(lid,{at,id:eventId(e),actor});
  if(at<from||type==='followup')continue;
  if(!actor||!authorizedSet.has(actor)){
   // Unknown/out-of-scope attribution is never forced onto an assigned agent.
   if(!actor){diagnostics.unattributedActivities++;flag(ACTIVITY_KEYS,'partial','Some activities lack a recorded actor');}
   continue;
  }
  if(!selectedSet.has(actor))continue;
  const m=metaFor(e),entry={id:eventId(e),leadId:lid,at,category:type};
  if(type==='call'){
   const result=callOutcomeKey(e,m),purpose=callPurposeKey(e,m);
   add(actor,'calling',entry);add(actor,result,{...entry,state:result});add(actor,purpose,{...entry,state:purpose});
  }else if(type==='meeting'){
   add(actor,'totalMeeting',entry);
   const out=norm(e.outcome??m.task_outcome??m.outcome);
   if(['done','visit completed','completed'].includes(out)){
    add(actor,'done',entry);const mode=meetingModeKey(e,m);add(actor,mode,{...entry,state:mode});
   }else if(['attempt','customer unavailable','customer no show'].includes(out))add(actor,'attemptMeeting',entry);
   else add(actor,'meetingUnknownOutcome',entry);
  }else if(type==='message'){
   add(actor,'messageTotal',entry);const channel=messageChannelKey(e,m),outcome=messageOutcomeKey(e,m);
   add(actor,channel,{...entry,state:channel});add(actor,outcome,{...entry,state:outcome});
  }
 }
 for(const [lid,{lead,created,state,received}] of perLead){
  if(!state.known){diagnostics.unknownLeadState++;flag(LEAD_KEYS,'partial','Some historical lead states are not proven');continue;}
  const agent=state.ownerId,worked=work.get(lid),eligible=!isNI(state.status);
  if(!selectedSet.has(agent))continue;
  if(current&&lead.stateIncomplete){
   flag([...LEAD_KEYS,'openNext','overdue','overdueTasks'],'partial','Some lead status or cutoff records are incomplete',agent);
  }
  // Not Interested tags have already been canonicalized by the repository.
  // Other terminal-tag conflicts affect the open queue, not the count of
  // owned leads or the percentage whose denominator excludes only Not Interested.
  if(current&&lead.terminalTagConflict){
   flag(['openNext','overdue','overdueTasks'],'partial','Some terminal tags conflict with the recorded lead status',agent);
  }
  const entry={id:lid,leadId:lid,at:created,category:'lead',state:isNI(state.status)?'notInterested':isWon(state.status)?'closedWon':'eligible'};
  if(eligible){
   add(agent,'eligiblePool',entry);
   add(agent,'workedPct',{...entry,numerator:Boolean(worked),denominator:true});
   if(worked)add(agent,'workedInception',{...entry,at:worked.at});
  }
  // Lead totals describe the full owned pool through the selected end date.
  // The start date applies to activity and new-lead response time.
  add(agent,'total',entry);
  if(agent===UNASSIGNED)continue;
  add(agent,'assigned',entry);
  if(worked)add(agent,'worked',{...entry,at:worked.at});
  if(created<from)continue;
  const measurable=!!worked&&received!=null&&worked.at>=received;
  add(agent,'art',{...entry,at:worked?.at??created,state:measurable?(worked.at-received<=24*HOUR?'within24h':'over24h'):worked?'invalidReceipt':'unworked',numerator:measurable&&worked.at-received<=24*HOUR,denominator:measurable});
  if(worked&&!measurable)diagnostics.invalidTimestamps++;
 }
 // Distinct opportunity/status transition, first event in the period is the deterministic
 // attribution for repeat transitions of the SAME terminal status. A reopened lead can transition again.
 const terminalSeen=new Set();
 for(const t of [...(facts.transitions||[])].sort(sortByTime)){
  const at=eventTime(t),lid=leadId(t),key=isNI(t.status??t.toStatus)?'lost':isWon(t.status??t.toStatus)?'won':null;
  if(!key||!relevantLead(lid)||at===null||at>=cutoff||at<from)continue;
  const semantic=key+':'+lid;
  if(terminalSeen.has(semantic))continue;terminalSeen.add(semantic);
  let agent=Object.hasOwn(t,'ownerId')?id(t.ownerId)??UNASSIGNED:null;
  if(!agent&&av.historicalLeadState===true){
   const state=stateAt(perLead.get(lid).lead,at+1,{complete:true});
   if(state.known)agent=state.ownerId;
  }
  if(agent===null){diagnostics.unattributedTransitions++;flag([key],'partial','Some terminal transitions lack provable owner-at-event');continue;}
  add(agent,key,{id:id(t.id)||semantic,leadId:lid,at,category:'terminalTransition',state:key});
 }
 const plans=canonicalRows(facts.plans,planId);
 for(const p of plans){
  const at=eventTime(p),lid=leadId(p),key=planKey(p);
  if(!key||!relevantLead(lid)||at===null||at>=cutoff||at<from)continue;
  const agent=actorId(p);
  if(!agent){diagnostics.unattributedPlans++;flag(PLAN_KEYS,'partial','Some schedules lack a recorded scheduler');continue;}
  const entry={id:planId(p),leadId:lid,at,category:'schedule',state:key};
  add(agent,'nextTasks',entry);add(agent,key,entry);
 }
 // The live queue is distinct from historical schedule creation events. For a historical
 // cutoff, choose the latest plan globally before agent filtering; resolved/replaced/closed
 // or terminal leads cannot reappear under an old plan. No due timestamps are invented.
 const latest=new Map();
 const pendingSource=current&&Array.isArray(facts.currentPlans)?facts.currentPlans:plans;
 if(pendingAvailable!==false&&pendingAvailable!=='unavailable'&&leadStateAvailable!==false&&leadStateAvailable!=='unavailable'){
  for(const p of canonicalRows(pendingSource,planId).sort(sortByTime)){
   const at=eventTime(p),lid=leadId(p);
   if(!relevantLead(lid)||at===null||at>=cutoff)continue;
   latest.set(lid,p);
  }
  for(const [lid,p] of latest){
   const st=perLead.get(lid).state;
   if(!st.known){flag(['openNext','overdue','overdueTasks'],'partial','Some latest task owners/statuses cannot be proven');continue;}
   if(isNI(st.status)||isWon(st.status)||!planKey(p))continue;
   const resolvedAt=parseTime(p.completedAt??p.resolvedAt),cancelledAt=parseTime(p.cancelledAt??p.canceledAt);
   // Explicit snapshot statuses are sufficient for live, NEVER applied retroactively to history.
   if(resolvedAt!==null&&resolvedAt<cutoff||cancelledAt!==null&&cancelledAt<cutoff||
      current&&['completed','resolved','cancelled','canceled','closed','deleted'].includes(norm(p.status)))continue;
   const due=parseTime(p.dueAt??p.due_at);
   if(due===null){flag(['overdue','overdueTasks'],'partial','Some pending next tasks lack a due timestamp');}
   const agent=st.ownerId,entry={id:planId(p),leadId:lid,at:due??eventTime(p),category:'pendingTask',state:due!=null&&due<cutoff?'overdue':'pending'};
   add(agent,'openNext',entry);
   // Latest is keyed by lead and plans are deduplicated by schedule ID, so
   // the canonical overdue schedule count equals affected distinct leads.
   // Expose separately for the Follow-ups group without counting superseded
   // or duplicate legacy rows as extra tasks.
   if(due!=null&&due<cutoff){add(agent,'overdue',entry);add(agent,'overdueTasks',entry);}
  }
 }
 const salesReady=facts.aggregateOnly!==true&&(av.sales===true||av.sales==='partial'),
  targetsReady=facts.aggregateOnly!==true&&(av.targets===true||av.targets==='partial');
 const saleMinorByAgent=new Map(),saleEvidence=new Map(),saleConflicts=new Set();
 const invalidSale=reason=>{diagnostics.invalidSales++;flag(SALES_KEYS,'partial',reason);};
 const approvedSales=[];
 if(salesReady){
  if(!Array.isArray(facts.sales))invalidSale('Verified transaction source is malformed');
  for(const s of Array.isArray(facts.sales)?facts.sales:[]){
   const saleId=id(s?.id);
   if(!saleId){invalidSale('Verified transaction lacks a stable sale ID');continue;}
   const signature=JSON.stringify([s.verified,s.status,parseTime(s.bookedAt),parseTime(s.verifiedAt),
    s.cancelledAt??s.canceledAt??null,id(s.creditedAgentId),leadId(s),typeof s.amountPkr,String(s.amountPkr)]);
   const previous=saleEvidence.get(saleId);
   if(previous&&previous.signature!==signature){saleConflicts.add(saleId);invalidSale('Conflicting verified transaction facts');}
   else if(!previous)saleEvidence.set(saleId,{s,signature});
  }
  for(const [saleId,{s}] of saleEvidence){
   if(saleConflicts.has(saleId)||s.verified===false)continue;
   const booked=parseTime(s.bookedAt),at=parseTime(s.verifiedAt),status=norm(s.status),
    cancelRaw=s.cancelledAt??s.canceledAt,cancel=parseTime(cancelRaw),agent=id(s.creditedAgentId);
   // The isolated canonical ledger projector supplies approval-day recognition,
   // explicit status and immutable credit. A raw opportunity, budget, draft, or
   // missing/invalid verification date is never silently counted as a sale.
   if(s.verified!==true||booked===null||at===null||booked>at||
      !['booked','cancelled','canceled','void'].includes(status)||
      (cancelRaw!=null&&cancel===null)||(['cancelled','canceled','void'].includes(status)&&cancel===null)||
      (cancel!==null&&cancel<booked)){invalidSale('Verified transaction has invalid approval or lifecycle history');continue;}
   if(at<from||at>=cutoff||cancel!==null&&cancel<cutoff)continue;
   if(!agent||agent===UNASSIGNED){invalidSale('Verified transaction lacks eligible credited agent');continue;}
   if(!authorizedSet.has(agent))continue;
   if(!selectedSet.has(agent))continue;
   const exact=parseExactPkr(s.amountPkr),minor=exact?.minor??null;
   if(minor===null){invalidSale('Verified transaction has invalid exact PKR value');continue;}
   saleMinorByAgent.set(agent,(saleMinorByAgent.get(agent)||0n)+minor);
   approvedSales.push({id:saleId,creditedAgentId:agent,verified:true,status:'booked',bookedAt:iso(at),verifiedAt:iso(at),amountPkr:exact.amountPkr});
   // A financial sale ID is an opaque evidence key, not a lead/customer link.
   const entry={id:saleId,leadId:null,at,category:'verifiedSale',amountPkr:exact.amountPkr,quantity:1};
   add(agent,'salesCount',entry);add(agent,'salesValue',entry);add(agent,'averageSale',entry);
  }
 }
 // The active API remains disabled by default; approved candidate facts can be projected locally.
 // Use exact allocation from explicitly approved calendar snapshots instead
 // of floating-point per-period sums, calendar repairs or duplicate first-wins.
 const knownTargetAgents=new Set(selected.filter(a=>a.id!==UNASSIGNED).map(a=>a.id));
 const publishedTargets=Array.isArray(facts.targets)?facts.targets.map(t=>t&&({
  id:id(t.id),agentId:id(t.agentId??t.ownerId),periodStart:t.periodStart??t.startDate,periodEnd:t.periodEnd??t.endDate,
  quantity:t.quantity??t.targetQty,valuePkr:t.valuePkr??t.targetValue,workingDates:t.workingDates,verified:t.verified
 })) : null;
 const targetCalculation=targetsReady&&publishedTargets?calculateTargetAchievement(publishedTargets,{
  allowedAgentIds:[...knownTargetAgents],startDate:range.startDate,endDateExclusive:addDays(range.endDate,1),asOf:range.asOf
 },approvedSales,av.sales===true):null;
 const targetRows=new Map((targetCalculation?.rows||[]).map(row=>[row.agentId,row]));
 const rationalNumber=f=>{if(!f)return null;const n=Number(f.numerator)/Number(f.denominator);return Number.isFinite(n)?n:null;};
 const displayPkr=value=>{const minor=moneyMinor(value);return moneyNumber(minor);};
 const targetPercent=(actual,exact)=>{
  const n=BigInt(exact.numerator),d=BigInt(exact.denominator);
  if(n===0n)return null;
  const value=Number(actual*100n*d)/Number(n);
  return Number.isFinite(value)?value:null;
 };
 const approvedTargetsById=new Map((publishedTargets||[]).filter(t=>t!=null).map(t=>[t.id,t]));
 if(av.targets===true)for(const c of targetCalculation?.contributions||[]){
  const quantity=rationalNumber(c.targetQtyExact);
  const plan=approvedTargetsById.get(c.id);
  if(!plan||plan.agentId!==c.agentId)continue;
  const periodStart=c.startDate,periodEnd=plan.periodEnd<addDays(targetCalculation.endDateExclusive,-1)?plan.periodEnd:addDays(targetCalculation.endDateExclusive,-1);
  const workingDays=plan.workingDates.length;
  const allocatedWorkingDays=plan.workingDates.filter(d=>d>=periodStart&&d<=periodEnd).length;
  const evidence={id:c.id,leadId:null,at:Date.parse(periodStart+'T00:00:00+05:00'),category:'verifiedTarget',
    amountPkr:c.targetValuePkr,quantity,quantityExact:c.targetQtyExact,amountMinorExact:c.targetValueMinorExact,
    periodStart,periodEnd,workingDays,allocatedWorkingDays};
  add(c.agentId,'targetQty',evidence);add(c.agentId,'targetValue',evidence);add(c.agentId,'targetAchieved',evidence);
 }
 const totalMinor=[...saleMinorByAgent.values()].reduce((sum,minor)=>sum+minor,0n);
 function metricsFor(records,localFlags,agent=null){
  const values={};
  const activeFlag=k=>{
   const global=flags.get(k),local=localFlags?.get(k);
   return global?.status==='unavailable'?global:local||global;
  };
  for(const k of KEYS){
   const f=activeFlag(k),value=records[k].length;
   values[k]=f?.status==='unavailable'?unavailable(f.reason):f?.status==='partial'?partial(SALES_KEYS.includes(k)||TARGET_KEYS.includes(k)?null:value,f.reason):available(value);
  }
  values.workedPct=ratio(values.workedInception,values.eligiblePool);
  const artQuality=activeFlag('art');
  const measurable=records.art.filter(r=>r.denominator).length,timely=records.art.filter(r=>r.numerator).length;
  const unworked=records.art.filter(r=>r.state==='unworked').length,invalid=records.art.filter(r=>r.state==='invalidReceipt').length;
  values.art=artQuality?.status==='unavailable'?unavailable(artQuality.reason):artQuality?.status==='partial'?partial(null,artQuality.reason,{numerator:timely,denominator:measurable,unworked,invalid}):measurable?available(pct(timely,measurable),{numerator:timely,denominator:measurable,unworked,invalid}):na('No measurable first actions',{numerator:0,denominator:0,unworked,invalid});
  const salesMinor=agent?saleMinorByAgent.get(agent)||0n:totalMinor,value=moneyNumber(salesMinor);
  if(values.salesValue.status!=='unavailable'){
    if(value===null)values.salesValue=unavailable('Verified sales value exceeds safe numeric representation');
    else if(values.salesValue.status==='partial')values.salesValue=partial(null,values.salesValue.reason);
    else values.salesValue=available(value,{exactMinor:{numerator:salesMinor.toString(),denominator:'1'}});
  }
  // Avoid incorrectly multiplying money by 100 as percent ratio does.
  const count=values.salesCount;
  if(values.salesValue.status==='unavailable'||count.status==='unavailable')values.averageSale=unavailable(values.salesValue.reason||count.reason);
  else if(values.salesValue.status==='partial'||count.status==='partial')values.averageSale=partial(null,'Incomplete verified sales');
  else if(!count.value)values.averageSale=na('No verified sales');
  else {
   // Compute average in exact minor units, round once (half-up) and retain
   // the exact fraction. Avoid money division through a floating-point value.
   const d=BigInt(count.value),rounded=(salesMinor*2n+d)/(d*2n),avg=moneyNumber(rounded);
   values.averageSale=avg===null?unavailable('Average sale exceeds safe numeric representation'):
    available(avg,{numerator:values.salesValue.value,denominator:count.value,exactMinor:{numerator:salesMinor.toString(),denominator:d.toString()}});
  }
  if(!targetsReady){for(const k of TARGET_KEYS)values[k]=unavailable('Verified sales targets unavailable');return values;}
  if(agent===UNASSIGNED){for(const k of TARGET_KEYS)values[k]=na('Unassigned pool is not target eligible');return values;}
  if(!targetCalculation){for(const k of TARGET_KEYS)values[k]=unavailable('Verified target source is malformed');return values;}
  if(av.targets==='partial'){for(const k of TARGET_KEYS)values[k]=partial(null,'Verified target history incomplete');return values;}
  const target=agent?targetRows.get(agent):targetCalculation.total;
  const coverage=targetCalculation.coverage;
  if(!target||target.targetQtyExact===null){
   const incomplete=agent?target?.invalid===true:coverage.configured>0&&coverage.missing>0||targetCalculation.rows.some(r=>r.invalid===true);
   for(const k of TARGET_KEYS)values[k]=incomplete?partial(null,'Incomplete verified target coverage',{coverage}):na('No complete verified target for the selected agent/period',{coverage});
   return values;
  }
  const targetQty=rationalNumber(target.targetQtyExact),targetValue=displayPkr(target.targetValuePkr);
  values.targetQty=targetQty===null?unavailable('Verified target quantity exceeds numeric representation'):available(targetQty,{exact:target.targetQtyExact,coverage});
  values.targetValue=targetValue===null?unavailable('Verified target value exceeds safe numeric representation'):available(targetValue,{exactMinor:target.targetValueMinorExact,coverage});
  const eligibleActualQty=agent?count.value:records.salesCount.filter(e=>e.agentId!==UNASSIGNED).length;
  const eligibleActualMinor=agent?salesMinor:[...saleMinorByAgent].filter(([a])=>a!==UNASSIGNED).reduce((sum,[,m])=>sum+m,0n);
  const actualValue=moneyNumber(eligibleActualMinor);
  function targetRatio(actual,display,exact,sourceAvailable,den){
   if(!sourceAvailable||den.status==='unavailable')return unavailable('Verified sales actuals unavailable/incomplete or target unrepresentable');
   const pct=targetPercent(actual,exact);
   if(BigInt(exact.numerator)===0n)return na('No denominator',{numerator:display,denominator:den.value});
   if(pct===null)return unavailable('Verified target ratio exceeds numeric representation');
   return available(pct,{numerator:display,denominator:den.value,exactDenominator:exact});
  }
  const completeSales=av.sales===true&&values.salesCount.status==='available'&&targetCalculation.actualsAvailable;
  values.targetQtyPct=targetRatio(BigInt(eligibleActualQty??0),eligibleActualQty,target.targetQtyExact,completeSales,values.targetQty);
  values.targetValuePct=targetRatio(eligibleActualMinor,actualValue,target.targetValueMinorExact,completeSales&&values.salesValue.status==='available'&&actualValue!==null,values.targetValue);
  if(values.targetQtyPct.status==='available'&&values.targetValuePct.status==='available')values.targetAchieved=available(target.targetAchieved,{numerator:eligibleActualQty,denominator:targetQty});
  else if(values.targetQtyPct.status==='unavailable'||values.targetValuePct.status==='unavailable')values.targetAchieved=unavailable('Verified sales actuals unavailable/incomplete');
  else values.targetAchieved=na('Both complete verified sales metrics and positive targets are required');
  return values;
 }
 // Additive, count-only response accountability. Do not silently repurpose
 // the approved legacy art metric or include other owners' actions.
 const responseLeads=leads.filter(l=>perLead.has(id(l.id)));
 const sourceAvailability=facts.aggregateOnly===true?false:av.responseAccountability??false;
 // Today's visibility is not the entire historical workforce; absent legacy histories cannot be attributed retrospectively.
 const responseAvailability=!current&&sourceAvailability===true?'partial':sourceAvailability;
 const responseFacts=responseAvailability===false||responseAvailability==='unavailable'?[]:
  buildAssignmentResponseFacts({
   assignments:projectAssignmentEpochs(responseLeads,{asOf:range.cutoffUtcExclusive,current}),
   events:responseLeads.flatMap(l=>Array.isArray(l.responseEvents)?l.responseEvents:[]),
   asOf:range.cutoffUtcExclusive,from:range.startUtc,allowedAgentIds:[...selectedSet],
   workEvidenceComplete:sourceAvailability===true,requireVerifiedEvents:true
  });
 const responseByAgent=new Map();
 for(const row of responseFacts){
  if(!responseByAgent.has(row.agentId))responseByAgent.set(row.agentId,[]);
  responseByAgent.get(row.agentId).push(row);
 }
 const responseAccountability=summarizeAssignmentResponses(responseFacts,{availability:responseAvailability});
 const rows=selected.map(a=>({agentId:a.id,name:a.name,teamId:a.teamId,metrics:metricsFor(byAgent.get(a.id).records,byAgent.get(a.id).flags,a.id),
   responseAccountability:summarizeAssignmentResponses(responseByAgent.get(a.id)||[],{availability:a.id===UNASSIGNED?false:responseAvailability})}));
 const totalFlags=new Map();
 for(const row of byAgent.values())for(const [key,value] of row.flags){
  if(!totalFlags.has(key)||value.status==='unavailable')totalFlags.set(key,value);
 }
 const totals=metricsFor(allRecords,totalFlags);
 // Single additive trend across period buckets; labels remain the first real PKT day of
 // each explicit interval (at most 31). Use the exact same deduplicated metric evidence.
 // Operational partial counts are KNOWN recorded events, not estimates of missing work.
 // Their series may be shown as recorded-only; partial financial facts remain hidden.
 const plotted=k=>Number.isSafeInteger(totals[k].value)&&totals[k].value>=0&&
  (totals[k].status==='available'||totals[k].status==='partial'&&!SALES_KEYS.includes(k)&&!TARGET_KEYS.includes(k));
 const dayCount=Math.floor((Date.parse(range.endDate+'T00:00:00Z')-Date.parse(range.startDate+'T00:00:00Z'))/DAY)+1;
 const bucketDays=Math.max(1,Math.ceil(dayCount/31));
 const trend=[],firstCalendarDate=Date.parse(range.startDate+'T00:00:00Z');
 for(let i=0;i<dayCount;i+=bucketDays){
  const date=addDays(range.startDate,i),endDate=addDays(range.startDate,Math.min(dayCount-1,i+bucketDays-1)),entry={
   date,endDate,label:date===endDate?date:date+' - '+endDate,metrics:Object.fromEntries(TREND_KEYS.map(k=>[k,plotted(k)?0:null]))
  };
  trend.push(entry);
 }
 for(const k of TREND_KEYS)for(const e of allRecords[k]){
  if(!plotted(k)||!e.at)continue;
  const t=parseTime(e.at),day=t===null?null:Date.parse(dateOnly(t)+'T00:00:00Z'),bucket=day===null?null:trend[Math.floor((day-firstCalendarDate)/DAY/bucketDays)];if(bucket)bucket.metrics[k]++;
 }
 // Never display a series that disagrees with the exact selected-scope count.
 // An invalid date mapping must not silently invent an unbucketed/zero count.
 for(const k of TREND_KEYS)if(plotted(k)&&trend.reduce((sum,b)=>sum+b.metrics[k],0)!==totals[k].value)for(const b of trend)b.metrics[k]=null;
 const coverage=rows.map(r=>({agentId:r.agentId,name:r.name,eligible:r.metrics.eligiblePool.value,worked:r.metrics.workedInception.value,workedPct:r.metrics.workedPct.value,status:r.metrics.workedPct.status}));
 // Evidence is internal, not a public response: API must scope/projection and page it.
 // Ratio evidence includes member rows of relevant denominators, not invented rows.
 const evidence=Object.create(null);
 function evidenceFor(records,m){
  const result=Object.fromEntries(KEYS.map(k=>[k,m[k].status==='unavailable'||m[k].status==='na'||(SALES_KEYS.includes(k)||TARGET_KEYS.includes(k))&&m[k].status!=='available'?[]:records[k]]));
  if(['available','partial'].includes(m.workedPct.status))result.workedPct=records.workedPct;
  if(['available','na','partial'].includes(m.art.status))result.art=records.art;
  const coveredAgents=new Set(records.targetQty.map(e=>e.agentId));
  for(const k of ['targetQtyPct','targetValuePct','targetAchieved'])if(m[k].status==='available')result[k]=[...records.salesCount.filter(e=>e.agentId!==UNASSIGNED&&coveredAgents.has(e.agentId)),...records.targetQty];
  return result;
 }
 evidence.all=evidenceFor(allRecords,totals);
 for(const row of rows)evidence[row.agentId]=evidenceFor(byAgent.get(row.agentId).records,row.metrics);
 // Private snapshot evidence, sourced from the very same assignment facts as
 // the count-only SLA breakdown above. Never expose it on the summary route,
 // and never reconstruct historic epochs from mutable current lead fields.
 const responseEvidence=Object.freeze(responseFacts.map(row=>Object.freeze({...row})));
 return {schemaVersion:'kpi-v1',range,agents,rows,totals,charts:{coverage,trend},diagnostics,evidence,responseAccountability,responseEvidence};
}
function getKpiEvidence(report,agentId,metricKey){
 if(!Object.hasOwn(KPI_METRICS,metricKey)||typeof agentId!=='string')return [];
 const map=report?.evidence;if(!map||!Object.hasOwn(map,agentId))return [];
 return Array.isArray(map[agentId]?.[metricKey])?map[agentId][metricKey]:[];
}
module.exports={KPI_GROUPS,KPI_METRICS,buildKpiReport,parseKpiRange,getKpiEvidence};
