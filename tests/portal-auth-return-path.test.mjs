import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
function resolve(candidate,root='/', file='../portal/auth.js') {
  const source=readFileSync(new URL(file,import.meta.url),'utf8');
  const match=source.match(/function requestedPath\(\) \{([\s\S]*?)\n  \}/);
  assert.ok(match,'the real portal return-path function is present');
  return vm.runInNewContext(`(function () {${match[1]}\n})()`, {
    sessionStorage:{getItem:()=>candidate},postSignInKey:'path',portalRootPath:()=>root,
    window:{location:{origin:'https://gmt.example.test'}},URL
  });
}
test('sign-in returns to intended same-origin portal pages and preserves the query',()=>{
  for(const file of ['../portal/auth.js','../auth.js']) {
    assert.equal(resolve('/portal/submissions.html?connect-history=1#records','/',file),'/portal/submissions.html?connect-history=1#records');
    assert.equal(resolve('/AutoTimeSheet-GHP/timesheets/','/AutoTimeSheet-GHP/',file),'/AutoTimeSheet-GHP/timesheets/');
  }
});
test('sign-in rejects cross-origin and root-escaping return paths',()=>{
  for(const file of ['../portal/auth.js','../auth.js']) for(const candidate of ['//attacker.invalid/path','/\\attacker.invalid/path','/%2f%2fattacker.invalid/path','https://attacker.invalid/path','/AutoTimeSheet-GHP/../other']) {
    assert.equal(resolve(candidate,candidate.includes('AutoTimeSheet')?'/AutoTimeSheet-GHP/':'/',file),'',`${file}: ${candidate}`);
  }
});
