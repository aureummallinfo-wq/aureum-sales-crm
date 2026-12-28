#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const { Client } = require('pg');
const { applyVerifiedSourcePlan } = require('../backend/db/society-source-backfill');

async function main() {
  const [workspaceId,manifestFile,reviewedDigest,actorId,mode] = process.argv.slice(2);
  if (!workspaceId || !manifestFile || !reviewedDigest || !actorId || mode !== '--apply' || !process.env.DATABASE_URL) throw new Error('Workspace, manifest, reviewed digest, Super Admin ID and --apply are required.');
  const manifest=JSON.parse(fs.readFileSync(manifestFile,'utf8'));
  const client=new Client({connectionString:process.env.DATABASE_URL});
  await client.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
    await client.query("SET LOCAL lock_timeout='5s'");
    await client.query("SET LOCAL statement_timeout='60s'");
    const result=await applyVerifiedSourcePlan(client,workspaceId,manifest,reviewedDigest,actorId);
    await client.query('COMMIT');
    process.stdout.write(JSON.stringify(result)+'\n');
  } catch(error) { await client.query('ROLLBACK'); throw error; }
  finally { await client.end(); }
}
main().catch(error=>{process.stderr.write(`Source backfill failed: ${error.message}\n`);process.exitCode=1;});
