const XLSX = require('xlsx');
const { JAECOO_KEY } = require('./society-source-rules');

function workbookSheet(buffer, fileName = '', { firstSheet = false } = {}) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error('The spreadsheet file is empty.');
  if (!/\.(xlsx|xls)$/i.test(String(fileName))) throw new Error('Only .xlsx and .xls files are supported for Excel import.');
  const workbook = XLSX.read(buffer, { type: 'buffer', cellDates: false, raw: false });
  const sheetName = !firstSheet && workbook.SheetNames?.includes('Members') ? 'Members' : workbook.SheetNames?.[0];
  if (!sheetName) throw new Error('The Excel workbook does not contain a worksheet.');
  const sheet = workbook.Sheets[sheetName];
  return { workbook, sheet, sheetName };
}

function spreadsheetToCsv(buffer, fileName = '') {
  const { sheet } = workbookSheet(buffer, fileName);
  const csv = XLSX.utils.sheet_to_csv(sheet, { blankrows: false });
  if (!csv.trim()) throw new Error('The first worksheet is empty.');
  return csv;
}

function spreadsheetToRows(buffer, fileName = '', { sourceTagKey = '' } = {}) {
  const isJaecoo = sourceTagKey === JAECOO_KEY;
  const { sheet, sheetName } = workbookSheet(buffer, fileName, { firstSheet: isJaecoo });
  // sheet_to_json begins at the worksheet range, not necessarily physical A1.
  const firstRow = XLSX.utils.decode_range(sheet['!ref'] || 'A1').s.r;
  const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, blankrows: true, defval: '', raw: false });
  if (!matrix.length) throw new Error('The worksheet is empty.');
  const normalize = value => String(value || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
  const headerIndex = matrix.findIndex(row => {
    const keys = new Set((Array.isArray(row) ? row : []).map(normalize));
    if (isJaecoo) return ['sr','customer','contactno'].every(key => keys.has(key));
    return [...keys].some(key => ['membershipno','membership','memberno','membershipnumber'].includes(key))
      && keys.has('name');
  });
  if (headerIndex < 0) throw new Error(isJaecoo
    ? 'Jaecoo requires the Sr, Customer and Contact No. columns in the first worksheet.'
    : 'Could not find the Membership No and Name header row.');
  // Ambiguous duplicate canonical headers must not silently overwrite source
  // identity/name/telephone during conversion.
  if (isJaecoo) {
    const keys = matrix[headerIndex].map(normalize);
    if (['sr','customer','contactno'].some(key => keys.filter(value => value === key).length !== 1)) {
      throw new Error('Jaecoo requires exactly one Sr, Customer and Contact No. column.');
    }
  }
  const headers = matrix[headerIndex].map((value, index) => String(value || '').trim() || `Column ${index + 1}`);
  const rows = matrix.slice(headerIndex + 1).flatMap((values, rowIndex) => {
    const row = Object.fromEntries(headers.map((header, index) => [header, values?.[index] ?? '']));
    const hasData = Object.values(row).some(value => String(value || '').trim());
    return hasData ? [{ ...row, __row_number: (isJaecoo ? firstRow : 0) + headerIndex + rowIndex + 2 }] : [];
  });
  if (!rows.length) throw new Error('The worksheet does not contain member rows.');
  return { rows, sheetName, headerRow: (isJaecoo ? firstRow : 0) + headerIndex + 1 };
}

module.exports = { spreadsheetToCsv, spreadsheetToRows };
