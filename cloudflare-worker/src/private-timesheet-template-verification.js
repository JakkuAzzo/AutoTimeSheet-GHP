import JSZip from 'jszip';
import {blankPayMonthWorkbookBase64} from './pay-month-template.js';
import {preflightWorkbookBytes} from './timesheet-workbook-readback.js';

// Compare the uploaded workbook's OOXML members to the application template.
// Provider-managed core/app document properties may change; unexpected entries
// or changes to workbook content are held until their provenance is reviewed.
async function isBlankTemplate(bytes){
 try {
  await preflightWorkbookBytes(bytes);
  const expectedBytes=Uint8Array.from(atob(blankPayMonthWorkbookBase64),c=>c.charCodeAt(0));
  const [actual,expected]=await Promise.all([JSZip.loadAsync(bytes),JSZip.loadAsync(expectedBytes)]);
  const names=zip=>Object.keys(zip.files).filter(name=>!zip.files[name].dir).sort();
  const found=names(actual),wanted=names(expected);
  if(found.length!==wanted.length||found.some((name,index)=>name!==wanted[index]))return false;
  const metadata=new Set(['docProps/app.xml','docProps/core.xml']);
  for(const name of wanted){
   if(metadata.has(name))continue;
   const [a,b]=await Promise.all([actual.files[name].async('uint8array'),expected.files[name].async('uint8array')]);
   if(a.length!==b.length||a.some((value,index)=>value!==b[index]))return false;
  }
  return true;
 }catch(_){return false;}
}

// Bind the verified content to the eTag returned by this upload, before and
// after the read. A changed version or unrecognised content stays held.
export async function verifyUploadedBlankWorkbook(created,io){
  const id=String(created?.id||''),tag=String(created?.eTag||'');
  if(!id||!tag)return false;
  const valid=meta=>meta?.id===id&&meta?.eTag===tag&&meta?.file&&
    (!meta.file.mimeType||meta.file.mimeType==='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')&&
    Number.isSafeInteger(meta.size)&&meta.size>4&&meta.size<=100000&&
    (!created.name||meta.name===created.name)&&(!created.parentReference?.id||meta.parentReference?.id===created.parentReference.id);
  const before=await io.metadata(id);if(!valid(before))return false;
  const bytes=await io.content(id);
  if(!(bytes instanceof Uint8Array)||bytes.length!==before.size||!await isBlankTemplate(bytes))return false;
  const after=await io.metadata(id);
  return Boolean(valid(after)&&after.size===before.size);
}
