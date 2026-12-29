// Conditional SharePoint content replacement for a provider-verified workbook.
// The caller must independently verify candidate workbook bytes before calling
// this function, then read back and validate the published workbook.
const ID=/^[A-Za-z0-9!_-]{1,256}$/;
const MAX_BYTES=20*1024*1024;
const CHUNK_BYTES=10*1024*1024; // multiple of Graph's required 320 KiB boundary
const unavailable=()=>Object.assign(new Error('Conditional workbook publication is unavailable'),{status:503});
const conflict=()=>Object.assign(new Error('The published workbook changed before this write'),{status:409});
const uncertain=()=>Object.assign(new Error('The workbook publication outcome needs reconciliation'),{status:503,publicationUncertain:true});

function trustedUploadUrl(value,siteHost){
  let url;try{url=new URL(value);}catch(_){return null;}
  const host=url.hostname.toLowerCase(),sharepoint=host===siteHost||host.endsWith('.sharepoint.com'),onedrive=host.endsWith('.1drv.com');
  return url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&!url.hash&&(sharepoint||onedrive)?url:null;
}

export async function publishWorkbookContentIfMatch({siteHost,driveId,itemId,eTag,bytes,graphRequest,uploadRequest}={}){
  const host=String(siteHost||'').toLowerCase();
  if(!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.sharepoint\.com$/.test(host)||!ID.test(String(driveId||''))||!ID.test(String(itemId||''))||
     typeof eTag!=='string'||!eTag||eTag.length>500||/[\x00-\x1f\x7f]/.test(eTag)||!(bytes instanceof Uint8Array)||!bytes.length||bytes.length>MAX_BYTES||
     typeof graphRequest!=='function'||typeof uploadRequest!=='function')throw unavailable();
  let session;
  try{
    // graphRequest must already be bound to driveId; keep this path relative
    // to that drive instead of embedding a second /drives segment.
    session=await graphRequest(`/items/${encodeURIComponent(itemId)}/createUploadSession`,{
      method:'POST',headers:{'content-type':'application/json','if-match':eTag},body:'{}'
    });
  }catch(_){throw unavailable();}
  if(session?.status===412)throw conflict();
  if(!session?.ok)throw unavailable();
  let uploadUrl;try{uploadUrl=trustedUploadUrl((await session.json())?.uploadUrl,host);}catch(_){throw unavailable();}
  if(!uploadUrl)throw unavailable();
  for(let offset=0;offset<bytes.length;offset+=CHUNK_BYTES){
    const end=Math.min(offset+CHUNK_BYTES,bytes.length),part=bytes.slice(offset,end);let response;
    try{
      response=await uploadRequest(uploadUrl.href,{method:'PUT',redirect:'error',headers:{
        'content-type':'application/octet-stream','content-length':String(part.length),
        'content-range':`bytes ${offset}-${end-1}/${bytes.length}`
      },body:part});
    }catch(_){throw uncertain();}
    if(response?.status===412)throw conflict();
    const final=end===bytes.length;
    if(!final){
      if(response?.status!==202)throw uncertain();
      let progress;try{progress=await response.json();}catch(_){throw uncertain();}
      if(!Array.isArray(progress?.nextExpectedRanges)||progress.nextExpectedRanges[0]!==`${end}-`)throw uncertain();
      continue;
    }
    if(![200,201].includes(response?.status))throw uncertain();
    let item;try{item=await response.json();}catch(_){throw uncertain();}
    if(item?.id!==itemId||item?.size!==bytes.length||typeof item?.eTag!=='string'||!item.eTag)throw uncertain();
    return {itemId:item.id,size:item.size,eTag:item.eTag};
  }
  throw unavailable();
}
