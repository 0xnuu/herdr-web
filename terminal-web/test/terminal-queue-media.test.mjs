import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import { JSDOM } from 'jsdom';
const source=readFileSync(new URL('../mini-terminal.js',import.meta.url),'utf8');
const html=readFileSync(new URL('../mini.html',import.meta.url),'utf8');
function setup() {
 const dom=new JSDOM(html,{url:'http://localhost/mini'});
 const q={id:'q',status:'infrastructure_blocked',dispatch_reason:'session_file_replaced',items:[],counts:{}};
 const writes=[], deleted=[];
 const context=vm.createContext({document:dom.window.document,window:dom.window,Map,Array,FormData:dom.window.FormData,
  herdrTermConnectedPaneId:'herdr:remote-code:w1:p1',
  setTimeout:()=>0,clearTimeout(){},termToast(){},URL:{revokeObjectURL(){}},
  terminalPasteFetchJson:async (path,opts)=>{deleted.push(path);return {ok:true};},
  fetch:async (url,opts={})=>{
   if(opts.method==='POST'){const body=JSON.parse(opts.body);writes.push(body);q.items.push({id:String(q.items.length+1),status:'waiting',raw_text:body.items[0]});q.counts.waiting=q.items.length;}
   return {ok:true,json:async()=>({queue:q})};
  }});
 vm.runInContext(source.slice(source.indexOf('  var TERM_QUEUE_URL'),source.indexOf('  function sendTerminalShortcut')),context);
 context.termQueue.target={id:'herdr:remote-code:w1:p1',backend:'codex',label:'test'};context.termQueue.open=true;
 return {dom,context,q,writes,deleted};
}
test('Core terminal does not offer an automatic queue',()=>{
 const f=setup();f.context.herdrTermConnectedPaneId='core:core:t1';
 f.context.renderTermQueueBadge();
 assert.equal(f.dom.window.document.querySelector('#term-queue-btn').disabled,true);
 f.dom.window.close();
});
test('blocked queue accepts consecutive drafts and displays pending badges without a false Codex warning',async()=>{
 const f=setup(), input=f.dom.window.document.querySelector('#term-queue-input');
 for(const text of ['first','second']){input.value=text;await f.context.addTermQueueTask();assert.equal(input.value,'');}
 assert.equal(f.writes.length,2);assert.equal(f.q.items.length,2);
 assert.equal(f.dom.window.document.querySelector('#term-queue-btn').getAttribute('data-queue-count'),'2');
 assert.equal(f.dom.window.document.querySelector('#tb-toggle').getAttribute('data-queue-count'),'2');
 assert.doesNotMatch(f.dom.window.document.querySelector('#term-queue-status').textContent,/unknown/);
 assert.match(f.dom.window.document.querySelector('#term-queue-status').textContent,/文件身份/);
 f.dom.window.close();
});
test('image-only queue task includes durable paths; failed enqueue retains the image draft',async()=>{
 const f=setup(), state=f.context.termMediaState('queue');
 state.images.push({name:'a.png',path:'/private/images/a.png',preview:'blob:qa',serverName:'a.png'});
 f.context.renderTermMedia('queue');
 f.context.fetch=async()=>({ok:false,status:503,json:async()=>({detail:'offline'})});
 await f.context.addTermQueueTask();assert.equal(state.images.length,1);
 let body;f.context.fetch=async(url,opts={})=>{if(opts.body)body=JSON.parse(opts.body);return {ok:true,json:async()=>({queue:f.q})};};
 await f.context.addTermQueueTask();assert.match(body.items[0],/\/private\/images\/a.png/);assert.equal(state.images.length,0);
 f.dom.window.close();
});
test('remove deletes only the selected uploaded image and different pane drafts remain separate',async()=>{
 const f=setup(), state=f.context.termMediaState('queue');
 state.images.push({name:'a.png',path:'/private/a.png',preview:'blob:a',serverName:'a.png'},{name:'b.png',path:'/private/b.png',preview:'blob:b',serverName:'b.png'});
 f.context.renderTermMedia('queue');f.dom.window.document.querySelector('#term-queue-images button').click();
 await new Promise(r=>setImmediate(r));
 assert.deepEqual(f.deleted,['/files-api/prompt-artifacts/images/a.png']);assert.equal(state.images[0].name,'b.png');
 f.context.termQueue.target={id:'other'};assert.equal(f.context.termMediaState('queue').images.length,0);
 f.dom.window.close();
});
