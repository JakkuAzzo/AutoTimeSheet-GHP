import assert from 'node:assert/strict';
import {verifyIsolatedEnvironment} from '../cloudflare-worker/test-only/activity-isolated-gateway.js';
const env={ACTIVITY_TEST_ONLY:'true',DISPATCH_ENABLED:'false',PROVIDER_MODE:'mock',ACTIVITY_TEST_MARKER:'activity-fixture-1234',ACTIVITY_TEST_DATABASE_ID:'22222222-2222-4222-8222-222222222222',DB:{prepare(){return {bind(){return {async first(){return {marker:'activity-fixture-1234'}}}}}}}};
assert.equal(await verifyIsolatedEnvironment(env),true);
for(const bad of [{...env,ACTIVITY_TEST_ONLY:'false'},{...env,DISPATCH_ENABLED:'true'},{...env,PROVIDER_MODE:'live'},{...env,ACTIVITY_TEST_DATABASE_ID:'911701fb-bad4-4615-a715-98f92b41144c'},{...env,ACTIVITY_TEST_MARKER:'wrong'}]) assert.equal(await verifyIsolatedEnvironment(bad),false);
assert.equal(await verifyIsolatedEnvironment({...env,DB:{prepare(){throw new Error('missing')}}}),false);
console.log('isolated gateway guard tests passed');
