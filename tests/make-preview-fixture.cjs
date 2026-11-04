// Generates only disposable workbook fixtures inside the ignored build/test tree.
const XLSX = require('xlsx');
const path = require('node:path');
const root = path.resolve(__dirname, '../src-tauri/target/quality-fixtures/nested');
const workbook = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['Row', 'Value'], ...Array.from({ length: 2100 }, (_, index) => [index + 1, 'Fixture ' + (index + 1)])]), 'Rows');
XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['Second sheet'], [process.argv[2] || 'Before save']]), 'Notes');
XLSX.writeFile(workbook, path.join(root, 'preview.xlsx'));
