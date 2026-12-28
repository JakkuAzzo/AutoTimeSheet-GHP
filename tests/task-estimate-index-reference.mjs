import assert from 'node:assert/strict';
import { estimateIndexReference, isEstimateIndexReference } from '../cloudflare-worker/src/task-estimate-index.js';
for (const id of ['email:<a/b+test@example.test>','app-record-1','estimate-ä-测试','x'.repeat(2000)]) {
 const reference=await estimateIndexReference(id);
 assert.match(reference,/^idx-[a-f0-9]{64}$/);
 assert.equal(await estimateIndexReference(id),reference);
 assert.ok(!reference.includes(id),'source identifiers do not appear in references');
 assert.equal(isEstimateIndexReference(reference),true);
}
for (const value of ['', 'idx-', 'idx-$$$', 'idx-'+'a'.repeat(63), 'idx-'+'a'.repeat(65)]) assert.equal(isEstimateIndexReference(value),false);
await assert.rejects(estimateIndexReference(''));
console.log('Estimate index references: PASS');
