import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

test('widget settings defer reordering while focused, preserve other content and render text safely', async () => {
  const source=readFileSync(new URL('../portal/widgets/page-widgets.js',import.meta.url),'utf8');
  const ids=['public-reviews','public-services','public-gallery','public-contact'];
  const parent={children:[], addEventListener(name,fn){if(name==='focusout') this.onFocusOut=fn;}};
  function element(id) {
    return {id,parentNode:parent,dataset:{},style:{values:{},setProperty(k,v){this.values[k]=v;}},heading:{textContent:'',dataset:{}},contains(node){return node===this;},querySelector(){return this.heading;},before(node){const current=parent.children.indexOf(node);if(current>=0)parent.children.splice(current,1);parent.children.splice(parent.children.indexOf(this),0,node);},remove(){parent.children.splice(parent.children.indexOf(this),1);}};
  }
  const nodes=Object.fromEntries(ids.map(id=>[id,element(id)]));
  const between=element('other-content'); parent.children=[nodes[ids[0]],between,...ids.slice(1).map(id=>nodes[id])];
  const pages=Object.fromEntries(ids.map((id,index)=>[id,{heading:index===1?'<test>':'',style:'outlined',width:80,minHeight:250,position:3-index}]));
  const document={readyState:'complete',activeElement:nodes['public-services'],documentElement:{dataset:{}},querySelector(selector){if(selector==='.site-header')return {};const match=selector.match(/^\[data-gmt-widget="([^"]+)"\]$/);return match?nodes[match[1]]||null:null;},createComment(){return element('slot');}};
  const listeners={}; let fetches=0;
  const window={parent:{},GMT_APP_CONFIG:{portalApiEndpoint:'https://fixture.test'},setTimeout(fn){fn();},addEventListener(name,fn){listeners[name]=fn;},dispatchEvent(){}};
  runInNewContext(source,{document,window,Event:class Event {constructor(type){this.type=type;}},fetch:async()=>{fetches++;return {ok:true,json:async()=>({theme:'heritage',pages})};},Number,Math});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(parent.children.map(node=>node.id),['public-reviews','other-content','public-services','public-gallery','public-contact']);
  assert.equal(typeof parent.onFocusOut,'function'); document.activeElement=null; parent.onFocusOut();
  assert.deepEqual(parent.children.map(node=>node.id),['public-contact','other-content','public-gallery','public-services','public-reviews']);
  assert.equal(nodes['public-services'].heading.textContent,'<test>');
  assert.equal(nodes['public-services'].style.values['--gmt-widget-width'],'80%');
  assert.equal(nodes['public-services'].dataset.gmtWidgetStyle,'outlined');
  assert.equal(document.documentElement.dataset.gmtTheme,'heritage');
  const draft=structuredClone(pages); draft['public-services'].heading='Unsaved';
  listeners['gmt-preview-appearance']({detail:{theme:'modern',pages:draft}});
  assert.equal(nodes['public-services'].heading.textContent,'Unsaved');
  draft['public-services'].heading='';
  listeners['gmt-preview-appearance']({detail:{theme:'modern',pages:draft}});
  assert.equal(nodes['public-services'].heading.textContent,'');
  assert.equal(fetches,1, 'draft preview does not save or fetch');
});
