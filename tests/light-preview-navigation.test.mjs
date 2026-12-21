import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const script=readFileSync(new URL('../portal/widgets/page-footer.js',import.meta.url),'utf8');
function render(path) {
  const fields=Object.fromEntries(['[data-footer-left]','[data-footer-right]','[data-date]','[data-time]','[data-account]'].map(name=>[name,{}]));
  const footer={querySelector(name){return fields[name]}};
  const document={readyState:'complete',querySelector(){return {append(){}}},createElement(){return footer}};
  const window={location:{pathname:path},setInterval(){},GMT_PORTAL_PROFILE_READY:Promise.resolve(null)};
  runInNewContext(script,{document,window,Intl,Date,Promise});
  return fields;
}
test('footer offers useful navigation instead of the current page',()=>{
  const tools=render('/tools/design-preview.html');
  assert.equal(tools['[data-footer-left]'].textContent,'Dashboard');
  assert.equal(tools['[data-footer-left]'].href,'/portal/');
  assert.equal(tools['[data-footer-right]'].textContent,'Training videos');
  const training=render('/training/design-preview.html');
  assert.equal(training['[data-footer-left]'].textContent,'Tools');
  assert.equal(training['[data-footer-right]'].textContent,'Dashboard');
  const tasks=render('/tasks/design-preview.html');
  assert.equal(tasks['[data-footer-left]'].textContent,'Tools');
  assert.equal(tasks['[data-footer-right]'].textContent,'Training videos');
});
