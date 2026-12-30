/* KPI-only report workspace. Business calculations and evidence remain on the server. */
(function(root) {
  'use strict';
  const GROUPS = [
 {id:'leads',title:'Leads',metrics:['total','assigned','worked','workedPct','art','overdue','lost']},
 {id:'calls',title:'Calls',metrics:['calling','connected','attemptCalls']},
 {id:'meetings',title:'Meetings',metrics:['totalMeeting','done','attemptMeeting','company','outside','video','scheduled','meetClient']},
 {id:'messages',title:'Messages',metrics:['messageTotal','whatsapp','sms','email','catalogue']},
 {id:'followups',title:'Follow-ups',metrics:['nextTasks','followupScheduled','openNext','overdueTasks']},
 {id:'sales',title:'Closed Won',metrics:['salesCount','salesValue','targetQty','targetValue','targetQtyPct','targetValuePct','targetAchieved']}
];
  const METRICS = {
 total:{label:'Total Leads',desc:'All unique leads owned by the sales agent through the selected end date, including Not Interested.'},
 assigned:{label:'Assigned Leads',desc:'All leads assigned to the sales agent through the selected end date.'},
 worked:{label:'Worked Leads',desc:'Assigned leads with a recorded sales action through the selected end date, including Not Interested.'},
 eligiblePool:{label:'Leads excluding Not Interested',desc:'Total unique leads through the selected end date, excluding Not Interested and legacy Closed Lost.'},
 workedInception:{label:'Worked leads excluding Not Interested',desc:'Leads with a recorded sales action through the selected end date, excluding Not Interested and legacy Closed Lost.'},
 workedPct:{label:'% Lead Worked',desc:'Worked leads excluding Not Interested divided by all leads excluding Not Interested, multiplied by 100. The start date does not reset the lead count.'},
 art:{label:'ART % on New Leads',desc:'First qualifying recorded action from lead receipt within 24 hours, divided by measurable first actions; unworked leads appear in the breakdown and are excluded from ART.'},
 overdue:{label:'Overdue',desc:'Distinct open leads with an unresolved next task past its due time at the selected period end.',color:'red'},
 lost:{label:'Not Interested',desc:'Unique leads transitioned to Not Interested (including legacy Closed Lost) in the selected date range.',color:'red'},
 calling:{label:'Total Call',desc:'All performed, logged calls in the selected period. Every call counts once.'},
 connected:{label:'Answered',desc:'Recorded answered calls. Connection outcome is independent of initial/follow-up purpose.',color:'green'},
 attemptCalls:{label:'Not Answered',desc:'Unanswered calls: no answer, busy, wrong number, switched off or rejected.'},
 initialCall:{label:'Initial Attempt',desc:'Performed calls explicitly categorized as Initial Attempt (purpose), whether answered or not.'},
 followupCall:{label:'Follow-up Call',desc:'Performed calls explicitly categorized as Follow-up Call (purpose), whether answered or not.'},
 unknownCall:{label:'Unclassified Outcome',desc:'Historical calls without a reliably classified connection outcome; never guessed.'},
 unknownPurpose:{label:'Unclassified Purpose',desc:'Calls without a recorded or recognized Initial Attempt / Follow-up Call purpose; never inferred.'},
 totalMeeting:{label:'Total Meetings',desc:'All logged performed meetings (Done, Attempt and unclassified outcomes), not scheduling events.'},
 done:{label:'Done',desc:'Completed meetings in the selected date range.',color:'green'},
 attemptMeeting:{label:'Attempt',desc:'Performed meeting attempts where the meeting did not take place.'},
 company:{label:'Company',desc:'Completed meetings at the company (backend canonical On-site).'},
 outside:{label:'Outside',desc:'Completed meetings at an outside location.'},
 video:{label:'Video Meeting',desc:'Completed video meetings.'},
 scheduled:{label:'Meeting Scheduled',desc:'Arrange Meeting next-task scheduling events in the period; not meeting completions.'},
 meetClient:{label:'Meet Client',desc:'Meet Client next-task scheduling events in the period; not meeting completions.'},
 meetingUnknownOutcome:{label:'Unclassified Outcome',desc:'Meeting records without a recognized Done or Attempt outcome.'},
 meetingUnknownMode:{label:'Unclassified Mode',desc:'Completed meetings without a recognized Company / On-site, Outside or Video mode.'},
 messageTotal:{label:'Total Messages',desc:'All performed message tasks, once per activity.'},
 whatsapp:{label:'WhatsApp',desc:'Recorded WhatsApp message tasks.'},
 sms:{label:'SMS',desc:'Recorded SMS tasks.'},
 email:{label:'Email',desc:'Recorded email tasks.'},
 catalogue:{label:'Catalogue',desc:'Recorded catalogue-sharing tasks.'},
 messageReply:{label:'Replied / Details',desc:'Customer replied or requested details.',color:'green'},
 messageFail:{label:'Failed / Not Delivered',desc:'Failed, delivery failed, bounced or not delivered.',color:'red'},
 messageOther:{label:'Sent / Other',desc:'Other message outcomes such as sent, delivered, read, opened or no reply.'},
 messageUnknownChannel:{label:'Unclassified Channel',desc:'Message tasks with no recognized WhatsApp, SMS, Email or Catalogue channel.'},
 messageUnknownOutcome:{label:'Unclassified Outcome',desc:'Message tasks with no recognized delivery or response outcome.'},
 nextTasks:{label:'Total Next Tasks',desc:'All scheduling events: Arrange Meeting, Meet Client, Follow-up, planned Call or Message and unclassified; these are not performed activities.'},
 followupScheduled:{label:'Follow-up Scheduled',desc:'Next Task action Follow-up scheduled in the selected range.'},
 callScheduled:{label:'Call Scheduled',desc:'Planned Call next tasks, including the first-lead or legacy workflow. Not performed calls.'},
 messageScheduled:{label:'Message Scheduled',desc:'Planned Message next tasks, including the first-lead or legacy workflow. Not performed messages.'},
 otherNext:{label:'Other / Unclassified',desc:'Scheduled next tasks without a recognized action or channel.'},
 openNext:{label:'Pending Tasks',desc:'Distinct latest scheduled next tasks that remain unresolved as of period end.'},
 overdueTasks:{label:'Overdue Tasks',desc:'Distinct latest unresolved next tasks past their due date and time as of period end.',color:'red'},
 won:{label:'Closed Won',desc:'Unique opportunities transitioned to Closed Won in the selected period; not assumed to be a financial sale.',color:'green'},
 salesCount:{label:'No. of Sales',desc:'Distinct verified, noncancelled sales recognized on their formal verification date within the selected period.',color:'green'},
 salesValue:{label:'Value of Sales (PKR)',desc:'Total agreed PKR value of verified, noncancelled sales, not deposits or lead budgets.',color:'green',format:'money'},
 averageSale:{label:'Avg. Sale Value (PKR)',desc:'Value of sales divided by number of verified sales. This is an average, not a percentage.',format:'money'},
 targetQty:{label:'Target Sales (No.)',desc:'Approved sales quantity target prorated over the selected working days. Unavailable when no approved target exists.',format:'decimal'},
 targetValue:{label:'Target Value (PKR)',desc:'Approved PKR sales target prorated over the selected working days.',format:'money'},
 targetQtyPct:{label:'Target % (Sales)',desc:'Verified sale count divided by the approved prorated sales count target, multiplied by 100; uncapped and calculated from aggregate totals.',format:'percent'},
 targetValuePct:{label:'Target % (Value)',desc:'Verified sales value divided by the approved prorated value target, multiplied by 100; uncapped and calculated from aggregate totals.',format:'percent'},
 targetAchieved:{label:'Target Achieved',desc:'Achieved when both count and value targets are met; N/A if either target is unavailable.',format:'status'}
};
  const KEYS=GROUPS.flatMap(group=>group.metrics);
  // Internal coverage metrics retain their existing chart evidence access even though
  // the approved 34-column matrix no longer exposes them as standalone KPIs.
  const EVIDENCE_KEYS=new Set([...KEYS,'eligiblePool','workedInception']);
  const PERCENT=new Set(['workedPct','art','targetQtyPct','targetValuePct']);
  const SALE_METRICS=new Set(['salesCount','salesValue','averageSale']);
  const TARGET_METRICS=new Set(['targetQty','targetValue']);
  const ACHIEVEMENT_METRICS=new Set(['targetQtyPct','targetValuePct','targetAchieved']);
  const isFinancial=key=>SALE_METRICS.has(key)||TARGET_METRICS.has(key)||ACHIEVEMENT_METRICS.has(key);
  // Source readiness is server-owned, and client rendering is fail-closed as a second guard.
  function financeReady(report,key,role){
    if(!isFinancial(key))return true;
    if(role!=='SUPER_ADMIN'||report?.aggregateOnly)return false;
    const sales=report?.availability?.sales===true,targets=report?.availability?.targets===true;
    return SALE_METRICS.has(key)?sales:TARGET_METRICS.has(key)?targets:sales&&targets;
  }
  const financeUnavailable={status:'unavailable',value:null,reason:'Verified financial data unavailable for this reporting scope.'};
  function presentationMetric(key,metric,report,role){
    return financeReady(report,key,role)?metric:financeUnavailable;
  }
  function trendValue(report,row,key,role){
    const total=report?.totals?.[key];
    if(!financeReady(report,key,role)||total&&(['unavailable','na'].includes(total.status)||total.status==='partial'&&(isFinancial(key)||!finite(total.value))))return null;
    return row.metrics?.[key];
  }
  function recordedOnly(report,key){return !isFinancial(key)&&report?.totals?.[key]?.status==='partial'&&finite(report.totals[key].value);}
  const TREND={calls:['Calls',['calling','connected']],meetings:['Meetings',['done','attemptMeeting']],messages:['Messages',['messageTotal']],followups:['Follow-ups',['followupScheduled']],sales:['Closed Won',['salesCount']]};
  const PERIODS=[['today','Today'],['yesterday','Yesterday'],['this_week','This week'],['this_month','This month'],['last_month','Last month'],['custom','Custom range']];
  const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const list=value=>Array.isArray(value)?value:[];
  const finite=value=>typeof value==='number'&&Number.isFinite(value);
  const num=(value,maximumFractionDigits=0)=>new Intl.NumberFormat('en-PK',{maximumFractionDigits}).format(value);
  const dateMs=value=>Date.parse(value+'T00:00:00Z');
  const isoDay=ms=>new Date(ms).toISOString().slice(0,10);
  const pktToday=(now=new Date())=>isoDay(now.getTime()+5*3600000);
  const validDay=value=>/^\d{4}-\d{2}-\d{2}$/.test(String(value))&&Number.isFinite(dateMs(value))&&isoDay(dateMs(value))===value;
  const dateLabel=value=>validDay(value)?new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'}).format(new Date(dateMs(value))):'';
  const shift=(day,n)=>isoDay(dateMs(day)+n*86400000);
  function periodDates(period,today=pktToday()) {
    const [year,month]=today.split('-').map(Number);
    if(period==='today')return[today,today];
    if(period==='yesterday')return[shift(today,-1),shift(today,-1)];
    if(period==='this_week')return[shift(today,-((new Date(dateMs(today)).getUTCDay()+6)%7)),today];
    if(period==='last_month')return[isoDay(Date.UTC(year,month-2,1)),isoDay(Date.UTC(year,month-1,0))];
    return[today.slice(0,7)+'-01',today];
  }
  function parseFilters(search,today=pktToday()) {
    const q=new URLSearchParams(search||'');
    let period=q.get('report_dateRange')||'this_month';
    if(!PERIODS.some(([id])=>id===period))period='this_month';
    let start=q.get('report_startDate')||'',end=q.get('report_endDate')||'';
    if(validDay(start)&&validDay(end)&&start<=end&&end<=today) {
      if(!q.has('report_dateRange'))period='custom';
      if(period!=='custom')[start,end]=periodDates(period,today);
    } else {
      if(period==='custom')period='this_month';
      [start,end]=periodDates(period,today);
    }
    const ids=[...q.getAll('report_agentIds'),q.get('report_agentId'),q.get('agentId')].filter(Boolean).flatMap(value=>value.split(',')).filter(value=>value!=='all');
    return {period,startDate:start,endDate:end,agentIds:[...new Set(ids)]};
  }
  function queryFor(filters) {
    const q=new URLSearchParams({startDate:filters.startDate,endDate:filters.endDate});
    if(filters.agentIds.length)q.set('agentIds',filters.agentIds.join(','));
    return q.toString();
  }
  // Exact strings are formatted without Number conversion, preserving PKR cents.
  function decimalText(value,maxDigits=2,minDigits=0){
    if(typeof value==='number'){
      if(!Number.isFinite(value)||value<0||value>Number.MAX_SAFE_INTEGER)return '-';
      return new Intl.NumberFormat('en-PK',{minimumFractionDigits:minDigits,maximumFractionDigits:maxDigits}).format(value);
    }
    if(typeof value!=='string'||!/^\d{1,40}(?:\.\d{1,12})?$/.test(value))return '-';
    const [whole,rawFraction='']=value.split('.');
    // Do not round or coerce a server-supplied exact decimal string.
    if(rawFraction.length>maxDigits)return '-';
    const fraction=rawFraction.padEnd(minDigits,'0');
    return whole.replace(/\B(?=(\d{3})+(?!\d))/g,',')+(fraction?'.'+fraction:'');
  }
  function metricDisplay(key,metric) {
    if(metric?.status==='na')return'N/A';
    if(!metric||metric.status==='unavailable'||metric.value==null)return'—';
    const v=metric.value;
    if(isFinancial(key)){
      if(key==='targetAchieved')return v===true||v==='Achieved'?'Achieved':v===false||v==='Below target'||v==='Not achieved'?'Below target':'-';
      const value=decimalText(v,PERCENT.has(key)?2:METRICS[key]?.format==='money'?2:key==='targetQty'?6:0,METRICS[key]?.format==='money'?2:0);
      return value!=='-'&&PERCENT.has(key)?value+'%':value;
    }
    if(PERCENT.has(key)&&finite(v))return num(v,1)+'%';
    if(METRICS[key]?.format==='status')return typeof v==='boolean'?(v?'Achieved':'Not achieved'):String(v).replace(/_/g,' ');
    if(finite(v))return num(v,['money','decimal'].includes(METRICS[key]?.format)?2:0);
    return String(v);
  }
  function metricTitle(key,metric) {
    return [METRICS[key]?.desc,metric?.reason,metric?.status==='partial'?'Partial source coverage.':'',!isFinancial(key)&&finite(metric?.numerator)&&finite(metric?.denominator)?`Numerator: ${num(metric.numerator,2)} / denominator: ${num(metric.denominator,2)}`:''].filter(Boolean).join(' ');
  }
  function allowedDetails(report,role){return role!=='HR'&&!report?.aggregateOnly&&report?.canDrilldown===true&&Boolean(report.snapshotId);}
  function metricCell(key,metric,agentId,report,role) {
    metric=presentationMetric(key,metric,report,role);
    const val=metricDisplay(key,metric),cls=`akpi-value ${esc(METRICS[key]?.color||'')} ${esc(metric?.status||'unavailable')}`;
    const title=esc(metricTitle(key,metric)),content=`${esc(val)}${metric?.status==='partial'?'<sup aria-label="partial source coverage">*</sup>':''}`;
    return allowedDetails(report,role)&&val!=='-'&&metric?.value!=null&&!['unavailable','na'].includes(metric.status)?`<button type="button" class="${cls}" title="${title}" aria-label="${esc(METRICS[key].label)}: ${esc(val)}, view evidence" data-kpi-metric="${key}" data-kpi-agent="${esc(agentId)}">${content}</button>`:`<span class="${cls}" title="${title}">${content}</span>`;
  }
  let ui=null,host=null,refreshTimer=null;
  // Stagger open dashboards so each manager is not polling at the same instant.
  // Never poll a closed historical window or a hidden/inactive workspace.
  const REFRESH_MS=120000,PAUSED_RECHECK_MS=15000;
  const cloneFilters=f=>({...f,agentIds:f.agentIds===null?null:[...f.agentIds]});
  const draftChanged=state=>JSON.stringify(state.draft)!==JSON.stringify(state.filters);
  const locationKey=()=>root.location?.pathname+root.location?.search;
  const activeOwner=owner=>ui===owner&&host?.active()&&host.sessionKey===owner.sessionKey&&owner.locationKey===locationKey();
  const rollingFilters=filters=>{
    const next=cloneFilters(filters);
    if(next.period!=='custom')[next.startDate,next.endDate]=periodDates(next.period);
    return next;
  };
  const refreshEligible=owner=>rollingFilters(owner.filters).endDate===pktToday();
  const hidden=()=>root.document?.hidden===true||root.document?.visibilityState==='hidden';
  const refreshBlocked=owner=>hidden()||owner.loading||owner.drawer||owner.picker||owner.exporting||draftChanged(owner)||Boolean(root.document?.activeElement?.matches?.('.aureum-kpi input, .aureum-kpi select, .aureum-kpi [contenteditable="true"]'));
  function clearRefreshTimer(){if(refreshTimer!==null)root.clearTimeout?.(refreshTimer);refreshTimer=null;}
  function deactivate(){clearRefreshTimer();if(ui)ui.request++;ui=null;host=null;}
  function scheduleRefresh(owner,delay=REFRESH_MS-Math.floor(Math.random()*10000)){
    clearRefreshTimer();
    if(!activeOwner(owner)||!owner.report||owner.error||owner.autoRefreshing||!refreshEligible(owner)||hidden()||typeof root.setTimeout!=='function'||typeof root.clearTimeout!=='function')return;
    refreshTimer=root.setTimeout(()=>{
      refreshTimer=null;
      if(!activeOwner(owner))return;
      if(refreshBlocked(owner)){scheduleRefresh(owner,PAUSED_RECHECK_MS);return;}
      void refreshReport(owner);
    },Math.max(0,delay));
  }
  function validatedReport(result){
    const report=result?.data;
    if(report?.schemaVersion!=='kpi-v1'||!report.range||!report.totals||!report.charts)throw new Error('Unsupported KPI response');
    return report;
  }
  function setReport(owner,next,report){owner.report=report;owner.agents=next.role==='HR'||report.aggregateOnly?[]:list(report.agents);}
  async function refreshReport(owner){
    if(!activeOwner(owner)||owner.autoRefreshing||!owner.report||owner.error||!refreshEligible(owner)||refreshBlocked(owner))return;
    const next=host,request=owner.request,filters=rollingFilters(owner.filters),flight={};
    owner.autoRefreshing=flight;
    try{
      const result=await next.read('/api/reports/kpi?'+queryFor(filters),{cacheTtl:0,force:true});
      if(!current(owner,request))return;
      const report=validatedReport(result);
      // Preserve the snapshot if a salesperson started reviewing its evidence,
      // exporting, editing, or hid this tab while the new request was running.
      if(refreshBlocked(owner))return;
      owner.request++;
      owner.filters=filters;owner.draft=cloneFilters(filters);
      const previous=owner.report;
      setReport(owner,next,report);
      for(const chart of Object.values(owner.charts))if(chart.report===previous)chart.report=report;
      owner.lastRefreshAt=Date.now();
      repaint(refreshFocusSelector());
    }catch(error){
      if(!current(owner,request))return;
      // On any failed revalidation, remove stale figures and evidence rather than
      // implying that an expired/revoked snapshot is still fresh. Retry is explicit.
      owner.request++;owner.report=null;owner.agents=[];owner.drawer=null;owner.picker=false;owner.exporting=false;owner.error='Automatic refresh could not retrieve the permitted report. Refresh to retry.';
      repaint();
    }finally{
      if(ui===owner&&host?.sessionKey===owner.sessionKey&&owner.autoRefreshing===flight){
        owner.autoRefreshing=false;
        if(activeOwner(owner)&&owner.report&&!owner.error)scheduleRefresh(owner,Date.now()-owner.lastRefreshAt>=REFRESH_MS?PAUSED_RECHECK_MS:undefined);
      }
    }
  }
  function initialize(next) {
    host=next;
    const where=locationKey();
    if(!ui||ui.sessionKey!==next.sessionKey){
      clearRefreshTimer();
      const filters=parseFilters(root.location?.search);
      ui={sessionKey:next.sessionKey,locationKey:where,filters,draft:cloneFilters(filters),report:null,agents:[],loading:true,error:'',request:0,expanded:new Set(),trend:'calls',trendIndex:null,comparison:['calling','scheduled'],charts:{},picker:false,drawer:null,exporting:false,autoRefreshing:false,lastRefreshAt:0};
    } else if(ui.locationKey!==where){
      clearRefreshTimer();
      ui.locationKey=where;ui.filters=parseFilters(root.location?.search);ui.draft=cloneFilters(ui.filters);ui.report=null;ui.agents=[];ui.loading=true;ui.error='';ui.request++;ui.drawer=null;ui.picker=false;ui.autoRefreshing=false;ui.lastRefreshAt=0;
    }
    bind();return ui;
  }
  function current(owner,request){return activeOwner(owner)&&owner.request===request;}
  function syncUrl(push=false) {
    const url=new URL(root.location.href);
    [...url.searchParams.keys()].filter(key=>key.startsWith('report_')||key==='agentId').forEach(key=>url.searchParams.delete(key));
    url.pathname='/reports/kpi';
    url.searchParams.set('report_dateRange',ui.filters.period);
    if(ui.filters.period==='custom'){url.searchParams.set('report_startDate',ui.filters.startDate);url.searchParams.set('report_endDate',ui.filters.endDate);}
    if(ui.filters.agentIds.length)url.searchParams.set('report_agentIds',ui.filters.agentIds.join(','));
    if(push&&typeof root.history.pushState==='function'&&url.href!==root.location.href)root.history.pushState(root.history.state,'',url);
    else root.history.replaceState(root.history.state,'',url);
    ui.locationKey=url.pathname+url.search;
  }
  async function load(next=host,{keepCharts=false}={}){
    const owner=initialize(next);
    if(!keepCharts)owner.charts={};
    clearRefreshTimer();owner.autoRefreshing=false;owner.filters=rollingFilters(owner.filters);
    if(['HR','SALES_AGENT'].includes(next.role))owner.filters.agentIds=[];
    owner.draft=cloneFilters(owner.filters);
    const request=++owner.request;
    owner.loading=true;owner.report=null;owner.error='';owner.drawer=null;owner.picker=false;owner.exporting=false;owner.trendIndex=null;
    syncUrl();next.render();
    try {
      const result=await next.read('/api/reports/kpi?'+queryFor(owner.filters),{cacheTtl:0,force:true});
      if(!current(owner,request))return;
      setReport(owner,next,validatedReport(result));owner.lastRefreshAt=Date.now();
    }catch(error){if(!current(owner,request))return;owner.agents=[];owner.error='Unable to retrieve the permitted report. Check your connection or filters and retry.';}
    if(!current(owner,request))return;
    owner.loading=false;if(owner.report)ensureCharts(owner);next.render();scheduleRefresh(owner);
  }
  function filteredAgentText(state,filters=state.filters){
    const ids=filters.agentIds;
    return ids===null?'No agents selected':!ids.length?'All permitted agents':ids.length===1?state.agents.find(agent=>String(agent.id)===ids[0])?.name||'Selected agent':`${ids.length} agents selected`;
  }
  function validFilterDates(draft,today=pktToday()){
    return validDay(draft.startDate)&&validDay(draft.endDate)&&draft.startDate<=draft.endDate&&draft.endDate<=today&&dateMs(draft.endDate)-dateMs(draft.startDate)<366*86400000;
  }
  function filtersMarkup(state,role){
    const f=state.draft,max=pktToday(),ids=new Set(f.agentIds||[]),all=f.agentIds!==null&&ids.size===0,disabled=state.loading?'disabled':'',invalid=!validFilterDates(f)||f.agentIds===null,changed=draftChanged(state);
    return `<section class="akpi-filter" aria-label="KPI filters" ${state.loading?'aria-busy="true"':''}>${role==='HR'?'':role==='SALES_AGENT'?`<div class="akpi-agent-field"><label id="akpi-agent-label">Sales agents</label><button type="button" class="akpi-agent-toggle" data-kpi-picker aria-expanded="false" aria-labelledby="akpi-agent-label akpi-agent-summary" disabled><span id="akpi-agent-summary">Only me</span><span aria-hidden="true">&#8964;</span></button></div>`:`<div class="akpi-agent-field"><label id="akpi-agent-label">Sales agents</label><button type="button" class="akpi-agent-toggle" data-kpi-picker aria-expanded="${state.picker}" aria-labelledby="akpi-agent-label akpi-agent-summary" aria-controls="akpi-agent-pop" ${state.agents.length&&!state.loading?'':'disabled'}><span id="akpi-agent-summary">${esc(filteredAgentText(state,f))}</span><span aria-hidden="true">&#8964;</span></button><div id="akpi-agent-pop" class="akpi-agent-pop" ${state.picker?'':'hidden'}><label><input type="checkbox" data-kpi-all ${all?'checked':''}> All permitted agents</label>${state.agents.map(agent=>`<label><input type="checkbox" data-kpi-agent-option="${esc(agent.id)}" ${all||ids.has(String(agent.id))?'checked':''}> ${esc(agent.name)}</label>`).join('')}</div></div>`}<label>Period<select data-kpi-period ${disabled}>${PERIODS.map(([id,label])=>`<option value="${id}" ${f.period===id?'selected':''}>${label}</option>`).join('')}</select></label><label>From<input type="date" max="${max}" value="${esc(f.startDate)}" data-kpi-start ${disabled}></label><label>To<input type="date" max="${max}" value="${esc(f.endDate)}" data-kpi-end ${disabled}></label><div class="akpi-actions"><button class="akpi-btn akpi-primary" data-kpi-apply ${state.loading||invalid||!changed?'disabled':''}>Apply</button><button class="akpi-btn" data-kpi-reset ${disabled}>Reset</button></div>${invalid?`<p class="akpi-filter-status" role="status">${f.agentIds===null?'Select at least one permitted agent.':'Choose a valid date range of up to 366 days ending no later than today (Pakistan time).'}</p>`:changed?'<p class="akpi-filter-status" role="status">Filters changed. Apply to update the report.</p>':''}</section>`;
  }
  function chartScale(max){
    if(max<4)return{step:1,max:4};
    const rough=max/4,power=10**Math.floor(Math.log10(rough)),ratio=rough/power;
    const step=Math.max(1,Math.ceil((ratio<=1?1:ratio<=2?2:ratio<=2.5?2.5:ratio<=5?5:10)*power));
    return{step,max:step*4};
  }
  function coverageMarkup(report,role){
    if(role==='HR'||report?.aggregateOnly)return '';
    const rows=list(report.charts.coverage).filter(row=>row.agentId!=='unassigned'),scale=chartScale(Math.max(0,...rows.flatMap(row=>[row.eligible,row.worked]).filter(finite)));
    function bar(value,kind,key,row){
      const known=finite(value),width=known?Math.max(0,Math.min(100,value/scale.max*100)):0;
      const content=`<i class="akpi-track"><i class="akpi-fill ${kind}" style="width:${width}%"></i></i><b>${known?num(value):'—'}</b>`;
      return allowedDetails(report,role)&&known?`<button class="akpi-bar" data-kpi-metric="${key}" data-kpi-agent="${esc(row.agentId)}" aria-label="${esc(row.name)}: ${esc(METRICS[key].label)}, ${num(value)}">${content}</button>`:`<span class="akpi-bar">${content}</span>`;
    }
    const total=report.totals;
   return `<section class="akpi-panel"><header class="akpi-panel-head"><div><h3>Lead work by sales agent</h3><p>Worked leads compared with leads excluding Not Interested</p></div><div class="akpi-legend"><span><i class="akpi-swatch blue"></i>Leads excluding Not Interested</span><span><i class="akpi-swatch gold"></i>Worked leads</span></div></header>${rows.length?`<div class="akpi-coverage">${rows.map(row=>`<div class="akpi-coverage-row"><span title="${esc(row.name)}">${esc(row.name)}</span><div>${bar(row.eligible,'blue','eligiblePool',row)}${bar(row.worked,'gold','workedInception',row)}</div></div>`).join('')}<div class="akpi-coverage-axis"><small>Leads</small><div>${Array.from({length:5},(_,i)=>`<span>${num(i*scale.step)}</span>`).join('')}</div></div></div>`:'<div class="akpi-empty">No sales agents available for this selection.</div>'}<footer class="akpi-chart-footer"><span>Worked / leads excluding Not Interested: <strong>${esc(metricDisplay('workedInception',total.workedInception))} / ${esc(metricDisplay('eligiblePool',total.eligiblePool))}</strong></span><strong>${esc(metricDisplay('workedPct',total.workedPct))}</strong></footer></section>`;
  }
  const TREND_PAD={l:45,r:18,t:14,b:30};
  const COMPARISONS=['calling','connected','attemptCalls','scheduled','meetClient','totalMeeting','company','outside','video'];
  const CHARTS=['coverage','comparison','meetings'];
  function chartFilters(state,id,role){
    const chart=state.charts[id];if(!chart)return '';
    return `<div class="akpi-actions" aria-label="${esc(id)} chart filters"><label>Period<select data-kpi-chart-period="${id}">${PERIODS.filter(([key])=>key!=='custom'||chart.period==='custom').map(([key,label])=>`<option value="${key}" ${chart.period===key?'selected':''}>${label}</option>`).join('')}</select></label>${role==='HR'?'':role==='SALES_AGENT'?`<label>Sales agent<select data-kpi-chart-agent="${id}" disabled><option value="" selected>Only me</option></select></label>`:`<label>Sales agent<select data-kpi-chart-agent="${id}"><option value="">All sales agents</option>${state.agents.filter(agent=>agent.id!=='unassigned').map(agent=>`<option value="${esc(agent.id)}" ${chart.agent===String(agent.id)?'selected':''}>${esc(agent.name)}</option>`).join('')}</select></label>`}</div>`;
  }
  async function loadChart(state,id){
    const chart=state.charts[id],next=host;if(!chart||!next)return;
    const request=++chart.request;chart.loading=true;chart.error=false;chart.report=null;
    const [startDate,endDate]=chart.period==='custom'?[chart.startDate,chart.endDate]:periodDates(chart.period);
    try{
      const result=await next.read('/api/reports/kpi?'+queryFor({startDate,endDate,agentIds:next.role==='SALES_AGENT'?[]:chart.agent?[chart.agent]:[]}),{cacheTtl:0,force:true});
      if(ui!==state||host!==next||chart.request!==request||!next.active())return;
      chart.report=validatedReport(result);
    }catch(error){if(ui!==state||host!==next||chart.request!==request)return;chart.error=true;}
    finally{if(ui===state&&host===next&&chart.request===request){chart.loading=false;if(next.active())repaint();}}
  }
  function ensureCharts(state){
    for(const id of CHARTS){
      if(state.charts[id])continue;
      const chart=state.charts[id]={period:state.filters.period,startDate:state.filters.startDate,endDate:state.filters.endDate,agent:state.filters.agentIds.length===1?state.filters.agentIds[0]:'',request:0,report:null,loading:false,error:false};
      if(state.filters.agentIds.length<=1)chart.report=state.report;
      else void loadChart(state,id);
    }
  }
  function chartSection(state,id,role){
    if(role==='HR'&&id==='coverage')return '';
    const chart=state.charts[id];if(!chart)return '';
    // Evidence buttons in the table use the table snapshot. Chart snapshots
    // have independent filters, so avoid opening evidence from a different one.
    const report=chart.report===state.report?chart.report:chart.report?{...chart.report,canDrilldown:false}:null;
    const content=chart.loading?'<p role="status">Loading chart.</p>':chart.error?`<p role="alert">Chart unavailable. <button class="akpi-btn" data-kpi-chart-retry="${id}">Retry</button></p>`:!report?'':id==='coverage'?coverageMarkup(report,role):id==='comparison'?comparisonMarkup(report,state,role):meetingPieMarkup(report);
    return `<div class="akpi-chart-section">${chartFilters(state,id,role)}${content}</div>`;
  }
  function comparisonMarkup(report,state,role){
    if(role==='HR'||report?.aggregateOnly)return '';
    const keys=state.comparison||['calling','scheduled'];
    const rows=list(report.rows).filter(row=>row.agentId!=='unassigned'), values=rows.flatMap(row=>keys.map(key=>presentationMetric(key,row.metrics?.[key],report,role)?.value)).filter(finite);
    const scale=chartScale(Math.max(0,...values));
    const selector=(index)=>`<label>Comparison ${index+1}<select data-kpi-compare="${index}">${COMPARISONS.map(key=>`<option value="${key}" ${keys[index]===key?'selected':''}>${esc(METRICS[key].label)}</option>`).join('')}</select></label>`;
    const points=rows.map(row=>keys.map(key=>{
      const metric=presentationMetric(key,row.metrics?.[key],report,role);
      return finite(metric?.value)&&metric.status!=='unavailable'?metric.value:null;
    }));
    const width=Math.max(500,rows.length*68+64),height=282,left=45,right=16,top=16,bottom=75;
    const plotHeight=height-top-bottom, x=i=>rows.length===1?(left+width-right)/2:left+i*(width-left-right)/(rows.length-1);
    const y=value=>top+plotHeight*(1-value/scale.max);
    const grid=Array.from({length:5},(_,i)=>{const v=i*scale.step;return `<g><line x1="${left}" x2="${width-right}" y1="${y(v)}" y2="${y(v)}" class="akpi-comparison-grid"/><text x="${left-7}" y="${y(v)+4}" text-anchor="end">${num(v)}</text></g>`;}).join('');
    const lines=keys.map((key,series)=>{
      const color=series?'var(--akpi-gold)':'var(--akpi-blue)';
      const segments=[];let segment=[];
      points.forEach((pair,i)=>{if(pair[series]==null){if(segment.length)segments.push(segment);segment=[];}else segment.push(`${x(i)},${y(pair[series])}`);});
      if(segment.length)segments.push(segment);
      return `<g style="color:${color}">${segments.filter(s=>s.length>1).map(s=>`<polyline points="${s.join(' ')}" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linejoin="round"/>`).join('')}${points.map((pair,i)=>pair[series]==null?'':`<circle cx="${x(i)}" cy="${y(pair[series])}" r="4" fill="currentColor"><title>${esc(rows[i].name)} · ${esc(METRICS[key].label)}: ${num(pair[series])}</title></circle>`).join('')}</g>`;
    }).join('');
    const labels=rows.map((row,i)=>`<text transform="translate(${x(i)},${height-bottom+13}) rotate(-35)" text-anchor="end"><title>${esc(row.name)}</title>${esc(row.name)}</text>`).join('');
    const graph=rows.length?`<div class="akpi-comparison-scroll" tabindex="0" aria-label="Sales agent comparison graph"><svg class="akpi-comparison-graph" viewBox="0 0 ${width} ${height}" style="min-width:${width}px" role="img" aria-label="${esc(METRICS[keys[0]].label)} and ${esc(METRICS[keys[1]].label)} by sales agent">${grid}${lines}${labels}</svg></div><details class="akpi-trend-data"><summary>View agent values</summary><div class="akpi-scroll"><table><thead><tr><th scope="col">Sales agent</th>${keys.map(key=>`<th scope="col">${esc(METRICS[key].label)}</th>`).join('')}</tr></thead><tbody>${rows.map((row,i)=>`<tr><th scope="row">${esc(row.name)}</th>${points[i].map(value=>`<td>${value==null?'-':num(value)}</td>`).join('')}</tr>`).join('')}</tbody></table></div></details>`:'<div class="akpi-empty">No sales agents available for this selection.</div>';
    return `<section class="akpi-panel"><header class="akpi-panel-head"><div><h3>Performance comparison</h3><p>Recorded tasks by sales agent in the selected period</p></div></header><div class="akpi-actions">${selector(0)}${selector(1)}</div><div class="akpi-legend">${keys.map((key,index)=>`<span><i class="akpi-swatch ${index?'gold':'blue'}"></i>${esc(METRICS[key].label)}</span>`).join('')}</div>${graph}<details class="akpi-trend-data"><summary>Daily activity trend</summary>${trendMarkup(report,state.trend,role,state.trendIndex)}</details></section>`;
  }
  function selectedTrendIndex(index,count){return Number.isSafeInteger(index)?Math.max(0,Math.min(count-1,index)):Math.max(0,count-1);}
  function trendDayText(report,rows,keys,index,role){
    const row=rows[index];if(!row)return 'No recorded dates.';
    const day=trendPeriodLabel(row);
    return day+' · '+keys.map(key=>{const v=trendValue(report,row,key,role);return METRICS[key].label+': '+(finite(v)?num(v)+(recordedOnly(report,key)?' recorded':''):'Unavailable');}).join(' · ');
  }
  function trendPeriodLabel(row){const first=dateLabel(row.date),last=dateLabel(row.endDate);return first?(last&&row.date!==row.endDate?first+' - '+last:first):String(row.label||row.date||'Date unavailable');}
  function trendMarkup(report,choice,role,index=null){
    const keys=TREND[choice][1],rows=list(report.charts.trend),active=rows.some(row=>keys.some(key=>finite(trendValue(report,row,key,role))));
    const selected=selectedTrendIndex(index,rows.length),dayText=trendDayText(report,rows,keys,selected,role);
    const partial=keys.some(key=>recordedOnly(report,key)&&rows.some(row=>finite(trendValue(report,row,key,role)))),label=key=>esc(METRICS[key].label)+(recordedOnly(report,key)?' (recorded only)':''),grouped=rows.some(row=>row.endDate&&row.endDate!==row.date);
    const notice=partial?'<p class="akpi-trend-partial" id="akpi-trend-partial-note">Partial source coverage: recorded events only. Zero means none recorded in that period, not proof of no activity.</p>':'';
    return `<section class="akpi-panel"><header class="akpi-panel-head"><div><h3>Performance trend</h3><p>Recorded events by date (Pakistan time)</p></div><label><span class="akpi-sr-only">Trend metric</span><select data-kpi-trend>${Object.entries(TREND).map(([id,[label]])=>`<option value="${id}" ${id===choice?'selected':''}>${label}</option>`).join('')}</select></label></header><div class="akpi-legend akpi-trend-legend">${keys.map((key,i)=>`<span><i class="akpi-swatch ${i?'green':'gold'}"></i>${label(key)}</span>`).join('')}</div>${notice}${active?`<div class="akpi-canvas-wrap"><canvas data-kpi-canvas role="slider" tabindex="0" aria-label="${esc(TREND[choice][0])} trend by date" aria-describedby="akpi-trend-instructions${partial?' akpi-trend-partial-note':''}" aria-valuemin="1" aria-valuemax="${rows.length}" aria-valuenow="${selected+1}" aria-valuetext="${esc(dayText)}"></canvas></div><p id="akpi-trend-instructions" class="akpi-sr-only">Explore dates with Left and Right arrow keys, Home or End. ${grouped?'Grouped period':'Daily'} values are listed below.</p><div class="akpi-trend-readout" data-kpi-trend-readout>${esc(dayText)}</div><details class="akpi-trend-data"><summary>${grouped?'View period values':'View daily values'}</summary><div class="akpi-scroll"><table><thead><tr><th scope="col">${grouped?'Date range':'Date'}</th>${keys.map(key=>`<th scope="col">${label(key)}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>`<tr><th scope="row">${esc(grouped?trendPeriodLabel(row):row.date||row.label)}</th>${keys.map(key=>`<td>${finite(trendValue(report,row,key,role))?num(trendValue(report,row,key,role)):'—'}</td>`).join('')}</tr>`).join('')}</tbody></table></div></details>`:'<div class="akpi-empty">Trend data unavailable for this selection.</div>'}<footer class="akpi-chart-footer"><span>Selected period</span><strong>${esc(dateLabel(report.range.startDate))} – ${esc(dateLabel(report.range.endDate))}</strong></footer></section>`;
  }
  const MEETING_DISTRIBUTION=[
    {id:'company',label:'Company',color:'blue'},
    {id:'outside',label:'Outside',color:'green'},
    {id:'video',label:'Video Meeting',color:'gold'},
    {id:'attempt',label:'Attempt',color:'red'},
    {id:'unclassified',label:'Unclassified outcome / mode',color:'neutral'}
  ];
  function meetingDistribution(report){
    const keys=['totalMeeting','done','attemptMeeting','company','outside','video','meetingUnknownOutcome','meetingUnknownMode'];
    const metrics=report?.totals;
    const unavailable=reason=>({status:'unavailable',total:null,segments:[],reason});
    if(keys.some(key=>!['available','partial'].includes(metrics?.[key]?.status)||!Number.isSafeInteger(metrics[key].value)||metrics[key].value<0))return unavailable('One or more performed meeting counts are unavailable for this selection.');
    const count=key=>metrics[key].value;
    const total=count('totalMeeting'),done=count('done'),attempt=count('attemptMeeting'),unknownOutcome=count('meetingUnknownOutcome'),unknownMode=count('meetingUnknownMode');
    if(done!==count('company')+count('outside')+count('video')+unknownMode||total!==done+attempt+unknownOutcome)return unavailable('Recorded meeting outcome and mode totals do not reconcile.');
    const counts=[count('company'),count('outside'),count('video'),attempt,unknownMode+unknownOutcome];
    // Combined unknown mode/outcome values are disjoint: unknown mode belongs only to Done.
    if(counts.reduce((sum,value)=>sum+value,0)!==total)return unavailable('Recorded meeting composition does not reconcile.');
    const partial=keys.some(key=>metrics[key].status==='partial');
    return {status:partial?'partial':'available',total,segments:MEETING_DISTRIBUTION.map((segment,index)=>({...segment,count:counts[index]}))};
  }
  function meetingPieMarkup(report){
    const data=meetingDistribution(report),partial=data.status==='partial';
    const notice=partial?'<p class="akpi-meeting-notice">Partial source coverage: recorded meetings only. Zero means none recorded, not proof of no activity.</p>':'';
    let position=0;
    const present=data.segments.filter(segment=>segment.count>0);
    const stops=present.map(segment=>{
      const start=position/data.total*100;position+=segment.count;const end=position/data.total*100;
      return `var(--akpi-meeting-${segment.color}) ${start}% ${end}%`;
    });
    // Explicit final stop also keeps a single 100% slice a valid conic gradient.
    const ring=data.total>0?[...stops,`var(--akpi-meeting-${present.at(-1).color}) 100%`].join(', '):'';
    const totalLabel=partial?'Recorded total':'Total meetings';
    const chart=ring?`<div class="akpi-meeting-ring" data-kpi-meeting-ring aria-hidden="true" style="--akpi-meeting-gradient:conic-gradient(${ring})"><div><strong>${num(data.total)}</strong><span>${totalLabel}</span></div></div>`:`<div class="akpi-meeting-zero" role="status">${partial?'No meetings recorded for this selection.':'No performed meetings for this selection.'}</div>`;
    const legend=data.segments.map(segment=>`<li><i class="akpi-meeting-swatch ${segment.color}" aria-hidden="true"></i><span>${esc(segment.label)}</span><strong>${num(segment.count)}</strong>${data.total>0?`<small>${num(segment.count/data.total*100,1)}%</small>`:''}</li>`).join('');
    return `<section class="akpi-panel akpi-meeting-panel" aria-labelledby="akpi-meeting-pie-title"><header class="akpi-panel-head"><div><h3 id="akpi-meeting-pie-title">Meeting task breakdown</h3><p>Performed meetings by result and completed mode</p></div></header>${data.status==='unavailable'?`<div class="akpi-empty"><strong>Meeting breakdown unavailable</strong><p>${esc(data.reason)}</p></div>`:`${notice}<div class="akpi-meeting-content">${chart}<div class="akpi-meeting-legend"><strong>${esc(totalLabel)}: ${num(data.total)}</strong><ul aria-label="Meeting task breakdown counts">${legend}</ul></div></div>`}<footer class="akpi-chart-footer"><span>Excludes Meeting Scheduled and Meet Client</span><span>${partial?'Share of recorded meetings only':'Performed tasks only'}</span></footer></section>`;
  }
  const SUMMARY_LABELS={leads:'% Lead Worked',calls:'Total Call',meetings:'Total Meetings',messages:'Total Messages',followups:'Total Next Tasks',sales:'Verified sales (PKR)'};
  function groupSummary(group,metrics,agentId,report,role){
    const value=key=>esc(metricDisplay(key,presentationMetric(key,metrics?.[key],report,role)));
    const main=key=>metricCell(key,metrics?.[key],agentId,report,role);
    let body='';
    if(group.id==='leads'){
      const pct=metrics?.workedPct?.value;
      body=main('workedPct')+`<small>${value('worked')} intake worked &#183; ${value('total')} received</small>`+(finite(pct)?`<span class="akpi-mini-progress" aria-hidden="true"><i style="width:${Math.max(0,Math.min(100,pct))}%"></i></span>`:'');
    }else if(group.id==='calls')body=main('calling')+`<small>${value('connected')} answered &#183; ${value('attemptCalls')} not answered</small>`;
    else if(group.id==='meetings')body=main('totalMeeting')+`<small>${value('done')} done &#183; ${value('attemptMeeting')} attempts</small>`;
    else if(group.id==='messages')body=main('messageTotal')+`<small>${value('whatsapp')} WhatsApp &#183; ${value('sms')} SMS</small>`;
    else if(group.id==='followups')body=main('nextTasks')+`<small>${value('followupScheduled')} follow-ups &#183; ${value('openNext')} pending</small><small>${value('overdueTasks')} overdue</small>`;
    else body=main('salesValue')+`<small>${value('salesCount')} sales</small><small class="akpi-target-line">${value('targetValuePct')} value target</small>`;
    return '<div class="akpi-summary-cell">'+body+'</div>';
  }
  function tableMarkup(report,state,role){
    const rows=role==='HR'||report.aggregateOnly?[]:list(report.rows),aggregate=role==='HR'||report.aggregateOnly;
    const cells=(metrics,agentId)=>GROUPS.map(group=>state.expanded.has(group.id)?group.metrics.map((key,index)=>`<td class="${index===group.metrics.length-1?'akpi-group-sep':''}">${metricCell(key,metrics?.[key],agentId,report,role)}</td>`).join(''):`<td class="akpi-group-sep">${groupSummary(group,metrics,agentId,report,role)}</td>`).join('');
    const agentName=row=>{
      const name=String(row.name||'Unassigned');
      const initials=name.trim().split(/\s+/).slice(0,2).map(word=>word[0]||'').join('').toUpperCase();
      return `<span class="akpi-agent-avatar" aria-hidden="true">${esc(initials||'-')}</span><span class="akpi-agent-name">${esc(name)}</span>`;
    };
    const total=rows.length===1?'1 reporting group':`${rows.length} reporting groups`;
    const columns=1+GROUPS.reduce((n,group)=>n+(state.expanded.has(group.id)?group.metrics.length:1),0);
    return `<section class="akpi-panel akpi-table-panel"><header class="akpi-panel-head"><div><h3>Agent-wise KPI performance</h3><p>${aggregate?'Permission-scoped aggregate totals.':'Expand groups to view each KPI. Select available values to view source records.'}</p></div><div class="akpi-actions"><button class="akpi-btn" data-kpi-expand aria-disabled="${state.expanded.size===GROUPS.length}">Expand all</button><button class="akpi-btn" data-kpi-collapse aria-disabled="${!state.expanded.size}">Collapse all</button></div></header><div class="akpi-scroll akpi-matrix-scroll" tabindex="0" aria-label="KPI matrix, scroll horizontally if needed"><table class="akpi-table"><caption class="akpi-sr-only">KPI metrics by agent with selected-scope totals</caption><thead><tr class="akpi-grouphead"><th class="akpi-agent-col" rowspan="2" scope="col">${aggregate?'Scope':'Sales agent'}</th>${GROUPS.map(group=>{const open=state.expanded.has(group.id);return `<th scope="colgroup" colspan="${open?group.metrics.length:1}" class="akpi-group-sep"><button data-kpi-group="${group.id}" aria-expanded="${open}" title="${open?'Collapse':'Expand'} ${esc(group.title)}"><span class="akpi-plus" aria-hidden="true">${open?'-':'+'}</span>${esc(group.title)}</button></th>`;}).join('')}</tr><tr class="akpi-subhead">${GROUPS.map(group=>state.expanded.has(group.id)?group.metrics.map((key,index)=>`<th scope="col" class="${index===group.metrics.length-1?'akpi-group-sep':''}" title="${esc(METRICS[key].desc)}">${esc(METRICS[key].label)}</th>`).join(''):`<th scope="col" class="akpi-group-sep akpi-summary-head">${SUMMARY_LABELS[group.id]}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>`<tr><th class="akpi-agent-col" scope="row"><span class="akpi-agent-label">${agentName(row)}</span></th>${cells(row.metrics,row.agentId)}</tr>`).join('')}${!aggregate&&!rows.length?`<tr><td colspan="${columns}" class="akpi-no-rows">No agent rows available for this selection.</td></tr>`:''}</tbody><tfoot><tr class="akpi-total-row"><th class="akpi-agent-col" scope="row">Total<small>${aggregate?'Aggregate only':total}</small></th>${cells(report.totals,'all')}</tr></tfoot></table></div><div class="akpi-note">Total Leads includes all owned leads through the end date. Assigned Leads excludes Unassigned. Worked Leads includes Not Interested. % Lead Worked excludes Not Interested from both worked and eligible leads.<br>- unavailable or not measured &#183; N/A not applicable &#183; * partial source coverage. Totals are recalculated by the server, not averages of percentages.</div></section>`;
  }
  const ASSIGNMENT_STATES=Object.freeze({all:'Assignments',timely:'On time',worked_late:'Worked late',overdue_untouched:'Overdue untouched',pending:'Pending',transferred_before_deadline:'Transferred before deadline',unknown:'Unknown'});
  const ASSIGNMENT_COUNTS=Object.freeze({all:'assignmentCount',timely:'timely',worked_late:'workedLate',overdue_untouched:'overdueUntouched',pending:'pending',transferred_before_deadline:'transferredBeforeDeadline',unknown:'unknown'});
  function responseAccountabilityMarkup(report,role){
    const summary=report?.responseAccountability;
    if(role==='HR'||report?.aggregateOnly||!summary)return '';
    const count=value=>Number.isSafeInteger(value)&&value>=0?num(value):'—';
    const compliance=value=>value?.status==='available'&&finite(value.compliancePct)&&value.compliancePct>=0&&value.compliancePct<=100?num(value.compliancePct,1)+'%':'—';
    const headers=[...Object.values(ASSIGNMENT_STATES),'SLA compliance'];
    const cells=(value,agentId)=>Object.keys(ASSIGNMENT_STATES).map(state=>{
      const amount=value?.[ASSIGNMENT_COUNTS[state]], label=count(amount);
      return allowedDetails(report,role)&&['available','partial'].includes(value?.status)&&Number.isSafeInteger(amount)&&amount>0
        ? `<button type="button" class="akpi-value" data-kpi-assignment-agent="${esc(agentId)}" data-kpi-assignment-state="${state}" aria-label="View ${esc(ASSIGNMENT_STATES[state])} assignment evidence">${esc(label)}</button>`
        : esc(label);
    }).concat(esc(compliance(value)));
    const rows=list(report.rows).filter(row=>row.agentId!=='unassigned'&&row.responseAccountability);
    const row=(name,value,agentId)=>`<tr><th scope="row">${esc(name)}</th>${cells(value,agentId).map(item=>`<td>${item}</td>`).join('')}</tr>`;
    const coverage=summary.status==='available'?'Verified assignment evidence for the selected cohort.':summary.status==='partial'?'Some assignment history is unverified. Recorded counts are shown; SLA percentage is withheld.':'Assignment evidence unavailable. SLA percentage is withheld.';
    return `<section class="akpi-panel" aria-labelledby="akpi-assignment-sla-title"><header class="akpi-panel-head"><div><h3 id="akpi-assignment-sla-title">Assignment SLA · 24 hours</h3><p>${esc(coverage)} Select a nonzero count to review its assignment history.</p></div></header><div class="akpi-scroll" tabindex="0" aria-label="Assignment SLA by sales agent"><table class="akpi-evidence-table"><thead><tr><th scope="col">Sales agent</th>${headers.map(header=>`<th scope="col">${esc(header)}</th>`).join('')}</tr></thead><tbody>${rows.map(item=>row(item.name,item.responseAccountability,item.agentId)).join('')}</tbody><tfoot>${row('Selected scope',summary,'all')}</tfoot></table></div><p class="akpi-note">Assignments starting within the selected period for currently visible leads. Compliance = on-time responses / (on-time + worked late + overdue untouched). Pending, early transfers and unknowns are separate. Unverified dates remain unknown. The original receipt-based ART above remains a separate measure; this history is not the live action centre.</p></section>`;
  }
  function definitionsMarkup(){
    return `<details class="akpi-panel akpi-definitions"><summary>Metric definitions &amp; reporting rules</summary><div class="akpi-definition-grid"><div><h4>Leads</h4><dl><dt>% Lead Worked</dt><dd>${esc(METRICS.workedPct.desc)}</dd><dt>ART % on New Leads</dt><dd>${esc(METRICS.art.desc)}</dd><dt>Overdue</dt><dd>${esc(METRICS.overdue.desc)}</dd><dt>Pending Tasks / Overdue Tasks</dt><dd>${esc(METRICS.openNext.desc)} ${esc(METRICS.overdueTasks.desc)}</dd></dl></div><div><h4>Calls, meetings &amp; messages</h4><dl><dt>Call purpose and outcome</dt><dd>Answered and Not Answered are distinct recorded call outcomes. Historical unclassified outcomes remain in Total Call.</dd><dt>Meeting and next task</dt><dd>Done and Attempt are performed meeting outcomes; Company, Outside and Video Meeting describe completed meeting modes. Meeting Scheduled and Meet Client are planned work and excluded from the performed-meeting pie chart.</dd><dt>Messages</dt><dd>WhatsApp, SMS, Email and Catalogue are recorded message channels; unclassified channels remain in Total Messages.</dd></dl></div><div><h4>Closed Won &amp; targets</h4><dl><dt>Verified sales</dt><dd>${esc(METRICS.salesCount.desc)} ${esc(METRICS.salesValue.desc)}</dd><dt>Target achievement</dt><dd>${esc(METRICS.targetValuePct.desc)} ${esc(METRICS.targetAchieved.desc)}</dd></dl></div></div></details>`;
  }
  function recordText(value){return value==null||typeof value==='object'?'—':esc(value);}
  function evidenceTime(record){
    const value=record.dateTime||record.occurredAt||record.timestamp||record.at||record.createdAt||record.dueAt||record.date;
    if(value==null)return'—';
    if(validDay(value))return esc(dateLabel(value));
    const instant=new Date(value);
    return Number.isFinite(instant.getTime())?esc(new Intl.DateTimeFormat('en-PK',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Karachi'}).format(instant))+' PKT':recordText(value);
  }
  function evidenceOutcome(record){
    const value=record.outcome||record.detail||record.status||record.state||record.category||record.reason||record.purpose||record.channel||record.mode||record.kind||record.label||record.type;
    if(value!=null)return recordText(value);
    if(typeof record.worked==='boolean')return record.worked?'Worked':'Not worked';
    if(typeof record.timely==='boolean')return record.timely?'Within SLA':'Outside SLA';
    return '—';
  }
  function exactFraction(value){
    if(!value||typeof value.numerator!=='string'||typeof value.denominator!=='string'||!/^\d{1,40}$/.test(value.numerator)||!/^[1-9]\d{0,39}$/.test(value.denominator))return '';
    return value.denominator==='1'?'':value.numerator+'/'+value.denominator;
  }
  function financialAgentName(record,report){
    const entries=[...list(report.agents),...list(report.rows)];
    const agent=typeof record.agentId==='string'&&entries.find(item=>String(item.id??item.agentId)===record.agentId);
    // Render the report's scoped staff label, never an unprojected/raw identifier or row name.
    return agent?.name?esc(agent.name):record.agentId==='unassigned'?'Unassigned':'Not available';
  }
  function relevantFinancialEvidence(record,key){
    if(record?.category==='verifiedSale')return SALE_METRICS.has(key)||ACHIEVEMENT_METRICS.has(key);
    if(record?.category==='verifiedTarget')return TARGET_METRICS.has(key)||ACHIEVEMENT_METRICS.has(key);
    return false;
  }
  function financialEvidenceTable(records,report,key){
    const permitted=records.filter(record=>relevantFinancialEvidence(record,key));
    if(!permitted.length)return '<div class="akpi-empty">No permitted financial source records available.</div>';
    const exactNote=(fraction,units)=>fraction?'<small>Exact '+esc(fraction)+' '+units+'</small>':'';
    const count=value=>Number.isSafeInteger(value)&&value>=0&&value<=3660?value:null;
    return `<div class="akpi-scroll" tabindex="0" aria-label="Financial evidence, scroll horizontally if needed"><table class="akpi-evidence-table akpi-finance-evidence"><thead><tr><th>Source</th><th>Agent</th><th>Recognition / allocation</th><th>Quantity</th><th>Amount (PKR)</th></tr></thead><tbody>${permitted.map(record=>{
      const target=record.category==='verifiedTarget',days=count(record.workingDays),allocated=count(record.allocatedWorkingDays);
      const working=target&&days!==null&&allocated!==null&&days>0&&allocated<=days?`<small>${allocated} of ${days} approved working days</small>`:'';
      const period=target&&validDay(record.periodStart)&&validDay(record.periodEnd)&&record.periodStart<=record.periodEnd?esc(dateLabel(record.periodStart))+' - '+esc(dateLabel(record.periodEnd)):'-';
      const iso=typeof record.at==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(record.at)&&Number.isFinite(Date.parse(record.at))&&new Date(record.at).toISOString()===(record.at.includes('.')?record.at:record.at.replace(/Z$/,'.000Z'))?evidenceTime({at:record.at}):'-';
      const qty=decimalText(record.quantity,6),amount=decimalText(record.amountPkr,2,2);
      return `<tr><td>${target?'Verified target':'Verified sale'}${working}</td><td>${financialAgentName(record,report)}</td><td>${target?period:iso}</td><td>${esc(qty)}${target?exactNote(exactFraction(record.quantityExact),'units'):''}</td><td>${esc(amount)}${target?exactNote(exactFraction(record.amountMinorExact),'paisa'):''}</td></tr>`;
    }).join('')}</tbody></table></div><p class="akpi-finance-note">Financial records are read only. Prorated rows are displayed to six quantity decimals and two PKR decimals; exact fractions explain allocation. KPI totals are calculated on the server, not from displayed rows.</p>`;
  }
  function financialDenominatorMarkup(key,metrics){
    const pairs=key==='targetAchieved'?['targetQtyPct','targetValuePct']:(key==='targetQtyPct'||key==='targetValuePct')?[key]:key==='averageSale'?['averageSale']:[];
    const rows=pairs.map(metricKey=>{
      const m=metrics?.[metricKey],money=metricKey!=='targetQtyPct';
      const numerator=decimalText(m?.numerator,money?2:6,money?2:0);
      const denominator=decimalText(m?.denominator,metricKey==='targetValuePct'?2:6,metricKey==='targetValuePct'?2:0);
      if(!m||['unavailable','na'].includes(m.status)||numerator==='-'||denominator==='-')return '';
      const label=metricKey==='targetQtyPct'?'Verified sales / prorated target (units)':metricKey==='targetValuePct'?'Verified sales / prorated target (PKR)':'Verified PKR / sales count';
      return `<dt>${label}</dt><dd>${esc(numerator)} / ${esc(denominator)}</dd>`;
    }).filter(Boolean).join('');
    return rows?`<dl class="akpi-finance-breakdown">${rows}</dl>`:'';
  }
  function assignmentElapsed(milliseconds){
    if(!Number.isSafeInteger(milliseconds)||milliseconds<0)return '-';
    const hours=Math.floor(milliseconds/3600000),minutes=Math.floor(milliseconds%3600000/60000),seconds=Math.floor(milliseconds%60000/1000),remainder=milliseconds%1000;
    return hours+':'+String(minutes).padStart(2,'0')+':'+String(seconds).padStart(2,'0')+(remainder?'.'+String(remainder).padStart(3,'0'):'');
  }
  function assignmentEvidenceMarkup(drawer,report,role){
    if(!drawer||!Object.hasOwn(ASSIGNMENT_STATES,drawer.state)||!allowedDetails(report,role))return '';
    const agent=list(report.rows).find(row=>String(row.agentId)===drawer.agentId);
    const records=list(drawer.records);
    const stamp=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))?evidenceTime({at:value}):'-';
    const recordRows=records.map(record=>{
      const unknown=record.state==='unknown';
      const date=value=>unknown?'-':stamp(value);
      const active=unknown||record.activeAtCutoff==null?'Unknown':record.activeAtCutoff?'Active':'Ended';
      return `<tr><td>${recordText(record.leadId)}<small>Assignment: ${recordText(record.assignmentId)}</small></td><td>${recordText(record.agentName||record.agentId)}</td><td>${recordText(ASSIGNMENT_STATES[record.state]||'Unknown')}<small>${recordText(active)} at cutoff</small>${record.reason?`<small>${recordText(record.reason)}</small>`:''}</td><td>${date(record.assignedAt)}</td><td>${date(record.endedAt)}</td><td>${date(record.deadlineAt)}</td><td>${date(record.observedResponseAt)}</td><td>${unknown?'-':esc(assignmentElapsed(record.elapsedMs))}</td></tr>`;
    }).join('');
    const summary=drawer.agentId==='all'?report.responseAccountability:agent?.responseAccountability;
    return `<div class="akpi-overlay" data-kpi-close></div><aside class="akpi-drawer akpi-assignment-drawer" role="dialog" aria-modal="true" aria-labelledby="akpi-assignment-evidence-title"><header class="akpi-drawer-head"><div><div class="akpi-eyebrow">Assignment SLA evidence / Read only</div><h2 id="akpi-assignment-evidence-title">${esc(ASSIGNMENT_STATES[drawer.state])}</h2><p>${esc(agent?.name||'Selected scope')} · ${esc(dateLabel(report.range.startDate))} - ${esc(dateLabel(report.range.endDate))} · PKT</p></div><button type="button" class="akpi-btn" data-kpi-close aria-label="Close assignment evidence">x</button></header><p class="akpi-note">Assignment epochs on currently visible leads, assessed before ${stamp(report.range.cutoffUtcExclusive)} PKT. The historical owner and active/ended state refer to that cutoff, not necessarily today's owner. ${summary?.status==='partial'?'Some source history is incomplete; the compliance percentage is withheld.':''}</p>${drawer.error?`<div class="akpi-empty" role="alert">${esc(drawer.error)} <button type="button" class="akpi-btn" data-kpi-reload>Refresh report</button></div>`:''}${records.length?`<div class="akpi-scroll" tabindex="0" aria-label="Assignment evidence, scroll horizontally if needed"><table class="akpi-evidence-table"><thead><tr><th scope="col">Lead / assignment ID</th><th scope="col">Assigned agent</th><th scope="col">Response state</th><th scope="col">Verified assigned</th><th scope="col">Verified ended</th><th scope="col">Response deadline</th><th scope="col">Verified response observed</th><th scope="col">Exact elapsed (h:mm:ss)</th></tr></thead><tbody>${recordRows}</tbody></table></div>`:''}${drawer.loading?'<div class="akpi-empty" role="status">Loading permitted assignment evidence.</div>':!records.length&&!drawer.error?'<div class="akpi-empty">No assignment evidence available for this selection.</div>':''}${drawer.total!=null?`<p>Showing ${num(records.length)} of ${num(drawer.total)} assignments</p>`:''}<div class="akpi-actions">${drawer.nextCursor!=null&&!drawer.loading&&!drawer.error?'<button type="button" class="akpi-btn" data-kpi-more>Load more assignments</button>':''}${drawer.total>0&&!drawer.loading&&!drawer.error?`<button type="button" class="akpi-btn akpi-primary" data-kpi-assignment-export ${drawer.exporting?'disabled':''}>${drawer.exporting?'Exporting...':'Download assignment CSV'}</button>`:''}</div><p class="akpi-note">A verified observed response can establish on-time work even if earlier work history is incomplete; exact elapsed time remains blank unless measured. Unknown dates are not fabricated. Contact details and activity descriptions are not included.</p></aside>`;
  }
  function evidenceMarkup(drawer,report,role){
    if(drawer?.kind==='assignment')return assignmentEvidenceMarkup(drawer,report,role);
    if(!drawer||!EVIDENCE_KEYS.has(drawer.metric)||!financeReady(report,drawer.metric,role)||!allowedDetails(report,role))return'';
    const row=list(report.rows).find(item=>String(item.agentId)===drawer.agentId),metrics=drawer.agentId==='all'?report.totals:row?.metrics,metric=presentationMetric(drawer.metric,metrics?.[drawer.metric],report,role),financial=isFinancial(drawer.metric),records=list(drawer.records).filter(record=>!financial||relevantFinancialEvidence(record,drawer.metric));
    return `<div class="akpi-overlay" data-kpi-close></div><aside class="akpi-drawer" role="dialog" aria-modal="true" aria-labelledby="akpi-evidence-title"><header class="akpi-drawer-head"><div><div class="akpi-eyebrow">KPI evidence · Read only</div><h2 id="akpi-evidence-title">${esc(METRICS[drawer.metric].label)}</h2><p>${esc(row?.name||'Selected scope')} · ${esc(dateLabel(report.range.startDate))} – ${esc(dateLabel(report.range.endDate))}</p></div><button class="akpi-btn" data-kpi-close aria-label="Close KPI evidence">×</button></header><div class="akpi-evidence-summary"><strong>${esc(metricDisplay(drawer.metric,metric))}</strong><p>${esc(metricTitle(drawer.metric,metric))}</p>${financial?financialDenominatorMarkup(drawer.metric,metrics):''}</div>${drawer.error?`<div class="akpi-empty" role="alert">${esc(drawer.error)}<button class="akpi-btn" data-kpi-reload>Refresh report</button></div>`:''}${records.length?(financial?financialEvidenceTable(records,report,drawer.metric):`<div class="akpi-scroll" tabindex="0" aria-label="Source evidence, scroll horizontally if needed"><table class="akpi-evidence-table"><thead><tr><th>Record</th><th>Agent</th><th>Date / time</th><th>Outcome</th></tr></thead><tbody>${records.map(record=>`<tr><td>${recordText(record.leadId||record.lead_id||record.entityId||record.recordId||record.eventId||record.planId||record.id)}${record.recordId&&record.leadId?`<small>${recordText(record.recordId)}</small>`:''}</td><td>${recordText(record.agentName||record.agent||record.agentId||record.actorId||record.ownerId)}</td><td>${evidenceTime(record)}</td><td>${evidenceOutcome(record)}</td></tr>`).join('')}</tbody></table></div>`):''}${drawer.loading?'<div class="akpi-empty" role="status">Loading permitted source records…</div>':!records.length&&!drawer.error?'<div class="akpi-empty">No source records available for this metric.</div>':''}${drawer.total!=null?`<p>Showing ${num(records.length)} of ${num(drawer.total)} records</p>`:''}${drawer.nextCursor!=null&&!drawer.loading&&!drawer.error?'<button class="akpi-btn" data-kpi-more>Load more records</button>':''}</aside>`;
  }
  function render(next){
    const state=initialize(next),report=state.report,ready=Boolean(report&&!state.loading&&!state.error),role=next.role==='HR'||report?.aggregateOnly?'HR':next.role;
    if(ready)root.requestAnimationFrame?.(()=>{if(ui===state&&host.active())drawTrend();});
    const applied=ready?`<div class="akpi-snapshot" aria-live="polite"><span>${esc(dateLabel(report.range.startDate))} - ${esc(dateLabel(report.range.endDate))} &#183; Pakistan time</span><span>${esc(role==='HR'?'Aggregate only':role==='SALES_AGENT'?'My report · Own data only':filteredAgentText(state))}${report.range.asOf?' &#183; As of '+evidenceTime({at:report.range.asOf}):''} &#183; ${refreshEligible(state)?refreshBlocked(state)?'Auto refresh paused':'Auto refresh about every 2 min':'Historical snapshot: manual refresh'}</span></div>`:'';
    const drawer=ready?evidenceMarkup(state.drawer,report,role):'';
    return `<section id="report-panel-kpi" class="aureum-kpi" aria-label="KPI report"><div class="akpi-workspace" ${drawer?'inert':''}><header class="akpi-title"><div><div class="akpi-eyebrow">Reports / KPI</div><h2>KPI Report</h2><p>Track agent performance, work coverage, task outcomes and sales.</p></div><div class="akpi-actions"><button class="akpi-btn" data-kpi-reload ${state.loading?'disabled':''}>Refresh</button><button class="akpi-btn akpi-primary" data-kpi-export ${ready&&report.snapshotId&&!state.exporting&&!draftChanged(state)?'':'disabled'}>${state.exporting?'Exporting...':'Download CSV'}</button></div></header>${state.loading?'<div class="akpi-panel akpi-empty" role="status">Loading permission-scoped KPI report.</div>':state.error?`<div class="akpi-panel akpi-empty" role="alert"><strong>Unable to load KPI report</strong><p>${esc(state.error)}</p><button class="akpi-btn" data-kpi-reload>Retry</button></div>`:ready?`${applied}<div class="akpi-charts ${role==='HR'?'akpi-aggregate':''}">${chartSection(state,'coverage',role)}${chartSection(state,'comparison',role)}${chartSection(state,'meetings',role)}</div>${filtersMarkup(state,role)}${tableMarkup(report,state,role)}${responseAccountabilityMarkup(report,role)}${definitionsMarkup()}`:'<div class="akpi-panel akpi-empty">Refresh to load the KPI report.</div>'}</div>${drawer}</section>`;
  }
  function drawTrend(){
    const canvas=root.document?.querySelector('[data-kpi-canvas]');
    if(!canvas||!ui?.report)return;
    const context=canvas.getContext('2d');if(!context)return;
    const rows=list(ui.report.charts.trend),keys=TREND[ui.trend][1],width=canvas.clientWidth,height=canvas.clientHeight,role=host.role;
    if(!width||!height)return;
    const ratio=Math.min(2,root.devicePixelRatio||1);
    canvas.width=Math.round(width*ratio);canvas.height=Math.round(height*ratio);context.scale(ratio,ratio);
    const pad=TREND_PAD,w=width-pad.l-pad.r,h=height-pad.t-pad.b;
    if(w<=0||h<=0)return;
    const scale=chartScale(Math.max(0,...rows.flatMap(row=>keys.map(key=>trendValue(ui.report,row,key,role))).filter(finite)));
    const style=root.getComputedStyle(canvas),css=(name,fallback)=>style.getPropertyValue(name).trim()||fallback,grid=css('--akpi-line','#373a40'),muted=css('--akpi-muted','#a8a9b0');
    const x=i=>pad.l+(rows.length===1?w/2:i*w/(rows.length-1)),y=value=>pad.t+h-value/scale.max*h;
    context.font='11px Inter, sans-serif';context.textAlign='right';context.textBaseline='middle';
    for(let i=0;i<=4;i++){
      const value=scale.step*i,yy=y(value);context.beginPath();context.strokeStyle=grid;context.moveTo(pad.l,yy);context.lineTo(width-pad.r,yy);context.stroke();context.fillStyle=muted;context.fillText(num(value),pad.l-8,yy);
    }
    context.textAlign='center';context.textBaseline='top';
    const stride=Math.max(1,Math.ceil(rows.length/Math.max(2,Math.floor(w/68))));
    rows.forEach((row,i)=>{if(i%stride===0||i===rows.length-1){const label=String(row.label||row.date||'');context.fillText(label.length===10?label.slice(5):label,x(i),height-pad.b+8);}});
    const selected=selectedTrendIndex(ui.trendIndex,rows.length);ui.trendIndex=selected;
    const dayText=trendDayText(ui.report,rows,keys,selected,role);
    canvas.setAttribute('aria-valuenow',String(selected+1));canvas.setAttribute('aria-valuetext',dayText);
    const readout=root.document.querySelector('[data-kpi-trend-readout]');if(readout&&readout.textContent!==dayText)readout.textContent=dayText;
    if(rows.length){context.beginPath();context.strokeStyle=muted;context.lineWidth=1;context.setLineDash?.([3,3]);context.moveTo(x(selected),pad.t);context.lineTo(x(selected),height-pad.b);context.stroke();context.setLineDash?.([]);}
    keys.forEach((key,index)=>{const color=index?css('--akpi-green','#76cba8'):css('--akpi-gold','#d8b969');context.strokeStyle=color;context.lineWidth=2.5;context.beginPath();let active=false;rows.forEach((row,i)=>{const v=trendValue(ui.report,row,key,role);if(!finite(v)){active=false;return;}if(!active)context.moveTo(x(i),y(v));else context.lineTo(x(i),y(v));active=true;});context.stroke();context.fillStyle=color;rows.forEach((row,i)=>{const v=trendValue(ui.report,row,key,role);if(finite(v)){context.beginPath();context.arc(x(i),y(v),i===selected?4:2.5,0,Math.PI*2);context.fill();}});});
  }
  function exploreTrend(index){
    const count=list(ui?.report?.charts?.trend).length;
    if(!count)return;
    const next=selectedTrendIndex(index,count);
    if(ui.trendIndex!==next){ui.trendIndex=next;drawTrend();}
  }
  function explorePointer(event){
    if(!host?.active()||!ui?.report||ui.drawer||!event.target?.matches?.('[data-kpi-canvas]'))return;
    if(event.type==='pointermove'&&event.pointerType==='touch')return;
    const canvas=event.target,box=canvas.getBoundingClientRect(),count=list(ui.report.charts.trend).length;
    const plotWidth=canvas.clientWidth-TREND_PAD.l-TREND_PAD.r;
    if(!box.width||plotWidth<=0||!count)return;
    const x=(event.clientX-box.left)*canvas.clientWidth/box.width;
    if(Number.isFinite(x))exploreTrend(Math.round((x-TREND_PAD.l)/plotWidth*(count-1)));
  }
  function refreshFocusSelector(){
    const active=root.document?.activeElement;
    if(!active?.closest?.('.aureum-kpi'))return null;
    if(active.hasAttribute?.('data-kpi-metric'))return doc=>[...doc.querySelectorAll('[data-kpi-metric]')].find(button=>button.dataset.kpiMetric===active.dataset.kpiMetric&&button.dataset.kpiAgent===active.dataset.kpiAgent&&button.className===active.className);
    if(active.hasAttribute?.('data-kpi-group'))return doc=>[...doc.querySelectorAll('[data-kpi-group]')].find(button=>button.dataset.kpiGroup===active.dataset.kpiGroup);
    for(const selector of ['[data-kpi-canvas]','[data-kpi-reload]','[data-kpi-export]','[data-kpi-expand]','[data-kpi-collapse]','.akpi-matrix-scroll','.akpi-trend-data > summary','.akpi-definitions > summary'])if(active.matches?.(selector))return selector;
    return null;
  }
  function repaint(focusSelector){
    const doc=root.document;
    const old=doc.querySelector('.akpi-table-panel .akpi-scroll'),left=old?.scrollLeft||0,top=old?.scrollTop||0;
    const pickerTop=doc.querySelector('.akpi-agent-pop')?.scrollTop||0,drawerTop=doc.querySelector('.akpi-drawer')?.scrollTop||0;
    host.render();
    const next=doc.querySelector('.akpi-table-panel .akpi-scroll');if(next){next.scrollLeft=left;next.scrollTop=top;}
    const picker=doc.querySelector('.akpi-agent-pop'),drawer=doc.querySelector('.akpi-drawer');
    if(picker)picker.scrollTop=pickerTop;
    if(drawer)drawer.scrollTop=drawerTop;
    const focus=typeof focusSelector==='function'?focusSelector(doc):focusSelector?doc.querySelector(focusSelector):null;
    focus?.focus({preventScroll:true});
  }
  function applyDates(){
    const start=root.document.querySelector('[data-kpi-start]')?.value??ui.draft.startDate,end=root.document.querySelector('[data-kpi-end]')?.value??ui.draft.endDate;
    if(start!==ui.draft.startDate||end!==ui.draft.endDate)ui.draft.period='custom';
    ui.draft.startDate=start;ui.draft.endDate=end;
    if(!validFilterDates(ui.draft)||ui.draft.agentIds===null){host.toast('Select a valid period and at least one permitted agent.');return;}
    ui.filters=cloneFilters(ui.draft);ui.picker=false;syncUrl(true);void load(host,{keepCharts:true});
  }
  async function moreEvidence(drawer,owner){
    const request=owner.request,snapshot=owner.report?.snapshotId;
    if(drawer.loading)return;
    const assignment=drawer.kind==='assignment';
    if(!allowedDetails(owner.report,host.role)||(!assignment&&!financeReady(owner.report,drawer.metric,host.role)))return;
    drawer.loading=true;drawer.error='';repaint('.akpi-drawer [data-kpi-close]');
    try{
      const q=assignment?new URLSearchParams({snapshotId:snapshot,agentId:drawer.agentId,pageSize:'25',cursor:String(drawer.nextCursor??0),state:drawer.state})
        :new URLSearchParams({snapshotId:snapshot,metric:drawer.metric,agentId:drawer.agentId,pageSize:'25',cursor:String(drawer.nextCursor??0)});
      const result=await host.read((assignment?'/api/reports/kpi/assignment-responses?':'/api/reports/kpi/drill-down?')+q.toString(),{force:true,cacheTtl:0});
      if(!current(owner,request)||owner.drawer!==drawer)return;
      if(assignment&&(result?.data?.agentId!==drawer.agentId||result?.data?.state!==drawer.state||
        !Array.isArray(result?.data?.records)||result.data.records.length>25||!Number.isSafeInteger(result.data.total)||result.data.total<0||
        (result.data.nextCursor!=null&&!/^\d+$/.test(result.data.nextCursor))))throw new Error('Assignment response evidence did not match this snapshot.');
      drawer.records.push(...list(result?.data?.records));drawer.total=result?.data?.total??null;drawer.nextCursor=result?.data?.nextCursor??null;
    }catch(error){
      if(!current(owner,request)||owner.drawer!==drawer)return;
      // Every evidence request revalidates scope/snapshot. Never retain stale rows after failure.
      drawer.records=[];drawer.total=null;drawer.nextCursor=null;drawer.error=assignment?'Assignment source records unavailable or changed. Refresh the report.':isFinancial(drawer.metric)?'Financial source records unavailable. Refresh the report.':'Source records unavailable. Refresh the report.';
    }
    if(!current(owner,request)||owner.drawer!==drawer)return;
    drawer.loading=false;repaint('.akpi-drawer [data-kpi-close]');
  }
  function openEvidence(button){
    const metric=button.dataset.kpiMetric,agentId=button.dataset.kpiAgent,report=ui.report;
    const item=agentId==='all'?report?.totals?.[metric]:list(report?.rows).find(row=>String(row.agentId)===agentId)?.metrics?.[metric];
    if(!allowedDetails(report,host.role)||!EVIDENCE_KEYS.has(metric)||!financeReady(report,metric,host.role)||metricDisplay(metric,item)==='-'||item?.value==null||['unavailable','na'].includes(item.status))return;
    ui.picker=false;ui.drawer={metric:button.dataset.kpiMetric,agentId:button.dataset.kpiAgent,records:[],nextCursor:null,total:null,error:'',loading:false,triggerClass:button.classList?.contains('akpi-bar')?'akpi-bar':'akpi-value'};void moreEvidence(ui.drawer,ui);
  }
  function openAssignmentEvidence(button){
    const agentId=button.dataset.kpiAssignmentAgent,responseState=button.dataset.kpiAssignmentState,report=ui.report;
    if(!allowedDetails(report,host.role)||!Object.hasOwn(ASSIGNMENT_STATES,responseState)||draftChanged(ui))return;
    const item=agentId==='all'?report.responseAccountability:list(report.rows).find(row=>String(row.agentId)===agentId)?.responseAccountability;
    if(!['available','partial'].includes(item?.status)||!(item?.[ASSIGNMENT_COUNTS[responseState]]>0))return;
    ui.picker=false;ui.drawer={kind:'assignment',agentId,state:responseState,records:[],nextCursor:null,total:null,error:'',loading:false,exporting:false};
    void moreEvidence(ui.drawer,ui);
  }
  function closeEvidence(){
    if(!ui.drawer)return;
    const {kind,metric,agentId,triggerClass,state:responseState}=ui.drawer;ui.drawer=null;repaint();
    if(kind==='assignment'){
      [...root.document.querySelectorAll('[data-kpi-assignment-agent]')].find(button=>button.dataset.kpiAssignmentAgent===agentId&&button.dataset.kpiAssignmentState===responseState)?.focus({preventScroll:true});
      return;
    }
    const matches=[...root.document.querySelectorAll('[data-kpi-metric]')].filter(button=>button.dataset.kpiMetric===metric&&button.dataset.kpiAgent===agentId);
    (matches.find(button=>button.classList?.contains(triggerClass))||matches[0])?.focus({preventScroll:true});
  }
  async function exportReport(){
    if(!ui.report?.snapshotId||ui.exporting||draftChanged(ui))return;
    const owner=ui,request=ui.request,report=ui.report;ui.exporting=true;repaint();
    try{
      const blob=await host.export(report.snapshotId);if(!current(owner,request)||draftChanged(owner))return;
      const url=root.URL.createObjectURL(blob),anchor=root.document.createElement('a');anchor.href=url;anchor.download=`Aureum_KPI_${owner.filters.startDate}_${owner.filters.endDate}.csv`;root.document.body.append(anchor);anchor.click();anchor.remove();root.setTimeout(()=>root.URL.revokeObjectURL(url),1000);
    }catch(error){if(current(owner,request))host.toast('CSV export unavailable. Refresh the report and retry.');}
    finally{if(current(owner,request)){owner.exporting=false;repaint();}}
  }
  async function exportAssignmentEvidence(){
    const owner=ui,drawer=owner?.drawer,report=owner?.report;
    if(drawer?.kind!=='assignment'||!allowedDetails(report,host.role)||drawer.loading||drawer.error||drawer.exporting||owner.exporting||!(drawer.total>0)||draftChanged(owner)||typeof host.exportAssignment!=='function')return;
    const request=owner.request;
    drawer.exporting=true;owner.exporting=true;repaint('.akpi-drawer [data-kpi-close]');
    try{
      const blob=await host.exportAssignment(report.snapshotId,drawer.agentId,drawer.state);
      if(!current(owner,request)||owner.drawer!==drawer||draftChanged(owner))return;
      const url=root.URL.createObjectURL(blob),anchor=root.document.createElement('a');anchor.href=url;anchor.download=`Aureum_Assignment_Response_${report.range.startDate}_${report.range.endDate}.csv`;root.document.body.append(anchor);anchor.click();anchor.remove();root.setTimeout(()=>root.URL.revokeObjectURL(url),1000);
    }catch(error){if(current(owner,request)&&owner.drawer===drawer)host.toast('Assignment history export unavailable. Refresh report and retry.');}
    finally{if(current(owner,request)){owner.exporting=false;drawer.exporting=false;repaint();}}
  }
  let bound=false;
  function bind(){
    if(bound||!root.document)return;bound=true;
    root.document.addEventListener('toggle',event=>{if(event.target?.open&&event.target.querySelector?.('[data-kpi-canvas]')&&host?.active())drawTrend();},true);
    root.document.addEventListener('click',event=>{
      if(!host?.active()||!ui)return;
      const target=event.target,button=target.closest?.('[data-kpi-reload],[data-kpi-export],[data-kpi-reset],[data-kpi-apply],[data-kpi-picker],[data-kpi-group],[data-kpi-expand],[data-kpi-collapse],[data-kpi-metric],[data-kpi-close],[data-kpi-more],[data-kpi-chart-retry],[data-kpi-assignment-agent],[data-kpi-assignment-export]');
      if(!button){if(ui.picker&&!target.closest('.akpi-agent-field')){ui.picker=false;const pop=root.document.querySelector('.akpi-agent-pop'),toggle=root.document.querySelector('[data-kpi-picker]');if(pop)pop.hidden=true;toggle?.setAttribute('aria-expanded','false');}return;}
      if(button.disabled)return;
      if(button.hasAttribute('data-kpi-reload')){ui.charts={};void load();return;}
      if(button.hasAttribute('data-kpi-chart-retry')){const id=button.dataset.kpiChartRetry;if(CHARTS.includes(id))void loadChart(ui,id);repaint();return;}
      if(button.hasAttribute('data-kpi-export')){void exportReport();return;}
      if(button.hasAttribute('data-kpi-assignment-export')){void exportAssignmentEvidence();return;}
      if(button.hasAttribute('data-kpi-assignment-agent')){openAssignmentEvidence(button);return;}
      if(button.hasAttribute('data-kpi-reset')){const [startDate,endDate]=periodDates('this_month');ui.filters={period:'this_month',startDate,endDate,agentIds:[]};ui.draft=cloneFilters(ui.filters);ui.picker=false;syncUrl(true);void load(host,{keepCharts:true});return;}
      if(button.hasAttribute('data-kpi-apply')){applyDates();return;}
      if(button.hasAttribute('data-kpi-picker')){if(['HR','SALES_AGENT'].includes(host.role))return;ui.picker=!ui.picker;repaint(ui.picker?'[data-kpi-all]':'[data-kpi-picker]');return;}
      if(button.hasAttribute('data-kpi-group')){const id=button.dataset.kpiGroup;if(ui.expanded.has(id))ui.expanded.delete(id);else ui.expanded.add(id);repaint(`[data-kpi-group="${id}"]`);return;}
      if(button.hasAttribute('data-kpi-expand')){if(ui.expanded.size!==GROUPS.length){ui.expanded=new Set(GROUPS.map(g=>g.id));repaint('[data-kpi-expand]');}return;}
      if(button.hasAttribute('data-kpi-collapse')){if(ui.expanded.size){ui.expanded.clear();repaint('[data-kpi-collapse]');}return;}
      if(button.hasAttribute('data-kpi-metric')){openEvidence(button);return;}
      if(button.hasAttribute('data-kpi-close')){closeEvidence();return;}
      if(button.hasAttribute('data-kpi-more')&&ui.drawer)void moreEvidence(ui.drawer,ui);
    });
    root.document.addEventListener('change',event=>{
      if(!host?.active()||!ui)return;
      const el=event.target;
      if(ui.loading)return;
      if(el.matches('[data-kpi-chart-period],[data-kpi-chart-agent]')){
        const period=el.matches('[data-kpi-chart-period]'),id=period?el.dataset.kpiChartPeriod:el.dataset.kpiChartAgent;
        if(!CHARTS.includes(id)||!ui.charts[id])return;
        if(period){if(!PERIODS.some(([key])=>key===el.value&&key!=='custom'))return;ui.charts[id].period=el.value;}
        else{if(host.role==='SALES_AGENT')return;if(el.value&&!ui.agents.some(agent=>String(agent.id)===el.value))return;ui.charts[id].agent=el.value;}
        void loadChart(ui,id);repaint(`[data-kpi-chart-${period?'period':'agent'}="${id}"]`);
      }else if(el.matches('[data-kpi-period]')){
        ui.draft.period=el.value;
        if(el.value!=='custom')[ui.draft.startDate,ui.draft.endDate]=periodDates(el.value);
        repaint(el.value==='custom'?'[data-kpi-start]':'[data-kpi-period]');
      }else if(el.matches('[data-kpi-start],[data-kpi-end]')){
        ui.draft.period='custom';
        ui.draft.startDate=root.document.querySelector('[data-kpi-start]')?.value??ui.draft.startDate;
        ui.draft.endDate=root.document.querySelector('[data-kpi-end]')?.value??ui.draft.endDate;
        repaint(el.matches('[data-kpi-start]')?'[data-kpi-start]':'[data-kpi-end]');
      }else if(el.matches('[data-kpi-compare]')&&COMPARISONS.includes(el.value)){
        const index=Number(el.dataset.kpiCompare);
        if(index!==0&&index!==1)return;
        ui.comparison[index]=el.value;repaint(`[data-kpi-compare="${index}"]`);
      }else if(el.matches('[data-kpi-trend]')&&TREND[el.value]){
        ui.trend=el.value;ui.trendIndex=null;repaint('[data-kpi-trend]');
      }else if(el.matches('[data-kpi-all],[data-kpi-agent-option]')){
        if(host.role==='SALES_AGENT')return;
        const all=el.matches('[data-kpi-all]');
        const ids=[...root.document.querySelectorAll('[data-kpi-agent-option]')].filter(item=>item.checked).map(item=>item.dataset.kpiAgentOption);
        ui.draft.agentIds=all?(el.checked?[]:null):ids.length===0?null:ids.length===ui.agents.length?[]:ids;
        repaint(all?'[data-kpi-all]':doc=>[...doc.querySelectorAll('[data-kpi-agent-option]')].find(x=>x.dataset.kpiAgentOption===el.dataset.kpiAgentOption));
      }
    });
    root.document.addEventListener('pointermove',explorePointer);
    root.document.addEventListener('pointerdown',explorePointer);
    root.document.addEventListener('visibilitychange',()=>{
      if(hidden()){clearRefreshTimer();return;}
      if(ui&&activeOwner(ui)&&ui.report&&!ui.error)scheduleRefresh(ui,Math.max(0,REFRESH_MS-(Date.now()-ui.lastRefreshAt)));
    });
    root.document.addEventListener('keydown',event=>{
      if(!host?.active()||!ui)return;
      if(!ui.drawer&&event.target?.matches?.('[data-kpi-canvas]')&&['ArrowLeft','ArrowRight','Home','End'].includes(event.key)){
        const rows=list(ui.report?.charts?.trend),index=selectedTrendIndex(ui.trendIndex,rows.length);
        event.preventDefault();exploreTrend(event.key==='Home'?0:event.key==='End'?rows.length-1:index+(event.key==='ArrowLeft'?-1:1));return;
      }
      if(event.key==='Escape'){if(ui.drawer){event.preventDefault();closeEvidence();}else if(ui.picker){event.preventDefault();ui.picker=false;repaint('[data-kpi-picker]');}}
      if(event.key==='Tab'&&ui.drawer){
        const buttons=[...root.document.querySelectorAll('.akpi-drawer button:not(:disabled),.akpi-drawer [tabindex="0"],.akpi-drawer a[href],.akpi-drawer input:not(:disabled),.akpi-drawer select:not(:disabled),.akpi-drawer textarea:not(:disabled)')],first=buttons[0],last=buttons.at(-1);
        if(!first)return;
        if(!buttons.includes(root.document.activeElement)){event.preventDefault();(event.shiftKey?last:first).focus();}
        else if(event.shiftKey&&root.document.activeElement===first){event.preventDefault();last.focus();}
        else if(!event.shiftKey&&root.document.activeElement===last){event.preventDefault();first.focus();}
      }
    });
    root.addEventListener?.('resize',()=>{if(host?.active())drawTrend();});
    // Canvas is rasterized, so CSS theme changes need a repaint independently of layout.
    if(root.MutationObserver&&root.document.documentElement){
      const observer=new root.MutationObserver(()=>{if(host?.active())drawTrend();});
      observer.observe(root.document.documentElement,{attributes:true,attributeFilter:['data-theme']});
    }
  }
  const api={render,load,deactivate,GROUPS,METRICS,KEYS,parseFilters,periodDates,pktToday,metricDisplay,metricCell,chartScale,tableMarkup,coverageMarkup,trendMarkup,meetingDistribution,meetingPieMarkup,financeReady,evidenceMarkup,responseAccountabilityMarkup};
  if(typeof module==='object'&&module.exports)module.exports=api;else root.AureumKpiReport=api;
})(typeof window!=='undefined'?window:globalThis);
