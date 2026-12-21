import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

const html = readFileSync(new URL('../portal/design-preview.html', import.meta.url), 'utf8');
test('dashboard composes independently editable widgets and keeps them behind the portal shell', () => {
  execFileSync(process.execPath, ['tools/render-dashboard-widgets.mjs', '--check']);
  assert.match(html, /<main class="app-main portal-dashboard-main" hidden>/);
  for (const name of ['record-day', 'my-work', 'statistics', 'shared-calendar']) assert.match(html, new RegExp(`<!-- widget:${name}:start -->`));
  for (const selector of ['data-clock-form', 'portal-task-board', 'portal-statistics-pay-month', 'data-portal-calendar']) assert.ok(html.includes(selector), `missing existing integration ${selector}`);
  assert.match(html, /id="portal-sign-out"/);
  assert.doesNotMatch(readFileSync(new URL('../index.html', import.meta.url), 'utf8'), /widgets\/dashboard-(?:tabs|footer)\.js/);
});
test('dashboard tabs select panels by mouse and keyboard', () => {
  const panels = Array.from({length:3}, () => ({hidden:false}));
  const tabs = panels.map((panel, i) => ({ attrs:{'aria-controls':`panel-${i}`}, tabIndex:0, handlers:{}, setAttribute(key,value){this.attrs[key]=value}, getAttribute(key){return this.attrs[key]}, addEventListener(key,fn){this.handlers[key]=fn}, focus(){this.focused=true} }));
  const root = {querySelectorAll(){return tabs}};
  const document = {querySelector(){return root},getElementById(id){return panels[Number(id.slice(-1))]}};
  runInNewContext(readFileSync(new URL('../portal/widgets/dashboard-tabs.js',import.meta.url),'utf8'),{document});
  assert.deepEqual(panels.map(p => p.hidden),[false,true,true]);
  tabs[1].handlers.click();
  assert.deepEqual(panels.map(p => p.hidden),[true,false,true]);
  assert.equal(tabs[1].attrs['aria-selected'],'true');
  let prevented=false; tabs[1].handlers.keydown({key:'ArrowRight',preventDefault(){prevented=true}});
  assert.equal(prevented,true); assert.deepEqual(panels.map(p => p.hidden),[true,true,false]); assert.equal(tabs[2].focused,true);
  const visualOrder=[tabs[2],tabs[0],tabs[1]];
  root.querySelectorAll=()=>visualOrder;
  tabs[2].handlers.keydown({key:'ArrowRight',preventDefault(){}});
  assert.deepEqual(panels.map(p => p.hidden),[false,true,true]); assert.equal(tabs[0].focused,true);
});
test('dashboard appearance keeps reading order and defers moving focused controls', async () => {
  const callbacks = [];
  const active = {};
  const children = [];
  const parent = {
    contains(node) { return node === active && this.focused; },
    addEventListener(_name, callback) { callbacks.push(callback); },
    insertBefore(node, before) { children.splice(children.indexOf(node), 1); children.splice(children.indexOf(before), 0, node); }
  };
  const tablist = { contains() { return false; }, querySelector() { return null; } };
  const card = { parentNode: parent }, calendar = { parentNode: parent };
  children.push(card, calendar);
  parent.focused = true;
  const widgets = Object.fromEntries(['record-day','my-work','statistics','shared-calendar'].map((id, i) => [id, {position: i === 3 ? 0 : i + 1}]));
  const document = {
    activeElement: active, documentElement: {dataset:{}}, getElementById() { return null; },
    querySelector(selector) { return selector === '.gmt-widget-tabs' ? tablist : selector === '.portal-dashboard-grid' ? calendar : selector === '.gmt-dashboard-tab-widget' ? card : null; }
  };
  const window = {setTimeout(fn) { fn(); }, GMTPortalApi:{enabled:()=>true, appearance:async()=>({settings:{theme:'default',widgets}})}};
  runInNewContext(readFileSync(new URL('../portal/widgets/dashboard-appearance.js',import.meta.url),'utf8'),{document,window});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(children, [card, calendar]);
  assert.equal(callbacks.length, 1);
  parent.focused = false;
  callbacks[0]();
  assert.deepEqual(children, [calendar, card]);
});
