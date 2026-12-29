// Internal orchestration. The caller authenticates the run, supplies the
// drive-bound provider and implements durable one-shot reserve/record hooks.
const ID=/^[A-Za-z0-9!_-]{1,256}$/;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const fail=()=>Object.assign(new Error('Stage copy needs reconciliation'),{status:409});
const hash=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
export async function prepareStageCopy(binding,{io,readSource,reserve,record}={}){
 if(!binding||!UUID.test(binding.attemptId||'')||!ID.test(binding.driveId||'')||!ID.test(binding.stageFolderId||'')||
   typeof binding.destinationFileName!=='string'||!binding.destinationFileName||binding.destinationFileName.length>180||/[\\/\x00-\x1f\x7f]/.test(binding.destinationFileName)||
   !/^[0-9a-f]{64}$/.test(binding.generation||'')||!Number.isSafeInteger(binding.publicationRevision)||binding.publicationRevision<1||
   !io||typeof io.metadata!=='function'||typeof io.read!=='function'||typeof io.createCandidateExclusive!=='function'||
   typeof readSource!=='function'||typeof reserve!=='function'||typeof record!=='function')throw fail();
 const source=await readSource(binding);
 if(!source||source.generation!==binding.generation||source.payMonth!==binding.payMonth||source.publicationRevision!==binding.publicationRevision||typeof source.sourceBase64!=='string'||source.sourceBase64.length>300000||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(source.sourceBase64))throw fail();
 let sourceBytes;try{sourceBytes=Uint8Array.from(atob(source.sourceBase64),c=>c.charCodeAt(0));}catch(_){throw fail();}
 if(await hash(sourceBytes)!==binding.generation)throw fail();
 const pin=await reserve(binding);
 if(!ID.test(pin?.workbookId||'')||!ID.test(pin?.parentId||'')||typeof pin?.destinationETag!=='string'||!pin.destinationETag||pin.destinationETag.length>500||/[\x00-\x1f\x7f]/.test(pin.destinationETag))throw fail();
 const valid=(item,id,parent,name,eTag)=>item?.id===id&&item.name===name&&item.eTag===eTag&&item.parentReference?.id===parent&&item.parentReference?.driveId===binding.driveId&&
  item.file?.mimeType==='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'&&!item.folder&&!item.remoteItem&&Number.isSafeInteger(item.size)&&item.size>=4&&item.size<=1024*1024;
 const destination=()=>io.metadata(pin.workbookId),before=await destination();
 if(!valid(before,pin.workbookId,pin.parentId,binding.destinationFileName,pin.destinationETag))throw fail();
 const bytes=await io.read(pin.workbookId);
 if(!(bytes instanceof Uint8Array)||bytes.length!==before.size||bytes[0]!==80||bytes[1]!==75||bytes[2]!==3||bytes[3]!==4)throw fail();
 const after=await destination();if(!valid(after,pin.workbookId,pin.parentId,binding.destinationFileName,pin.destinationETag)||after.size!==before.size)throw fail();
 const current=await readSource(binding);if(!current||['recordId','payMonth','generation','publicationRevision','sourceBase64'].some(k=>current[k]!==source[k]))throw fail();
 const uploaded=await io.createCandidateExclusive(binding.stageFolderId,binding.attemptId,bytes);
 if(!ID.test(uploaded?.id||'')||uploaded.id===pin.workbookId)throw fail();
 const name=`GMT Candidate - ${binding.attemptId}.xlsx`,item=await io.metadata(uploaded.id);
 if(!valid(item,uploaded.id,binding.stageFolderId,name,item?.eTag)||typeof item.eTag!=='string'||!item.eTag||item.eTag.length>500||/[\x00-\x1f\x7f]/.test(item.eTag)||item.size!==bytes.length)throw fail();
 const staged=await io.read(uploaded.id),digest=await hash(bytes);
 if(!(staged instanceof Uint8Array)||staged.length!==bytes.length||await hash(staged)!==digest)throw fail();
 const finalItem=await io.metadata(uploaded.id),finalDestination=await destination(),finalSource=await readSource(binding);
 if(!valid(finalItem,uploaded.id,binding.stageFolderId,name,item.eTag)||finalItem.size!==item.size||
  !valid(finalDestination,pin.workbookId,pin.parentId,binding.destinationFileName,pin.destinationETag)||finalDestination.size!==before.size||
  !finalSource||['recordId','payMonth','generation','publicationRevision','sourceBase64'].some(k=>finalSource[k]!==source[k]))throw fail();
 const result={driveId:binding.driveId,itemId:uploaded.id,parentId:binding.stageFolderId,fileName:name,eTag:item.eTag,baselineSha256:digest};
 await record(binding,pin,result);return result;
}
