type ReadonlyResult = { rowCount: number; totalMinutes: number; payMonth: string; cycleStart: string; cycleEnd: string; verifiedRecordIdsJson: string; verifiedRowsJson: string };

// Recovery certifies a workbook produced by the writer, which always writes
// formulas for every daily, weekly and month total. A static value can match
// today but stop updating when an authorised user edits a time later.
function requireGeneratedFormulas(daily: ExcelScript.Worksheet, weekly: ExcelScript.Worksheet, rows: number, weeks: number): void {
  const dailyFormulas=daily.getRange("F2:F"+(rows+2)).getFormulas();
  const weeklyFormulas=weekly.getRange("C2:C"+(weeks+2)).getFormulas();
  const present=(cells: (string | number | boolean)[][], expected: number): boolean =>
    cells.length===expected && cells.every(row=>row.length===1 && typeof row[0]==="string" && /^\s*=/.test(row[0]));
  if(!present(dailyFormulas,rows+1) || !present(weeklyFormulas,weeks+1)) throw new Error("Workbook total formulas need review");
}

function main(workbook: ExcelScript.Workbook, recordJson: string): ReadonlyResult {
  const file = /^(?:GMT Timesheet - )?(.+) - Pay Month (\d{4}-\d{2})\.xlsx$/i.exec(workbook.getName());
  if (!file) throw new Error("Destination must be a named employee pay-month workbook");
  const sheets=workbook.getWorksheets(),daily=findSheet(sheets,DAILY),weekly=findSheet(sheets,WEEKLY);
  if(sheets.length!==2 || !daily || !weekly)throw new Error("Destination must contain exactly Daily Entries and Weekly Totals");
  const input=JSON.parse(recordJson) as InputRow;
  if(!input || Array.isArray(input) || (input.schemaVersion!==2 && input.schemaVersion!==3) || input.mode!=="replace-pay-month")throw new Error("A complete pay-month snapshot is required");
  const rateMode=input.schemaVersion===3;
  const envelope=input as Envelope,month=file[2],sourceId=text(envelope.recordId);
  if(!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,179}$/.test(sourceId) || text(envelope.employeeName).toLowerCase()!==file[1].toLowerCase() || envelope.payMonth!==month || !envelope.cycleStart || !envelope.cycleEnd)throw new Error("Snapshot identity or pay month does not match workbook");
  const start=isoDate(envelope.cycleStart),end=isoDate(envelope.cycleEnd),span=(Date.parse(end+"T00:00:00Z")-Date.parse(start+"T00:00:00Z"))/DAY_MS;
  if(span<0 || span>61)throw new Error("Invalid pay cycle bounds");
  const bounds={start,end},rawRows=envelope.rows,deleted=envelope.deletedDays===undefined ? [] : envelope.deletedDays;
  if(!Array.isArray(rawRows) || !rawRows.length || rawRows.length>62 || !Array.isArray(deleted) || deleted.length>62)throw new Error("Invalid pay-month rows");
  const incoming=rawRows.map(raw=>normalize(raw,month,false,bounds,rateMode));
  const ids: string[]=[],seen: {[date:string]:boolean}={};
  incoming.forEach((row,index)=>{
    const id=text(value(rawRows[index],["recordId","record_id"]));
    if(id!==sourceId+"|"+row.date || seen[row.date])throw new Error("Snapshot row identity or date is invalid");
    seen[row.date]=true;ids.push(id);requireSafeCellText(row);
  });
  const deletedSeen: {[date:string]:boolean}={};
  deleted.forEach(value=>{const day=isoDate(value);if(day<start || day>end || deletedSeen[day] || seen[day])throw new Error("Invalid deleted day");deletedSeen[day]=true;});
  const persisted=currentRows(daily,month,bounds,rateMode),dailyUsed=daily.getUsedRange(true),weeklyUsed=weekly.getUsedRange(true);
  if(!dailyUsed || dailyUsed.getRowIndex()+dailyUsed.getRowCount()!==incoming.length+2 || dailyUsed.getColumnIndex()+dailyUsed.getColumnCount()>(rateMode?10:7) || persisted.length!==incoming.length)throw new Error("Workbook rows do not match the full pay-month snapshot");
  const verified: VerifiedRow[]=[];
  incoming.forEach((row,index)=>{
    const actual=persisted.find(item=>item.date===row.date);
    if(!actual || key(actual)!==key(row) || actual.notes!==row.notes)throw new Error("Workbook row does not match the protected source");
    verified.push({recordId:ids[index],...actual});
  });
  const weeks=weeksForBounds(bounds),total=incoming.reduce((sum,row)=>sum+(row.totalMinutes || 0),0);
  requireCertifiedWeekly(weekly,daily,weeks,persisted);
  requireGeneratedFormulas(daily,weekly,incoming.length,weeks.length);
  if(!weeklyUsed || weeklyUsed.getRowIndex()+weeklyUsed.getRowCount()!==weeks.length+2 || weeklyUsed.getColumnIndex()+weeklyUsed.getColumnCount()>3 ||
      weekly.getRange("A1:C1").getValues()[0].map(cell=>text(cell)).join("|")!==WEEKLY_HEADERS.join("|"))throw new Error("Weekly Totals layout does not match the register");
  const savedWeeks=weekly.getRange("A2:C"+(weeks.length+2)).getValues(),totalLine=incoming.length+2;
  if(text(daily.getRange("A"+totalLine).getValues()[0][0])!=="Pay month total" || minutesFromLabel(daily.getRange("F"+totalLine).getValues()[0][0])!==total ||
     !weeks.every((week,index)=>{const last=weekEnd(week),sum=incoming.filter(row=>row.date>=week && row.date<=last).reduce((n,row)=>n+(row.totalMinutes || 0),0);return isoDate(savedWeeks[index][0])===week && isoDate(savedWeeks[index][1])===last && minutesFromLabel(savedWeeks[index][2])===sum;}) ||
     text(savedWeeks[weeks.length][0])!=="Month total" || minutesFromLabel(savedWeeks[weeks.length][2])!==total)throw new Error("Workbook totals do not match the protected source");
  // A second read catches some concurrent edits while this script is running.
  // It is not a transaction or a replacement for a provider version check.
  const again=currentRows(daily,month,bounds,rateMode),dailyAgain=daily.getUsedRange(true),weeklyAgain=weekly.getUsedRange(true);
  requireCertifiedWeekly(weekly,daily,weeks,again);
  requireGeneratedFormulas(daily,weekly,incoming.length,weeks.length);
  if(!dailyAgain || !weeklyAgain || dailyAgain.getRowIndex()+dailyAgain.getRowCount()!==incoming.length+2 ||
     dailyAgain.getColumnIndex()+dailyAgain.getColumnCount()>(rateMode?10:7) || weeklyAgain.getRowIndex()+weeklyAgain.getRowCount()!==weeks.length+2 ||
     weeklyAgain.getColumnIndex()+weeklyAgain.getColumnCount()>3 || JSON.stringify(again)!==JSON.stringify(persisted) ||
     weekly.getRange("A1:C1").getValues()[0].map(cell=>text(cell)).join("|")!==WEEKLY_HEADERS.join("|") ||
     JSON.stringify(weekly.getRange("A2:C"+(weeks.length+2)).getValues())!==JSON.stringify(savedWeeks) ||
     text(daily.getRange("A"+totalLine).getValues()[0][0])!=="Pay month total" ||
     minutesFromLabel(daily.getRange("F"+totalLine).getValues()[0][0])!==total)throw new Error("Workbook changed during read-back");
  return {rowCount:verified.length,totalMinutes:total,payMonth:month,cycleStart:start,cycleEnd:end,verifiedRecordIdsJson:JSON.stringify(ids),verifiedRowsJson:JSON.stringify(verified)};
}
