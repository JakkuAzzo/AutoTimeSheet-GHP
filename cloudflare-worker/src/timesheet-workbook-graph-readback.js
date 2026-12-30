// Internal read-only composition. The caller must authenticate and authorize
// the actor, provide a Graph client bound to this exact drive, verify complete
// permissions, and fence provider writes; no public route calls this module.
import {createPrivateOriginalGraphIo} from './private-timesheet-original-graph.js';
import {verifyWorkerWorkbookReadback} from './timesheet-workbook-readback.js';
import {verifyPrivateCandidatePermissionListing} from './private-timesheet-access.js';

async function digest(value){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),x=>x.toString(16).padStart(2,'0')).join('');}
const proofDigest=/^[0-9a-f]{64}$/;
async function requireProviderProof(check,label,context){
 if(typeof check!=='function')throw new Error(`${label} verification is unavailable`);
 let evidence;try{evidence=await check(context);}catch(_){throw new Error(`${label} verification is unavailable`);}
 if(evidence?.verified!==true||!proofDigest.test(evidence.verificationDigest||''))throw new Error(`${label} is not established`);
 return evidence.verificationDigest;
}
function canonicalPermissions(value){
 let count=0;
 const visit=(input,depth)=>{
  if(++count>20000||depth>12)throw new Error('Workbook permissions cannot be verified');
  if(input===null||typeof input==='boolean'||typeof input==='string'||(typeof input==='number'&&Number.isFinite(input)))return JSON.stringify(input);
  if(Array.isArray(input))return '['+input.map(item=>visit(item,depth+1)).sort().join(',')+']';
  if(!input||typeof input!=='object')throw new Error('Workbook permissions cannot be verified');
  return '{'+Object.keys(input).sort().map(key=>JSON.stringify(key)+':'+visit(input[key],depth+1)).join(',')+'}';
 };
 return visit(value,0);
}

export async function verifyGraphWorkbookReadback(expected,{siteHost,driveId,graphRequest,downloadRequest,includeBytes=false}={}){
 if(typeof driveId!=='string'||!/^[A-Za-z0-9!_-]{1,256}$/.test(driveId)||expected?.driveId!==driveId)throw new Error('Workbook drive cannot be verified');
 const io=createPrivateOriginalGraphIo({siteHost,graphRequest,uploadRequest:downloadRequest,readLimit:1024*1024});
 return verifyWorkerWorkbookReadback(expected,{
  metadata:async(drive,item)=>{if(drive!==driveId)throw new Error('Workbook drive cannot be verified');return io.metadata(item);},
  content:async(drive,item)=>{if(drive!==driveId)throw new Error('Workbook drive cannot be verified');return io.read(item);}
 },{includeBytes});
}

// Check before checkout as well as during the private content read. The
// complete permission response, including any app grant, enters the digest.
export async function verifyPrivateGraphWorkbookAccess(expected,policy,options={}){
 let source;try{source=JSON.parse(expected?.recordJson);}catch(_){throw new Error('Workbook source cannot be verified');}
 const upn=String(policy?.employeeUpn||'').trim().toLowerCase();
 const claims=[source?.employeeUpn,source?.employeeEmail].filter(value=>value!==undefined&&value!==null&&value!=='');
 if(!upn||!claims.length||claims.some(value=>typeof value!=='string'||value.trim().toLowerCase()!==upn))throw new Error('Workbook employee cannot be verified');
 if(expected?.driveId!==options.driveId)throw new Error('Workbook drive cannot be verified');
 const io=createPrivateOriginalGraphIo({siteHost:options.siteHost,graphRequest:options.graphRequest,uploadRequest:options.downloadRequest,readLimit:1024*1024});
 const before=await io.permissions(expected.itemId);verifyPrivateCandidatePermissionListing(policy,before,expected);
 const permissionSnapshotHash=await digest(canonicalPermissions(before));
 const proofContext={driveId:options.driveId,itemId:expected.itemId,eTag:expected.eTag,parentId:expected.parentId,fileName:expected.fileName,
  adminGroupId:policy.adminGroupId,siteOwnerGroupId:policy.siteOwnerGroupId,siteOwnerSharePointGroupId:policy.siteOwnerSharePointGroupId,siteOwnerSharePointGroupResourceId:policy.siteOwnerSharePointGroupResourceId,adminUsers:policy.adminUsers,
  employeeId:policy.employeeId,employeeUpn:upn,stagingWriterId:policy.stagingWriterId,permissionSnapshotHash,permissions:before};
 const effectiveAccessDigest=await requireProviderProof(policy.verifyEffectiveAccess,'Employee effective access',proofContext);
 const writerExclusionDigest=await requireProviderProof(policy.verifyStagingWriterExclusion,'Staging writer exclusion',proofContext);
 return {permissionSnapshotHash,effectiveAccessDigest,writerExclusionDigest,proofContext};
}

export async function verifyPrivateGraphWorkbookReadback(expected,policy,options={}){
 const {permissionSnapshotHash,effectiveAccessDigest,writerExclusionDigest,proofContext}=await verifyPrivateGraphWorkbookAccess(expected,policy,options);
 const upn=proofContext.employeeUpn;
 const io=createPrivateOriginalGraphIo({siteHost:options.siteHost,graphRequest:options.graphRequest,uploadRequest:options.downloadRequest,readLimit:1024*1024});
 const verified=await verifyGraphWorkbookReadback(expected,options);
 const after=await io.permissions(expected.itemId);verifyPrivateCandidatePermissionListing(policy,after,expected);
 if(await digest(canonicalPermissions(after))!==permissionSnapshotHash)throw new Error('Workbook permissions changed during verification');
 const finalEffectiveAccessDigest=await requireProviderProof(policy.verifyEffectiveAccess,'Employee effective access',proofContext);
 const finalWriterExclusionDigest=await requireProviderProof(policy.verifyStagingWriterExclusion,'Staging writer exclusion',proofContext);
 if(finalEffectiveAccessDigest!==effectiveAccessDigest||finalWriterExclusionDigest!==writerExclusionDigest)throw new Error('Workbook effective access changed during verification');
 const final=await io.metadata(expected.itemId);
 if(final?.id!==expected.itemId||final?.name!==expected.fileName||final?.eTag!==expected.eTag||
    final?.parentReference?.driveId!==expected.driveId||final?.parentReference?.id!==expected.parentId||
    final?.file?.mimeType!=='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'||final?.folder||final?.remoteItem||
    !Number.isSafeInteger(final?.size)||final.size!==verified.contentBytes)throw new Error('Workbook changed during permission verification');
 const tuple=['gmt-timesheet-private-readback-v2',verified.verificationDigest,permissionSnapshotHash,effectiveAccessDigest,writerExclusionDigest,
  String(policy.adminGroupId).toLowerCase(),String(policy.employeeId).toLowerCase(),upn,String(policy.siteOwnerGroupId).toLowerCase(),String(policy.stagingWriterId).toLowerCase(),
  String(policy.siteOwnerSharePointGroupId||''),String(policy.siteOwnerSharePointGroupResourceId||''),
  (Array.isArray(policy.adminUsers)?policy.adminUsers:[]).map(user=>[String(user.id).toLowerCase(),String(user.upn).trim().toLowerCase()]).sort((a,b)=>a[0].localeCompare(b[0]))];
 return {...verified,permissionSnapshotHash,verificationDigest:await digest(JSON.stringify(tuple)),effectiveAccess:'verified',stagingWriterExclusion:'verified',effectiveAccessProofDigest:effectiveAccessDigest,stagingWriterExclusionProofDigest:writerExclusionDigest};
}
