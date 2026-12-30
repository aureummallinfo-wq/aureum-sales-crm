'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const XLSX = require('xlsx');
const { createNeonRepository } = require('../../../backend/db/neon-repository');
const { spreadsheetToRows } = require('../../../backend/spreadsheet-parser');
const { prepareLeadBankImport } = require('../../../backend/lead-bank-domain');
const opts = { sourceTagKey: 'jaecoo' };

function workbookRows(rows) {
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([]);
  XLSX.utils.sheet_add_aoa(sheet, [['Sr','Customer','Contact No.'], ...rows], { origin: 'A13' });
  XLSX.utils.book_append_sheet(book, sheet, 'Customers');
  const file = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
  return spreadsheetToRows(file, 'register.xlsx', opts);
}

test('synthetic Jaecoo workbook matches 2,484-row size and reviewed overlap distribution', () => {
  const values = [];
  for (let i=1;i<=2263;i++) values.push(['', 'Example ' + i, '0300555' + String(i).padStart(4,'0')]);
  for (let group=0;group<85;group++) {
    const n = '0300666' + String(group).padStart(4,'0');
    const size = group<24 ? 3 : 2;
    for (let i=0;i<size;i++) values.push(['', 'Shared example '+group+'-'+i, i===1 ? '+92'+n.slice(1) : n]);
  }
  for (let i=0;i<27;i++) values.push(['', 'Review example '+i, i<2 ? '' : 'Unverified']);
  values.forEach((row,i)=>row[0]=i+1);
  const parsed = workbookRows(values);
  assert.equal(parsed.headerRow,13);
  const preview = prepareLeadBankImport(parsed.rows,opts);
  assert.deepEqual(preview.summary,{total:2484,ready:2263,review:221,duplicate:0,rejected:0});
});

test('PGlite repository stages, reconciles and publishes all Jaecoo rows with canonical source and safe assignment', async t => {
  const db = new PGlite();
  t.after(()=>db.close());
  const q=async(text,values=[])=>(await db.query(text,values)).rows;
  const sql={query:q};
  sql.pool={connect:async()=>({query:(text,values=[])=>db.query(text,values),release(){}})};
  const dir=path.resolve(__dirname,'../../../db/migrations');
  const required=new Set(['002','008','012','016','017','023','037','043','044','045','046','047','058','059','060','061']);
  for (const file of fs.readdirSync(dir).sort().filter(name=>required.has(name.slice(0,3)))) {
    await db.exec(fs.readFileSync(path.join(dir,file),'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;',''));
  }
  const ws=(await q("INSERT INTO crm.workspaces(name) VALUES ('Synthetic import QA') RETURNING id"))[0].id;
  const team=(await q("INSERT INTO crm.teams(workspace_id,name) VALUES ($1,'Synthetic team') RETURNING id",[ws]))[0].id;
  async function createUser(name,role,teamId=null) {
    return (await q('INSERT INTO crm.users(workspace_id,email,full_name,password_hash,role_key,team_id,status) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id',
      [ws,name+'@example.test',name,'hash',role,teamId,'active']))[0].id;
  }
  const admin={id:await createUser('Admin','super_admin'),role:'super_admin'};
  const manager={id:await createUser('Manager','sales_manager',team),role:'sales_manager'};
  const agent=await createUser('Agent','sales_agent',team);
  const status=(await q("INSERT INTO crm.lead_statuses(workspace_id,name,slug,is_default) VALUES ($1,'New','new',true) RETURNING id",[ws]))[0].id;
  const repo=createNeonRepository(sql);

  const legacy=prepareLeadBankImport([{'Membership No':'S-1',Name:'Existing bank example',Mobile:'03005550001'}]);
  const legacyBatch=await repo.createLeadBankImportBatch(ws,admin,{
    sourceName:'legacy.xlsx',sourceSha256:'a'.repeat(64),sourceTagKey:'sui_gas_housing_society',preview:legacy
  });
  await repo.publishLeadBankBatch(ws,admin,legacyBatch.id);
  const activeLead=(await q("INSERT INTO crm.leads(workspace_id,full_name,phone,status_id,assigned_agent_id,assigned_team_id) VALUES ($1,'Existing CRM example','03005550002',$2,$3,$4) RETURNING id",[ws,status,agent,team]))[0].id;
  await q("INSERT INTO crm.lead_phone_numbers(lead_id,raw_number,normalized_e164,is_primary) VALUES($1,'03005550002','+923005550002',true) ON CONFLICT DO NOTHING",[activeLead]);

  const parsed=workbookRows([
    [1,'Bank collision','03005550001'],
    [2,'CRM collision','03005550002'],
    [3,'Safe example','03005550003'],
    [4,'Shared example A','03005550004'],
    [5,'Shared example B','+923005550004'],
    [6,'Missing example',''],
    [7,'Non-PK example','+442079460000'],
  ]);
  const preview=prepareLeadBankImport(parsed.rows,opts);
  assert.deepEqual(preview.summary,{total:7,ready:3,review:4,duplicate:0,rejected:0});
  const reconciled=await repo.previewJaecooImport(ws,preview);
  assert.deepEqual(reconciled.summary,{total:7,ready:1,review:6,duplicate:0,rejected:0});
  const input={sourceName:'register.xlsx',sourceSha256:'b'.repeat(64),sourceTagKey:'jaecoo',sheetName:parsed.sheetName,headerRow:parsed.headerRow,preview};
  const batch=await repo.createLeadBankImportBatch(ws,admin,input);
  assert.equal(batch.total,7); assert.equal(batch.ready,1); assert.equal(batch.review,6);
  const stored=await q(`SELECT r.membership_no,r.qa_status,r.state,r.society_area,r.raw_row,r.source_row_number,
    c.dataset_key,t.tag_key,t.display_name,b.source_dataset_key, c.source_category
    FROM crm.lead_bank_records r JOIN crm.lead_bank_import_batches b ON b.id=r.import_batch_id
    JOIN crm.lead_bank_source_classifications c ON c.lead_bank_record_id=r.id
    JOIN crm.society_source_tags t ON t.id=c.source_tag_id
    WHERE r.import_batch_id=$1 ORDER BY r.membership_no`,[batch.id]);
  assert.equal(stored.length,7);
  assert.ok(stored.every(r=>r.dataset_key==='jaecoo_register' && r.source_dataset_key==='jaecoo_register' && r.tag_key==='jaecoo' && r.display_name==='Jaecoo' && r.society_area===null && r.source_category===null));
  assert.equal(stored[0].raw_row['Contact No.'],'03005550001');
  assert.equal(stored[0].source_row_number,14);
  assert.equal(stored[0].qa_status,'review');
  assert.equal(stored[2].qa_status,'ready');
  assert.ok(stored.every(r=>r.state==='staged'));
  const again=await repo.createLeadBankImportBatch(ws,admin,input);
  assert.equal(again.id,batch.id); assert.equal(again.alreadyExisting,true);
  assert.equal((await q('SELECT count(*)::int n FROM crm.lead_bank_records WHERE import_batch_id=$1',[batch.id]))[0].n,7);

  const publish=await repo.publishLeadBankBatch(ws,admin,batch.id);
  assert.equal(Number(publish.available),1); assert.equal(Number(publish.quarantined),6);
  const sourceSummary=await repo.listSocietySourceSummary(ws,admin);
  const tag=sourceSummary.tags.find(t=>t.tag_key==='jaecoo');
  assert.equal(tag.available,1); assert.equal(tag.under_review,6); assert.equal(tag.total,7);
  const assignment=await repo.assignLeadBankCount(ws,manager,{targetAgentId:agent,count:1,idempotencyKey:'synthetic-jaecoo-assign-001',sourceTagKey:'jaecoo'});
  assert.equal(assignment.assignedCount,1); assert.equal(assignment.sourceTagKey,'jaecoo');
  const claimed=await q(`SELECT r.membership_no,l.assigned_agent_id,c.dataset_key FROM crm.lead_bank_records r
    JOIN crm.leads l ON l.id=r.crm_lead_id
    JOIN crm.lead_bank_source_classifications c ON c.lead_bank_record_id=r.id
    WHERE r.import_batch_id=$1 AND r.state='claimed'`,[batch.id]);
  assert.deepEqual(claimed,[{membership_no:'JAECOO-3',assigned_agent_id:agent,dataset_key:'jaecoo_register'}]);
  await assert.rejects(repo.assignLeadBankCount(ws,manager,{targetAgentId:agent,count:1,idempotencyKey:'synthetic-jaecoo-assign-002',sourceTagKey:'jaecoo'}),/INSUFFICIENT_SAFE_INVENTORY/);
  assert.deepEqual((await q('SELECT state,qa_status FROM crm.lead_bank_records WHERE import_batch_id=$1',[legacyBatch.id]))[0],{state:'available',qa_status:'ready'});
  assert.equal((await q('SELECT assigned_agent_id FROM crm.leads WHERE id=$1',[activeLead]))[0].assigned_agent_id,agent);

  // Revised file with conflicting serial stays a separate quarantined duplicate.
  const revised=prepareLeadBankImport([{Sr:3,Customer:'Different example','Contact No.':'03005559999'}],opts);
  const conflict=await repo.createLeadBankImportBatch(ws,admin,{...input,sourceSha256:'c'.repeat(64),preview:revised});
  assert.equal(conflict.duplicate,1); assert.equal(conflict.ready,0);
  const row=(await q('SELECT qa_status,raw_row FROM crm.lead_bank_records WHERE import_batch_id=$1',[conflict.id]))[0];
  assert.equal(row.qa_status,'duplicate'); assert.equal(row.raw_row.Customer,'Different example');
  await repo.publishLeadBankBatch(ws,admin,conflict.id);
  assert.equal((await q('SELECT state FROM crm.lead_bank_records WHERE import_batch_id=$1',[conflict.id]))[0].state,'quarantined');
});
