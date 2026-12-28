#!/usr/bin/env node
'use strict';

// Usage: DATABASE_URL=<read-only DSN> node scripts/society-source-dry-run.js <workspace UUID> <verified-manifest.json>
// This is a preview only. It has no write, import, publish, tag or backfill path.
const fs = require('node:fs');
const { Client } = require('pg');
const { previewSourceBackfill } = require('../backend/db/society-source-dry-run');

async function main() {
  const [workspaceId, manifestPath] = process.argv.slice(2);
  if (!workspaceId || !manifestPath || !process.env.DATABASE_URL) throw new Error('Workspace UUID, manifest path and DATABASE_URL are required.');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query("SET LOCAL statement_timeout = '30s'");
    const report = await previewSourceBackfill(client, workspaceId, manifest);
    await client.query('ROLLBACK');
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } finally {
    await client.end();
  }
}
main().catch(error => { process.stderr.write(`Dry run failed: ${error.message}\n`); process.exitCode = 1; });
