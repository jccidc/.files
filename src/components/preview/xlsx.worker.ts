import * as XLSX from 'xlsx';

self.onmessage = (event: MessageEvent<ArrayBuffer>) => {
  try {
    const workbook = XLSX.read(event.data, { type: 'array', sheetRows: 2001, sheets: Array.from({ length: 32 }, (_, i) => i) });
    const sheets = workbook.SheetNames.slice(0, 32).filter(name => workbook.Sheets[name]).map(name => {
      const sheet = workbook.Sheets[name];
      const range = XLSX.utils.decode_range(sheet['!ref'] || 'A1');
      range.e.r = Math.min(range.e.r, range.s.r + 2000);
      range.e.c = Math.min(range.e.c, range.s.c + 127);
      const rows = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1, defval: '', range }).map(row => row.map(String));
      return { name, headers: rows[0] || [], rows: rows.slice(1) };
    });
    self.postMessage({ sheets });
  } catch (error) { self.postMessage({ error: String(error) }); }
};
