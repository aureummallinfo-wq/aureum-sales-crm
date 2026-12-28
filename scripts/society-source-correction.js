#!/usr/bin/env node
'use strict';

// Supply the authenticated CRM session token via stdin, not arguments or logs.
// Request and plan files contain internal identifiers; use a private directory.
const fs = require('node:fs');
const { Client } = require('pg');
const { previewSourceCorrection, applySourceCorrection } = require('../backend/db/society-source-correction');

async function main() {
  const [mode,requestFile,planFile,...extra] = process.argv.slice(2);
  if (!['--preview','--apply'].includes(mode) || !requestFile || !planFile || extra.length || !process.env.DATABASE_URL) {
    throw new Error('Use --preview or --apply with request file, plan file, DATABASE_URL and a Super Admin session on stdin.');
  }
  if (process.platform === 'win32') throw new Error('Use a protected POSIX environment for the private plan file.');
  const request = JSON.parse(fs.readFileSync(requestFile,'utf8'));
  const sessionToken = fs.readFileSync(0,'utf8').replace(/[\r\n]+$/,'');
  const client = new Client({connectionString:process.env.DATABASE_URL});
  await client.connect();
  try {
    if (mode === '--preview') {
      const plan = await previewSourceCorrection(client,request,sessionToken);
      fs.writeFileSync(planFile,JSON.stringify(plan)+'\n',{flag:'wx',mode:0o600});
      process.stdout.write(JSON.stringify({candidateOnly:true,batchId:plan.request.batchId,total:plan.total,
        classified:plan.classified,unclassified:plan.unclassified,rowsDigestSha256:plan.rowsDigestSha256})+'\n');
    } else {
      const plan = JSON.parse(fs.readFileSync(planFile,'utf8'));
      const result = await applySourceCorrection(client,request,sessionToken,plan.rowsDigestSha256);
      process.stdout.write(JSON.stringify(result)+'\n');
    }
  } finally { await client.end(); }
}
main().catch(error=>{process.stderr.write(`Source correction failed: ${error.message}\n`);process.exitCode=1;});
