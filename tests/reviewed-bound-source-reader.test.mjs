import test from 'node:test';
import assert from 'node:assert/strict';
import {readReviewedBoundSource} from '../cloudflare-worker/src/reviewed-bound-source-reader.js';

const source = Object.freeze({recordId:'record-1',payMonth:'2026-12',generation:'generation-1',publicationRevision:1,sourceBase64:'c291cmNl'});
const binding = Object.freeze({attemptId:'attempt-1'});
const conflict = error => error?.status === 409;

test('a held source is returned only after its original reviews are verified and source is read again', async () => {
  const calls=[];
  const result=await readReviewedBoundSource({},binding,{
    readSource:async value=>{assert.equal(value,binding);calls.push('read');return {...source};},
    hasImportHold:async id=>{assert.equal(id,source.recordId);calls.push('hold');return true;},
    verifyReviews:async value=>{assert.equal(value,binding);calls.push('verify');return true;}
  });
  assert.deepEqual(result,source);
  assert.deepEqual(calls,['read','hold','verify','read','hold']);
});

test('a held source is rejected when original review is absent or not affirmative', async () => {
  for(const decision of [false,undefined,null]) {
    let reads=0;
    await assert.rejects(readReviewedBoundSource({},binding,{
      readSource:async()=>{reads++;return {...source};},hasImportHold:async()=>true,verifyReviews:async()=>decision
    }),conflict);
    assert.equal(reads,1);
  }
});

test('a change to any source binding during review is rejected', async () => {
  for(const key of ['recordId','payMonth','generation','publicationRevision','sourceBase64']) {
    let reads=0;
    await assert.rejects(readReviewedBoundSource({},binding,{
      readSource:async()=>++reads===1?{...source}:{...source,[key]:key==='publicationRevision'?2:'changed'},
      hasImportHold:async()=>true,verifyReviews:async()=>true
    }),conflict,`changed ${key}`);
  }
});

test('a hold added or removed during the check invalidates the result', async () => {
  for(const initial of [false,true]) {
    let holds=0;
    await assert.rejects(readReviewedBoundSource({},binding,{
      readSource:async()=>({...source}),hasImportHold:async()=>++holds===1?initial:!initial,verifyReviews:async()=>true
    }),conflict);
  }
});

test('provider review errors fail the read rather than returning source bytes', async () => {
  const error=new Error('provider unavailable');
  await assert.rejects(readReviewedBoundSource({},binding,{
    readSource:async()=>({...source}),hasImportHold:async()=>true,verifyReviews:async()=>{throw error;}
  }),error);
});
