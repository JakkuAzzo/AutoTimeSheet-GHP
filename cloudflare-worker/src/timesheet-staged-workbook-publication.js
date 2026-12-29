const ID=/^[A-Za-z0-9!_-]{1,256}$/;
const DIGEST=/^[0-9a-f]{64}$/;
const unavailable=()=>Object.assign(new Error('Private workbook publication is unavailable'),{status:503});
const conflict=()=>Object.assign(new Error('The staged workbook or destination changed'),{status:409});
const uncertain=()=>Object.assign(new Error('Workbook publication needs reconciliation'),{status:503,publicationUncertain:true});

async function sha(bytes){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');}
function decodeSource(value){
  if(typeof value!=='string'||value.length>300000||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value))throw conflict();
  try{return new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(atob(value),c=>c.charCodeAt(0)));}catch(_){throw conflict();}
}
function validETag(value){return typeof value==='string'&&value.length>0&&value.length<=500&&!/[\x00-\x1f\x7f]/.test(value);}

// The caller must bind readStagedCandidate and verifyDestinationWorkbook to
// the Worker Graph client and the exact provider item IDs in these pins.
// Publication is refused unless the target still has the version captured
// when its private staging copy was prepared.
export async function publishStagedWorkbook({
  siteHost,sourceBase64,generation,publicationRevision,stage,destination,readStagedCandidate,
  readDestinationMetadata,verifyBaselinePreservation,verifyDestinationWorkbook,publishCheckedOutWorkbook
}={}){
  const host=String(siteHost||'').toLowerCase();
  if(!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.sharepoint\.com$/.test(host)||!DIGEST.test(generation||'')||
    !stage||!destination||![stage.driveId,stage.itemId,stage.parentId,destination.driveId,destination.itemId,destination.parentId].every(value=>typeof value==='string'&&ID.test(value))||
    ![stage.fileName,destination.fileName].every(value=>typeof value==='string'&&value.length>0&&value.length<=180&&!/[\\/\x00-\x1f]/.test(value))||
    !validETag(stage.eTag)||!validETag(destination.expectedETag)||typeof readStagedCandidate!=='function'||
    typeof readDestinationMetadata!=='function'||typeof verifyDestinationWorkbook!=='function'||typeof publishCheckedOutWorkbook!=='function')throw unavailable();

  const recordJson=decodeSource(sourceBase64),sourceBytes=new TextEncoder().encode(recordJson);
  if(await sha(sourceBytes)!==generation)throw conflict();
  let candidate;
  try{candidate=await readStagedCandidate({ ...stage,generation,recordJson,publicationRevision,verificationFileName:destination.verificationFileName||destination.fileName });}catch(_){throw conflict();}
  if(candidate?.verified!==true||candidate.driveId!==stage.driveId||candidate.itemId!==stage.itemId||candidate.parentId!==stage.parentId||
    candidate.fileName!==stage.fileName||candidate.eTag!==stage.eTag||candidate.generation!==generation||
    !DIGEST.test(candidate.verificationDigest||'')||!(candidate.bytes instanceof Uint8Array)||candidate.bytes.length<4||candidate.bytes.length>20*1024*1024)throw conflict();
  const candidateContentSha256=await sha(candidate.bytes);
  if(candidate.contentSha256!==candidateContentSha256)throw conflict();

  let current;
  try{current=await readDestinationMetadata({driveId:destination.driveId,itemId:destination.itemId});}catch(_){throw unavailable();}
  if(current?.driveId!==destination.driveId||current?.itemId!==destination.itemId||current?.parentId!==destination.parentId||
    current?.fileName!==destination.fileName||current?.eTag!==destination.expectedETag)throw conflict();

  let source;try{source=JSON.parse(recordJson);}catch(_){throw conflict();}
  if(![2,3].includes(source?.schemaVersion))throw conflict();
  if(typeof verifyBaselinePreservation!=='function')throw unavailable();
  try{if(await verifyBaselinePreservation({...destination,eTag:destination.expectedETag,generation,recordJson,candidateBytes:candidate.bytes.slice()})!==true)throw conflict();}catch(_){throw conflict();}

  let candidateVerified=false,publishedVerified=false;
  const verify=async(evidence,published)=>{
    if(evidence?.itemId!==destination.itemId||!validETag(evidence.eTag)||evidence.size!==candidate.bytes.length)throw uncertain();
    let result;try{result=await verifyDestinationWorkbook({
      driveId:destination.driveId,itemId:destination.itemId,parentId:destination.parentId,fileName:destination.fileName,
      eTag:evidence.eTag,size:evidence.size,generation,recordJson,publicationRevision,verificationFileName:destination.verificationFileName||destination.fileName,bytes:candidate.bytes
    });}catch(_){throw uncertain();}
    if(result?.verified!==true||!DIGEST.test(result.verificationDigest||'')||result.contentSha256!==candidateContentSha256)throw uncertain();
    if(published)publishedVerified=true;else candidateVerified=true;
    return true;
  };

  let committed;
  try{committed=await publishCheckedOutWorkbook({
    siteHost:host,driveId:destination.driveId,itemId:destination.itemId,expectedETag:destination.expectedETag,
    bytes:candidate.bytes,verifyCandidate:evidence=>verify(evidence,false),verifyPublished:evidence=>verify(evidence,true)
  });}catch(error){if(error?.publicationUncertain)throw error;throw error;}
  if(committed?.itemId!==destination.itemId||committed.size!==candidate.bytes.length||!validETag(committed.eTag)||!candidateVerified||!publishedVerified)throw uncertain();
  const finalEvidence=await verifyDestinationWorkbook({
    driveId:destination.driveId,itemId:destination.itemId,parentId:destination.parentId,fileName:destination.fileName,
    eTag:committed.eTag,size:committed.size,generation,recordJson,publicationRevision,verificationFileName:destination.verificationFileName||destination.fileName,bytes:candidate.bytes
  }).catch(()=>null);
  if(finalEvidence?.verified!==true||!DIGEST.test(finalEvidence.verificationDigest||'')||finalEvidence.contentSha256!==candidateContentSha256)throw uncertain();
  return {driveId:destination.driveId,itemId:destination.itemId,parentId:destination.parentId,eTag:committed.eTag,generation,verificationDigest:finalEvidence.verificationDigest};
}
