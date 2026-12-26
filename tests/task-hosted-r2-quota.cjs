// Isolated synthetic Worker/D1/R2 only. Reservations contain no file bytes.
const assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs');
if(process.env.GMT_TASK_HOSTED_SYNTHETIC!=='yes'||!process.env.GMT_TASK_TEST_KEY)throw new Error('Explicit synthetic opt-in and test key required');
const origin='https://gmt-tasks-r2-synthetic-20261214.raspy-breeze-e230.workers.dev';
const key=fs.readFileSync(process.env.GMT_TASK_TEST_KEY),enc=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
const now=Math.floor(Date.now()/1000),a=enc({alg:'RS256',kid:'gmt-synthetic-test-key'}),b=enc({tid:'gmt-synthetic-tenant',aud:'gmt-synthetic-audience',iss:'https://login.microsoftonline.com/gmt-synthetic-tenant/v2.0',exp:now+300,oid:'synthetic-creator',preferred_username:'creator@example.test',name:'Synthetic creator'});
const token=`${a}.${b}.${crypto.sign('RSA-SHA256',Buffer.from(`${a}.${b}`),key).toString('base64url')}`;
async function request(path,method,body){return fetch(origin+path,{method,headers:{authorization:`Bearer ${token}`,...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});}
(async()=>{
 const id='task-quota-'+crypto.randomBytes(8).toString('hex');
 let response=await request('/api/records','POST',{recordId:id,kind:'tasks',action:'create_request',status:'Pending approval',payload:{title:'Synthetic cancelled-reservation limit',taskVisibility:'private',assigneeUpn:'assignee@example.test'}});
 assert.equal(response.status,201,await response.text());
 for(let i=0;i<5;i++){
  response=await request(`/api/tasks/${id}/attachments`,'POST',{fileName:`synthetic-${i}.bin`,sizeBytes:20*1024*1024,sha256:'0'.repeat(64)});
  assert.equal(response.status,201);const item=await response.json();
  response=await request(`/api/tasks/${id}/attachments/${item.attachmentId}`,'DELETE');assert.equal(response.status,200);
 }
 response=await request(`/api/tasks/${id}/attachments`,'POST',{fileName:'overflow.bin',sizeBytes:1,sha256:'1'.repeat(64)});
 assert.equal(response.status,409,'cancelled reservations remain within the byte accounting');
 console.log(JSON.stringify({result:'PASS',taskId:id,cancelledReservations:5,uploadedBytes:0,overflowStatus:response.status}));
})().catch(e=>{console.error(e);process.exitCode=1});
