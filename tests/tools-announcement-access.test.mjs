import {test} from 'node:test'; import assert from 'node:assert/strict'; import {readFileSync} from 'node:fs'; import {runInNewContext} from 'node:vm';
const source=readFileSync(new URL('../tools/access-ui.js',import.meta.url),'utf8');
async function check(access){
 const cards=new Map(); for(const k of ['website-announcements','estimates','job-cards','tasks','invoices','receivables']) cards.set(k,{hidden:true,setAttribute(){},removeAttribute(){}});
 const group={hidden:true,querySelectorAll:()=>[cards.get('website-announcements')]};
 const doc={querySelector:s=>{const m=s.match(/data-tool-card="([^"]+)"/);return m?cards.get(m[1]):null},querySelectorAll:s=>s==='[data-tool-group]'?[group]:[],dispatchEvent(){}};
 runInNewContext(source,{document:doc,window:{GMTPortalApi:{access:async()=>access}},CustomEvent:class{}}); await new Promise(resolve=>setImmediate(resolve));return {card:cards.get('website-announcements'),group};
}
test('tool is shown only to verified administrators and hidden on failed checks',async()=>{
 assert.equal((await check({isAdmin:true})).card.hidden,false); assert.equal((await check({isAdmin:false})).card.hidden,true); assert.equal((await check(null)).group.hidden,true);
});
