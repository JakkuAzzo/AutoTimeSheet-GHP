// Certificate-based read-only SharePoint transport. The opt-in publication
// provider still requires tenant consent and end-to-end verification.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail=()=>new Error('SharePoint app-only verification is unavailable');
const b64url=bytes=>btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const json=value=>b64url(new TextEncoder().encode(JSON.stringify(value)));
function base64(value,max){
 if(typeof value!=='string'||value.length>max||!/^[A-Za-z0-9+/]+={0,2}$/.test(value))throw fail();
 try{return Uint8Array.from(atob(value),c=>c.charCodeAt(0));}catch(_){throw fail();}
}
function certificateProvider(config,origin,fetchImpl){
 if(!UUID.test(String(config?.tenantId||''))||!UUID.test(String(config?.clientId||''))||typeof fetchImpl!=='function')throw fail();
 const tokenUrl=`https://login.microsoftonline.com/${config.tenantId}/oauth2/v2.0/token`;
 const keyBytes=base64(config.privateKeyPkcs8Base64,16000),certificate=base64(config.certificateDerBase64,16000);
 return async()=>{
  let assertion;
  try{
   const key=await crypto.subtle.importKey('pkcs8',keyBytes,{name:'RSA-PSS',hash:'SHA-256'},false,['sign']);
   const thumbprint=b64url(await crypto.subtle.digest('SHA-256',certificate));
   const now=Math.floor(Date.now()/1000),head=json({alg:'PS256',typ:'JWT','x5t#S256':thumbprint});
   const body=json({aud:tokenUrl,iss:config.clientId,sub:config.clientId,jti:crypto.randomUUID(),nbf:now-30,exp:now+300});
   const unsigned=`${head}.${body}`,signature=await crypto.subtle.sign({name:'RSA-PSS',saltLength:32},key,new TextEncoder().encode(unsigned));
   assertion=`${unsigned}.${b64url(signature)}`;
  }catch(_){throw fail();}
  const form=new URLSearchParams({client_id:config.clientId,scope:`${origin}/.default`,grant_type:'client_credentials',
   client_assertion_type:'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',client_assertion:assertion});
  let auth;try{auth=await fetchImpl(tokenUrl,{method:'POST',redirect:'error',headers:{'content-type':'application/x-www-form-urlencoded'},body:form.toString()});}catch(_){throw fail();}
  if(!auth?.ok||auth.status!==200||auth.redirected)throw fail();
  let token;try{token=await auth.json();}catch(_){throw fail();}
  if(typeof token?.access_token!=='string'||!token.access_token||!/^bearer$/i.test(String(token.token_type||'')))throw fail();
  return token;
 };
}

// Only the directory reader uses the Graph audience. A SharePoint token
// must never be reused for directory checks or vice versa.
export function createDirectoryCertificateProvider(config,fetchImpl=fetch){
 return certificateProvider(config,'https://graph.microsoft.com',fetchImpl);
}
export function createSharePointAppOnlyTransport(config,fetchImpl=fetch){
 let site;try{site=new URL(config.siteUrl);}catch(_){throw fail();}
 if(site.protocol!=='https:'||!site.hostname.endsWith('.sharepoint.com')||site.port||site.username||site.password||site.search||site.hash)throw fail();
 const base=site.href.replace(/\/$/,''),origin=site.origin;
 const getToken=certificateProvider(config,origin,fetchImpl);
 return async(url,options={})=>{
  let target;try{target=new URL(url);}catch(_){throw fail();}
  const prefix=new URL(base).pathname.replace(/\/$/,'');
  const pathPattern=new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}/_api/web/lists\\(guid'[0-9a-f-]{36}'\\)/items\\([1-9][0-9]{0,9}\\)/getUserEffectivePermissions\\(@u\\)$`,'i');
  if(target.origin!==origin||!pathPattern.test(target.pathname)||target.hash||target.searchParams.size!==1||!target.searchParams.has('@u')||options.method!=='GET')throw fail();
  const token=await getToken();
  try{return await fetchImpl(target.href,{method:'GET',redirect:'error',headers:{accept:'application/json;odata=nometadata',authorization:`Bearer ${token.access_token}`}});}catch(_){throw fail();}
 };
}
