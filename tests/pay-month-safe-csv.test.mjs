import test from 'node:test';
import assert from 'node:assert/strict';
import workbook from '../portal/pay-month-workbook.js';

test('safe pay-month CSV preserves ordinary quoted fields', () => {
  assert.equal(workbook.toSafeCsv([['Name', 'Note'], ['A, B', 'ordinary "quoted" note']]),
    '"Name","Note"\r\n"A, B","ordinary ""quoted"" note"');
});

test('safe pay-month CSV rejects formula-leading fields and whitespace variants', () => {
  for (const value of ['=1+1', '+1+1', '-1+1', '@SUM(1,1)', '  =1+1', '\t=1+1', '\r=1+1', '＝1+1', '＋1+1', '－1+1', '＠SUM(1,1)', '\uFEFF=1+1']) {
    assert.throws(() => workbook.toSafeCsv([['Date', 'Notes'], ['2026-12-01', value]]), /formula characters/);
  }
});

import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

test('weekly and history correction attachment builders reject formula input before creating a file', () => {
  const weekly = readFileSync('script.js','utf8').match(/function buildCsvFile\([\s\S]*?\n\}/)[0];
  const history = readFileSync('portal/history-frame.js','utf8').match(/var headers = Object.keys\(exportRows[\s\S]*?var csvFile = new File\([^\n]+/)[0];
  for (const note of ['=1+1', '  +1', '\t-1', '＠sample', 'ordinary, "quoted"']) {
    const exportRows = [{ Date: '2026-12-23', Note: note }];
    const context = {
      window:{GMTPayMonthWorkbook:workbook}, exportRows, weekStart:'2026-12-21', File,
      employeeName:{value:'Example'}, employeeEmail:{value:'person@example.test'},
      allRowsForExport:()=>exportRows, submittedDateBounds:()=>({startDate:'2026-12-21'}),payMonthKeyForWeek:()=> '2026-12'
    };
    for (const build of [weekly+'\nbuildCsvFile({}, "id")', history+'\ncsvFile']) {
      const run=()=>runInNewContext(build,{...context});
      if (note.startsWith('ordinary')) assert.equal(run().type,'text/csv');
      else assert.throws(run,/formula characters/);
    }
  }
});
