'use strict';
// Executed only in the pinned, frozen production namespace; returns counts, not rows.
const fs = require('node:fs');
const path = require('node:path');
const {createRequire} = require('node:module');
const req = createRequire(path.join(process.cwd(),'package.json'));
const {Client} = req('pg');
const {buildRecordPlan} = req('./backend/db/society-source-record-plan');
const [workspace,manifest,digest] = process.argv.slice(2);
const tags = ['sui_gas_housing_society','bahria_town_lahore'];
async function main() {
  const url = new URL(process.env.DATABASE_URL || '');
  if (url.hostname !== '127.0.0.1' || decodeURIComponent(url.username) !== 'aureum_admin' ||
      url.pathname !== '/aureum_crm' || !/^[a-f0-9]{64}$/.test(digest || '') || manifest !== '/run/source-manifest.json') throw Error('PROD_RECONCILIATION_CONFIG');
  const client = new Client({connectionString: process.env.DATABASE_URL});
  await client.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const p = await buildRecordPlan(client,workspace,JSON.parse(fs.readFileSync(manifest,'utf8')));
    if (p.rowsDigestSha256 !== digest || p.rows.length !== 61879 || p.rows.some(r=>r.disposition !== 'candidate')) throw Error('PROD_RECORD_STATE_DRIFT');
    const t = (await client.query(`SELECT tag_key,display_name,active FROM crm.society_source_tags WHERE workspace_id=$1 ORDER BY tag_key`,[workspace])).rows;
    if (JSON.stringify(t) !== JSON.stringify([{tag_key:tags[1],display_name:'Bahria Town Lahore',active:true},{tag_key:tags[0],display_name:'Sui Gas Housing Society',active:true}])) throw Error('PROD_SOURCE_TAG_DRIFT');
    const classified = (await client.query(`SELECT c.lead_bank_record_id,c.dataset_key,c.import_batch_id,c.source_category,c.mapping_version,t.tag_key,t.active
      FROM crm.lead_bank_source_classifications c JOIN crm.society_source_tags t ON t.id=c.source_tag_id AND t.workspace_id=c.workspace_id WHERE c.workspace_id=$1`, [workspace])).rows;
    if (classified.length < p.rows.length) throw Error('PROD_CLASSIFICATION_COUNT');
    const byId = new Map(classified.map(r=>[r.lead_bank_record_id,r]));
    const totals = Object.fromEntries(tags.map(t=>[t,{assigned:0,available:0,review:0,total:0}]));
    for (const r of p.rows) {
      const c = byId.get(r.record_id);
      if (!c || !c.active || c.dataset_key !== r.dataset_key || c.import_batch_id !== r.import_batch_id || c.tag_key !== r.tag_key ||
          c.source_category !== (r.raw_category || r.category || null) || c.mapping_version !== p.mappingVersion) throw Error('PROD_CLASSIFICATION_DRIFT');
      const bucket = totals[r.tag_key], state = r.state==='claimed'?'assigned':r.state==='available'?'available':r.state==='quarantined'?'review':null;
      if (!bucket || !state) throw Error('PROD_CLASSIFICATION_STATE');
      bucket[state]++; bucket.total++;
    }
    await client.query('ROLLBACK');
    // Classifications outside the exact reviewed manifest are not changed or
    // included in the migration totals; publish their count for review.
    process.stdout.write(JSON.stringify({digest:p.rowsDigestSha256,total:p.rows.length,sources:totals,otherClassified:classified.length-p.rows.length})+'\n');
  } finally { await client.end(); }
}
main().catch(()=>{process.stderr.write('PROD_RECONCILIATION_FAILED\n');process.exitCode=1});
