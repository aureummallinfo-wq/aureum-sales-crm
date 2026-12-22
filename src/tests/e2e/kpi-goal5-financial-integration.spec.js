'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createNeonRepository}=require('../../../backend/db/neon-repository');
const {createRelationalApi}=require('../../../backend/db/relational-api');
const {createKpiVerifiedFinanceFixture}=require('../helpers/kpi-verified-finance-fixture');

const cellLine=line=>(line.match(/"(?:[^"]|"")*"/g)||[]).map(cell=>cell.slice(1,-1).replace(/""/g,'"'));
function assertFinancialUnavailable(data){
  for(const key of ['salesCount','salesValue','averageSale','targetQty','targetValue','targetQtyPct','targetValuePct','targetAchieved']){
    assert.equal(data.totals[key].value,null,key);
    assert.equal(data.totals[key].status,'unavailable',key);
  }
}

test('real relational route integrates both verified candidates only with two trusted local gates; snapshot, evidence, CSV and scope reconcile',async t=>{
  const fx=await createKpiVerifiedFinanceFixture();
  const {db,sql,id,who,range,statements}=fx;
  const make=(sourceEnabled,apiEnabled)=>{
    const repository=createNeonRepository(sql,{enableVerifiedFinancialCandidates:sourceEnabled});
    return createRelationalApi({repository,workspaceId:id.w1,enableVerifiedFinancialCandidates:apiEnabled,
      json(res,status,body){res.status=status;res.body=body;return true;},
      readBodyLimited:async req=>req.body});
  };
  const request=async (api,user,route,method='GET',body)=>{
    const response={headers:{},setHeader(k,v){this.headers[k]=v;},writeHead(status,h){this.status=status;Object.assign(this.headers,h);},end(content){this.body=content;}};
    const handled=await api.handle({method,body},response,new URL(route,'https://fixture.invalid'),user);
    assert.notEqual(handled,false);
    return response;
  };
  const admin=who('admin','super_admin'),manager=who('manager','sales_manager'),hr=who('hr','hr');
  const summaryRoute='/api/reports/kpi?startDate='+range.startDate+'&endDate='+range.endDate+'&dateRange=custom';
  try {
    // The schema/fixture exists, but cannot accidentally enable finance when either
    // trusted constructor layer is off. The actual CRM server supplies neither.
    for(const [sourceEnabled,apiEnabled] of [[false,false],[true,false],[false,true]]){
      const before=statements.length,api=make(sourceEnabled,apiEnabled),summary=await request(api,admin,summaryRoute);
      assert.equal(summary.status,200,JSON.stringify(summary.body));
      assert.equal(summary.body.data.totals.total.value,null);
      assert.equal(summary.body.data.totals.total.status,'unavailable');
      assert.equal(summary.body.data.totals.calling.value,1);
      assertFinancialUnavailable(summary.body.data);
      assert.ok(!statements.slice(before).some(statement=>/crm\.kpi_(?:verified_sale|sales_coverage|sale_unit)/i.test(statement)), 'disabled path made a candidate query');
    }
    const api=make(true,true);
    const before=statements.length;
    const summary=await request(api,admin,summaryRoute);
    assert.equal(summary.status,200,JSON.stringify(summary.body));
    const report=summary.body.data,idSnapshot=report.snapshotId;
    // Historical lead-state coverage is incomplete; do not substitute today's stock.
    assert.equal(report.totals.total.value,null);
    assert.equal(report.totals.total.status,'unavailable');
    assert.equal(report.totals.calling.value,1);
    assert.equal(report.totals.won.value,1);
    assert.equal(report.totals.salesCount.value,1);
    assert.equal(report.totals.salesValue.value,1250000.09);
    assert.equal(report.totals.averageSale.value,1250000.09);
    assert.equal(report.totals.targetQty.value,8);
    assert.equal(report.totals.targetValue.value,8000000);
    assert.equal(report.totals.targetQtyPct.value,12.5);
    assert.ok(Math.abs(report.totals.targetValuePct.value-(1250000.09/8000000*100))<1e-10);
    assert.equal(report.totals.targetAchieved.value,'Below target');
    assert.equal(report.availability.sales,true);
    assert.equal(report.availability.targets,true);
    const executed=statements.slice(before);
    assert.equal(executed.filter(statement=>/^BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY/i.test(statement)).length,1);
    assert.equal(executed.filter(statement=>/^COMMIT\b/i.test(statement)).length,1);
    assert.ok(executed.some(statement=>/crm\.kpi_verified_sales\b/i.test(statement)));
    assert.ok(executed.some(statement=>/crm\.kpi_verified_sales_targets\b/i.test(statement)));
    assert.doesNotMatch(JSON.stringify(report),/99999999\.99|password_hash|provenance_ref|documentary|private-phone|private-description/i);

    const evidence=(metric,extra='')=>'/api/reports/kpi/drill-down?snapshotId='+idSnapshot+'&metric='+metric+'&agentId=all&pageSize=25'+extra;
    const salesEvidence=await request(api,admin,evidence('salesValue'));
    assert.equal(salesEvidence.status,200,JSON.stringify(salesEvidence.body));
    assert.equal(salesEvidence.body.data.value,report.totals.salesValue.value);
    assert.equal(salesEvidence.body.data.total,1);
    assert.equal(String(salesEvidence.body.data.records[0].amountPkr),'1250000.09');
    assert.doesNotMatch(JSON.stringify(salesEvidence.body),/provenance|password_hash|customerId|unitId|verifierId|99999999\.99/i);
    const targetEvidence=await request(api,admin,evidence('targetQtyPct'));
    assert.equal(targetEvidence.status,200,JSON.stringify(targetEvidence.body));
    assert.equal(targetEvidence.body.data.value,report.totals.targetQtyPct.value);
    assert.ok(targetEvidence.body.data.records.length>=4,'target contribution evidence unavailable');
    assert.doesNotMatch(JSON.stringify(targetEvidence.body),/provenance|password_hash|customerId|unitId|verifierId/i);
    const exported=await request(api,admin,'/api/reports/kpi/export','POST',{snapshotId:idSnapshot});
    assert.equal(exported.status,200,JSON.stringify(exported.body));
    assert.equal(exported.headers['X-Report-Snapshot-Id'],idSnapshot);
    const lines=exported.body.split('\r\n').map(cellLine);
    assert.ok(!lines[0].some(x=>x.endsWith('[averageSale]')));
    for(const metric of ['salesCount','salesValue','targetQty','targetValue','targetQtyPct','targetValuePct','targetAchieved']){
      const column=lines[0].findIndex(x=>x.endsWith('['+metric+']'));
      assert.ok(column>=0,metric);assert.equal(lines.at(-1)[column],String(report.totals[metric].value),metric);
    }
    assert.doesNotMatch(exported.body,/99999999\.99|provenance_ref|private-phone|private-description/i);
    assert.equal((await request(api,admin,evidence('salesValue','&startDate=2024-01-01'))).status,409);
    assert.equal((await request(api,admin,'/api/reports/kpi/export','POST',{snapshotId:idSnapshot,endDate:'2024-01-01'})).status,409);
    assert.equal((await request(api,manager,evidence('salesValue'))).status,403);
    assert.equal((await request(api,hr,evidence('salesValue'))).status,403);
    for(const actor of [manager,hr]){
      const check=statements.length,scoped=await request(api,actor,summaryRoute);
      assert.equal(scoped.status,200,JSON.stringify(scoped.body));assertFinancialUnavailable(scoped.body.data);
      assert.ok(!statements.slice(check).some(statement=>/crm\.kpi_(?:verified_sale|sales_coverage|sale_unit)/i.test(statement)));
      if(actor.role==='hr'){assert.deepEqual(scoped.body.data.rows,[]);assert.equal(scoped.body.data.canDrilldown,false);}
    }
    assert.equal((await request(api,{...admin,workspace_id:id.w2},summaryRoute)).status,403);
    // Source identity/access is rechecked on every use of a stored snapshot.
    await fx.q("UPDATE crm.users SET status='suspended' WHERE id=$1",[id.admin]);
    const denied=await request(api,admin,evidence('salesValue'));
    assert.ok([403,409].includes(denied.status),JSON.stringify(denied.body));
    t.diagnostic('Real proposal-schema fixture: single transaction summary + exact financial evidence + CSV + role revocation. No production database.');
  } finally { await db.close(); }
});

test('running CRM server has no path to enable trusted candidate constructors',()=>{
 const filename=path.resolve(__dirname,'../../../backend/crm-api-server.js');
 const server=fs.readFileSync(filename,'utf8');
 assert.doesNotMatch(server,/enableVerifiedFinancialCandidates|includeVerifiedFinancialCandidates/);
});
