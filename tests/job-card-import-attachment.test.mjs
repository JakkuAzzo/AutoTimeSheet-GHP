import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {resolve} from 'node:path';
import {quickXorHash} from '../tools/prepare-job-card-import.mjs';
const browser=await chromium.launch({headless:true});
try {
 const page=await browser.newPage();await page.route('https://gmt.test/**',route=>route.fulfill({body:'<!doctype html>'}));await page.goto('https://gmt.test/');
 await page.addScriptTag({path:resolve('portal/job-card-import-attachment.js')});
 const result=await page.evaluate(async()=>{let metadata,uploaded;const api={startJobCardRecordAttachment:async(id,m)=>{metadata=m;return {attachmentId:'attachment-1'}},uploadJobCardRecordAttachment:async(...args)=>{uploaded=[args[0],args[1],args[2].name,args[3]]}};await GMTJobCardImportAttachment.upload(api,'job-1',new File(['abc'],'card.pdf',{type:'application/pdf'}));return {metadata,uploaded};});
 assert.equal(result.metadata.sha256,'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');assert.equal(result.metadata.sizeBytes,3);assert.equal(result.metadata.quickXorHash,quickXorHash(Buffer.from('abc')));
 assert.deepEqual(result.uploaded,['job-1','attachment-1','card.pdf','application/pdf']);
 const duplicate=await page.evaluate(async()=>{let uploaded=false;await GMTJobCardImportAttachment.upload({startJobCardRecordAttachment:async()=>({attachment:{attachment_id:'exists'}}),uploadJobCardRecordAttachment:async()=>{uploaded=true}},'job',new File(['abc'],'card.png',{type:'image/png'}));return uploaded});assert.equal(duplicate,false);
 const retried=await page.evaluate(async()=>{let starts=0,puts=0;const ids=[];const api={startJobCardRecordAttachment:async()=>{starts++;return {attachmentId:'reusable',expirationDateTime:new Date(Date.now()+60000).toISOString()}},uploadJobCardRecordAttachment:async(_id,attachmentId)=>{ids.push(attachmentId);if(++puts===1)throw new Error('response lost')}};const file=new File(['abcd'],'retry.pdf',{type:'application/pdf'});try{await GMTJobCardImportAttachment.upload(api,'retry-job',file)}catch(_){}await GMTJobCardImportAttachment.upload(api,'retry-job',file);return {starts,ids}});
 assert.deepEqual(retried,{starts:1,ids:['reusable','reusable']});
 const expired=await page.evaluate(async()=>{let starts=0,puts=0;const api={startJobCardRecordAttachment:async()=>({attachmentId:'session-'+(++starts),expirationDateTime:new Date(Date.now()+60000).toISOString()}),uploadJobCardRecordAttachment:async()=>{if(++puts===1)throw Object.assign(new Error('expired'),{status:410})}};const f=new File(['xyz'],'expiry.pdf',{type:'application/pdf'});try{await GMTJobCardImportAttachment.upload(api,'expiry-job',f)}catch(_){}await GMTJobCardImportAttachment.upload(api,'expiry-job',f);return starts});assert.equal(expired,2);
 await assert.rejects(page.evaluate(()=>GMTJobCardImportAttachment.upload({},'job',new File(['abc'],'bad:name.pdf',{type:'application/pdf'}))),/filename/i);
 console.log('PASS: original job-card attachments use verified protected upload and duplicate handling');
} finally {await browser.close()}
