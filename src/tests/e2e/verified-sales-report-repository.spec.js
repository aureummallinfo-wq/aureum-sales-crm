'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { createVerifiedSalesReportRepository } = require('../../../backend/db/verified-sales-report-repository');

// Candidate schema only. This test explicitly applies its SQL in a disposable
// PostgreSQL-compatible database; the proposal remains outside live migrations.
test('verified sales candidate repository is explicitly activated, authoritative, tenant-safe and read-only', async () => {
  const db = new PGlite();
  await db.waitReady;
  try {
    const schema = name => fs.readFileSync(path.resolve(__dirname, '../../../db', name), 'utf8');
    await db.exec(schema('migrations/002_production_crm_schema.sql').replace(/CREATE EXTENSION IF NOT EXISTS pgcrypto;/i, ''));
    await db.exec(schema('migrations/017_staff_positions.sql'));

    const id = Object.fromEntries(['w1','w2','admin1','admin2','rec1','rec2','agent1','agent2','project1','hr1','team1','team2',
      'lead1','lead2','customer1','customer2','unit1','unit2','unit3','won1'].map(key => [key, randomUUID()]));
    const q = (sql, params = []) => db.query(sql, params);
    for (const [w,team] of [['w1','team1'],['w2','team2']]) {
      await q('INSERT INTO crm.workspaces(id,legacy_id,name) VALUES($1,$2,$2)', [id[w],w]);
      await q('INSERT INTO crm.teams(id,workspace_id,legacy_id,name) VALUES($1,$2,$3,$3)', [id[team],id[w],team]);
    }
    for (const [key,workspace,team,role] of [
      ['admin1','w1',null,'super_admin'],['admin2','w2',null,'super_admin'],
      ['rec1','w1','team1','sales_manager'],['rec2','w2','team2','sales_manager'],
      ['agent1','w1','team1','sales_agent'],['agent2','w2','team2','sales_agent'],
      ['project1','w1','team1','project_manager'],['hr1','w1',null,'hr'],
    ]) {
      await q("INSERT INTO crm.users(id,workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES($1,$2,$3,$4,$3,'synthetic-only-hash',$5,$6)",
        [id[key],id[workspace],key,key+'@example.invalid',role,team?id[team]:null]);
    }
    // A Closed Won opportunity and a large lead budget without a verified sale
    // must never be treated as financial revenue. These values are synthetic.
    await q("INSERT INTO crm.lead_statuses(id,workspace_id,name,slug) VALUES($1,$2,'Closed Won','closed_won')", [id.won1,id.w1]);
    for (const [n,w,t,a] of [[1,'w1','team1','agent1'],[2,'w2','team2','agent2']]) {
      await q("INSERT INTO crm.leads(id,workspace_id,full_name,email,phone,budget,assigned_team_id,assigned_agent_id,status_id) VALUES($1,$2,'private-identity','private@example.invalid','private-number','99999999',$3,$4,$5)",
        [id['lead'+n],id[w],id[t],id[a],n===1?id.won1:null]);
      await q("INSERT INTO crm.customers(id,workspace_id,lead_id,full_name,assigned_team_id,assigned_agent_id) VALUES($1,$2,$3,'private-customer',$4,$5)",
        [id['customer'+n],id[w],id['lead'+n],id[t],id[a]]);
    }

    const statements = [];
    const connection = { query:async (sql, args = []) => { statements.push(sql); return q(sql,args); }, release() {} };
    const sql = { pool:{ connect:async () => connection } };
    const range = { startUtc:'2025-01-01T00:00:00.000Z',endUtcExclusive:'2025-02-01T00:00:00.000Z',
      asOf:new Date(Date.parse((await q('SELECT clock_timestamp()::text AS t')).rows[0].t)+600000).toISOString(),cutoffUtcExclusive:'2025-02-01T00:00:00.000Z' };
    const who = (key,role,workspace='w1') => ({ id:key,db_id:id[key],role,workspace_id:id[workspace] });
    const admin = who('admin1','super_admin');
    const req = (user=admin,workspace='w1',dateRange=range) => ({ workspaceId:id[workspace],user,range:dateRange });
    const disabled = createVerifiedSalesReportRepository(sql);
    const repo = createVerifiedSalesReportRepository(sql,{enabled:true});

    assert.equal((await disabled.loadFacts(req())).availability,'unavailable');
    assert.deepEqual(statements,[]);
    for (const [name,role] of [['agent1','sales_agent'],['rec1','sales_manager'],['project1','project_manager'],['hr1','hr']]) {
      await assert.rejects(()=>repo.loadFacts(req(who(name,role))), e=>e.status===403);
    }
    await assert.rejects(()=>repo.loadFacts(req(admin,'w2')), e=>e.status===403);
    await assert.rejects(()=>repo.loadFacts(req({...admin,must_change_password:true})), e=>e.status===403);
    await assert.rejects(()=>repo.loadFacts(req(admin,'w1',{...range,startUtc:'invalid'})), e=>e.status===400);
    assert.deepEqual(statements,[]);
    assert.equal((await createVerifiedSalesReportRepository({}, {enabled:true}).loadFacts(req())).availability,'unavailable');
    assert.equal((await repo.loadFacts(req())).availability,'unavailable'); // proposal schema not present

    await db.exec(schema('proposals/verified-sales-ledger.sql'));
    const missingCoverage = await repo.loadFacts(req());
    assert.equal(missingCoverage.availability,'unavailable');
    assert.deepEqual(missingCoverage.sales,[]);

    for (const [w,rec,ad] of [['w1','rec1','admin1'],['w2','rec2','admin2']]) {
      await q("INSERT INTO crm.kpi_sales_admin_grants(workspace_id,user_id,capability,granted_by,provenance_ref) VALUES ($1,$2,'recorder',$3,'private-grant'),($1,$3,'verifier',$3,'private-grant')", [id[w],id[rec],id[ad]]);
    }
    async function coverage(w,rec,ad,complete=true,from='2025-01-01T00:00:00Z',to='2025-02-01T00:00:00Z') {
      await q("INSERT INTO crm.kpi_sales_coverage(workspace_id,start_utc,end_utc_exclusive,complete,recorded_by,verified_by,verified_at,provenance_ref) VALUES($1,$2,$3,$4,$5,$6,date_trunc('milliseconds',clock_timestamp()),'private-reconciliation-document')",
        [id[w],from,to,complete,id[rec],id[ad]]);
    }
    // A period without complete proof remains unavailable, even when some
    // verified data or another workspace's complete certificate exists.
    await coverage('w1','rec1','admin1',true,'2025-01-01T00:00:00Z','2025-01-15T00:00:00Z');
    await coverage('w2','rec2','admin2');
    assert.equal((await repo.loadFacts(req())).availability,'unavailable');
    await coverage('w1','rec1','admin1',true,'2025-01-15T00:00:00Z','2025-02-01T00:00:00Z');
    let source = await repo.loadFacts(req());
    assert.equal(source.availability,true,JSON.stringify(source));
    assert.deepEqual(source.sales,[]); // a genuine certified zero, not missing data
    assert.ok(source.sourceFingerprint);

    // Three verified canonical unit identities and one cross-tenant booking.
    for (const [unit,w,rec,ad] of [['unit1','w1','rec1','admin1'],['unit3','w1','rec1','admin1'],['unit2','w2','rec2','admin2']]) {
      await q("INSERT INTO crm.kpi_sale_unit_identities(id,workspace_id,canonical_system,external_unit_key,registered_by,verified_by,verified_at,provenance_ref) VALUES($1,$2,'fixture','private-unit-'||$3,$4,$5,'2024-12-01','private-unit-proof')",
        [id[unit],id[w],unit,id[rec],id[ad]]);
    }
    async function book(n,unit,day,amount,key,approved=day) {
      const result = await q('SELECT crm.kpi_record_verified_sale($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) AS id',
        [id['w'+n],id[unit],id['lead'+n],id['customer'+n],id['agent'+n],id['team'+n],id['rec'+n],id['admin'+n],day,approved,amount,'private-credit','private-provenance',key]);
      return result.rows[0].id;
    }
    async function change(n,sale,type,day,amount,key) {
      return q('SELECT crm.kpi_record_verified_sale_event($1,$2,$3,$4,$4,$5,$6,$7,$8,$9)',
        [id['w'+n],sale,type,day,id['rec'+n],id['admin'+n],amount,'private-event-proof',key]);
    }
    const sale1=await book(1,'unit1','2025-01-03T10:00:00Z','1000000.01','event1','2025-01-04T10:00:00Z');
    assert.equal(await book(1,'unit1','2025-01-03T10:00:00Z','1000000.01','event1','2025-01-04T10:00:00Z'),sale1);
    await change(1,sale1,'amend','2025-01-05T10:00:00Z','1250000.09','event2');
    // Void before cutoff then rebooking is a new sale and must not double count.
    const old=await book(1,'unit3','2024-12-10T10:00:00Z','2300000.00','old1');
    await change(1,old,'void','2025-01-02T10:00:00Z',null,'old2');
    const rebook=await book(1,'unit3','2025-01-08T10:00:00Z','2500000.05','new1');
    // A post-period void must not erase the period's historical verified sale.
    await change(1,rebook,'void','2025-02-04T10:00:00Z',null,'new2');
    const foreign=await book(2,'unit2','2025-01-10T10:00:00Z','999999.00','foreign1');

    // Newly recorded ledger facts invalidate the earlier complete certificate.
    // Reconcile the changed period, separately in each workspace.
    assert.equal((await repo.loadFacts(req())).availability,'unavailable');
    await coverage('w1','rec1','admin1');
    await coverage('w2','rec2','admin2');

    source=await repo.loadFacts(req());
    assert.equal(source.availability,true,JSON.stringify(source));
    assert.deepEqual(source.sales.map(s=>[s.id,s.creditedAgentId,s.amountPkr]), [[sale1,'agent1','1250000.09'],[rebook,'agent1','2500000.05']]);
    assert.equal(source.sales.find(s=>s.id===sale1).bookedAt,'2025-01-04T10:00:00.000Z');
    assert.ok(source.sales.every(s=>s.verified===true && s.status==='booked'));
    assert.ok(source.sales.every(s=>Object.keys(s).sort().join(',')==='amountPkr,bookedAt,creditedAgentId,id,status,verified,verifiedAt'));
    assert.ok(!JSON.stringify(source).includes('private-'));
    assert.ok(!JSON.stringify(source).includes(id.lead1));
    assert.ok(!JSON.stringify(source).includes(id.unit1));
    assert.ok(!JSON.stringify(source).includes(foreign));
    assert.deepEqual(await repo.loadFacts(req()),source); // same snapshot, same stable fingerprint
    assert.deepEqual((await repo.loadFacts(req(who('admin2','super_admin','w2'),'w2'))).sales.map(s=>s.id),[foreign]);

    const fingerprint=source.sourceFingerprint;
    await change(1,sale1,'amend','2025-01-07T10:00:00Z','1250001.08','event3');
    assert.equal((await repo.loadFacts(req())).availability,'unavailable');
    await coverage('w1','rec1','admin1');
    const revised=await repo.loadFacts(req());
    assert.equal(revised.availability,true);
    assert.notEqual(revised.sourceFingerprint,fingerprint);
    assert.equal(revised.sales.find(x=>x.id===sale1).amountPkr,'1250001.08');

    // Deletion/permission changes cannot silently drop financial credit or
    // continue to expose a stale authorized summary.
    await q('UPDATE crm.users SET deleted_at=now() WHERE id=$1',[id.agent1]);
    assert.equal((await repo.loadFacts(req())).availability,'unavailable');
    await q('UPDATE crm.users SET deleted_at=NULL WHERE id=$1',[id.agent1]);
    // Super Admin operational screens are intrinsic under the current role
    // policy; a role/status revocation is the real authority change.
    await q("UPDATE crm.users SET status='suspended' WHERE id=$1",[id.admin1]);
    await assert.rejects(()=>repo.loadFacts(req()),e=>e.status===403);
    await q("UPDATE crm.users SET status='active',role_key='sales_manager' WHERE id=$1",[id.admin1]);
    await assert.rejects(()=>repo.loadFacts(req()),e=>e.status===403);
    await q("UPDATE crm.users SET role_key='super_admin',must_change_password=true WHERE id=$1",[id.admin1]);
    await assert.rejects(()=>repo.loadFacts(req()),e=>e.status===403);
    await q('UPDATE crm.users SET must_change_password=false WHERE id=$1',[id.admin1]);

    await coverage('w1','rec1','admin1',false,'2025-01-18T00:00:00Z','2025-01-20T00:00:00Z');
    const contradicted=await repo.loadFacts(req());
    assert.equal(contradicted.availability,'unavailable');
    assert.deepEqual(contradicted.sales,[]);
    assert.ok(statements.includes('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'));
    assert.ok(statements.every(s=>/^(BEGIN |COMMIT|ROLLBACK|SET LOCAL |SELECT )/.test(s)));
  } finally {
    await db.close();
  }
});
