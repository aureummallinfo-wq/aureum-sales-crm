'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'../../../..');
test('verified sales schema remains a non-activated proposal outside the migration directory',()=>{
  const proposal=path.join(root,'db','proposals','verified-sales-ledger.sql');
  assert.ok(fs.existsSync(proposal));
  assert.match(fs.readFileSync(proposal,'utf8'),/CREATE TABLE crm\.kpi_verified_sales/);
  for(const f of fs.readdirSync(path.join(root,'db','migrations')).filter(x=>x.endsWith('.sql'))){
    const sql=fs.readFileSync(path.join(root,'db','migrations',f),'utf8');
    assert.doesNotMatch(sql,/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?crm\.kpi_verified_sales\b/i);
  }
});
const productionFiles=['backend/db/neon-repository.js','backend/db/relational-api.js','backend/kpi-report-api.js','backend/crm-api-server.js'];
const read=file=>fs.readFileSync(path.join(root,file),'utf8');
test('candidate sales reader is imported only by the guarded repository; production construction cannot activate it',()=>{
  for(const f of productionFiles)assert.doesNotMatch(read(f),/verified-sales-report-repository/);
  const repo=read('backend/db/kpi-report-repository.js');
  const server=read('backend/crm-api-server.js');
  assert.match(repo,/createVerifiedSalesReportRepository\(sql,\s*\{enabled\}\)/);
  assert.match(repo,/createKpiReportRepository\(sql,\s*\{\s*enableVerifiedFinancialCandidates\s*=\s*false/);
  assert.match(repo,/const enabled\s*=\s*enableVerifiedFinancialCandidates\s*===\s*true/);
  assert.match(repo,/includeVerifiedFinancialCandidates\s*=\s*false/);
  assert.match(repo,/authorized:\s*enabled\s*&&\s*includeVerifiedFinancialCandidates\s*===\s*true\s*&&\s*consistentSnapshot\s*&&\s*actor\.role\s*===\s*'super_admin'/);
  assert.match(repo,/if \(financialAccess\.authorized\) \{/);
  for(const f of ['backend/db/neon-repository.js','backend/db/relational-api.js','backend/kpi-report-api.js']){
    const code=read(f);
    assert.match(code,/enableVerifiedFinancialCandidates\s*=\s*false/);
    assert.match(code,/enableVerifiedFinancialCandidates\s*===\s*true/);
    assert.doesNotMatch(code,/process\.env\.[A-Z_]*FINANCIAL|process\.env\.[A-Z_]*VERIFIED/);
  }
  assert.match(read('backend/kpi-report-api.js'),/enableVerifiedFinancialCandidates\s*===\s*true\s*&&\s*user\.role\s*===\s*'super_admin'/);
  assert.match(server,/NEON_SQL\s*\?\s*createNeonRepository\(NEON_SQL\)\s*:\s*null/);
  assert.doesNotMatch(server,/enableVerifiedFinancialCandidates|includeVerifiedFinancialCandidates|verified-sales-report-repository|verified-sales-target-report-repository|verified-sales-target-configuration/);
  const reader=read('backend/db/verified-sales-report-repository.js');
  assert.match(reader,/\{\s*enabled\s*=\s*false\s*\}/);
  assert.match(reader,/if \(enabled !== true\) return unavailable/);
});

test('verified sales target schema remains a review-only proposal outside automatic migrations',()=>{
  const proposal=path.join(root,'db','proposals','verified-sales-targets.sql');
  assert.ok(fs.existsSync(proposal));
  assert.match(fs.readFileSync(proposal,'utf8'),/CREATE TABLE crm\.kpi_verified_sales_targets/);
  for(const f of fs.readdirSync(path.join(root,'db','migrations')).filter(x=>x.endsWith('.sql'))){
    const sql=fs.readFileSync(path.join(root,'db','migrations',f),'utf8');
    assert.doesNotMatch(sql,/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?crm\.kpi_verified_sales_targets\b/i);
  }
});
test('candidate target reader uses the same guarded repository; configuration writer-review is not imported by active KPI routes',()=>{
  for(const f of productionFiles)assert.doesNotMatch(read(f),/verified-sales-target-report-repository|verified-sales-target-configuration/);
  const repo=read('backend/db/kpi-report-repository.js');
  assert.doesNotMatch(repo,/verified-sales-target-configuration/);
  assert.match(repo,/createVerifiedSalesTargetReportRepository\(sql,\s*\{enabled\}\)/);
  const reader=read('backend/db/verified-sales-target-report-repository.js');
  assert.match(reader,/\{\s*enabled\s*=\s*false\s*\}/);
  assert.match(reader,/if \(enabled !== true\) return unavailable/);
});


test('live PostgreSQL callable client constructs safely and leaves both financial readers disabled',async()=>{
  const { randomUUID } = require('node:crypto');
  const { createPostgresSql } = require('../../../../backend/db/sql-client');
  const { createNeonRepository } = require('../../../../backend/db/neon-repository');
  const { createVerifiedSalesReportRepository } = require('../../../../backend/db/verified-sales-report-repository');
  const { createVerifiedSalesTargetReportRepository } = require('../../../../backend/db/verified-sales-target-report-repository');
  const { parseKpiRange } = require('../../../../backend/kpi-report-domain');
  // Construct the same lazy Pool-backed callable client used by production,
  // but never allow a network connection or query in this test.
  const sql = createPostgresSql('postgresql://fixture:fixture@127.0.0.1:9/fixture');
  let attempts = 0;
  sql.pool.connect = () => { attempts++; throw new Error('Network access is forbidden in startup regression'); };
  try {
    assert.equal(typeof sql,'function');
    assert.equal(typeof sql.query,'function');
    assert.equal(typeof createNeonRepository(sql).loadKpiFacts,'function');
    const workspaceId=randomUUID(), user={id:randomUUID(),role:'super_admin',workspace_id:workspaceId};
    const range=parseKpiRange({startDate:'2025-01-01',endDate:'2025-01-31'},new Date('2025-02-15T12:00:00.000Z'));
    const req={workspaceId,user,range};
    assert.equal((await createVerifiedSalesReportRepository(sql).loadFacts(req)).availability,'unavailable');
    assert.equal((await createVerifiedSalesTargetReportRepository(sql).loadFacts(req)).availability,'unavailable');
    assert.equal(attempts,0);
  } finally { await sql.end(); }
});

test('production CRM server imports with a configured lazy PostgreSQL client',()=>{
  const { execFileSync } = require('node:child_process');
  const result=execFileSync(process.execPath,['-e','const s=require("./backend/crm-api-server.js");if(typeof s.requestHandler!=="function")process.exit(1);process.stdout.write("CRM_IMPORT_OK")'],{
    cwd:root, encoding:'utf8', timeout:15000, env:{...process.env,NODE_ENV:'production',VERCEL_ENV:'',AUREUM_DATABASE_DRIVER:'postgres',DATABASE_URL:'postgresql://fixture:fixture@127.0.0.1:9/fixture',AUREUM_PERSISTENCE:'0',AUREUM_SESSION_SECRET:'synthetic-regression-only-session-secret',AUREUM_TEST_SOCKET:''}
  });
  assert.match(result,/CRM_IMPORT_OK/);
});
