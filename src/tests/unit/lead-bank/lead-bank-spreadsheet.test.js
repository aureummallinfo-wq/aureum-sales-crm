const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const { spreadsheetToRows } = require('../../../../backend/spreadsheet-parser');

test('Lead Bank spreadsheet parser finds the member header below title rows', () => {
  const sheet = XLSX.utils.aoa_to_sheet([
    ['Aureum Member Register'],
    ['Phase 2'],
    [],
    ['Membership No', 'Name', 'Address', 'Society / Area', 'Phone', 'Phone Office', 'Mobile', 'Plot No', 'Source Page'],
    ['S-1', 'Member One', '1 Main Boulevard', 'DHA Lahore', '0421234567', '0', '03001234567', '10-A', '1'],
    ['S-2', 'Member Two', '2 Main Boulevard', 'Bahria Town Lahore', '', '', '03211234567', '11-B', '1']
  ]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, 'Members');
  const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
  const parsed = spreadsheetToRows(buffer, 'members.xlsx');
  assert.equal(parsed.sheetName, 'Members');
  assert.equal(parsed.headerRow, 4);
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0]['Membership No'], 'S-1');
  assert.equal(parsed.rows[0].Mobile, '03001234567');
  assert.equal(parsed.rows[0].__row_number, 5);
});

test('Lead Bank spreadsheet parser refuses a sheet without membership/name headers', () => {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['Wrong', 'Columns'], ['A', 'B']]), 'Sheet1');
  const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
  assert.throws(() => spreadsheetToRows(buffer, 'wrong.xlsx'), /Membership No and Name header row/);
});
