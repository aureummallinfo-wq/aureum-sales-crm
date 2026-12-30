const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const base=path.resolve(__dirname,'../../../..');
const file=path.join(base,'frontend/features/reports/kpi-report-module.js');
const kpi=require(file);
const approved=require('../../helpers/kpi-approved-visible');
const source=fs.readFileSync(file,'utf8');
const metric=value=>({value,status:'available'});
const unavailable={value:null,status:'unavailable',reason:'No verified record source'};
function fixture() {
  return {schemaVersion:'kpi-v1',snapshotId:'test-fixture',canDrilldown:true,range:{startDate:'2026-12-01',endDate:'2026-12-21',asOf:'2026-12-21T12:34:56.000Z',cutoffUtcExclusive:'2026-12-21T12:34:56.000Z',timezone:'Asia/Karachi'},
    agents:[{id:'agent1',name:'Agent <script>',teamId:'one'}],rows:[{agentId:'agent1',name:'Agent <script>',metrics:{total:metric(18),workedPct:metric(65.25)}}],
    totals:{total:metric(18),workedPct:metric(65.25),eligiblePool:metric(20),workedInception:metric(12),salesValue:unavailable},
    charts:{coverage:[{agentId:'agent1',name:'Agent <script>',eligible:20,worked:12}],trend:[{date:'2026-12-21',metrics:{calling:5,connected:2,done:null}}]}};
}
function browserFixture(url='https://example.test/reports/kpi?report_agentId=agent1') {
  const window={location:new URL(url),requestAnimationFrame(){},history:{state:null,replaceState(_state,_title,next){window.location=new URL(next);}}};
  vm.runInNewContext(source,{window,URL,URLSearchParams,Intl,setTimeout});
  return {window,module:window.AureumKpiReport};
}
test('the approved KPI matrix exposes exactly the finalized 34 columns; 18 hidden evidence dependencies remain',()=>{
  assert.equal(kpi.GROUPS.length,6);
  assert.deepEqual(kpi.GROUPS.map(g=>[g.id,g.metrics]),Object.entries(approved.groups).map(([id,labels])=>[id,Object.keys(labels)]));
  assert.deepEqual(kpi.KEYS,approved.keys);
  assert.equal(new Set(kpi.KEYS).size,34);
  for(const [key,label] of Object.entries(approved.labels))assert.equal(kpi.METRICS[key].label,label,key);
  assert.deepEqual(Object.keys(kpi.METRICS).sort(),[...approved.keys,...approved.hidden].sort());
});
test('PKT dates and legacy single agent deep links map to a multi-agent query',()=>{
  assert.equal(kpi.pktToday(new Date('2026-12-20T19:00:00Z')),'2026-12-21');
  assert.deepEqual(kpi.periodDates('this_week','2026-12-21'),['2026-12-21','2026-12-21']);
  assert.deepEqual(kpi.periodDates('last_month','2026-01-12'),['2025-12-01','2025-12-31']);
  assert.deepEqual(kpi.parseFilters('?report_agentId=7','2026-12-21'),{period:'this_month',startDate:'2026-12-01',endDate:'2026-12-21',agentIds:['7']});
  assert.deepEqual(kpi.parseFilters('?report_agentIds=a,b&agentId=a&report_dateRange=custom&report_startDate=2026-12-02&report_endDate=2026-12-10','2026-12-21'),{period:'custom',startDate:'2026-12-02',endDate:'2026-12-10',agentIds:['a','b']});
  assert.equal(kpi.parseFilters('?report_dateRange=custom&report_startDate=2026-02-30&report_endDate=2026-12-10','2026-12-21').period,'this_month');
});
test('zero, unavailable, partial, and not-applicable are distinct; no fabricated data',()=>{
  assert.equal(kpi.metricDisplay('total',metric(0)),'0');
  assert.equal(kpi.metricDisplay('total',unavailable),'—');
  assert.equal(kpi.metricDisplay('workedPct',{value:null,status:'na'}),'N/A');
  assert.equal(kpi.metricDisplay('workedPct',metric(50.4)),'50.4%');
  assert.match(kpi.metricCell('total',{status:'partial',value:4},'agent1',fixture(),'SALES_MANAGER'),/partial source coverage/);
  assert.doesNotMatch(kpi.metricCell('salesValue',unavailable,'agent1',fixture(),'SALES_MANAGER'),/data-kpi-metric/);
});
test('KPI matrix group expansion, unrounded server totals, escaping and read-only permission',()=>{
  const report=fixture();
  const state={expanded:new Set(['leads','sales'])};
  const manager=kpi.tableMarkup(report,state,'SALES_MANAGER');
  assert.match(manager,/data-kpi-group="sales" aria-expanded="true"/);
  assert.match(manager,/Target % \(Value\)/);
  assert.match(manager,/Agent &lt;script&gt;/);
  assert.doesNotMatch(manager,/<script>/);
  assert.match(manager,/data-kpi-agent="all"/);
  assert.doesNotMatch(kpi.tableMarkup(report,state,'HR'),/Agent &lt;script&gt;|data-kpi-metric/);
  assert.doesNotMatch(kpi.tableMarkup({...report,canDrilldown:false},state,'SALES_MANAGER'),/data-kpi-metric/);
});
test('coverage and trend charts are derived only from returned values',()=>{
  const report=fixture();
  assert.match(kpi.coverageMarkup(report,'SALES_MANAGER'),/Lead work by sales agent/);
  assert.match(kpi.coverageMarkup(report,'SALES_MANAGER'),/width:100%/);
  assert.match(kpi.trendMarkup(report,'calls'),/data-kpi-canvas/);
  assert.match(kpi.trendMarkup(report,'meetings'),/Trend data unavailable/);
});

test('performance comparisons and chart filters are independent of table filters',async()=>{
  const report=fixture(),b=interactiveFixture({read:()=>({data:report})});
  report.rows[0].metrics.calling=metric(5);report.rows[0].metrics.scheduled=metric(2);report.rows[0].metrics.connected=metric(4);
  report.agents.push({id:'agent2',name:'Second agent',teamId:'one'});
  report.rows.push({agentId:'agent2',name:'Second agent',metrics:{calling:metric(3),scheduled:metric(1),connected:unavailable}});
  await b.module.load(b.host);
  assert.match(b.markup,/data-kpi-compare="0"/);
  assert.match(b.markup,/data-kpi-compare="1"/);
  assert.match(b.markup,/data-kpi-chart-period="comparison"/);
  const initial=b.requests.length;
  b.change(b.el('data-kpi-compare',{kpiCompare:'1'},{value:'connected'}));
  assert.equal(b.requests.length,initial);
  b.change(b.el('data-kpi-chart-period',{kpiChartPeriod:'comparison'},{value:'last_month'}));
  await flushInteractions();
  assert.equal(b.requests.length,initial+1);
  assert.notEqual(b.requests.at(-1).query.get('startDate'),b.requests[0].query.get('startDate'));
  assert.match(b.markup,/Performance comparison/);
  assert.match(b.markup,/akpi-comparison-graph/);
  assert.match(b.markup,/<polyline/);
  assert.match(b.markup,/View agent values/);
});
function meetingFixture(counts={}){
  const report=fixture();
  Object.assign(report.totals,Object.fromEntries(Object.entries({totalMeeting:8,done:5,attemptMeeting:2,company:2,outside:1,video:1,meetingUnknownMode:1,meetingUnknownOutcome:1,scheduled:99,meetClient:77,...counts}).map(([key,value])=>[key,metric(value)])));
  return report;
}
test('meeting pie has disjoint completed modes, attempts and unclassified records; planned tasks never count',()=>{
  const report=meetingFixture(),pie=kpi.meetingDistribution(report);
  assert.equal(pie.status,'available');assert.equal(pie.total,8);
  assert.deepEqual(pie.segments.map(s=>[s.id,s.count]),[['company',2],['outside',1],['video',1],['attempt',2],['unclassified',2]]);
  assert.equal(pie.segments.reduce((sum,s)=>sum+s.count,0),report.totals.totalMeeting.value);
  const html=kpi.meetingPieMarkup(report);
  assert.match(html,/aria-labelledby="akpi-meeting-pie-title"/);assert.match(html,/Meeting task breakdown/);
  assert.match(html,/data-kpi-meeting-ring aria-hidden="true"/);assert.match(html,/conic-gradient\(/);
  assert.match(html,/Total meetings: 8/);assert.match(html,/aria-label="Meeting task breakdown counts"/);
  for(const segment of pie.segments)assert.ok(html.includes(`${segment.label}</span><strong>${segment.count}</strong>`),segment.label);
  assert.match(html,/Excludes Meeting Scheduled and Meet Client/);assert.doesNotMatch(html,/>99<|>77</);
});
test('meeting pie handles recorded-only partial data, a verified zero, and unavailable or nonreconciling inputs separately',()=>{
  const partial=meetingFixture();partial.totals.video.status='partial';
  assert.equal(kpi.meetingDistribution(partial).status,'partial');assert.equal(kpi.meetingDistribution(partial).total,8);
  const partialHtml=kpi.meetingPieMarkup(partial);assert.match(partialHtml,/Partial source coverage: recorded meetings only/);assert.match(partialHtml,/Recorded total: 8/);assert.match(partialHtml,/data-kpi-meeting-ring/);
  const zero=meetingFixture({totalMeeting:0,done:0,attemptMeeting:0,company:0,outside:0,video:0,meetingUnknownMode:0,meetingUnknownOutcome:0});
  assert.equal(kpi.meetingDistribution(zero).status,'available');assert.equal(kpi.meetingDistribution(zero).total,0);
  assert.ok(kpi.meetingDistribution(zero).segments.every(s=>s.count===0));
  const zeroHtml=kpi.meetingPieMarkup(zero);assert.match(zeroHtml,/No performed meetings/);assert.match(zeroHtml,/Total meetings: 0/);assert.doesNotMatch(zeroHtml,/data-kpi-meeting-ring|conic-gradient/);
  zero.totals.video.status='partial';assert.match(kpi.meetingPieMarkup(zero),/No meetings recorded/);assert.doesNotMatch(kpi.meetingPieMarkup(zero),/data-kpi-meeting-ring/);
  for(const report of [fixture(),meetingFixture({done:99}),meetingFixture({totalMeeting:5}),meetingFixture({video:-1}),meetingFixture({video:'1'}),meetingFixture({video:1.5}),meetingFixture({video:NaN}),meetingFixture({video:null}),{...meetingFixture(),totals:{...meetingFixture().totals,company:unavailable}},{...meetingFixture(),totals:{...meetingFixture().totals,company:{status:'partial',value:null}}}]){
    const pie=kpi.meetingDistribution(report);assert.equal(pie.status,'unavailable');assert.equal(pie.total,null);assert.deepEqual(pie.segments,[]);
    const html=kpi.meetingPieMarkup(report);assert.match(html,/Meeting breakdown unavailable/);assert.doesNotMatch(html,/data-kpi-meeting-ring|conic-gradient|Total meetings: 0/);
  }
});
test('dedicated KPI load has no hero summary cards or mock fallback; HR is aggregate-only',async()=>{
  const {module}=browserFixture();
  let markup='',endpoint='';
  const host={sessionKey:'fixture-manager',role:'SALES_MANAGER',active:()=>true,read:async path=>{endpoint=path;return{data:fixture()};},render:()=>{markup=module.render(host);}};
  await module.load(host);
  assert.match(endpoint,/^\/api\/reports\/kpi\?/);
  assert.match(endpoint,/agentIds=agent1/);
  assert.match(markup,/Lead work by sales agent/);
  assert.match(markup,/Performance comparison/);
  assert.match(markup,/Download CSV/);
  assert.doesNotMatch(markup,/report-metric-grid|report-goal-metrics/);
  const hr={...host,sessionKey:'fixture-hr',role:'HR',render:()=>{markup=module.render(hr);}};
  await module.load(hr);
  assert.doesNotMatch(endpoint,/agentIds/);
  assert.doesNotMatch(markup,/data-kpi-picker|Lead work by sales agent|Agent &lt;script&gt;|data-kpi-metric/);
  assert.match(markup,/Aggregate only/);
  hr.read=async()=>{throw new Error('Test unavailable');};
  await module.load(hr);
  assert.match(markup,/Unable to load KPI report/);
  assert.doesNotMatch(markup,/Test unavailable/);
  assert.doesNotMatch(markup,/data-kpi-canvas|Agent &lt;script&gt;/);
});
test('a late response from an older session cannot replace a newer authorized report',async()=>{
  const {module}=browserFixture();
  let resolveOld,markup='';
  const old={sessionKey:'old',role:'SALES_MANAGER',active:()=>true,render:()=>{},read:()=>new Promise(resolve=>{resolveOld=resolve;})};
  const pending=module.load(old);
  const hr={sessionKey:'new',role:'HR',active:()=>true,render:()=>{markup=module.render(hr);},read:async()=>({data:fixture()})};
  await module.load(hr);
  resolveOld({data:fixture()});
  await pending;
  assert.match(markup,/Aggregate only/);
  assert.doesNotMatch(markup,/Agent &lt;script&gt;|data-kpi-metric/);
});


function financialFixture(availability={sales:true,targets:true}){
  const report=fixture();
  report.availability=availability;
  const metrics={
    won:metric(3),salesCount:metric(6),salesValue:metric(3000000.25),averageSale:metric('500000.04'),
    targetQty:{...metric(6),status:'available'},
    targetValue:metric(3000000.25),
    targetQtyPct:{...metric(100),numerator:6,denominator:6},
    targetValuePct:{...metric(100),numerator:3000000.25,denominator:3000000.25},
    targetAchieved:metric('Achieved')
  };
  Object.assign(report.totals,metrics);
  Object.assign(report.rows[0].metrics,metrics);
  report.charts.trend[0].metrics.won=3;
  report.charts.trend[0].metrics.salesCount=1234567;
  return report;
}

test('financial readiness requires scoped super-admin and independent source booleans; operational wins remain internal, distinct from sales',()=>{
  const report=financialFixture();
  const state={expanded:new Set(['sales'])};
  assert.equal(kpi.financeReady(report,'salesCount','SUPER_ADMIN'),true);
  assert.equal(kpi.financeReady(report,'targetQty','SUPER_ADMIN'),true);
  assert.equal(kpi.financeReady(report,'targetAchieved','SUPER_ADMIN'),true);
  for(const role of ['HR','SALES_MANAGER','PROJECT_MANAGER','SALES_AGENT']){
    assert.equal(kpi.financeReady(report,'salesCount',role),false);
    const matrix=kpi.tableMarkup(report,state,role);
    assert.doesNotMatch(matrix,/3,000,000\.25|data-kpi-metric="salesValue"|data-kpi-metric="targetAchieved"/);
    assert.match(matrix,/Closed Won/); // group heading, not the hidden operational outcome column
    assert.doesNotMatch(matrix,/data-kpi-metric="won"|>3<|Avg\. Sale Value/);
    assert.equal(report.totals.won.value,3);
    assert.doesNotMatch(kpi.trendMarkup(report,'sales',role),/1,234,567/);
  }
  assert.match(kpi.trendMarkup(report,'sales','SUPER_ADMIN'),/1,234,567/);
  assert.match(kpi.tableMarkup(report,state,'SUPER_ADMIN'),/3,000,000\.25/);
  assert.match(kpi.metricCell('salesValue',metric(456),'all',report,'SUPER_ADMIN'),/data-kpi-metric="salesValue"/);
  assert.doesNotMatch(kpi.metricCell('salesValue',metric(456),'all',{...report,aggregateOnly:true},'SUPER_ADMIN'),/456|data-kpi-metric/);
  const salesOnly=financialFixture({sales:true,targets:false});
  assert.equal(kpi.financeReady(salesOnly,'salesCount','SUPER_ADMIN'),true);
  assert.equal(kpi.financeReady(salesOnly,'targetQty','SUPER_ADMIN'),false);
  assert.equal(kpi.financeReady(salesOnly,'targetValuePct','SUPER_ADMIN'),false);
  const targetsOnly=financialFixture({sales:false,targets:true});
  assert.equal(kpi.financeReady(targetsOnly,'targetValue','SUPER_ADMIN'),true);
  assert.equal(kpi.financeReady(targetsOnly,'salesValue','SUPER_ADMIN'),false);
  assert.equal(kpi.financeReady(targetsOnly,'targetQtyPct','SUPER_ADMIN'),false);
  assert.equal(kpi.financeReady(financialFixture({sales:'true',targets:1}),'salesCount','SUPER_ADMIN'),false);
  assert.equal(kpi.financeReady(fixture(),'targetValue','SUPER_ADMIN'),false);
});
test('financial metric formatting preserves exact PKR cents and distinguishes zero, unavailable, and not applicable',()=>{
  assert.equal(kpi.metricDisplay('salesValue',metric('9007199254740993.07')),'9,007,199,254,740,993.07');
  assert.equal(kpi.metricDisplay('salesValue',metric('0.00')),'0.00');
  assert.equal(kpi.metricDisplay('salesValue',metric(0)),'0.00');
  assert.equal(kpi.metricDisplay('salesValue',metric('unsafe-document-name')),'-');
  assert.equal(kpi.metricDisplay('targetQty',{status:'na',value:null}),'N/A');
  assert.equal(kpi.metricDisplay('targetQty',metric(0)),'0');
  assert.equal(kpi.metricDisplay('targetQty',metric(0.333333333)),'0.333333');
  assert.equal(kpi.metricDisplay('targetValue',unavailable),'\u2014');
  assert.equal(kpi.metricDisplay('targetValuePct',metric(0)),'0%');
  assert.equal(kpi.metricDisplay('targetValuePct',metric(130.25)),'130.25%');
  assert.equal(kpi.metricDisplay('targetAchieved',metric('Below target')),'Below target');
  assert.equal(kpi.metricDisplay('targetAchieved',metric('unexpected free text')),'-');
});
test('financial evidence renders only allowlisted recognized values and exact approved prorations, without raw PII or identifiers',()=>{
  const report=financialFixture();
  const records=[
    {id:'private-sale-id',agentId:'agent1',category:'verifiedSale',at:'2026-12-04T20:15:00.000Z',amountPkr:'100000.03',quantity:1,leadId:'private-lead-id',customerName:'Private Customer',actorId:'private-actor',agentName:'Injected Name',detail:'Private reason',reference:'DOC-999999'},
    {id:'private-target-id',agentId:'agent1',category:'verifiedTarget',at:'2026-12-02T00:00:00.000Z',periodStart:'2026-12-02',periodEnd:'2026-12-09',workingDays:18,allocatedWorkingDays:6,amountPkr:'33333.34',quantity:0.333333333,quantityExact:{numerator:'1',denominator:'3'},amountMinorExact:{numerator:'10000001',denominator:'3'},provenance:'SENSITIVE'},
    {id:'raw-lead-id',category:'lead',leadId:'private-other-lead',detail:'must not display'}
  ];
  const drawer={metric:'targetValuePct',agentId:'all',records,total:2};
  const html=kpi.evidenceMarkup(drawer,report,'SUPER_ADMIN');
  assert.match(html,/Financial evidence, scroll horizontally/);
  assert.match(html,/Verified sale/);
  assert.match(html,/Verified target/);
  assert.match(html,/Agent &lt;script&gt;/);
  assert.match(html,/05-Dec-2026, 1:15 am PKT/);
  assert.match(html,/2 Dec 2026 - 9 Dec 2026/);
  assert.match(html,/6 of 18 approved working days/);
  assert.match(html,/100,000\.03/);
  assert.match(html,/33,333\.34/);
  assert.match(html,/0\.333333/);
  assert.match(html,/Exact 1\/3 units/);
  assert.match(html,/Exact 10000001\/3 paisa/);
  assert.match(html,/Verified sales \/ prorated target \(PKR\)/);
  assert.match(html,/3,000,000\.25 \/ 3,000,000\.25/);
  assert.doesNotMatch(html,/private-|Private Customer|Injected Name|SENSITIVE|DOC-999999|<script>|must not display/);
  assert.equal(kpi.evidenceMarkup(drawer,report,'HR'),'');
  assert.equal(kpi.evidenceMarkup(drawer,financialFixture({sales:true,targets:false}),'SUPER_ADMIN'),'');
  const salesOnly=kpi.evidenceMarkup({...drawer,metric:'salesCount'},report,'SUPER_ADMIN');
  assert.match(salesOnly,/Verified sale/);
  assert.doesNotMatch(salesOnly,/Verified target|Exact 1\/3/);
});
test('malformed financial source fields and unapproved generic outcomes are never rendered as financial evidence',()=>{
  const report=financialFixture();
  const drawer={metric:'targetQty',agentId:'all',records:[
    {category:'verifiedTarget',agentId:'private-agent',periodStart:'2026-02-30',periodEnd:'<img>',workingDays:2,allocatedWorkingDays:3,quantity:'secret-quantity',amountPkr:'secret-amount',quantityExact:{numerator:'secret-num',denominator:'0'},amountMinorExact:{numerator:'7',denominator:'0'},status:'private-status'}
  ],total:1};
  const html=kpi.evidenceMarkup(drawer,report,'SUPER_ADMIN');
  assert.match(html,/Not available/);
  assert.match(html,/Verified target/);
  assert.doesNotMatch(html,/private-|secret-|<img>|3 of 2|Exact 7\/0|2026-02-30/);
});

test('financial evidence pagination drops all previously loaded rows after snapshot revalidation fails',async()=>{
  const handlers={};
  const document={addEventListener(type,listener){handlers[type]=listener;},querySelector(){return null;},querySelectorAll(){return [];}};
  const window={document,location:new URL('https://example.test/reports/kpi'),requestAnimationFrame(){},history:{state:null,replaceState(_state,_title,next){window.location=new URL(next);}}};
  vm.runInNewContext(source,{window,URL,URLSearchParams,Intl,setTimeout});
  const module=window.AureumKpiReport,report=financialFixture();
  let markup='',requests=[];
  const host={sessionKey:'fixture-finance-owner',role:'SUPER_ADMIN',active:()=>true,render:()=>{markup=module.render(host);},read:async path=>{
    requests.push(path);
    if(!path.includes('drill-down'))return{data:report};
    const params=new URL(path,'https://example.test').searchParams;
    assert.equal(params.get('snapshotId'),'test-fixture');
    assert.equal(params.get('metric'),'salesValue');
    assert.equal(params.get('agentId'),'all');
    if(params.get('cursor')==='0')return{data:{records:[{id:'opaque',agentId:'agent1',at:'2026-12-04T20:15:00.000Z',category:'verifiedSale',quantity:1,amountPkr:'987654.03'}],total:2,nextCursor:25}};
    assert.equal(params.get('cursor'),'25');
    throw new Error('Private source details: snapshot changed');
  }};
  await module.load(host);
  const click=(attribute,dataset={})=>{
    const button={dataset,hasAttribute:name=>name===attribute};
    handlers.click({target:{closest:()=>button}});
  };
  click('data-kpi-metric',{kpiMetric:'salesValue',kpiAgent:'all'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(markup,/987,654\.03/);
  assert.match(markup,/Showing 1 of 2 records/);
  assert.match(markup,/data-kpi-more/);
  click('data-kpi-more');
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(markup,/Financial source records unavailable. Refresh the report./);
  assert.doesNotMatch(markup,/987,654\.03|Private source details|data-kpi-more|Showing 1 of 2 records/);
  assert.equal(requests.length,3);
});

// Small event/DOM double for deterministic interaction and delayed-response checks.
// This verifies contracts and controller behavior, not browser layout or computed CSS.
function interactiveFixture({url='https://example.test/reports/kpi',role='SALES_MANAGER',read,exportCsv,report=fixture(),autoTimers=false}={}){
  const listeners={},elements=new Map(),focuses=[],requests=[],downloads=[],toasts=[],fetches=[],exports=[],urls=[];
  const timers=new Map();let timerSequence=0;
  let markup='',active=true,focusable=[],metricButtons=[],agentOptions=[];
  const document={activeElement:null,body:{append(el){el.attached=true;},appendChild(el){el.attached=true;}},
    addEventListener(type,fn){(listeners[type]??=[]).push(fn);},
    querySelector(selector){return elements.get(selector)||null;},
    querySelectorAll(selector){
      if(selector==='[data-kpi-metric]')return metricButtons;
      if(selector==='[data-kpi-agent-option]')return agentOptions;
      if(selector==='.akpi-drawer button:not(:disabled)')return focusable.filter(node=>!node.hasAttribute('tabindex'));
      if(selector.includes('.akpi-drawer')&&(selector.includes('button')||selector.includes('tabindex')))return focusable;
      return [];
    },
    createElement(tag){assert.equal(tag,'a');return {click(){downloads.push({href:this.href,filename:this.download});},remove(){this.removed=true;}};}
  };
  function el(attr,dataset={},opts={}){
    const name=opts.name||attr||'element';
    const node={dataset,disabled:opts.disabled||false,checked:opts.checked||false,value:opts.value??'',scrollTop:0,scrollLeft:0,
      hasAttribute(key){return key===attr;},
      matches(selector){return Boolean(attr&&selector.split(',').some(s=>s.trim()===`[${attr}]`)||opts.matches?.(selector));},
      closest(selector){return this.matches(selector)?this:null;},
      focus(){document.activeElement=this;focuses.push(name);},
      contains(target){return target===this;}
    };
    return node;
  }
  class LocalURL extends URL{
    static createObjectURL(blob){assert.ok(blob instanceof Blob,'the host must supply an already validated CSV Blob');urls.push(blob);return 'blob:kpi-test';}
    static revokeObjectURL(){}
  }
  const window={document,location:new URL(url),requestAnimationFrame(){},URL:LocalURL,setTimeout(fn,delay){if(!autoTimers)return;const id=++timerSequence;timers.set(id,{fn,delay});return id;},
    ...(autoTimers?{clearTimeout(id){timers.delete(id);}}:{}),
    history:{state:null,replaceState(_state,_title,next){window.location=new URL(next);},pushState(_state,_title,next){window.location=new URL(next);}},
    fetch:async (url,options)=>{fetches.push({url,options});throw new Error('report UI must use the scoped host.export adapter, not raw network fetch');}
  };
  vm.runInNewContext(source,{window,URL:LocalURL,URLSearchParams,Intl,setTimeout});
  const module=window.AureumKpiReport;
  const host={sessionKey:'interactive-test',role,active:()=>active,url:v=>'https://example.test'+v,toast:msg=>toasts.push(String(msg)),
    export:async snapshotId=>{exports.push(snapshotId);return exportCsv?exportCsv(snapshotId):new Blob(['Agent,Total Call\r\nAgent 1,5'],{type:'text/csv'});},
    read:async (path,options)=>{const request={path,options,query:new URL(path,'https://example.test').searchParams};requests.push(request);return read?read(request):{data:report};},
    render(){markup=module.render(host);}
  };
  const fire=(type,event)=>{let prevented=false;for(const fn of listeners[type]||[])fn({type,...event,preventDefault(){prevented=true;},stopPropagation(){}});return prevented;};
  const set=(selector,node)=>{elements.set(selector,node);return node;};
  const click=(attribute,dataset={})=>fire('click',{target:el(attribute,dataset)});
  const change=(node)=>fire('change',{target:node});
  const key=(key,shiftKey=false)=>fire('keydown',{key,shiftKey,target:document.activeElement});
  const pointer=(type,target,clientX,pointerType='mouse')=>fire(type,{target,clientX,pointerType});
  return {module,window,host,el,set,click,change,key,pointer,requests,downloads,fetches,exports,toasts,focuses,urls,
    get markup(){return markup;},get activeElement(){return document.activeElement;},setActive(value){active=value;},
    setFocusable(list){focusable=list;},setMetricButtons(list){metricButtons=list;},setAgentOptions(list){agentOptions=list;},timers,
    tick(){const pair=timers.entries().next().value;assert.ok(pair,'expected a scheduled timer');const [id,timer]=pair;timers.delete(id);timer.fn();return timer.delay;},
    setHidden(value){document.hidden=value;document.visibilityState=value?'hidden':'visible';fire('visibilitychange',{});}};
}
const flushInteractions=()=>new Promise(resolve=>setImmediate(resolve));

test('Sales Agent KPI locks the same table and chart controls after a role switch and rejects hostile changes',async()=>{
  const company=fixture();
  company.agents.push({id:'agent-other',name:'Private Peer',teamId:'other-team'});
  let result=company;
  const b=interactiveFixture({role:'SUPER_ADMIN',read:async()=>({data:result})});
  await b.module.load(b.host);
  assert.match(b.markup,/data-kpi-picker[^>]*aria-expanded="false"[^>]*>/);
  assert.match(b.markup,/data-kpi-agent-option="agent-other"/);
  assert.match(b.markup,/data-kpi-chart-agent="comparison"><option value="">All sales agents/);
  // Reuse the runtime across an actual account/session change: prior filter
  // options must not survive into the Sales Agent's markup or request.
  b.host.role='SALES_AGENT';
  b.host.sessionKey='interactive-agent';
  b.window.location=new URL('https://example.test/reports/kpi?report_agentIds=agent-other&report_agentId=agent-other');
  result=fixture();
  await b.module.load(b.host);
  assert.equal(b.requests.at(-1).query.has('agentIds'),false);
  assert.doesNotMatch(b.window.location.href,/agent-other/);
  assert.match(b.markup,/My report · Own data only/);
  assert.match(b.markup,/data-kpi-picker[^>]*aria-expanded="false"[^>]*disabled><span id="akpi-agent-summary">Only me/);
  assert.match(b.markup,/data-kpi-chart-agent="comparison" disabled><option value="" selected>Only me<\/option><\/select>/);
  assert.doesNotMatch(b.markup,/data-kpi-agent-option|Private Peer|agent-other|other-team|All sales agents|All permitted agents/);
  assert.match(b.markup,/data-kpi-chart-period="comparison"/);
  const count=b.requests.length;
  b.click('data-kpi-picker');
  b.change(b.el('data-kpi-agent-option',{kpiAgentOption:'agent-other'},{checked:true}));
  b.change(b.el('data-kpi-chart-agent',{kpiChartAgent:'comparison'},{value:'agent-other'}));
  await flushInteractions();
  assert.equal(b.requests.length,count);
  assert.doesNotMatch(b.markup,/data-kpi-agent-option|Private Peer|agent-other/);
  b.change(b.el('data-kpi-chart-period',{kpiChartPeriod:'comparison'},{value:'last_month'}));
  await flushInteractions();
  assert.equal(b.requests.at(-1).query.has('agentIds'),false);
  assert.equal(b.requests.length,count+1);
});
const delayed=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};
const groupExpansion=markup=>Object.fromEntries([...markup.matchAll(/data-kpi-group="([a-z]+)"\s+aria-expanded="(true|false)"/g)].map(match=>[match[1],match[2]==='true']));
function scopedFixture(snapshot,total=18){const result=fixture();result.snapshotId=snapshot;result.totals.total=metric(total);result.rows[0].metrics.total=metric(total);return result;}
function prepareDateInputs(b,start,end){
  b.set('[data-kpi-start]',b.el('data-kpi-start',{}, {value:start,name:'start'}));
  b.set('[data-kpi-end]',b.el('data-kpi-end',{}, {value:end,name:'end'}));
  b.set('[data-kpi-period]',b.el('data-kpi-period',{}, {value:'custom',name:'period'}));
}

test('all six approved group controls expand/collapse independently without any API reload',async()=>{
  const b=interactiveFixture();await b.module.load(b.host);
  assert.deepEqual(Object.keys(groupExpansion(b.markup)).sort(),['calls','followups','leads','meetings','messages','sales']);
  for(const id of ['leads','calls','meetings','messages','followups','sales']){
    const before=groupExpansion(b.markup),btn=b.set(`[data-kpi-group="${id}"]`,b.el('data-kpi-group',{kpiGroup:id},{name:id}));
    b.click('data-kpi-group',{kpiGroup:id});
    assert.deepEqual(groupExpansion(b.markup),{...before,[id]:!before[id]});
    assert.equal(b.activeElement,btn,'group interaction keeps keyboard focus');
  }
  b.click('data-kpi-expand');assert.ok(Object.values(groupExpansion(b.markup)).every(Boolean));
  for(const label of Object.values(approved.labels))assert.ok(b.markup.includes(label),label);
  b.click('data-kpi-collapse');assert.ok(Object.values(groupExpansion(b.markup)).every(v=>!v));
  assert.equal(b.requests.length,1,'opening groups is a local presentation change');
  assert.doesNotMatch(b.markup,/report-metric-grid|report-goal-metrics/);
});

test('meeting pie has its own date and agent scope independent of table filters',async()=>{
  const initial=meetingFixture(),filtered=meetingFixture({totalMeeting:1,done:0,attemptMeeting:1,company:0,outside:0,video:0,meetingUnknownMode:0,meetingUnknownOutcome:0});
  filtered.snapshotId='filtered-meetings';filtered.range={startDate:'2025-01-01',endDate:'2025-01-31'};
  let sequence=0;const b=interactiveFixture({url:'https://example.test/reports/kpi?report_agentId=agent1',read:async()=>({data:sequence++===0?initial:filtered})});
  await b.module.load(b.host);assert.match(b.markup,/Total meetings: 8/);assert.equal(b.requests.length,1);
  prepareDateInputs(b,'2025-01-01','2025-01-31');b.click('data-kpi-apply');await flushInteractions();
  assert.match(b.markup,/Total meetings: 8/);assert.equal(b.requests.length,2);
  assert.equal(b.requests[1].query.get('startDate'),'2025-01-01');assert.equal(b.requests[1].query.get('agentIds'),'agent1');
  b.change(b.el('data-kpi-chart-period',{kpiChartPeriod:'meetings'},{value:'last_month'}));await flushInteractions();
  assert.equal(b.requests.length,3);assert.equal(b.requests[2].query.get('agentIds'),'agent1');
  assert.match(b.markup,/Total meetings: 1/);assert.doesNotMatch(b.markup,/Total meetings: 8/);
  assert.match(b.markup,/Attempt<\/span><strong>1<\/strong>/);assert.match(b.markup,/100%/);
});
test('invalid custom dates never trigger a query, while the latest applied date range wins over a slow old request',async()=>{
  const responses=[delayed(),delayed()];let seq=0;
  const b=interactiveFixture({read:()=>responses[seq++].promise});
  const pending=b.module.load(b.host);
  prepareDateInputs(b,'2025-02-30','2025-03-03');b.click('data-kpi-apply');
  assert.equal(b.requests.length,1);assert.ok(b.toasts.length,'invalid dates must produce visible feedback');
  prepareDateInputs(b,'2025-01-01','2025-01-31');b.click('data-kpi-apply');
  assert.equal(b.requests.length,2);
  assert.equal(b.requests[1].query.get('startDate'),'2025-01-01');assert.equal(b.requests[1].query.get('endDate'),'2025-01-31');
  assert.equal(b.window.location.searchParams.get('report_dateRange'),'custom');
  const newer=scopedFixture('new-snapshot',99);newer.range={startDate:'2025-01-01',endDate:'2025-01-31'};
  responses[1].resolve({data:newer});await flushInteractions();
  // The approved matrix starts collapsed; the Total Leads value is shown only when Leads opens.
  b.click('data-kpi-group',{kpiGroup:'leads'});
  assert.match(b.markup,/>99</);
  assert.doesNotMatch(b.markup,/Loading permission-scoped KPI report/);
  responses[0].resolve({data:scopedFixture('old-snapshot',777777)});await pending;
  assert.match(b.markup,/>99</);assert.doesNotMatch(b.markup,/777,777/);
});

test('agent selection is staged until Apply and reset restores all permitted agents',async()=>{
  const report=fixture();report.agents.push({id:'agent2',name:'Second agent'});
  const b=interactiveFixture({report});await b.module.load(b.host);
  const date=b.module.pktToday();prepareDateInputs(b,date,date);
  b.click('data-kpi-picker');
  assert.match(b.markup,/data-kpi-agent-option="agent1"/);assert.match(b.markup,/data-kpi-agent-option="agent2"/);
  const first=b.el('data-kpi-agent-option',{kpiAgentOption:'agent1'},{checked:true}),second=b.el('data-kpi-agent-option',{kpiAgentOption:'agent2'},{checked:false});
  b.setAgentOptions([first,second]);b.change(second);
  assert.equal(b.requests.length,1,'selecting a checkbox alone cannot refresh a different scope');
  assert.match(b.markup,/data-kpi-export[^>]*disabled/,'CSV must not imply the unapplied selection is current');
  b.click('data-kpi-apply');await flushInteractions();
  assert.equal(b.requests.length,2);assert.equal(b.requests[1].query.get('agentIds'),'agent1');
  assert.equal(b.window.location.searchParams.get('report_agentIds'),'agent1');
  b.click('data-kpi-reset');await flushInteractions();
  assert.equal(b.requests.length,3);assert.equal(b.requests[2].query.get('agentIds'),null);
  assert.equal(b.window.location.searchParams.get('report_agentIds'),null);
});

test('changing the trend category uses returned chart data, and clicking a coverage bar opens the same scoped metric evidence',async()=>{
  const report=fixture();report.rows[0].metrics.eligiblePool=metric(20);report.rows[0].metrics.workedInception=metric(12);
  report.charts.trend[0].metrics.messageTotal=9;
  const b=interactiveFixture({read:req=>req.path.includes('drill-down')?{data:{records:[{id:'source-one',agentId:'agent1',at:'2026-12-21T12:00:00.000Z',worked:true}],total:1,nextCursor:null}}:{data:report}});
  await b.module.load(b.host);
  assert.match(b.markup,/data-kpi-metric="eligiblePool" data-kpi-agent="agent1"/);
  const select=b.set('[data-kpi-trend]',b.el('data-kpi-trend',{}, {value:'messages',name:'trend'}));
  b.change(select);assert.match(b.markup,/Messages trend/);assert.match(b.markup,/>9<\/td>/);
  assert.equal(b.requests.length,1);assert.equal(b.activeElement,select);
  b.click('data-kpi-metric',{kpiMetric:'eligiblePool',kpiAgent:'agent1'});await flushInteractions();
  assert.equal(b.requests.length,2);const params=b.requests[1].query;
  assert.equal(params.get('snapshotId'),'test-fixture');assert.equal(params.get('metric'),'eligiblePool');assert.equal(params.get('agentId'),'agent1');
  assert.match(b.markup,/role="dialog" aria-modal="true"/);assert.match(b.markup,/source-one/);
  assert.doesNotMatch(b.markup,/data-kpi-save|data-kpi-delete|data-kpi-update|data-kpi-edit|data-kpi-add-task/);
});

test('operational evidence pages stay snapshot-scoped, reject overlapping Load more, and clear stale results on revocation',async()=>{
  let reads=0;const later=delayed();
  const b=interactiveFixture({read:req=>{
    if(!req.path.includes('drill-down'))return {data:fixture()};
    reads++;assert.equal(req.query.get('snapshotId'),'test-fixture');assert.equal(req.query.get('metric'),'total');assert.equal(req.query.get('agentId'),'all');
    if(reads===1){assert.equal(req.query.get('cursor'),'0');return{data:{records:[{id:'prior-visible-record',agentId:'agent1'}],total:2,nextCursor:25}};}
    assert.equal(req.query.get('cursor'),'25');return later.promise;
  }});
  await b.module.load(b.host);b.click('data-kpi-metric',{kpiMetric:'total',kpiAgent:'all'});await flushInteractions();
  assert.match(b.markup,/prior-visible-record/);assert.match(b.markup,/data-kpi-more/);
  b.click('data-kpi-more');b.click('data-kpi-more');assert.equal(reads,2,'concurrent pagination is rejected');
  later.reject(Object.assign(new Error('sensitive injected source details'),{status:403,code:'KPI_SCOPE_DENIED'}));await flushInteractions();
  assert.doesNotMatch(b.markup,/prior-visible-record|sensitive injected source details|data-kpi-more/);
  assert.match(b.markup,/Refresh report/);
});

test('evidence drawer Escape returns focus and a late page cannot re-open a closed drawer',async()=>{
  const pending=delayed(),b=interactiveFixture({read:req=>req.path.includes('drill-down')?pending.promise:{data:fixture()}});
  const origin=b.el('data-kpi-metric',{kpiMetric:'total',kpiAgent:'all'},{name:'origin'}),close=b.el('data-kpi-close',{}, {name:'close'});
  b.setMetricButtons([origin]);b.set('.akpi-drawer [data-kpi-close]',close);
  b.set('[data-kpi-close]',close);b.setFocusable([close]);
  await b.module.load(b.host);origin.focus();b.click('data-kpi-metric',{kpiMetric:'total',kpiAgent:'all'});
  assert.equal(b.activeElement,close);assert.match(b.markup,/role="dialog"/);
  assert.equal(b.key('Escape'),true);assert.equal(b.activeElement,origin);assert.doesNotMatch(b.markup,/role="dialog"/);
  pending.resolve({data:{records:[{id:'must-not-reopen'}],total:1,nextCursor:null}});await flushInteractions();
  assert.doesNotMatch(b.markup,/role="dialog"|must-not-reopen/);
});

test('drawer Tab loop includes the focusable scroll region, not only action buttons',async()=>{
  const b=interactiveFixture({role:'SUPER_ADMIN',read:req=>req.path.includes('drill-down')?{data:{records:[{category:'verifiedSale',agentId:'agent1',quantity:1,amountPkr:'100.00'}],total:1,nextCursor:null}}:{data:financialFixture()}});
  const close=b.set('.akpi-drawer [data-kpi-close]',b.el('data-kpi-close',{}, {name:'close'})),scroll=b.el('tabindex',{}, {name:'financial-scroll'});
  b.setFocusable([close,scroll]);
  await b.module.load(b.host);b.click('data-kpi-metric',{kpiMetric:'salesValue',kpiAgent:'all'});await flushInteractions();
  assert.match(b.markup,/tabindex="0" aria-label="Financial evidence/);
  close.focus();assert.equal(b.key('Tab',true),true);assert.equal(b.activeElement,scroll);
  assert.equal(b.key('Tab'),true);assert.equal(b.activeElement,close);
});

test('CSV exports only the current snapshot; delayed export from an obsolete filter is never downloaded',async()=>{
  const wait=delayed();let count=0;
  const b=interactiveFixture({read:()=>({data:scopedFixture('snapshot-'+(++count))}),exportCsv:()=>wait.promise});
  await b.module.load(b.host);b.click('data-kpi-export');
  assert.deepEqual(b.exports,['snapshot-1']);
  b.click('data-kpi-reset');await flushInteractions();assert.equal(b.requests.length,2);
  wait.resolve(new Blob(['stale csv'],{type:'text/csv'}));await flushInteractions();
  assert.deepEqual(b.downloads,[]);assert.deepEqual(b.urls,[]);
  const success=interactiveFixture({report:scopedFixture('current-export')});await success.module.load(success.host);
  success.click('data-kpi-export');await flushInteractions();
  assert.deepEqual(success.exports,['current-export']);
  assert.equal(success.fetches.length,0);assert.equal(success.urls[0].type,'text/csv');
  assert.equal(success.downloads.length,1);assert.match(success.downloads[0].filename,/^Aureum_KPI_\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.csv$/);
});

test('denied, malformed and empty KPI sources show explicit safe states with no stale/demo records',async()=>{
  let mode='valid';const b=interactiveFixture({url:'https://example.test/reports/kpi?report_agentIds=agent1',read:()=>{
    if(mode==='valid')return{data:fixture()};
    if(mode==='denied')throw Object.assign(new Error('private-internal-authorization-context'),{status:403,code:'KPI_SCOPE_DENIED'});
    if(mode==='malformed')return{data:{schemaVersion:'legacy',rows:[{name:'leaked malformed source'}]}};
    return{data:{...fixture(),rows:[],agents:[],totals:{},charts:{coverage:[],trend:[]}}};
  }});
  await b.module.load(b.host);assert.match(b.markup,/Agent &lt;script&gt;/);
  for(const next of ['denied','malformed']){
    mode=next;await b.module.load(b.host);
    assert.match(b.markup,/role="alert"/);assert.match(b.markup,/Unable to load KPI report/);
    assert.doesNotMatch(b.markup,/Agent &lt;script&gt;|data-kpi-canvas|private-internal-authorization-context|leaked malformed source/);
    assert.match(b.markup,/data-kpi-export[^>]*disabled/);
  }
  mode='empty';await b.module.load(b.host);
  assert.match(b.markup,/No sales agents available|No permitted (?:agent|records?|data)|No data available/);
  assert.match(b.markup,/Trend data unavailable/);
  assert.doesNotMatch(b.markup,/Agent &lt;script&gt;|data-kpi-canvas|data-kpi-metric/);
});

test('period preset changes are drafted, and the prior applied report stays visible until Apply',async()=>{
  const b=interactiveFixture();await b.module.load(b.host);
  const today=b.module.pktToday(),[start,end]=b.module.periodDates('last_month',today);
  const oldLocation=b.window.location.href;
  const period=b.set('[data-kpi-period]',b.el('data-kpi-period',{}, {value:'last_month',name:'period'}));
  prepareDateInputs(b,start,end);b.change(period);
  assert.equal(b.requests.length,1);assert.equal(b.window.location.href,oldLocation);
  assert.match(b.markup,/data-kpi-export[^>]*disabled/);
  assert.match(b.markup,/Agent &lt;script&gt;/,'last applied snapshot remains visible while editing');
  b.click('data-kpi-apply');await flushInteractions();
  assert.equal(b.requests.length,2);assert.equal(b.requests[1].query.get('startDate'),start);assert.equal(b.requests[1].query.get('endDate'),end);
  assert.equal(b.window.location.searchParams.get('report_dateRange'),'last_month');
});

test('aggregate-only source contract suppresses agent detail even if the caller presents a non-HR role',async()=>{
  const b=interactiveFixture({role:'SUPER_ADMIN',report:{...financialFixture(),aggregateOnly:true,canDrilldown:false}});
  await b.module.load(b.host);
  assert.match(b.markup,/Aggregate only/);
  assert.doesNotMatch(b.markup,/Agent &lt;script&gt;|data-kpi-metric=|data-kpi-picker|Lead work by sales agent|3,000,000\.25/);
});

test('browser route deactivation while a report request is in flight cannot paint or restore obsolete data',async()=>{
  const waiting=delayed(),b=interactiveFixture({read:()=>waiting.promise});
  const initial=b.module.load(b.host);const loading=b.markup;b.setActive(false);
  waiting.resolve({data:scopedFixture('stale-route',777777)});await initial;
  assert.equal(b.markup,loading);assert.doesNotMatch(b.markup,/777,777/);
});

test('expired CSV token or denied response cannot produce a download',async()=>{
  const b=interactiveFixture({exportCsv:async()=>{throw Object.assign(new Error('expired fixture snapshot'),{status:409,code:'KPI_SNAPSHOT_EXPIRED'});}});
  await b.module.load(b.host);b.click('data-kpi-export');await flushInteractions();
  assert.equal(b.downloads.length,0);assert.equal(b.urls.length,0);
  assert.match(b.toasts.join(' '),/refresh|expired/i);
});

test('KPI screen discloses the source snapshot freshness when supplied by the API',async()=>{
  const b=interactiveFixture();await b.module.load(b.host);
  assert.match(b.markup,/snapshot|as of/i);
  assert.match(b.markup,/2026-12-21T12:34:56\.000Z|5:34\s*pm|17:34/i,'show report asOf in PKT rather than today or a fabricated timestamp');
});


test('matrix keeps agent rows, six grouped column headers, proper colspans and a separate server-total footer',()=>{
  const report=fixture();
  report.rows.push({agentId:'agent2',name:'Second agent',metrics:{total:metric(5),workedPct:metric(10)}});
  report.totals.total=metric(23);
  report.totals.workedPct=metric(49.71);
  const rowTags=part=>[...part.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map(match=>match[1]);
  const tablePart=(html,tag)=>new RegExp('<'+tag+'[^>]*>([\\s\\S]*?)</'+tag+'>').exec(html)?.[1]||'';
  for(const expanded of [new Set(),new Set(['leads','sales']),new Set(kpi.GROUPS.map(g=>g.id))]){
    const html=kpi.tableMarkup(report,{expanded},'SALES_MANAGER');
    const [groupHeader,subHeader]=rowTags(tablePart(html,'thead'));
    const colspans=[...groupHeader.matchAll(/scope="colgroup" colspan="(\d+)"/g)].map(x=>Number(x[1]));
    const expected=kpi.GROUPS.map(group=>expanded.has(group.id)?group.metrics.length:1);
    assert.deepEqual(colspans,expected);
    const columnCount=expected.reduce((sum,n)=>sum+n,0);
    assert.match(groupHeader,/class="akpi-agent-col" rowspan="2" scope="col">Sales agent/);
    assert.equal([...subHeader.matchAll(/<th scope="col"/g)].length,columnCount);
    const rows=rowTags(tablePart(html,'tbody')),footer=rowTags(tablePart(html,'tfoot'));
    assert.equal(rows.length,2,'one row per agent, not one per metric');
    assert.match(rows[0],/Agent &lt;script&gt;/);assert.match(rows[1],/Second agent/);
    for(const row of [...rows,...footer]){
      assert.match(row,/<th class="akpi-agent-col" scope="row">/);
      assert.equal([...row.matchAll(/<td(?:\s|>)/g)].length,columnCount);
    }
    assert.equal(footer.length,1);assert.match(footer[0],/>Total<small>2 reporting groups/);
    assert.match(footer[0],/data-kpi-metric="workedPct" data-kpi-agent="all">49\.7%/);
    if(expanded.has('leads'))assert.match(footer[0],/data-kpi-metric="total" data-kpi-agent="all">23</);
  }
  const css=fs.readFileSync(path.join(base,'frontend/features/reports/kpi-report.css'),'utf8');
  assert.match(css,/\.akpi-table thead\s*\{[^}]*position:\s*sticky;[^}]*top:\s*0;/);
  assert.match(css,/\.akpi-table tfoot\s*\{[^}]*position:\s*sticky;[^}]*bottom:\s*0;/);
  assert.match(css,/\.akpi-table \.akpi-agent-col\s*\{[^}]*position:\s*sticky;[^}]*left:\s*0;/);
});

test('aggregate-only helpers fail closed even if agent rows and drill-down permission are incorrectly included',()=>{
  const report={...financialFixture(),aggregateOnly:true,canDrilldown:true};
  const html=kpi.tableMarkup(report,{expanded:new Set(kpi.GROUPS.map(group=>group.id))},'SUPER_ADMIN');
  assert.match(html,/Aggregate only/);
  assert.doesNotMatch(html,/Agent &lt;script&gt;|data-kpi-metric=|3,000,000\.25/);
  assert.doesNotMatch(kpi.metricCell('total',metric(18),'agent1',report,'SUPER_ADMIN'),/data-kpi-metric/);
  assert.doesNotMatch(kpi.coverageMarkup(report,'SUPER_ADMIN'),/Lead work by sales agent|Agent &lt;script&gt;|data-kpi-metric/);
  assert.doesNotMatch(kpi.coverageMarkup(fixture(),'HR'),/Lead work by sales agent|Agent &lt;script&gt;|data-kpi-metric/);
});


test('trend day explorer is a keyboard and pointer accessible slider with no data refetch or invented measurements',async()=>{
  const report=fixture();
  report.charts.trend=[
    {date:'2026-12-19',metrics:{calling:2,connected:1}},
    {date:'2026-12-20',metrics:{calling:7,connected:null}},
    {date:'2026-12-21',metrics:{calling:4,connected:3}}
  ];
  let draws=0;
  const attrs=new Map();
  const context=Object.fromEntries(['scale','beginPath','moveTo','lineTo','stroke','fillText','setLineDash','arc','fill'].map(name=>[name,()=>{if(name==='stroke')draws++;}]));
  const b=interactiveFixture({report});
  b.window.getComputedStyle=()=>({getPropertyValue:()=>''});
  const canvas=Object.assign(b.el('data-kpi-canvas',{}, {name:'performance trend'}),{
    getContext:()=>context,clientWidth:330,clientHeight:230,getBoundingClientRect:()=>({left:20,width:330}),
    setAttribute(name,value){attrs.set(name,value);}
  });
  const readout={textContent:''};
  b.set('[data-kpi-canvas]',canvas);b.set('[data-kpi-trend-readout]',readout);
  await b.module.load(b.host);
  assert.match(b.markup,/data-kpi-canvas role="slider" tabindex="0"/);
  assert.match(b.markup,/aria-valuemin="1" aria-valuemax="3" aria-valuenow="3"/);
  assert.match(b.markup,/Explore dates with Left and Right arrow keys, Home or End/);
  assert.match(b.markup,/View daily values/);
  canvas.focus();
  assert.equal(b.key('Home'),true);assert.equal(attrs.get('aria-valuenow'),'1');assert.match(readout.textContent,/19 Dec 2026.*Total Call: 2.*Answered: 1/);
  assert.equal(b.key('ArrowRight'),true);assert.equal(attrs.get('aria-valuenow'),'2');assert.match(readout.textContent,/20 Dec 2026.*Total Call: 7.*Answered: Unavailable/);
  assert.equal(attrs.get('aria-valuetext'),readout.textContent);
  assert.equal(b.key('End'),true);assert.equal(attrs.get('aria-valuenow'),'3');
  assert.equal(b.key('ArrowRight'),true);assert.equal(attrs.get('aria-valuenow'),'3','arrow navigation clamps to the final recorded date');
  b.pointer('pointermove',canvas,65);
  assert.equal(attrs.get('aria-valuenow'),'1');
  b.pointer('pointermove',canvas,332,'touch');assert.equal(attrs.get('aria-valuenow'),'1','touch scrolling is not intercepted');
  b.pointer('pointerdown',canvas,332,'touch');assert.equal(attrs.get('aria-valuenow'),'3');
  assert.ok(draws>0);assert.equal(b.requests.length,1);assert.equal(b.activeElement,canvas,'data exploration preserves the current keyboard focus');
});


// Real-time KPI refresh is a new scoped read, not a client-side calculation.
test('current-period KPI refresh uses a fresh snapshot, keeps applied scope and expanded groups, and stops outside the route',async()=>{
  let summaryReads=0;
  const b=interactiveFixture({url:'https://example.test/reports/kpi?report_agentId=agent1&report_dateRange=today',autoTimers:true,read:()=>({data:scopedFixture(`refresh-${++summaryReads}`,summaryReads*18)})});
  await b.module.load(b.host);b.click('data-kpi-group',{kpiGroup:'leads'});
  assert.match(b.markup,/>18</);assert.match(b.markup,/Auto refresh about every 2 min/);assert.equal(b.timers.size,1);
  const delay=b.tick();assert.ok(delay>=110000&&delay<=120000);await flushInteractions();
  assert.equal(summaryReads,2);assert.match(b.markup,/>36</);assert.equal(groupExpansion(b.markup).leads,true);
  assert.equal(b.requests[1].query.get('agentIds'),'agent1');assert.equal(b.requests[1].query.get('endDate'),b.module.pktToday());
  assert.equal(b.requests[1].options.cacheTtl,0);assert.equal(b.requests[1].options.force,true);assert.equal(b.timers.size,1);
  b.setActive(false);b.tick();await flushInteractions();assert.equal(summaryReads,2);assert.equal(b.timers.size,0);
});

test('closed historical date ranges avoid polling, and hidden tabs stop polls until visible again',async()=>{
  const historical=interactiveFixture({url:'https://example.test/reports/kpi?report_dateRange=yesterday',autoTimers:true});
  await historical.module.load(historical.host);assert.equal(historical.timers.size,0);assert.match(historical.markup,/Historical snapshot: manual refresh/);
  const b=interactiveFixture({autoTimers:true});await b.module.load(b.host);assert.equal(b.timers.size,1);
  b.setHidden(true);assert.equal(b.timers.size,0);assert.equal(b.requests.length,1);
  b.setHidden(false);assert.equal(b.timers.size,1);b.tick();await flushInteractions();assert.equal(b.requests.length,2);assert.equal(b.timers.size,1);
  b.module.deactivate();assert.equal(b.timers.size,0);
});

test('automatic refresh pauses for agent picker, staged filters, evidence and CSV export',async()=>{
  const exportPending=delayed();const report=fixture();report.agents.push({id:'agent2',name:'Second agent'});
  const b=interactiveFixture({autoTimers:true,report,read:req=>req.path.includes('drill-down')?{data:{records:[],total:0,nextCursor:null}}:{data:report},exportCsv:()=>exportPending.promise});
  await b.module.load(b.host);b.click('data-kpi-picker');b.tick();await flushInteractions();assert.equal(b.requests.length,1);assert.equal(b.timers.size,1);
  b.key('Escape');prepareDateInputs(b,b.module.pktToday(),b.module.pktToday());b.change(b.el('data-kpi-end'));b.tick();await flushInteractions();assert.equal(b.requests.length,1);
  b.click('data-kpi-apply');await flushInteractions();assert.equal(b.requests.length,2);assert.equal(b.timers.size,1);
  b.click('data-kpi-metric',{kpiMetric:'total',kpiAgent:'all'});await flushInteractions();assert.equal(b.requests.length,3);
  b.tick();await flushInteractions();assert.equal(b.requests.length,3);assert.match(b.markup,/role="dialog"/);
  b.key('Escape');b.click('data-kpi-export');b.tick();await flushInteractions();assert.equal(b.requests.length,3);assert.equal(b.exports.length,1);
  exportPending.resolve(new Blob(['test'],{type:'text/csv'}));await flushInteractions();assert.equal(b.downloads.length,1);
});

test('late automatic response cannot replace an evidence snapshot opened during its request',async()=>{
  let count=0;const late=delayed();const b=interactiveFixture({autoTimers:true,read:req=>{
    if(req.path.includes('drill-down')){assert.equal(req.query.get('snapshotId'),'current-evidence');return {data:{records:[{id:'evidence-row'}],total:1,nextCursor:null}};}
    return ++count===1?{data:scopedFixture('current-evidence',18)}:late.promise;
  }});
  await b.module.load(b.host);b.click('data-kpi-group',{kpiGroup:'leads'});b.tick();
  b.click('data-kpi-metric',{kpiMetric:'total',kpiAgent:'all'});await flushInteractions();assert.match(b.markup,/evidence-row/);
  late.resolve({data:scopedFixture('late-evidence',98765)});await flushInteractions();assert.match(b.markup,/evidence-row/);assert.doesNotMatch(b.markup,/98,765/);assert.match(b.markup,/role="dialog"/);assert.equal(b.timers.size,1);
});

test('manual refresh supersedes an in-flight automatic read and leaving invalidates late data',async()=>{
  let count=0;const late=delayed(),later=delayed();const b=interactiveFixture({autoTimers:true,read:()=>{
    count++;return count===2?late.promise:count===4?later.promise:{data:scopedFixture(`manual-${count}`,count*18)};
  }});
  await b.module.load(b.host);b.click('data-kpi-group',{kpiGroup:'leads'});b.tick();b.click('data-kpi-reload');await flushInteractions();
  assert.match(b.markup,/>54</);assert.equal(b.timers.size,1);
  late.resolve({data:scopedFixture('stale-auto',98765)});await flushInteractions();assert.match(b.markup,/>54</);assert.doesNotMatch(b.markup,/98,765/);assert.equal(b.timers.size,1);
  b.tick();b.module.deactivate();b.setActive(false);later.resolve({data:scopedFixture('after-route',98765)});await flushInteractions();assert.doesNotMatch(b.markup,/98,765/);assert.equal(b.timers.size,0);
});

test('failed automatic permission/data read removes stale KPI values and requires explicit retry',async()=>{
  let count=0;const b=interactiveFixture({autoTimers:true,read:()=>{
    if(++count===2)throw new Error('private internal failure details');return {data:scopedFixture(`reload-${count}`,count*18)};
  }});
  await b.module.load(b.host);b.click('data-kpi-group',{kpiGroup:'leads'});b.tick();await flushInteractions();
  assert.match(b.markup,/Automatic refresh could not retrieve/);assert.doesNotMatch(b.markup,/>18<|private internal failure|data-kpi-canvas/);assert.equal(b.timers.size,0);
  b.click('data-kpi-reload');await flushInteractions();assert.match(b.markup,/>54</);assert.equal(b.timers.size,1);
});


test('manager numeric partial trend plots known recorded counts and exposes an accessible recorded-only notice',()=>{
 const report=fixture();report.totals.calling={status:'partial',value:5};report.totals.connected={status:'partial',value:2};
 report.charts.trend=[{date:'2026-12-20',endDate:'2026-12-20',metrics:{calling:0,connected:0}},{date:'2026-12-21',endDate:'2026-12-21',metrics:{calling:5,connected:2}}];
 const html=kpi.trendMarkup(report,'calls','SALES_MANAGER',0);
 assert.match(html,/data-kpi-canvas/);assert.match(html,/Partial source coverage: recorded events only/);assert.match(html,/Zero means none recorded/);
 assert.match(html,/aria-describedby="akpi-trend-instructions akpi-trend-partial-note"/);
 assert.match(html,/Total Call: 0 recorded/);assert.match(html,/Answered: 0 recorded/);
 assert.match(html,/Total Call \(recorded only\)/);assert.match(html,/Answered \(recorded only\)/);assert.match(html,/>5<\/td>/);
 const grouped={...report,charts:{...report.charts,trend:[{date:'2026-12-20',endDate:'2026-12-21',metrics:{calling:5,connected:2}}]}};
 assert.match(kpi.trendMarkup(grouped,'calls','SALES_MANAGER'),/View period values/);
 report.totals.calling={status:'unavailable',value:null};report.totals.connected={status:'unavailable',value:null};
 assert.doesNotMatch(kpi.trendMarkup(report,'calls','SALES_MANAGER'),/data-kpi-canvas/);
 const finance=financialFixture();finance.totals.salesCount={status:'partial',value:1234567};finance.charts.trend[0].metrics.salesCount=1234567;
 assert.doesNotMatch(kpi.trendMarkup(finance,'sales','SUPER_ADMIN'),/1,234,567/);
});
