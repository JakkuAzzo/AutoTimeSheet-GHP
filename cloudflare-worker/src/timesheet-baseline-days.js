// Independent date-loss guard, not a complete workbook-preservation proof.
import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import {preflightWorkbookBytes} from './timesheet-workbook-readback.js';
const hold=()=>{throw new Error('Baseline workbook requires reconciliation');};
function day(value){
 if(typeof value==='number'){
  if(!Number.isInteger(value)||value<1||value>2958465)hold();
  const d=XLSX.SSF.parse_date_code(value);
  if(!d||d.y<1900||d.m<1||d.d<1)hold();
  value=`${String(d.y).padStart(4,'0')}-${String(d.m).padStart(2,'0')}-${String(d.d).padStart(2,'0')}`;
 }
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))hold();
 const timestamp=Date.parse(value+'T00:00:00Z');
 if(!Number.isFinite(timestamp)||new Date(timestamp).toISOString().slice(0,10)!==value)hold();
 return value;
}
async function checkPackage(zip,expected){
 const unsupported=/^xl\/(?:drawings|charts|embeddings|externallinks|pivotcache|pivottables|querytables|slicers|threadedcomments)\//i;
 const contains=(archive,re)=>Object.values(archive.files).some(entry=>!entry.dir&&re.test(entry.name));
 if(contains(zip,unsupported))hold();
 const custom=/^customxml\//i;
 if(expected?.isolatedWorkbook||contains(zip,custom))hold();
}

// Portal downloads use duration labels. Accept one only when both sheets
// independently add up to that exact total, without any free text.
function checkPortalTotal(sheet,weekly,last,weekEnd,total){
 // Only an entirely empty line can follow the portal's totals row.
 while(weekEnd>=2&&['A','B','C','D'].every(column=>{
  const cell=weekly[column+(weekEnd+1)];
  return !cell||(cell.f===undefined&&cell.F===undefined&&cell.t!=='e'&&(cell.v==null||cell.v===''));
 }))weekEnd--;
 const minutes=cell=>{
  if(cell?.f)hold();
  if(cell?.v===''||cell?.v===undefined)return 0;
  const match=typeof cell.v==='string'&&/^(0|[1-9]\d{0,3})h ([0-5]\d)m$/.exec(cell.v);
  if(!match)hold();
  return Number(match[1])*60+Number(match[2]);
 };
 if(last<2||weekEnd<2||weekly['A'+(weekEnd+1)]?.v!=='Month total'||weekly['C'+(weekEnd+1)]?.v!==total.v)hold();
 let days=0,weeks=0;
 for(let row=2;row<=last;row++)days+=minutes(sheet['F'+row]);
 for(let row=2;row<=weekEnd;row++)weeks+=minutes(weekly['C'+row]);
 if(minutes(total)!==days||days!==weeks||minutes(weekly['C'+(weekEnd+1)])!==days)hold();
}

export async function assertBaselineDaysPreserved(bytes,recordJson,destination){
 if(!(bytes instanceof Uint8Array)||bytes.length<4||bytes.length>1024*1024||typeof recordJson!=='string')hold();
 let source;try{source=JSON.parse(recordJson);}catch(_){hold();}
 if(![2,3].includes(source?.schemaVersion)||source.mode!=='replace-pay-month'||!Array.isArray(source.rows)||!source.rows.length||!Array.isArray(source.deletedDays??[]))hold();
 const start=day(source.cycleStart),end=day(source.cycleEnd),incoming=new Set(),deleted=new Set();
 for(const row of source.rows){const date=day(row?.date);if(date<start||date>end||incoming.has(date))hold();incoming.add(date);}
 for(const raw of source.deletedDays||[]){const date=day(raw);if(date<start||date>end||deleted.has(date)||incoming.has(date))hold();deleted.add(date);}
 await preflightWorkbookBytes(bytes);
 // These package parts can carry workbook content that a row-only verifier
 // cannot compare. Hold them rather than silently replacing the original.
 // This denylist is deliberately not a complete preservation proof.
 let zip;try{zip=await JSZip.loadAsync(bytes);}catch(_){hold();}
 await checkPackage(zip,destination);
 let book;try{book=XLSX.read(bytes,{type:'array',cellFormula:true,cellDates:false,cellStyles:true,bookVBA:true,nodim:true});}catch(_){hold();}
 if(book.vbaraw||book.Workbook?.WBProps?.date1904||book.Workbook?.Names?.length||book.SheetNames.length!==2||book.Workbook?.Sheets?.some(sheet=>sheet.Hidden))hold();
 for(const sheetName of book.SheetNames){
  const current=book.Sheets[sheetName];
  if(current?.['!merges']?.length)hold();
  for(const [address,cell] of Object.entries(current)){
   if(address.startsWith('!'))continue;
   if(cell?.l||(Array.isArray(cell?.c)&&cell.c.length))hold();
  }
 }
 const name=book.SheetNames.find(s=>s.toLowerCase()==='daily entries'),sheet=book.Sheets[name];
 const weeklyName=book.SheetNames.find(s=>s.toLowerCase()==='weekly totals'),weekly=book.Sheets[weeklyName];
 if(!sheet?.['!ref']||!weekly?.['!ref'])hold();
 const weeklyRange=XLSX.utils.decode_range(weekly['!ref']);
 if(weeklyRange.s.r!==0||weeklyRange.s.c!==0||weeklyRange.e.r>9999||weeklyRange.e.c>3)hold();
 for(let r=4;r<=weeklyRange.e.r;r++){
  const cell=weekly[XLSX.utils.encode_cell({r,c:3})];
  if(cell?.f||(cell?.v!==undefined&&cell.v!==''))hold();
 }
 if(weeklyRange.e.c===3){
  const cells=[0,1,2,3].map(r=>weekly[XLSX.utils.encode_cell({r,c:3})]);
  if(cells.some(c=>c?.f)||cells[0]?.v!=='GMT publication revision'||!Number.isSafeInteger(cells[1]?.v)||cells[1].v<1||
    typeof cells[2]?.v!=='string'||!/^[0-9a-f]{64}$/.test(cells[2].v)||cells[3]?.v!=='committed')hold();
 }
 const range=XLSX.utils.decode_range(sheet['!ref']);
 if(range.s.r!==0||range.s.c!==0||range.e.r>9999||range.e.c>(source.schemaVersion===3?9:6))hold();
 const expected=['Date','Start','Finish','Break','Absence','Total hours','Notes'];
 if(source.schemaVersion===3)expected.push('Source basic hours','Source overtime 1.5× hours','Source overtime 2× hours');
 for(let c=0;c<expected.length;c++){const cell=sheet[XLSX.utils.encode_cell({r:0,c})];if(cell?.f||cell?.v!==expected[c])hold();}
 const seen=new Set();let totalRows=0;
 for(let r=1;r<=range.e.r;r++){
  const cell=sheet[XLSX.utils.encode_cell({r,c:0})];
  if(cell?.f)hold();
  if(cell?.v==='Pay month total'){
   if(++totalRows>1)hold();
   for(let c=1;c<=range.e.c;c++){
    const other=sheet[XLSX.utils.encode_cell({r,c})];
    if(c===5){
     if(other?.f&&other.f!==`SUM(F2:F${r})`)hold();
     if(!other?.f&&other?.v!==undefined&&other.v!==''&&typeof other.v!=='number'){
      if(r!==range.e.r)hold();
      checkPortalTotal(sheet,weekly,r,weeklyRange.e.r,other);
     }
    }else if(other?.f||(other?.v!==undefined&&other.v!==''))hold();
   }
   continue;
  }
  if(cell?.v===undefined||cell.v===''){
   for(let c=1;c<=range.e.c;c++){const other=sheet[XLSX.utils.encode_cell({r,c})];if(other?.f||(other?.v!==undefined&&other.v!==''))hold();}
   continue;
  }
  const date=day(cell.v);
  if(date<start||date>end||seen.has(date)||(!incoming.has(date)&&!deleted.has(date)))hold();
  seen.add(date);
 }
}
