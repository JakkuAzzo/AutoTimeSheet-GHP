import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

test('presets prepare an editable preview without saving and require their placeholders to be completed', async () => {
  const handlers = {};
  const input = {value:'', addEventListener(name, fn){handlers[`message:${name}`]=fn}, setCustomValidity(value){this.error=value}, focus(){this.focused=true}};
  const form = {elements:{message:input,startsLocal:{},endsLocal:{},enabled:{},placement:{value:'bottom',addEventListener(){}}}, addEventListener(name,fn){handlers[`form:${name}`]=fn}};
  const preset={value:'holiday'}, preview={}, apply={addEventListener(name,fn){handlers[`apply:${name}`]=fn}}, main={}, status={}, updated={};
  const elements={'main':main,'[data-form]':form,'[data-status]':status,'[data-updated]':updated,'[data-announcement-preset]':preset,'[data-announcement-preview]':preview,'[data-announcement-page-preview]':{dataset:{}},'[data-apply-preset]':apply,'[data-refresh]':{addEventListener(){}}};
  let saves=0;
  const window={GMTPortalApi:{access:async()=>({isAdmin:true}),announcement:async()=>({announcement:null}),saveAnnouncement:async()=>{saves++}}};
  runInNewContext(readFileSync(new URL('../portal/announcements.js',import.meta.url),'utf8'),{document:{querySelector:key=>elements[key]},window,Intl,Date,Object});
  await new Promise(resolve=>setImmediate(resolve));
  handlers['apply:click']();
  assert.match(input.value,/Holiday opening hours/);
  assert.match(input.error,/bracketed/);
  assert.equal(preview.textContent,input.value);
  assert.equal(saves,0);
  input.value='GMT closes on Monday and reopens on Tuesday.';
  handlers['message:input']();
  assert.equal(input.error,'');
  assert.equal(preview.textContent,input.value);
});
