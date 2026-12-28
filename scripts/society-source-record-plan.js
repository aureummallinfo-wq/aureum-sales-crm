#!/usr/bin/env node
'use strict';

// Read-only: no backfill, import, publication, or assignment operations.
const fs = require('node:fs');
const { Client } = require('pg');
const { buildRecordPlan } = require('../backend/db/society-source-record-plan');

async function main() {
  const [workspaceId, manifestPath, outputPath] = process.argv.slice(2);
  if (!workspaceId || !manifestPath || !outputPath || !process.env.DATABASE_URL) throw new Error('Workspace UUID, verified manifest, output path and DATABASE_URL are required.');
  if (process.platform === 'win32') throw new Error('Use a protected POSIX environment; Windows file mode does not enforce a private ACL.');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  let plan;
  try {
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query("SET LOCAL statement_timeout = '30s'");
    const observed = (await client.query('SELECT transaction_timestamp() AS observed_at')).rows[0].observed_at;
    plan = await buildRecordPlan(client, workspaceId, manifest);
    plan.observedAt = new Date(observed).toISOString();
    await client.query('ROLLBACK');
  } finally { await client.end(); }
  fs.writeFileSync(outputPath, JSON.stringify(plan) + '\n', { flag: 'wx', mode: 0o600 });
  process.stdout.write(JSON.stringify({candidateOnly:true, verifiedBatches:plan.verifiedBatches, observedAt:plan.observedAt, summary:plan.summary, rowsDigestSha256:plan.rowsDigestSha256}) + '\n');
}
main().catch(error => { process.stderr.write(`Record plan failed: ${error.message}\n`); process.exitCode = 1; });
