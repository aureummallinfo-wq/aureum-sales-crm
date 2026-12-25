'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const { createKpiReportRepository }=require('../../../backend/db/kpi-report-repository');
const { buildKpiReport }=require('../../../backend/kpi-report-domain');
const { createKpiVerifiedFinanceFixture }=require('../helpers/kpi-verified-finance-fixture');

test('local financial opt-in reads sales, targets and operational facts in one repeatable-read snapshot and fails closed independently',async()=>{
  const f=await createKpiVerifiedFinanceFixture({proposals:false});
  const {db,q,sql,id,range,who,statements,connectionStats,seedVerifiedFinance,expected}=f;
  const repo=createKpiReportRepository(sql,{enableVerifiedFinancialCandidates:true});
  const disabled=createKpiReportRepository(sql);
  const admin=who('admin','super_admin');
  const args=(user=admin,include=true,workspace='w1')=>({workspaceId:id[workspace],user,range,includeVerifiedFinancialCandidates:include});
  const financialSQL=s=>/crm\.kpi_(?:verified_sale|sale_unit|sales_coverage|sales_target)/i.test(s);
  const checkClosed=(facts)=>{
    assert.equal(facts.availability.sales,false);
    assert.equal(facts.availability.targets,false);
    assert.deepEqual(facts.sales,[]);
    assert.deepEqual(facts.targets,[]);
    assert.equal(facts.financialAccess.sales,false);
    assert.equal(facts.financialAccess.targets,false);
    assert.equal(facts.financialAccess.salesFingerprint,null);
    assert.equal(facts.financialAccess.targetsFingerprint,null);
  };
  async function noFinancialReads(r,request){
    const start=statements.length;
    const facts=await r.loadFacts(request);
    checkClosed(facts);
    assert.equal(facts.financialAccess.authorized,false);
    assert.ok(!statements.slice(start).some(financialSQL),'financial schema may never be queried when trust or role gate is denied');
    return facts;
  }
  try {
    const baseline=await noFinancialReads(disabled,args());
    assert.equal(baseline.leads.length,2);
    await noFinancialReads(repo,args(admin,false));
    await noFinancialReads(createKpiReportRepository(sql,{enableVerifiedFinancialCandidates:"true"}),args());
    await noFinancialReads(createKpiReportRepository({query:sql.query},{enableVerifiedFinancialCandidates:true}),args());
    await noFinancialReads(repo,args(admin,'true'));
    const absent=await repo.loadFacts(args());
    checkClosed(absent);
    assert.equal(absent.financialAccess.authorized,true);
    assert.equal(absent.leads.length,2,'legacy schema remains operational');
    await seedVerifiedFinance();
    await noFinancialReads(disabled,args());
    await noFinancialReads(repo,args(admin,false));

    for(const [key,role] of [['manager','sales_manager'],['project','project_manager'],['hr','hr']]){
      await noFinancialReads(repo,args(who(key,role)));
    }
    await assert.rejects(()=>repo.loadFacts(args(who('a','sales_agent'))),e=>e.status===403);
    await assert.rejects(()=>repo.loadFacts(args(admin,true,'w2')),e=>e.status===403);
    const passwordChangeMark=statements.length;
    await assert.rejects(()=>repo.loadFacts(args({...admin,must_change_password:true})),e=>e.status===403);
    assert.equal(statements.length,passwordChangeMark,'blocked session must not initiate a report read');
    await q('UPDATE crm.users SET must_change_password=true WHERE id=$1',[id.admin]);
    const persistedPasswordMark=statements.length;
    await assert.rejects(()=>repo.loadFacts(args()),e=>e.status===403);
    assert.ok(!statements.slice(persistedPasswordMark).some(financialSQL),'authoritative password requirement blocks operational and financial facts');
    await q('UPDATE crm.users SET must_change_password=false WHERE id=$1',[id.admin]);

    // Authentication remains database-authoritative even for a caller who
    // was previously authorized, without touching optional finance relations.
    await q("UPDATE crm.users SET status='suspended' WHERE id=$1",[id.admin]);
    const suspendedMark=statements.length;
    await assert.rejects(()=>repo.loadFacts(args()),e=>e.status===403);
    assert.ok(!statements.slice(suspendedMark).some(financialSQL));
    await q("UPDATE crm.users SET status='active' WHERE id=$1",[id.admin]);

    const start=statements.length,connectionStart=connectionStats.opens,idsStart=connectionStats.connections.length;
    const facts=await repo.loadFacts(args());
    const reads=statements.slice(start);
    assert.equal(connectionStats.opens-connectionStart,1,'one snapshot connection per full report');
    assert.equal(connectionStats.releases,connectionStats.opens);
    assert.equal(connectionStats.active,0);
    assert.equal(new Set(connectionStats.connections.slice(idsStart)).size,1);
    assert.equal(reads.filter(s=>s.startsWith('BEGIN ')).length,1);
    assert.equal(reads[0],'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    assert.equal(reads.at(-1),'COMMIT');
    assert.ok(reads.every(s=>/^(BEGIN |SET LOCAL |SELECT |SAVEPOINT |ROLLBACK TO SAVEPOINT |RELEASE SAVEPOINT |COMMIT)/.test(s)));
    assert.ok(reads.some(s=>/SELECT .* FROM crm\.leads/i.test(s)));
    assert.ok(reads.some(s=>/FROM crm\.kpi_verified_sale_events /i.test(s)));
    assert.ok(reads.some(s=>/FROM crm\.kpi_verified_sales_target_events /i.test(s)));
    assert.equal(facts.financialAccess.authorized,true);
    assert.equal(facts.financialAccess.sales,true);
    assert.equal(facts.financialAccess.targets,true);
    assert.match(facts.financialAccess.salesFingerprint,/^[a-f0-9]{64}$/);
    assert.match(facts.financialAccess.targetsFingerprint,/^[a-f0-9]{64}$/);
    assert.deepEqual(facts.sales.map(s=>[s.id,s.creditedAgentId,s.amountPkr]),[[id.sale_w1,'a','1250000.09']]);
    assert.deepEqual(new Set(facts.targets.map(t=>t.agentId)),new Set(['a','b']));
    assert.ok(facts.targets.every(t=>t.quantity===2&&t.valuePkr==='2000000.00'));
    assert.deepEqual(await repo.loadFacts(args()),facts,'same cutoff and sources produce the same deterministic facts and financial fingerprints');
    for(const secret of ['private-lead-name','private@invalid','private-phone','private-hash','private-reconciliation','private-credit','private-unit','private-provenance','private-approved','private-customer',id.customer,id.unit,id.recorder,id.admin2,id.sale_w2,id.calendar]){
      assert.ok(!JSON.stringify(facts).includes(secret),'private or foreign source material leaked');
    }
    const report=buildKpiReport(facts,{startDate:range.startDate,endDate:range.endDate,asOf:range.asOf});
    const agentExpected={...expected,targetQty:4,targetValue:4000000,targetQtyPct:25,targetValuePct:31.25000225};
    for(const [metric,value] of Object.entries(agentExpected))assert.equal(report.totals[metric].value,value,metric);
    assert.equal(report.totals.total.status,"unavailable","unknown historical lead state must not be guessed from current fields");
    const across=await repo.loadFacts(args(who('admin2','super_admin','w2'),true,'w2'));
    assert.deepEqual(across.sales.map(s=>[s.id,s.creditedAgentId,s.amountPkr]),[[id.sale_w2,'other','99999999.99']]);
    assert.ok(!across.leads.some(l=>l.id===id.l1));

    // Additive schema may be partially installed or have incompatible field
    // names. A real PostgreSQL statement error aborts a transaction until
    // rollback to savepoint. Verify recovery does not switch snapshots.
    await q('ALTER TABLE crm.kpi_verified_sale_events RENAME COLUMN amount_pkr TO fixture_amount_not_available');
    let mark=statements.length;
    const salesFailure=await repo.loadFacts(args());
    assert.equal(salesFailure.availability.sales,false);
    assert.equal(salesFailure.availability.targets,true);
    assert.equal(salesFailure.financialAccess.salesFingerprint,null);
    assert.deepEqual(salesFailure.targets,facts.targets);
    assert.deepEqual(salesFailure.leads,facts.leads);
    assert.ok(statements.slice(mark).includes('ROLLBACK TO SAVEPOINT kpi_verified_sales_read'));
    await q('ALTER TABLE crm.kpi_verified_sale_events RENAME COLUMN fixture_amount_not_available TO amount_pkr');
    await q('ALTER TABLE crm.kpi_verified_sales_target_events RENAME COLUMN quantity_target TO fixture_target_not_available');
    mark=statements.length;
    const targetFailure=await repo.loadFacts(args());
    assert.equal(targetFailure.availability.sales,true);
    assert.equal(targetFailure.availability.targets,false);
    assert.equal(targetFailure.financialAccess.targetsFingerprint,null);
    assert.deepEqual(targetFailure.sales,facts.sales);
    assert.deepEqual(targetFailure.leads,facts.leads);
    assert.ok(statements.slice(mark).includes('ROLLBACK TO SAVEPOINT kpi_verified_targets_read'));
    await q('ALTER TABLE crm.kpi_verified_sales_target_events RENAME COLUMN fixture_target_not_available TO quantity_target');
    assert.deepEqual(await repo.loadFacts(args()),facts);

    // A new incomplete attestation invalidates only sales coverage; targets
    // cannot silently convert missing financial actuals to zero achievement.
    await q("INSERT INTO crm.kpi_sales_coverage(workspace_id,start_utc,end_utc_exclusive,complete,recorded_by,verified_by,verified_at,provenance_ref) VALUES($1,$2,$3,false,$4,$5,date_trunc('milliseconds',clock_timestamp()),'private-incomplete')",[id.w1,range.startUtc,range.cutoffUtcExclusive,id.recorder,id.admin]);
    const unverified=await repo.loadFacts(args());
    assert.equal(unverified.availability.sales,false);
    assert.equal(unverified.availability.targets,true);
    const incompleteReport=buildKpiReport(unverified,{startDate:range.startDate,endDate:range.endDate,asOf:range.asOf});
    assert.equal(incompleteReport.totals.salesValue.status,'unavailable');
    assert.equal(incompleteReport.totals.targetValue.value,agentExpected.targetValue);
    assert.equal(incompleteReport.totals.targetValuePct.status,'unavailable');
    assert.equal(connectionStats.opens,connectionStats.releases);
    assert.equal(connectionStats.active,0);
  } finally {await db.close();}
});
