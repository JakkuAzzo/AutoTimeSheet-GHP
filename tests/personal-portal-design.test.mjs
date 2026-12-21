import {test} from 'node:test'; import assert from 'node:assert/strict'; import {DatabaseSync} from 'node:sqlite'; import {readFileSync} from 'node:fs';
import {readPersonalDesign,savePersonalDesign} from '../cloudflare-worker/src/personal-portal-design.js';
function database(){const sql=new DatabaseSync(':memory:');sql.exec(readFileSync(new URL('../cloudflare-worker/migrations/0030_personal_portal_design.sql',import.meta.url),'utf8'));return {prepare(q){let args=[];return {bind(...a){args=a;return this;},async first(){return sql.prepare(q).get(...args)||null;},async run(){return {meta:{changes:Number(sql.prepare(q).run(...args).changes)}};}};}};}
test('design belongs to authenticated user and follows them independently',async()=>{
 const db=database(), a={oid:'a'},b={oid:'b'};
 assert.equal((await readPersonalDesign(db,a)).theme,'default');
 await savePersonalDesign(db,a,{theme:'modern',version:0}); assert.equal((await readPersonalDesign(db,b)).theme,'default');
 await savePersonalDesign(db,b,{theme:'heritage',version:0}); assert.equal((await readPersonalDesign(db,a)).theme,'modern');
 await savePersonalDesign(db,a,{theme:'default',version:1}); assert.equal((await readPersonalDesign(db,a)).theme,'default'); assert.equal((await readPersonalDesign(db,b)).theme,'heritage');
});
test('rejects invalid and stale writes and ignores caller supplied account identifiers',async()=>{
 const db=database(),a={oid:'a'}; await assert.rejects(savePersonalDesign(db,{}, {theme:'modern',version:0}),{status:403});
 await assert.rejects(savePersonalDesign(db,a,{theme:'dark',version:0}),{status:400});
 await savePersonalDesign(db,a,{oid:'b',theme:'modern',version:0}); await assert.rejects(savePersonalDesign(db,a,{theme:'classic',version:0}),{status:409});
 assert.equal((await readPersonalDesign(db,{oid:'b'})).theme,'default');
});
