'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {KPI_GROUPS,KPI_METRICS,parseKpiRange,buildKpiReport,getKpiEvidence}=require('../../../../backend/kpi-report-domain');
const approved=require('../../helpers/kpi-approved-visible');
const NOW='2026-12-21T10:00:00Z';
const filter={startDate:'2026-12-01',endDate:'2026-12-21',asOf:NOW};
const date=(d,h='12:00')=>'2026-12-'+String(d).padStart(2,'0')+'T'+h+':00Z';
const lead=(id,ownerId,createdAt,status='Contacted')=>({id,ownerId,createdAt,receivedAt:createdAt,status});
const ev=(id,leadId,actorId,at,type,metadata={})=>({id,leadId,actorId,at,type,metadata});
const plan=(id,leadId,actorId,at,type,subtype,dueAt=null)=>({id,leadId,actorId,at,type,subtype,dueAt});
const agent=(id,name)=>({id,name});
function facts(){
 return {
 agents:[agent('a','Agent A'),agent('b','Agent B'),agent('c','No leads')],allowedAgentIds:['a','b','c','unassigned'],
 leads:[
 lead('old','a','2026-11-01T09:00:00Z'),lead('l1','a',date(1,'09:00')),lead('l2','a',date(2,'09:00')),
 lead('l3','b',date(3,'09:00')),lead('l4','b',date(3,'10:00'),'Not Interested Client'),
 lead('l5','a',date(4,'09:00'),'Closed Lost'),lead('l6','b',date(5,'09:00'),'Closed Won'),
 lead('l7','b',date(20,'09:00')),lead('u',null,date(10,'09:00')),lead('future','a',date(21,'11:00'))
 ],
 events:[
 ev('old-old','old','a','2026-11-02T08:00:00Z','Call',{task_type:'Call',task_subtype:'Answered',task_purpose:'Initial Attempt'}),
 {...ev('e1','l1','b',date(1,'10:00'),'Call',{task_type:'Call',task_subtype:'Answered',task_purpose:'Initial Attempt'}),workEventId:'command-1'},
 {...ev('mirror','l1','b',date(1,'10:00'),'Call',{task_type:'Call',task_subtype:'Answered',task_purpose:'Initial Attempt'}),workEventId:'command-1'},
 ev('e2','l1','a',date(2,'12:00'),'Call',{task_subtype:'Not Answered',task_purpose:'Follow-up Call'}),
 ev('e3','l2','a',date(3,'10:00'),'Call',{task_action:'Call',task_subtype:'Initial Attempt',outcome:'Busy'}),
 ev('e4','l3','b',date(4,'08:00'),'Call',{}),
 ev('e5','l4','b',date(3,'11:00'),'Call',{task_outcome:'Not Interested'}),
 ev('e6','l5','a',date(4,'10:00'),'Meeting',{task_type:'Meeting',task_subtype:'Company',task_outcome:'Done'}),
 ev('e7','l6','b',date(5,'11:00'),'Meeting',{task_type:'Meeting',task_subtype:'Outside',task_outcome:'Done'}),
 ev('e8','l6','b',date(6,'11:00'),'Meeting',{task_type:'Meeting',task_subtype:'Video',task_outcome:'Done'}),
 ev('e9','l6','b',date(7,'11:00'),'Meeting',{task_outcome:'Done'}),
 ev('e10','l2','a',date(5,'11:00'),'Meeting',{task_outcome:'Attempt'}),
 ev('e11','l2','a',date(6,'11:00'),'Meeting',{}),
 ev('e12','l1','a',date(2,'13:00'),'Message',{task_type:'Message',task_subtype:'WhatsApp',task_outcome:'Customer Replied'}),
 ev('e13','l1','a',date(3,'13:00'),'Message',{task_subtype:'SMS',task_outcome:'Not Delivered'}),
 ev('e14','l3','b',date(5,'13:00'),'Message',{task_subtype:'Email',task_outcome:'Sent'}),
 ev('e15','l3','b',date(6,'13:00'),'Message',{task_subtype:'Catalogue',task_outcome:'Customer Requested Details'}),
 ev('e16','l3','b',date(7,'13:00'),'Message',{}),
 ev('admin','l7','b',date(20,'10:00'),'Status updated',{task_type:'Call'}),
 ev('scheduled-row','l7','b',date(20,'10:01'),'Follow-up scheduled',{task_type:'Meeting',task_outcome:'Done'}),
 ev('terminal-row','l4','b',date(4,'14:00'),'Meeting',{task_type:'Meeting',task_subtype:'Company',terminal_status:'Not Interested'}),
 ev('pre','future','b',date(21,'11:00'),'Call',{}),
 ev('boundary','l1','a',date(21,'10:00'),'Call',{})
 ],
 plans:[
 plan('p1','l1','b',date(1,'13:00'),'Meeting','Arrange Meeting'),
 plan('p2','l1','a',date(2,'13:01'),'Meeting','Meet Client'),
 plan('p3','l2','a',date(2,'12:00'),'Call','Not Answered'),
 plan('p4','l3','b',date(4,'13:00'),'Message','WhatsApp'),
 plan('p5','l7','b',date(20,'10:00'),'Meeting','Follow-up'),
 plan('p6','l2','a',date(6,'10:00'),'Other','Unknown'),
 plan('p7','l5','a',date(4,'13:00'),'Meeting','Not Interested')
 ],
 currentPlans:[
 plan('q1-old','l1','b',date(2,'07:00'),'Call',null,date(10)),
 {...plan('q1-active','l1','b',date(3,'07:00'),'Message',null,date(20)),status:'rescheduled'},
 plan('q2','l2','a',date(3,'07:00'),'Call',null,date(22)),
 plan('q3','l6','b',date(5,'07:00'),'Call',null,date(20)),
 {...plan('q4','l3','b',date(8,'07:00'),'Call',null,date(10)),completedAt:date(10)},
 plan('q5','l5','a',date(5,'07:00'),'Call',null,date(20)),
 plan('q6','l7','b',date(20,'07:00'),'Call',null,date(21,'10:00')),
 plan('q7','u','a',date(12,'07:00'),'Call',null,date(20))
 ],
 transitions:[
 {id:'t1',leadId:'l4',at:date(3,'11:01'),status:'Not Interested',ownerId:'b'},
 {id:'t1-retry',leadId:'l4',at:date(4,'11:01'),status:'Closed Lost',ownerId:'a'},
 {id:'t2',leadId:'l5',at:date(4,'11:01'),status:'Closed Lost',ownerId:'a'},
 {id:'t3',leadId:'l6',at:date(5,'16:00'),status:'Closed Won',ownerId:'b'}
 ],
 availability:{currentLeadState:true,historicalLeadState:false,currentPending:true,historicalPending:false,events:true,plans:true,transitions:true,sales:false,targets:false}
 };
}
const values=(m,keys)=>keys.map(k=>m[k].value);
const row=(r,id)=>r.rows.find(a=>a.agentId===id).metrics;
test('terminal tag conflicts only affect the relevant agent open queue',()=>{
 const f=facts();
 f.leads.find(l=>l.id==='l3').terminalTagConflict=true;
 const r=buildKpiReport(f,filter);
 assert.equal(row(r,'a').overdue.status,'available');
 assert.equal(row(r,'b').overdue.status,'partial');
 assert.equal(r.totals.overdue.status,'partial');
 assert.equal(row(r,'b').workedPct.status,'available');
 assert.equal(r.totals.workedPct.status,'available');
 const narrowed=buildKpiReport(f,{...filter,agentIds:['a']});
 assert.equal(narrowed.totals.overdue.status,'available');
 f.leads.find(l=>l.id==='l3').stateIncomplete=true;
 const incomplete=buildKpiReport(f,filter);
 assert.equal(row(incomplete,'a').workedPct.status,'available');
 assert.equal(row(incomplete,'b').workedPct.status,'partial');
 assert.equal(incomplete.totals.workedPct.status,'partial');
});
test('approved registry: six sections, 34 visible metrics, all 52 internal facts retained',()=>{
 assert.deepEqual(KPI_GROUPS.map(g=>[g.id,g.metrics]),Object.entries(approved.groups).map(([id,labels])=>[id,Object.keys(labels)]));
 const keys=KPI_GROUPS.flatMap(x=>x.metrics);
 assert.deepEqual(keys,approved.keys);assert.equal(new Set(keys).size,34);
 for(const [key,label] of Object.entries(approved.labels))assert.equal(KPI_METRICS[key].label,label,key);
 const internal=[...approved.keys,...approved.hidden].sort();
 assert.deepEqual(Object.keys(KPI_METRICS).sort(),internal);
 const r=buildKpiReport(facts(),filter);
 assert.deepEqual(Object.keys(r.totals).sort(),internal);
 for(const rr of r.rows){assert.deepEqual(Object.keys(rr.metrics).sort(),internal);for(const k of internal)assert.ok(['available','partial','unavailable','na'].includes(rr.metrics[k].status));}
});
test('PKT inclusive dates to half-open UTC, strict calendar/future validation, current-day now cutoff',()=>{
 const r=parseKpiRange(filter,NOW);
 assert.equal(r.startUtc,'2026-11-30T19:00:00.000Z');assert.equal(r.endUtcExclusive,'2026-12-21T19:00:00.000Z');
 assert.equal(r.cutoffUtcExclusive,'2026-12-21T10:00:00.000Z');assert.equal(r.timezone,'Asia/Karachi');
 assert.equal(parseKpiRange({dateRange:'yesterday'},NOW).cutoffUtcExclusive,'2026-12-20T19:00:00.000Z');
 assert.equal(parseKpiRange({dateRange:'this_week'},NOW).startDate,'2026-12-21');
 assert.equal(parseKpiRange({dateRange:'last_month'},NOW).endDate,'2026-11-30');
 for(const [startDate,endDate] of [['2026-02-30','2026-03-01'],['2026-12-10','2026-12-09'],['2026-12-21','2026-12-22'],['2026-1-1','2026-12-21'],['2024-01-01','2026-12-21']])
  assert.throws(()=>parseKpiRange({startDate,endDate},NOW),{code:'KPI_FILTER_INVALID'});
 assert.equal(parseKpiRange({...filter,asOf:'2027-01-01T00:00:00Z'},NOW).asOf,'2026-12-21T10:00:00.000Z');
});
test('intake cohort, lifetime NI exclusion for numerator and denominator, weighted total and ART',()=>{
 const r=buildKpiReport(facts(),filter),m=r.totals;
 assert.deepEqual(values(m,['total','assigned','worked','eligiblePool','workedInception','lost','won']),[9,8,7,7,5,2,1]);
 assert.equal(m.workedPct.value,500/7);
 assert.deepEqual(values(row(r,'a'),['eligiblePool','workedInception','workedPct']),[3,3,100]);
 assert.deepEqual(values(row(r,'b'),['eligiblePool','workedInception']),[3,2]);
 assert.equal(row(r,'c').workedPct.status,'na');
 assert.equal(row(r,'unassigned').workedPct.value,0);
 assert.equal(m.art.numerator,5);assert.equal(m.art.denominator,6);assert.equal(m.art.unworked,1);
 assert.equal(m.art.value,500/6);
 assert.deepEqual(getKpiEvidence(r,'all','workedPct').filter(x=>x.numerator).length,5);
 const narrow=buildKpiReport(facts(),{...filter,startDate:'2026-12-20'});
 for(const k of ['eligiblePool','workedInception','workedPct','openNext','overdue','overdueTasks'])assert.deepEqual(narrow.totals[k],m[k]);
 assert.equal(narrow.totals.total.value,9);
});
test('canonical performed calls, meetings, messages partition without scheduled or terminal rows',()=>{
 const r=buildKpiReport(facts(),filter),m=r.totals;
 assert.deepEqual(values(m,['calling','connected','attemptCalls','unknownCall','initialCall','followupCall','unknownPurpose']),[5,2,2,1,2,1,2]);
 assert.deepEqual(values(m,['totalMeeting','done','attemptMeeting','meetingUnknownOutcome','company','outside','video','meetingUnknownMode']),[6,4,1,1,1,1,1,1]);
 assert.deepEqual(values(m,['messageTotal','whatsapp','sms','email','catalogue','messageUnknownChannel','messageReply','messageFail','messageOther','messageUnknownOutcome']),[5,1,1,1,1,1,2,1,1,1]);
 assert.equal(r.diagnostics.duplicateActivities,1);
 assert.equal(row(r,'b').calling.value,3);
 assert.equal(row(r,'a').calling.value,2);
 assert.equal(getKpiEvidence(r,'b','calling').filter(x=>x.id==='work:command-1').length,1);
});
test('meeting chart reconciles the real domain snapshot and agent/date range without mixing plans or hidden unknowns',()=>{
 const {meetingDistribution}=require('../../../../frontend/features/reports/kpi-report-module');
 const all=buildKpiReport(facts(),filter),scoped=buildKpiReport(facts(),{...filter,agentIds:['b']}),narrow=buildKpiReport(facts(),{...filter,startDate:'2026-12-20'});
 for(const [r,expected] of [[all,[1,1,1,1,2]],[scoped,[0,1,1,0,1]],[narrow,[0,0,0,0,0]]]){
  const pie=meetingDistribution(r);assert.equal(pie.status,'available');assert.deepEqual(pie.segments.map(s=>s.count),expected);
  assert.equal(pie.total,r.totals.totalMeeting.value);assert.equal(pie.total,expected.reduce((a,b)=>a+b,0));
  assert.equal(pie.segments[4].count,r.totals.meetingUnknownOutcome.value+r.totals.meetingUnknownMode.value);
 }
});
test('schedules, planned vs performed, latest unresolved current task and due boundary',()=>{
 const r=buildKpiReport(facts(),filter),m=r.totals;
 assert.deepEqual(values(m,['nextTasks','scheduled','meetClient','followupScheduled','callScheduled','messageScheduled','otherNext']),[6,1,1,1,1,1,1]);
 assert.deepEqual(values(m,['openNext','overdue','overdueTasks']),[4,2,2]);
 assert.deepEqual(values(row(r,'a'),['openNext','overdue','overdueTasks']),[2,1,1]);
 assert.deepEqual(values(row(r,'b'),['openNext','overdue','overdueTasks']),[1,0,0]);
 assert.deepEqual(getKpiEvidence(r,'all','overdue').map(e=>e.id).sort(),['q1-active','q7']);
 assert.deepEqual(getKpiEvidence(r,'all','overdueTasks'),getKpiEvidence(r,'all','overdue'));
 assert.equal(m.overdueTasks.status,m.overdue.status);
 const scoped=buildKpiReport(facts(),{...filter,agentIds:['b']});
 assert.equal(scoped.totals.overdue.value,0);assert.equal(scoped.totals.overdueTasks.value,0);
 assert.deepEqual(getKpiEvidence(scoped,'all','overdueTasks'),[]);
});
test('overdue task availability is partial for missing due dates and unavailable without pending source history',()=>{
 const f=facts();f.currentPlans.find(p=>p.id==='q2').dueAt=null;
 const report=buildKpiReport(f,filter);
 assert.equal(report.totals.openNext.value,4);assert.equal(report.totals.openNext.status,'available');
 assert.equal(report.totals.overdueTasks.value,2);assert.equal(report.totals.overdueTasks.status,'partial');
 assert.deepEqual(report.totals.overdueTasks,report.totals.overdue);
 assert.deepEqual(getKpiEvidence(report,'all','overdueTasks').map(x=>x.id).sort(),['q1-active','q7']);
 f.availability.currentPending=false;const unavailable=buildKpiReport(f,filter);
 for(const key of ['overdue','overdueTasks','openNext']){assert.equal(unavailable.totals[key].status,'unavailable');assert.equal(unavailable.totals[key].value,null);assert.deepEqual(getKpiEvidence(unavailable,'all',key),[]);}
});
test('authorization and aggregate-only facts, no unapproved rows or private details in evidence',()=>{
 const f=facts();f.allowedAgentIds=['a'];f.events[1].description='private customer data';
 const r=buildKpiReport(f,filter);
 assert.deepEqual(r.agents.map(x=>x.id),['a']);assert.deepEqual(r.rows.map(x=>x.agentId),['a']);
 assert.equal(r.totals.calling.value,2);assert.equal(r.totals.workedInception.value,3);
 assert.deepEqual(getKpiEvidence(r,'b','calling'),[]);assert.ok(!JSON.stringify(r.evidence).includes('private customer data'));
 const h=buildKpiReport({...facts(),allowedAgentIds:[],aggregateOnly:true},filter);
 assert.equal(h.totals.total.value,9);
});
test('missing historical state and pending history never replace as-of values with current snapshots',()=>{
 const r=buildKpiReport(facts(),{...filter,endDate:'2026-12-19'});
 for(const k of ['total','assigned','worked','eligiblePool','workedInception','workedPct','art','openNext','overdue','overdueTasks'])assert.equal(r.totals[k].status,'unavailable',k);
 assert.equal(r.totals.calling.value,5);assert.equal(r.totals.salesCount.value,null);
 const f=facts();f.availability.historicalLeadState=true;f.availability.historicalPending=true;
 f.leads[1].assignments=[{at:date(20),fromOwnerId:'b',ownerId:'a'}];
 f.leads[1].statuses=[{at:date(20),fromStatus:'New',status:'Contacted'}];
 f.plans=[plan('prior','l1','b',date(5),'Call',null,date(18)),{...plan('latest','l1','a',date(10),'Call',null,date(18)),completedAt:date(20)}];
 const q=buildKpiReport(f,{...filter,endDate:'2026-12-19'});
 assert.equal(row(q,'b').openNext.value,1);assert.equal(row(q,'a').openNext.value,0);assert.equal(q.totals.overdue.value,1);assert.equal(q.totals.overdueTasks.value,1);
 assert.deepEqual(getKpiEvidence(q,'all','overdueTasks'),getKpiEvidence(q,'all','overdue'));
});
test('unknown actor remains qualifying work but not fabricated credit; incomplete facts explicit',()=>{
 const f=facts();f.events.push(ev('unknown','l7',null,date(20,'10:10'),'Call',{task_outcome:'Connected'}));
 f.transitions.push({id:'unknown-transition',leadId:'l2',at:date(10),status:'Closed Lost'});
 const r=buildKpiReport(f,filter);
 assert.equal(r.totals.workedInception.value,6);
 assert.equal(r.totals.calling.status,'partial');assert.equal(r.totals.calling.value,5);
 assert.equal(r.totals.lost.status,'partial');assert.equal(r.totals.lost.value,2);
 assert.equal(r.totals.salesCount.status,'unavailable');
 assert.equal(r.totals.targetQty.value,null);assert.equal(r.totals.won.value,1);
});
test('verified ledger, exact PKR, separate unit sales and opportunities, prorated configured target and overachievement',()=>{
 const f=facts();f.allowedAgentIds=['b'];f.availability.sales=true;f.availability.targets=true;
 const sale=(id,value,extra={})=>({id,leadId:'l6',verified:true,status:'booked',creditedAgentId:'b',bookedAt:date(12),verifiedAt:date(12),amountPkr:value,...extra});
 f.sales=[sale('sale-1','1250000.01'),sale('sale-2','2750000.09'),sale('sale-2','2750000.09'),sale('cancel','1000',{cancelledAt:date(15)}),sale('draft','1000',{verified:false}),sale('future','1000',{bookedAt:date(22),verifiedAt:date(22)})];
 f.targets=[{id:'target-b',verified:true,agentId:'b',periodStart:'2026-12-01',periodEnd:'2026-12-31',quantity:2,valuePkr:'6000000',workingDates:['2026-12-01','2026-12-15','2026-12-20','2026-12-25']}];
 const r=buildKpiReport(f,filter),m=r.totals;
 assert.deepEqual(values(m,['won','salesCount','salesValue','averageSale','targetQty','targetValue']),[1,2,4000000.1,2000000.05,1.5,4500000]);
 assert.equal(m.targetQtyPct.value,200/1.5);assert.equal(m.targetValuePct.value,400000010/4500000);assert.equal(m.targetAchieved.value,'Below target');
 assert.equal(getKpiEvidence(r,'all','salesCount').length,2);
 const gap=buildKpiReport(f,{...filter,startDate:'2026-11-25'});
 assert.equal(gap.totals.targetQty.status,'partial');
 f.availability.sales=false;const unavailable=buildKpiReport(f,filter);
 assert.equal(unavailable.totals.salesValue.value,null);assert.equal(unavailable.totals.targetAchieved.status,'unavailable');
});
test('trend is based on exactly the same deduplicated performed / planned / transition evidence',()=>{
 const r=buildKpiReport(facts(),filter);
 for(const key of Object.keys(r.charts.trend[0].metrics)){
  const m=r.totals[key];if(m.status==='available')assert.equal(r.charts.trend.reduce((n,x)=>n+x.metrics[key],0),m.value,key);
  else assert.ok(r.charts.trend.every(p=>p.metrics[key]===null));
 }
 assert.equal(r.charts.trend.length,21);
});



test('KPI financial projection requires approved status, exact amount and explicit approval day; conflicts never count',()=>{
 const f=facts();f.allowedAgentIds=['b'];f.availability.sales=true;
 const base={id:'s',leadId:'l6',verified:true,status:'booked',creditedAgentId:'b',bookedAt:date(12),verifiedAt:date(13),amountPkr:'1000.01'};
 f.sales=[base];
 const before=buildKpiReport(f,{...filter,startDate:'2026-12-12',endDate:'2026-12-12'});
 assert.equal(before.totals.salesCount.value,0);
 const after=buildKpiReport(f,{...filter,startDate:'2026-12-13',endDate:'2026-12-13'});
 assert.equal(after.totals.salesCount.value,1);assert.equal(after.totals.salesValue.value,1000.01);
 for(const candidate of [{...base,verifiedAt:null},{...base,status:'Closed Won'},{...base,amountPkr:1000.01},{...base,verifiedAt:date(11)}]){
  f.sales=[candidate];const report=buildKpiReport(f,filter);
  assert.equal(report.totals.salesCount.status,'partial');assert.equal(report.totals.salesCount.value,null);
 }
 f.sales=[base,{...base,amountPkr:'2000.01'}];
 const conflict=buildKpiReport(f,filter);assert.equal(conflict.totals.salesCount.status,'partial');assert.equal(conflict.totals.salesCount.value,null);
});

test('KPI preserves verified sale count when very large exact cents cannot survive numeric JSON or display',()=>{
 const f=facts();f.allowedAgentIds=['b'];f.availability.sales=true;
 f.sales=[{id:'huge',leadId:'l6',verified:true,status:'booked',creditedAgentId:'b',bookedAt:date(12),verifiedAt:date(12),amountPkr:'90071992547409.90'}];
 const r=buildKpiReport(f,filter);
 assert.equal(r.totals.salesCount.value,1);assert.equal(r.totals.salesCount.status,'available');
 assert.equal(r.totals.salesValue.status,'unavailable');assert.equal(r.totals.salesValue.value,null);
 assert.equal(r.totals.averageSale.status,'unavailable');
});

test('integrated financial evidence reconciles exact amounts and weighted target prorations without documentary fields',()=>{
 const f=facts();f.allowedAgentIds=['a','b'];f.availability.sales=true;f.availability.targets=true;
 // Two distinct target sizes; selected days include 2/3 of the approved calendar.
 // Sale booked on Dec 11 but independently recognized Dec 12.
 const sale=(id,agentId,amountPkr,bookedAt=date(11),verifiedAt=date(12))=>({
  id,creditedAgentId:agentId,amountPkr,bookedAt,verifiedAt,verified:true,status:'booked',
  leadId:'PRIVATE-LEAD',customerId:'PRIVATE-CUSTOMER',unitId:'PRIVATE-UNIT',provenanceRef:'PRIVATE-DOC',recordedBy:'PRIVATE-ACTOR'
 });
 f.sales=[sale('a1','a','100.01'),sale('b1','b','200.00'),sale('b2','b','200.00'),sale('b2','b','200.00'),
  sale('not-selected','b','555.00',date(21,'10:00'),date(21,'10:00'))];
 const target=(id,agentId,quantity,valuePkr)=>({id,agentId,quantity,valuePkr,verified:true,periodStart:'2026-12-01',periodEnd:'2026-12-31',
  workingDates:['2026-12-01','2026-12-15','2026-12-25'],calendarId:'PRIVATE-CALENDAR',provenanceRef:'PRIVATE-DOC',verifiedBy:'PRIVATE-VERIFIER'});
 f.targets=[target('ta','a',1,'100.00'),target('tb','b',4,'600.00'),target('tb','b',4,'600.00')];
 const r=buildKpiReport(f,filter),m=r.totals;
 assert.equal(m.salesCount.value,3);assert.equal(m.salesValue.value,500.01);assert.equal(m.averageSale.value,166.67);
 assert.deepEqual(m.averageSale.exactMinor,{numerator:'50001',denominator:'3'});
 assert.deepEqual(m.targetQty.exact,{numerator:'10',denominator:'3'});
 assert.deepEqual(m.targetValue.exactMinor,{numerator:'140000',denominator:'3'});
 assert.equal(m.targetAchieved.value,'Below target');
 assert.equal(m.targetQtyPct.value,90);assert.ok(Math.abs(m.targetValuePct.value-(500.01/(1400/3))*100)<1e-10);
 assert.notEqual(m.targetQtyPct.value,(row(r,'a').targetQtyPct.value+row(r,'b').targetQtyPct.value)/2);
 const sales=getKpiEvidence(r,'all','salesValue'),denominator=getKpiEvidence(r,'all','targetValue'),ratio=getKpiEvidence(r,'all','targetValuePct');
 assert.equal(sales.length,3);assert.equal(denominator.length,2);assert.equal(ratio.length,5);
 assert.ok(sales.every(e=>e.category==='verifiedSale'&&e.quantity===1&&typeof e.amountPkr==='string'&&e.leadId===null));
 assert.deepEqual(sales.map(e=>e.amountPkr).sort(),['100.01','200.00','200.00']);
 assert.deepEqual(denominator.find(e=>e.agentId==='a').quantityExact,{numerator:'2',denominator:'3'});
 assert.deepEqual(denominator.find(e=>e.agentId==='a').amountMinorExact,{numerator:'20000',denominator:'3'});
 assert.ok(denominator.every(e=>e.workingDays===3&&e.allocatedWorkingDays===2&&e.periodStart==='2026-12-01'&&e.periodEnd==='2026-12-21'));
 assert.ok(!JSON.stringify(r).includes('PRIVATE-'));
 assert.equal(r.charts.trend.reduce((sum,b)=>sum+b.metrics.salesCount,0),3);
 assert.equal(r.charts.trend.find(b=>b.date==='2026-12-11').metrics.salesCount,0);
 assert.equal(r.charts.trend.find(b=>b.date==='2026-12-12').metrics.salesCount,3);
 assert.ok(r.charts.trend.every(b=>!Object.hasOwn(b.metrics,'salesValue')&&!Object.hasOwn(b.metrics,'targetQty')));
});

test('incomplete target coverage never boosts group ratios; selected configured rows reconcile',()=>{
 const f=facts();f.allowedAgentIds=['a','b'];f.availability.sales=true;f.availability.targets=true;
 const sale=(id,creditedAgentId,amountPkr)=>({id,creditedAgentId,amountPkr,bookedAt:date(10),verifiedAt:date(10),verified:true,status:'booked'});
 f.sales=[sale('a1','a','150.00'),sale('b1','b','10000.00')];
 f.targets=[{id:'ta',agentId:'a',periodStart:'2026-12-01',periodEnd:'2026-12-31',verified:true,quantity:1,valuePkr:'100.00',workingDates:['2026-12-01']}];
 const r=buildKpiReport(f,filter);
 assert.equal(r.totals.salesValue.value,10150);
 assert.equal(r.totals.targetValuePct.status,'partial');assert.equal(r.totals.targetValuePct.value,null);
 assert.deepEqual(r.totals.targetQty.coverage,{eligible:2,configured:1,missing:1});
 assert.equal(row(r,'a').targetValuePct.value,150);assert.equal(row(r,'a').targetAchieved.value,'Achieved');
 assert.equal(row(r,'b').targetValuePct.status,'na');
 assert.deepEqual(getKpiEvidence(r,'all','targetValuePct'),[]);
 assert.deepEqual(getKpiEvidence(r,'a','targetValuePct').map(e=>e.id),['a1','ta']);
 const a=buildKpiReport(f,{...filter,agentIds:['a']});
 assert.equal(a.totals.salesValue.value,150);assert.equal(a.totals.targetValuePct.value,150);
});

test('unavailable/partial financial source, explicit zero target and HR aggregate scope fail closed independently',()=>{
 const f=facts();f.allowedAgentIds=['a'];f.availability.sales=true;f.availability.targets=true;
 f.sales=[{id:'a1',creditedAgentId:'a',amountPkr:'1.01',bookedAt:date(10),verifiedAt:date(10),verified:true,status:'booked'}];
 f.targets=[{id:'t',agentId:'a',verified:true,periodStart:'2026-12-01',periodEnd:'2026-12-31',quantity:0,valuePkr:'0.00',workingDates:['2026-12-01']}];
 let r=buildKpiReport(f,filter);
 assert.equal(r.totals.targetQty.value,0);assert.equal(r.totals.targetValue.value,0);
 assert.equal(r.totals.targetValuePct.status,'na');assert.equal(r.totals.targetAchieved.status,'na');
 assert.deepEqual(getKpiEvidence(r,'all','targetValuePct'),[]);
 f.availability.sales='partial';
 r=buildKpiReport(f,filter);
 assert.equal(r.totals.salesValue.status,'partial');assert.equal(r.totals.salesValue.value,null);
 assert.equal(r.totals.salesCount.value,null);assert.equal(r.totals.targetValue.value,0);
 assert.equal(r.totals.targetValuePct.status,'unavailable');assert.equal(r.totals.targetAchieved.status,'unavailable');
 assert.deepEqual(getKpiEvidence(r,'all','salesCount'),[]);
 assert.ok(r.charts.trend.every(t=>t.metrics.salesCount===null));
 f.availability.sales=true;f.availability.targets='partial';
 r=buildKpiReport(f,filter);
 assert.equal(r.totals.salesCount.value,1);assert.equal(r.totals.targetQty.value,null);assert.equal(r.totals.targetQty.status,'partial');
 assert.deepEqual(getKpiEvidence(r,'all','targetQty'),[]);
 f.availability.targets=true;f.aggregateOnly=true;
 r=buildKpiReport(f,filter);
 for(const key of ['salesCount','salesValue','averageSale','targetQty','targetValue','targetQtyPct','targetValuePct','targetAchieved']){
  assert.equal(r.totals[key].status,'unavailable');assert.deepEqual(getKpiEvidence(r,'all',key),[]);
 }
});

test('average sale display rounds once from cents; selected sale approval date excludes exact cutoff',()=>{
 const f=facts();f.allowedAgentIds=['a'];f.availability.sales=true;
 const sale=(id,amountPkr,at=date(12))=>({id,amountPkr,creditedAgentId:'a',bookedAt:at,verifiedAt:at,verified:true,status:'booked'});
 f.sales=[sale('x','1.00'),sale('y','1.01'),sale('cutoff','999.00',NOW)];
 const r=buildKpiReport(f,filter);
 assert.equal(r.totals.salesValue.value,2.01);assert.equal(r.totals.salesCount.value,2);
 assert.equal(r.totals.averageSale.value,1.01);
 assert.deepEqual(r.totals.averageSale.exactMinor,{numerator:'201',denominator:'2'});
 assert.equal(r.totals.averageSale.numerator,2.01);assert.equal(r.totals.averageSale.denominator,2);
});


test('numeric partial operational trend matches known recorded scope and preserves null financial or unavailable series',()=>{
 const f=facts();f.allowedAgentIds=['a'];Object.assign(f.availability,{events:'partial',plans:'partial',transitions:'partial',sales:'partial',workEvents:true});
 const r=buildKpiReport(f,filter);
 for(const key of ['calling','connected','done','attemptMeeting','messageTotal','followupScheduled','won']){
  assert.equal(r.totals[key].status,'partial',key);
  assert.ok(r.charts.trend.every(bucket=>Number.isSafeInteger(bucket.metrics[key])&&bucket.metrics[key]>=0),key);
  assert.equal(r.charts.trend.reduce((sum,bucket)=>sum+bucket.metrics[key],0),r.totals[key].value,key);
 }
 assert.equal(r.totals.calling.value,2);assert.equal(r.totals.done.value,1);
 assert.ok(!r.charts.trend.some(bucket=>bucket.metrics.salesCount!==null));
 assert.equal(r.totals.workedPct.status,'available');assert.equal(r.totals.workedPct.value,100);
 assert.equal(r.totals.art.status,'available');
 assert.ok(!Object.hasOwn(r.charts.trend[0].metrics,'workedPct'));
 f.availability.events=false;const unavailable=buildKpiReport(f,filter);
 for(const key of ['calling','connected','done','attemptMeeting','messageTotal'])assert.ok(unavailable.charts.trend.every(bucket=>bucket.metrics[key]===null),key);
});

test('lead work availability can be attested separately from actor counts but cannot bypass invalid events or historical state',()=>{
 const f=facts();f.availability.events='partial';
 const fallback=buildKpiReport(f,filter);assert.equal(fallback.totals.workedPct.status,'partial');assert.equal(fallback.totals.workedPct.value,null);assert.equal(fallback.totals.art.value,null);
 f.availability.workEvents=true;const separate=buildKpiReport(f,filter);assert.equal(separate.totals.workedPct.status,'available');assert.equal(separate.totals.calling.status,'partial');assert.equal(separate.totals.art.status,'available');
 const historical=buildKpiReport(f,{...filter,endDate:'2026-12-19'});assert.equal(historical.totals.workedPct.status,'unavailable');
 f.availability.workEvents=false;assert.equal(buildKpiReport(f,filter).totals.workedPct.status,'unavailable');
 f.availability.workEvents=true;f.events.push(ev('invalid-time','l7','b','bad timestamp','Call'));
 const invalid=buildKpiReport(f,filter);assert.equal(invalid.totals.workedPct.status,'partial');assert.equal(invalid.totals.workedPct.value,null);assert.equal(invalid.totals.art.value,null);
});
