// In-memory Office Script workbook model used by local tests only.
import assert from 'node:assert/strict';

function sheet(name, initial = [], options = {}) {
  let cells = initial.map((row) => row.slice());
  const initialFormulas = (options.initialFormulas?.[name] || []).map(row => row.slice());
  const formulaOrValue = (r,c) => initialFormulas[r]?.[c] ?? cells[r]?.[c] ?? '';
  const formulas = {};
  const frozenRows = [];
  const noopFormat = { getFont: () => ({ setBold() {} }), setColumnWidth() {} };
  return {
    name,
    getName: () => name,
    rows: () => cells.map((row) => row.slice()),
    formulas: () => ({ ...formulas }),
    frozenRows: () => frozenRows.slice(),
    getUsedRange(valuesOnly) { return cells.length ? { getRowIndex: () => 0, getRowCount: () => cells.length, getColumnIndex:()=>0, getColumnCount:()=>Math.max(...cells.map(row=>row.length),!valuesOnly&&options.extraFormula&&name.toLowerCase()==='daily entries'?8:0), clear: () => { cells = []; } } : null; },
    getRange(ref) {
      const match = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(ref);
      if (!match) {
        const single = /^([A-Z]+)(\d+)$/.exec(ref);
        return { getFormat: () => noopFormat, getValues:()=>[[cells[Number(single[2])-1]?.[single[1].charCodeAt(0)-65]??'']], setValue(value) { const row=Number(single[2])-1,col=single[1].charCodeAt(0)-65; while(cells.length<=row)cells.push([]); cells[row][col]=value; }, setFormula: (formula) => { formulas[ref] = formula; }, setNumberFormat() {} };
      }
      const startRow = Number(match[2]) - 1, endRow = Number(match[4]) - 1;
      const startCol = match[1].charCodeAt(0) - 65, endCol = match[3].charCodeAt(0) - 65;
      return {
        getValues: () => Array.from({ length: endRow - startRow + 1 }, (_, offset) => Array.from({ length: endCol - startCol + 1 }, (_, column) => cells[startRow + offset]?.[startCol + column] ?? '')),
        getFormulas: () => Array.from({ length: endRow - startRow + 1 }, (_, offset) => Array.from({ length: endCol - startCol + 1 }, (_, column) =>
          (((options.formulaNote && startCol + column === 6) || (options.formulaRate && startCol + column === 7)) && startRow + offset === 1) ||
          (options.formulaAt?.sheet?.toLowerCase() === name.toLowerCase() && options.formulaAt.row === startRow + offset && options.formulaAt.col === startCol + column) ||
          (options.formulaWeeklyTotal && name.toLowerCase() === 'weekly totals' && startCol + column === 1 && startRow + offset === 5)
            ? '=1+1' : formulaOrValue(startRow + offset,startCol + column))),
        getFormat: () => noopFormat,
        setValues(values) { values.forEach((row,offset)=>{ while(cells.length<=startRow+offset)cells.push([]); row.forEach((value,column)=>{cells[startRow+offset][startCol+column]=value;}); }); },
        setFormulas: (values) => { formulas[ref] = values; },
        setNumberFormat() {}
      };
    },
    getRangeByIndexes(startRow, startCol, rowCount, columnCount) {
      return { getFormulas(){return Array.from({length:rowCount},(_,r)=>Array.from({length:columnCount},(_,c)=>options.extraFormula&&name.toLowerCase()==='daily entries'&&startRow+r===1&&startCol+c===7?'=""':formulaOrValue(startRow+r,startCol+c)));}, clear() {
        for (let r=0;r<rowCount;r++) for (let c=0;c<columnCount;c++) {
          if(cells[startRow+r])cells[startRow+r][startCol+c]='';
          if(initialFormulas[startRow+r])delete initialFormulas[startRow+r][startCol+c];
        }
      }, setValues(values) {
        assert.equal(values.length, rowCount);
        values.forEach((row, offset) => {
          assert.equal(row.length, columnCount);
          while (cells.length <= startRow + offset) cells.push([]);
          row.forEach((value, column) => { cells[startRow + offset][startCol + column] = value; });
        });
        if (options.tamperWrittenNote && name.toLowerCase() === 'daily entries' && cells[1]) cells[1][6] = 'unexpected workbook value';
        if (options.tamperWrittenRate && name.toLowerCase() === 'daily entries' && cells[1]) cells[1][7] = 5 / 1440;
        if (options.tamperWeeklyTotal && name.toLowerCase() === 'weekly totals' && cells[1]) cells[1][2] = 99 / 1440;
      } };
    },
    getFreezePanes: () => ({ freezeRows(count) { frozenRows.push(count); } })
  };
}
export function workbook(options = {}) {
  const daily = sheet(options.lowercase ? 'Daily entries' : 'Daily Entries', options.dailyRows || [['Date', 'Start', 'Finish', 'Break', 'Absence', 'Total hours', 'Notes']],options);
  const weekly = sheet(options.lowercase ? 'Weekly totals' : 'Weekly Totals', options.weeklyRows || [['Week Start', 'Week End', 'Total hours']],options);
  const sheets = [daily, weekly];
  const calculations=[];
  return { daily, weekly, calculations, getApplication:()=>({calculate:type=>calculations.push(type)}), getName: () => options.name || 'GMT Timesheet - Casey - Pay Month 2026-09.xlsx', getWorksheets: () => sheets, getWorksheet: (name) => sheets.find((item) => item.name === name) };
}
