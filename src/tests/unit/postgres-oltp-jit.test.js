'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('pg');
const { createPostgresSql, createDatabaseSql } = require('../../../backend/db/sql-client');

const uri = 'postgresql://fixture:fixture@127.0.0.1:9/fixture';

// Inspect node-postgres' actual parsed startup arguments without making any
// network connection. URI options can otherwise override Pool config.
test('CRM API sessions default to JIT off and support an explicit reversible switch', async t => {
  const old = process.env.AUREUM_DATABASE_JIT;
  const pgOptions = process.env.PGOPTIONS;
  t.after(()=>{
    if(old===undefined)delete process.env.AUREUM_DATABASE_JIT;else process.env.AUREUM_DATABASE_JIT=old;
    if(pgOptions===undefined)delete process.env.PGOPTIONS;else process.env.PGOPTIONS=pgOptions;
  });
  delete process.env.PGOPTIONS;
  const startup = async sql => {
    try { return new Client(sql.pool.options).connectionParameters.options; }
    finally { await sql.end(); }
  };
  delete process.env.AUREUM_DATABASE_JIT;
  assert.equal(await startup(createPostgresSql(uri,{workload:'crm-oltp'})), '-c jit=off');
  // Schema migrations / offline scripts use default constructors, so their
  // sessions do not inherit the API's JIT policy.
  assert.equal(await startup(createPostgresSql(uri)), undefined);
  assert.equal(await startup(createDatabaseSql(uri,{driver:'postgres'})), undefined);
  process.env.AUREUM_DATABASE_JIT='on';
  assert.equal(await startup(createPostgresSql(uri,{workload:'crm-oltp'})), '-c jit=on');
  assert.equal(await startup(createPostgresSql(uri)), undefined);
  const withOptions=uri+'?options='+encodeURIComponent('-c statement_timeout=10000 -c jit=off');
  assert.equal(await startup(createPostgresSql(withOptions,{workload:'crm-oltp'})), '-c statement_timeout=10000 -c jit=off -c jit=on');
  assert.equal(await startup(createPostgresSql(withOptions)), '-c statement_timeout=10000 -c jit=off');
  process.env.PGOPTIONS='-c lock_timeout=1500';
  assert.equal(await startup(createPostgresSql(uri,{workload:'crm-oltp'})), '-c lock_timeout=1500 -c jit=on');
  assert.equal(await startup(createPostgresSql(uri)), '-c lock_timeout=1500');
  delete process.env.PGOPTIONS;
  process.env.AUREUM_DATABASE_JIT='invalid';
  assert.throws(()=>createPostgresSql(uri,{workload:'crm-oltp'}), /AUREUM_DATABASE_JIT must be on or off/);
  assert.equal(await startup(createPostgresSql(uri)), undefined);
});
