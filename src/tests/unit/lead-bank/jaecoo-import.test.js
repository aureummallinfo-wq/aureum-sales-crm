const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const { spreadsheetToRows } = require('../../../../backend/spreadsheet-parser');
const { prepareLeadBankImport, normalizeJaecooPhone } = require('../../../../backend/lead-bank-domain');
const { LEAD_BANK_SOURCE_TAGS, TAGS, VERSION, classify } = require('../../../../backend/society-source-rules');
const { createRelationalApi } = require('../../../../backend/db/relational-api');
const options = { sourceTagKey: 'jaecoo' };

function workbook(values, {origin = 'A13', legacySheet = true} = {}) {
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([]);
  XLSX.utils.sheet_add_aoa(sheet, values, { origin });
  XLSX.utils.book_append_sheet(book, sheet, 'Customers');
  if (legacySheet) XLSX.utils.book_append_sheet(book,
    XLSX.utils.aoa_to_sheet([['Member directory']]), 'Members');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
}
const rows = [
  ['Sr', 'Customer', 'Contact No.'],
  [1, 'Example Alpha', '03005550001'],
  [2, 'Example Beta', '+923005550002'],
  [3, 'Example Gamma', '00923005550002'],
  [4, 'Example Delta', ''],
  [5, 'Example Epsilon', '+442079460000'],
  [6, 'Example Zeta', '03005550003 ext 1'],
  [7, 'Example Eta', '4.47738E+11'],
  [8, 'Example Theta', '3005550004'],
  [9, 'Example Iota', '03005550005'],
  [9, 'Example Conflict', '03005550006']
];
test('approved third runtime source leaves preserved correction contract intact', () => {
  assert.equal(TAGS.length, 2);
  assert.equal(VERSION, 'aureum-dataset-source-2026-12-28-v2');
  assert.equal(classify('jaecoo_register'), null);
  assert.deepEqual(LEAD_BANK_SOURCE_TAGS.find(tag => tag.key === 'jaecoo'),
    { key: 'jaecoo', label: 'Jaecoo', datasetKey: 'jaecoo_register', mappingVersion: 'aureum-jaecoo-register-2026-12-30-v1' });
});
test('explicit Jaecoo parser preserves raw original column names and physical row number', () => {
  const buffer = workbook(rows);
  const parsed = spreadsheetToRows(buffer, 'register.xlsx', options);
  assert.equal(parsed.sheetName, 'Customers');
  assert.equal(parsed.headerRow, 13);
  assert.equal(parsed.rows[0].__row_number, 14);
  assert.equal(parsed.rows[0].Customer, 'Example Alpha');
  assert.equal(parsed.rows[0]['Contact No.'], '03005550001');
  assert.throws(() => spreadsheetToRows(buffer, 'register.xlsx'), /Membership No/);
  const preview = prepareLeadBankImport(parsed.rows, options);
  assert.deepEqual(preview.summary, { total: 10, ready: 2, review: 6, duplicate: 2, rejected: 0 });
  assert.equal(preview.rows[0].membershipNo, 'JAECOO-1');
  assert.equal(preview.rows[0].sourceRowNumber, 14);
  assert.equal(preview.rows[0].societyArea, null);
  assert.equal(preview.rows[0].plotNo, null);
  assert.equal(preview.rows[0].rawRow['Contact No.'], '03005550001');
  assert.equal(preview.rows[0].phones[2].normalizedE164, '+923005550001');
  assert.equal(preview.rows[1].qaStatus, 'review');
  assert.equal(preview.rows[2].qaStatus, 'review');
  assert.equal(preview.rows[9].qaStatus, 'duplicate');
});
test('stable Jaecoo identity is independent of row order and requires valid serial/name', () => {
  const raw = { Sr: '00003', Customer: 'Example', 'Contact No.': '03005550001' };
  assert.equal(prepareLeadBankImport([raw], options).rows[0].membershipNo, 'JAECOO-3');
  assert.throws(() => prepareLeadBankImport([{ ...raw, Sr: '1.3' }], options), /positive, stable Sr/);
  assert.throws(() => prepareLeadBankImport([{ ...raw, Customer: '' }], options), /Customer name/);
  const bad = workbook([['Sr', 'SR', 'Customer', 'Contact No.'], [1,2,'Example','03005550001']]);
  assert.throws(() => spreadsheetToRows(bad, 'register.xlsx', options), /exactly one/);
});
test('Pakistan mobile verification never guesses country or concatenates extensions', () => {
  for (const value of ['03005550001', '3005550001', '+92 (300) 5550001', '923005550001', '00923005550001']) {
    assert.equal(normalizeJaecooPhone(value).normalizedE164, '+923005550001');
    assert.equal(normalizeJaecooPhone(value).searchable, true);
  }
  for (const value of ['03005550001 ext 1','03005550001/03005550002','0300ABC5550001','+442079460000','', '0', '30055500','4.47738E+11']) {
    assert.equal(normalizeJaecooPhone(value).searchable, false);
  }
});
test('preview and commit select identical Jaecoo normalization and forbid wrong-source workbook', async () => {
  const reqBody = { file_name: 'register.xlsx', file_base64: workbook(rows).toString('base64'), source_tag_key: 'jaecoo' };
  let staged, reviewed;
  const api = createRelationalApi({
    repository: {
      previewJaecooImport: async (_workspace, preview) => { reviewed = preview; return preview; },
      createLeadBankImportBatch: async (_workspace, _user, data) => { staged = data; return { id: 'test', ...data.preview.summary }; }
    },
    workspaceId: 'test',
    safeText: (value, max) => String(value ?? '').trim().slice(0, max),
    readBodyLimited: async req => req.body,
    spreadsheetToRows,
    json: (res, status, body) => Object.assign(res, { status, body })
  });
  const user = { id: 'test', role: 'super_admin', screen_access: ['lead-bank'] };
  async function run(path, body) {
    const res = {};
    await api.handle({ method: 'POST', body }, res, new URL(path, 'http://crm.test'), user);
    return res;
  }
  const preview = await run('/api/lead-bank/import/preview', reqBody);
  assert.equal(preview.status, 200);
  assert.equal(preview.body.data.sourceTagKey, 'jaecoo');
  assert.deepEqual(preview.body.data.summary, reviewed.summary);
  const commit = await run('/api/lead-bank/import/commit', reqBody);
  assert.equal(commit.status, 201);
  assert.equal(staged.sourceTagKey, 'jaecoo');
  assert.deepEqual(staged.preview, reviewed);
  assert.equal((await run('/api/lead-bank/import/commit', { ...reqBody, source_tag_key: 'bahria_town_lahore' })).status, 422);
  assert.equal((await run('/api/lead-bank/import/commit', { ...reqBody, source_tag_key: '' })).status, 422);
});

test('Jaecoo reconciliation quarantines existing-bank and active-CRM conflicts without mutating original rows', async () => {
  const { createNeonRepository } = require('../../../../backend/db/neon-repository');
  const sample = prepareLeadBankImport([
    { Sr: 1, Customer: 'Example A', 'Contact No.': '03005550001' },
    { Sr: 2, Customer: 'Example B', 'Contact No.': '03005550002' },
    { Sr: 3, Customer: 'Example C', 'Contact No.': '03005550003' },
    { Sr: 4, Customer: 'Example D', 'Contact No.': '03005550004' }
  ], options);
  const queryCalls = [];
  const repository = createNeonRepository({
    query: async (sql, params) => {
      queryCalls.push({ sql, params });
      assert.ok(/^SELECT DISTINCT/.test(sql), 'preview must perform only read queries');
      if (sql.includes('SELECT DISTINCT membership_no')) return [{ membership_no: 'JAECOO-4' }];
      return [
        { number: '+923005550001', kind: 'lead_bank' },
        { number: '+923005550002', kind: 'crm_lead' }
      ];
    }
  });
  const reconciled = await repository.previewJaecooImport('workspace-test', sample);
  assert.deepEqual(reconciled.summary, { total: 4, ready: 1, review: 2, duplicate: 1, rejected: 0 });
  assert.deepEqual(sample.summary, { total: 4, ready: 4, review: 0, duplicate: 0, rejected: 0 });
  assert.ok(reconciled.rows[0].qaNotes.some(note => note.includes('exists in Lead Bank')));
  assert.ok(reconciled.rows[1].qaNotes.some(note => note.includes('exists in an active CRM lead')));
  assert.equal(queryCalls.length, 2);
  assert.ok(queryCalls.every(call => call.params[0] === 'workspace-test'));
});
