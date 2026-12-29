'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.resolve(__dirname,'../../../..');
const read=file=>fs.readFileSync(path.join(root,file),'utf8');
const allRuntime=read('frontend/reports-users-runtime.js');
const runtime=allRuntime.slice(allRuntime.indexOf('/* Goal-based Sales Activity Report V1'));
const shell=read('frontend/app-shell.js');
const server=read('backend/crm-api-server.js');
const extract=(source,name)=>{
 const re=new RegExp('^(?:async )?function '+name+'\\(', 'm');
 const start=source.search(re); assert.notEqual(start,-1,`${name} definition missing`);
 const end=source.indexOf('\n}',start); assert.ok(end>start,`${name} multiline definition missing`);
 return source.slice(start,end+2);
};
const definitions=source=>source.match(/const SALES_REPORT_DEFAULT_FILTERS\s*=\s*Object\.freeze\([^;]+\);/)[0];
const names=['activity','kpi','working'];
const paths=Object.fromEntries(names.map(name=>[name,`/reports/${name}`]));
function fixture(href='https://crm.example/reports/kpi'){
 const history=[]; const reads=[];const renders=[];const toasts=[];const navLoads=[];const stopped=[];const fetches=[];
 const state={authUser:{id:'actor-a',role:'SALES_MANAGER'},role:'SALES_MANAGER',screen:'reports',reports:{activeSection:'kpi',filters:{dateRange:'last_month',teamId:'team-a',agentId:'all'},data:null,requestId:0},drawer:null};
 let scope='session-a',allowed=true;
 const window={location:new URL(href),setTimeout,clearTimeout,aureumStopNotificationPolling(){stopped.push(true);},history:{state:{},pushState(_state,_title,to){window.location=new URL(to,window.location.href);history.push(['push',window.location.href]);},replaceState(_state,_title,to){window.location=new URL(to,window.location.href);history.push(['replace',window.location.href]);}}};
 const ctx={window,state,URL,URLSearchParams,AbortController,API_REQUEST_TIMEOUT_MS:1000,REPORT_SECTION_PATHS:paths,SALES_REPORT_SECTION_KEYS:new Set(names),SALES_REPORT_SECTIONS:names.map(key=>({key,label:key})),ACTIVITY_REPORT_FILTER_KEYS:new Set(['dateRange','teamId','agentId','startDate','endDate']),portalSessionKey:()=>scope,portalUserScope:user=>`scope:${user.id}`,canAccess:screen=>allowed&&screen==='reports',apiUrl:p=>`https://api.example${p}`,render:()=>renders.push(true),showToast:msg=>toasts.push(msg),ensureEnhancedReportEvents:()=>{},reportSectionForLocation:()=>window.location.pathname.split('/').pop(),renderReportHeader:()=>'<header>Legacy Activity</header>',AureumUI:{escape:String},apiFetch:async(p,options)=>{reads.push([p,options]);return {data:{report:'activity'},meta:{}};},fetch:async(p,options)=>{fetches.push([p,options]);throw new Error('Unexpected binary request');}};
 const sources=[definitions(runtime),...['reportSessionActive','reportScopedFilters','reportFiltersFromUrl','reportSectionFromUrl','restoreReportFiltersFromUrl','syncReportUrlState','reportQueryString','kpiReportActive','readKpiReport','requestKpiSnapshotCsv','kpiReportHost','loadReports','renderReports','downloadReport'].map(name=>extract(runtime,name)),...['currentReportSection','navigateReportSection'].map(name=>extract(shell,name))];
 vm.createContext(ctx);vm.runInContext(sources.join('\n'),ctx);
 return {state,window,ctx,history,reads,renders,toasts,navLoads,stopped,fetches,setScope:v=>scope=v,setAllowed:v=>allowed=v};
}
const csvResponse=(snapshot='snap-001',contentType='text/csv; charset=utf-8',blob=new Blob(['agent,total\nA,2']))=>({ok:true,headers:{get:name=>({'x-report-snapshot-id':snapshot,'content-type':contentType})[name.toLowerCase()]||null},blob:async()=>blob});
const sleep=()=>new Promise(resolve=>setImmediate(resolve));
const validHost=f=>f.ctx.kpiReportHost();

test('the effective runtime owns KPI read/export and keeps old report fetch separate',async()=>{
 const f=fixture();let received;
 f.window.AureumKpiReport={load:async h=>{received=h;return 'KPI-loaded';},render:h=>`KPI-${h.role}`};
 assert.equal(await f.ctx.loadReports(),'KPI-loaded'); assert.equal(f.reads.length,0);
 assert.equal(f.ctx.renderReports(),'KPI-SALES_MANAGER');assert.ok(received.active());
 await received.read('/api/reports/kpi?dateRange=this_month',{force:true,cacheTtl:0});assert.equal(f.reads[0][0],'/api/reports/kpi?dateRange=this_month');
 f.setAllowed(false);assert.equal(received.active(),false);await assert.rejects(received.read('/api/reports/kpi',{}),/scope changed/);assert.equal(f.reads.length,1);
});

test('a missing KPI module fails closed rather than displaying legacy Activity or seed data',async()=>{
 const f=fixture();f.state.reports.data={summary:{total:999}};
 await f.ctx.loadReports();assert.equal(f.reads.length,0);assert.match(f.ctx.renderReports(),/KPI Report could not load/);assert.doesNotMatch(f.ctx.renderReports(),/999|Legacy Activity/);
 await assert.rejects(f.ctx.downloadReport('','kpi'),/current KPI report snapshot/);assert.equal(f.fetches.length,0);
});

test('snapshot CSV is a Blob with the exact snapshot body, scoped credentials, and bounded signal',async()=>{
 const f=fixture();const blob=new Blob(['agent,total\nA,2']);
 f.ctx.fetch=async(p,o)=>{f.fetches.push([p,o]);return csvResponse('snap-001','text/csv; charset=utf-8',blob);};
 assert.equal(await validHost(f).export('snap-001'),blob);assert.equal(f.fetches.length,1);const [p,o]=f.fetches[0];
 assert.equal(p,'https://api.example/api/reports/kpi/export'); assert.equal(o.method,'POST');assert.equal(o.credentials,'include');assert.equal(o.headers.Accept,'text/csv');assert.equal(o.headers['Content-Type'],'application/json');assert.equal(o.headers['X-Aureum-Portal-Scope'],'scope:actor-a');assert.deepEqual(JSON.parse(o.body),{snapshotId:'snap-001'});assert.ok(o.signal instanceof AbortSignal);
});

test('missing/wrong snapshot identity or non-CSV success never reaches binary download',async()=>{
 const f=fixture();let blobReads=0;
 for(const [identity,type] of [['','text/csv'],['different','text/csv'],['snap-001','application/json']]){
  f.ctx.fetch=async()=>({...csvResponse(identity,type),blob:async()=>{blobReads++;return new Blob(['wrong']);}});
  await assert.rejects(validHost(f).export('snap-001'),/did not match this report snapshot/);
 }
 assert.equal(blobReads,0);await assert.rejects(validHost(f).export(''),/Refresh the report/);
});

test('CSV authorization errors are actionable and do not expose raw server detail',async()=>{
 const f=fixture();for(const [status,message] of [[403,/not permitted/],[409,/changed or expired/],[500,/failed/]]){
  f.ctx.fetch=async()=>({ok:false,status,json:async()=>({error:{message:'private internal detail'}})});
  await assert.rejects(validHost(f).export('snap-001'),message);assert.equal(f.state.screen,'reports');
 }
});

test('CSV session expiry/mismatch clears active session, closes drawers and redirects to login',async()=>{
 for(const [status,body,message] of [[401,{},/expired/],[409,{code:'PORTAL_SESSION_CHANGED'},/account for this tab changed/]]){
  const f=fixture();f.state.drawer={type:'legacy'};f.ctx.fetch=async()=>({ok:false,status,json:async()=>body});
  await assert.rejects(validHost(f).export('snap-001'),message);assert.equal(f.state.authUser,null);assert.equal(f.state.screen,'login');assert.equal(f.state.drawer,null);assert.equal(f.window.location.pathname,'/');assert.equal(f.stopped.length,1);assert.equal(f.renders.length,1);
 }
});

test('late binary response from preceding session and revoked scope during blob read are discarded',async()=>{
 const f=fixture();let release;const host=validHost(f);f.ctx.fetch=()=>new Promise(resolve=>{release=resolve;});const pending=host.export('snap-001');await sleep();f.setScope('session-b');release({ok:false,status:401,json:async()=>({})});await assert.rejects(pending,/signed-in account changed/);assert.equal(f.state.screen,'reports');assert.ok(f.state.authUser);
 f.ctx.fetch=async()=>({...csvResponse(),blob:async()=>{f.setAllowed(false);return new Blob(['stale']);}});await assert.rejects(validHost(f).export('snap-001'),/scope changed/);
});

test('CSV timeout aborts the network request rather than accepting a hung result',async()=>{
 const f=fixture();f.ctx.API_REQUEST_TIMEOUT_MS=10;let aborted=false;
 f.ctx.fetch=(_p,{signal})=>new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>{aborted=true;reject(Object.assign(new Error('aborted'),{name:'AbortError'}));},{once:true}));
 await assert.rejects(validHost(f).export('snap-001'),/timed out/);assert.equal(aborted,true);
});

test('safe structured errors survive JSON adapter without raw object serialization',async()=>{
 const f=fixture();const error=Object.assign(new Error('[object Object]'),{status:409,details:{error:{code:'KPI_SNAPSHOT_EXPIRED',message:'Refresh the report.'}}});f.ctx.apiFetch=async()=>{throw error;};
 await assert.rejects(validHost(f).read('/api/reports/kpi',{}),e=>e.message==='Refresh the report.'&&e.code==='KPI_SNAPSHOT_EXPIRED');
});

test('KPI navigation drops only cross-report filters, preserves history and Activity/Working query behavior',async()=>{
 const f=fixture('https://crm.example/reports/kpi?report_agentIds=a,b&report_dateRange=custom&report_startDate=2026-01-01&keep=1');
 f.ctx.loadReports=()=>f.navLoads.push(f.state.reports.activeSection); f.state.reports.data={old:'KPI'}; f.state.reports.detail={id:'old'};
 f.ctx.navigateReportSection('activity');assert.equal(f.window.location.pathname,'/reports/activity');assert.equal(f.window.location.search,'?keep=1');assert.equal(f.state.reports.data,null);assert.equal(f.state.reports.detail,null);assert.equal(f.state.reports.activeSection,'activity');
 f.window.location=new URL('https://crm.example/reports/activity?report_agentId=agent-a&report_dateRange=yesterday&keep=1');f.ctx.navigateReportSection('working');assert.equal(f.window.location.pathname,'/reports/working');assert.equal(f.window.location.searchParams.get('report_agentId'),'agent-a'); assert.equal(f.window.location.searchParams.get('report_dateRange'),'yesterday');
 f.ctx.navigateReportSection('kpi');assert.equal(f.window.location.pathname,'/reports/kpi');assert.equal(f.window.location.search,'?keep=1');assert.deepEqual(f.navLoads,['activity','working','kpi']);assert.equal(f.history.length,3);
 f.setAllowed(false);f.ctx.navigateReportSection('activity');assert.equal(f.state.screen,'unauthorized');assert.equal(f.history.length,3);
});

test('KPI URL restoration cannot overwrite Activity/Working filters and back restores legacy single-agent filters',async()=>{
 const f=fixture('https://crm.example/reports/kpi?report_agentIds=a,b&report_dateRange=custom&report_startDate=2025-01-01&report_endDate=2025-01-31');const existing=f.state.reports.filters;
 assert.equal(f.ctx.restoreReportFiltersFromUrl(),true);assert.equal(f.state.reports.filters,existing);assert.equal(f.state.reports.activeSection,'kpi');
 f.window.location=new URL('https://crm.example/reports/activity?report_dateRange=yesterday&agentId=agent-c');assert.equal(f.ctx.restoreReportFiltersFromUrl(),true);assert.equal(f.state.reports.activeSection,'activity');assert.equal(f.state.reports.filters.agentId,'agent-c');assert.equal(f.state.reports.filters.dateRange,'yesterday');
 await f.ctx.loadReports();assert.match(f.reads[0][0],/^\/api\/reports\/sales-activity\?/);assert.match(f.reads[0][0],/agentId=agent-c/);
 f.window.location=new URL('https://crm.example/reports/working?report_dateRange=last_month&report_city=Lahore');await f.ctx.loadReports();assert.match(f.reads[1][0],/^\/api\/reports\/sales-activity\?/);assert.match(f.reads[1][0],/city=Lahore/);
});

test('slow Activity response cannot overwrite KPI section after crossing report boundary',async()=>{
 const f=fixture('https://crm.example/reports/activity');let release;f.ctx.apiFetch=()=>new Promise(resolve=>{release=resolve;});const pending=f.ctx.loadReports();await sleep();f.window.AureumKpiReport={load:async()=>{},render:()=>'<b>KPI</b>'};f.ctx.navigateReportSection('kpi');release({data:{old:999},meta:{}});await pending;assert.equal(f.state.reports.activeSection,'kpi');assert.equal(f.state.reports.data,null);assert.equal(f.ctx.renderReports(),'<b>KPI</b>');
});

test('Users report deep link is encoded, checks report permission before opening, and closes Users drawer',()=>{
 const start=runtime.indexOf("  if (action === 'report') {");const end=runtime.indexOf('\n  }',start);assert.ok(start>=0&&end>start);const branch=runtime.slice(start,end+4);
 const f=fixture('https://crm.example/users');f.state.screen='agents';f.state.drawer='user-view';f.ctx.loadReports=()=>f.navLoads.push(f.state.reports.activeSection);vm.runInContext(`function openFromUsers(id,action='report'){${branch}}`,f.ctx);f.ctx.openFromUsers('a/b?');assert.equal(f.state.screen,'reports');assert.equal(f.state.drawer,null);assert.equal(f.window.location.pathname,'/reports/kpi');assert.equal(f.window.location.searchParams.get('report_agentId'),'a/b?');assert.deepEqual(f.navLoads,['kpi']);
 f.setAllowed(false);f.state.screen='agents';f.ctx.openFromUsers('b');assert.equal(f.state.screen,'unauthorized');assert.equal(f.history.length,1);
});

test('KPI binary CORS only exposes snapshot header for allowlisted exact POST route',()=>{
 const ctx={URL,ALLOWED_FRONTEND_ORIGINS:new Set(['https://front.example'])};vm.createContext(ctx);vm.runInContext(['isAllowedFrontendOrigin','corsHeaders','applyKpiSnapshotExportCors'].map(name=>extract(server,name)).join('\n'),ctx);
 const run=(method,origin,pathname)=>{const headers={};ctx.applyKpiSnapshotExportCors({method,headers:{origin,host:'api.example','x-forwarded-proto':'https'}},{setHeader:(key,value)=>headers[key]=value},new URL(`https://api.example${pathname}`));return headers;};
 const allow=run('POST','https://front.example','/api/reports/kpi/export');assert.equal(allow['Access-Control-Allow-Origin'],'https://front.example');assert.equal(allow['Access-Control-Allow-Credentials'],'true');assert.match(allow['Access-Control-Expose-Headers'],/X-Report-Snapshot-Id/);assert.equal(allow.Vary,'Origin');
 assert.equal(run('POST','https://api.example','/api/reports/kpi/export')['Access-Control-Allow-Origin'],'https://api.example');
 for(const args of [['POST','https://malicious.example','/api/reports/kpi/export'],['GET','https://front.example','/api/reports/kpi/export'],['POST','https://front.example','/api/reports/export'],['POST','https://front.example','/api/reports/kpi/export-extra'],['POST','','/api/reports/kpi/export']])assert.deepEqual(run(...args),{});
 assert.match(server,/applyKpiSnapshotExportCors\(req, res, url\);\s*const handled = await RELATIONAL_API\.handle/);
});


test('effective portal renderer stops KPI auto-refresh on route exit, authentication loss and required password changes',async()=>{
 const f=fixture();let stops=0;
 const host=validHost(f);f.window.AureumKpiReport={deactivate(){stops++;}};
 const order=[];
 f.state.ready=true;Object.assign(f.ctx,{app:{innerHTML:''},layout(content){order.push('layout');return String(content);},syncSidebarCollapsedDom(){order.push('sync-sidebar');assert.ok(f.ctx.app.innerHTML);},bind(){order.push('bind');},renderPortalContent:()=>'<section/>',renderLogin:()=>'<login/>',renderAccessDenied:()=>'<denied/>',ensureUsersEvents(){},routePaths:{'change-password':'/change-password'}});
 const renderLine=allRuntime.split(String.fromCharCode(10)).find(line=>line.startsWith('function render() {')&&line.includes('AureumKpiReport'));assert.ok(renderLine);vm.runInContext(renderLine,f.ctx);
 f.ctx.render();assert.equal(stops,0);assert.ok(host.active());
 assert.deepEqual(order.splice(0),['layout','sync-sidebar','bind']);
 f.state.reports.activeSection='activity';f.ctx.render();assert.equal(stops,1);assert.equal(host.active(),false);
 assert.deepEqual(order.splice(0),['layout','sync-sidebar','bind']);
 f.state.reports.activeSection='kpi';f.state.authUser.must_change_password=true;f.ctx.render();assert.equal(stops,2);assert.equal(host.active(),false);await assert.rejects(host.read('/api/reports/kpi',{}),/scope changed/);
 assert.deepEqual(order.splice(0),['layout','sync-sidebar','bind']);
 f.state.authUser.must_change_password=false;f.state.screen='reports';f.setAllowed(false);f.ctx.render();assert.equal(stops,3);assert.equal(f.state.screen,'unauthorized');assert.equal(host.active(),false);
 assert.deepEqual(order.splice(0),['layout','sync-sidebar','bind']);
 f.state.authUser=null;f.state.screen='login';f.ctx.render();assert.equal(stops,4);assert.equal(host.active(),false);
 assert.deepEqual(order.splice(0),['bind']);
});
