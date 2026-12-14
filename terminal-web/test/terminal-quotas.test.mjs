import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
const source=readFileSync(new URL('../mini-more.js',import.meta.url),'utf8');
const html=readFileSync(new URL('../mini.html',import.meta.url),'utf8');
const code=source.slice(source.indexOf('  function normalizeTerminalQuotas'),source.indexOf('  function renderTerminalQuotas'));
const ctx=vm.createContext({});vm.runInContext(code,ctx);
test('quota windows are remaining percentages, not historical token counts',()=>{
 const data=ctx.normalizeTerminalQuotas([{provider:'codex',name:'Codex',windows:[{name:'5h',used:23.5,resetsAt:'2026-10-01T12:00:00Z'},{name:'week',used:100},{name:'invalid',used:null}]}]);
 assert.equal(data[0].windows[0].remaining,76.5);assert.equal(data[0].windows[1].remaining,0);assert.equal(data[0].windows.length,2);
 assert.match(ctx.terminalQuotaSummary(data[0]),/剩余 76.5%/);
 assert.equal(data.find(x=>x.provider==='opencode').missing,true);
 assert.match(ctx.terminalQuotaSummary(data.find(x=>x.provider==='opencode')),/服务商/);
});
test('stale and failed upstream quotas never masquerade as current remaining balances',()=>{
 for(const extra of [{asOf:'2026-09-30T00:00:00Z'},{error:'provider error'}]){
  const row=ctx.normalizeTerminalQuotas([{provider:'grok',windows:[{name:'week',used:5}],balance:'$999',...extra}])[0];
  assert.equal(row.windows.length,0);assert.equal(row.balance,'');assert.match(ctx.terminalQuotaSummary(row),/暂不可获取/);
 }
 assert.throws(()=>ctx.normalizeTerminalQuotas({}),/Invalid/);
});
test('terminal owns compact quota entry and old per-tool query buttons are removed',()=>{
 assert.match(html,/id="term-quota-strip"/);assert.match(html,/id="term-quota-panel"/);
 assert.doesNotMatch(html,/id="btn-(claude|codex)-usage"/);
 assert.match(source,/fetch\(API \+ '\/usage\/quotas'/);
});
test('current model selects its CLI billing pool and hides unrelated providers',()=>{
 const rows=ctx.normalizeTerminalQuotas([
  {provider:'codex',account:'a',windows:[{name:'week',used:70}]},
  {provider:'grok',windows:[{name:'week',used:10}]},
  {provider:'cursor',windows:[{name:'Other Models',used:20},{name:'Cursor Models',used:30},{name:'Total',used:40}]}
 ]);
 const codex=ctx.selectTerminalQuota(rows,{backend:'codex',model:'gpt-6-astra',account:'a'});
 assert.equal(codex.label,'gpt-6-astra');assert.equal(codex.rows.length,1);assert.equal(codex.rows[0].provider,'codex');
 const grok=ctx.selectTerminalQuota(rows,{backend:'grok',model:'grok-4'});
 assert.equal(grok.rows[0].provider,'grok');
 const cursor=ctx.selectTerminalQuota(rows,{backend:'cursor',model:'gpt-6'});
 assert.equal(cursor.rows[0].provider,'cursor');assert.equal(cursor.rows[0].windows.length,2);
 assert.equal(cursor.rows[0].windows[0].name,'Other Models');
 assert.equal(ctx.selectTerminalQuota(rows,{backend:'opencode',model:'gpt-6'}).rows.length,0);
 assert.equal(ctx.selectTerminalQuota(rows,{backend:'opencode',provider:'openai',model:'gpt-6'}).rows.length,0);
 assert.equal(ctx.selectTerminalQuota(rows,{}).rows.length,0);
 assert.equal(ctx.selectTerminalQuota([...rows,rows[0]],{backend:'codex',model:'gpt-6',account:'a'}).rows.length,0);
});
test('model-specific windows do not leak another model allowance',()=>{
 const rows=ctx.normalizeTerminalQuotas([{provider:'claude',windows:[{name:'All models',used:20},{name:'Sonnet',used:30},{name:'Opus',used:99}]}]);
 const selected=ctx.selectTerminalQuota(rows,{backend:'claude',model:'claude-sonnet-4'});
 assert.equal(selected.rows[0].windows.length,2);
 assert.equal(selected.rows[0].windows.some(w=>w.name==='Opus'),false);
});

test('Codex quota binds the current local login and never guesses from duplicate accounts',()=>{
 const rows=ctx.normalizeTerminalQuotas([{provider:'codex',account:'a',windows:[{name:'week',used:20}]},{provider:'codex',account:'b',windows:[{name:'week',used:90}]}]);
 assert.equal(ctx.selectTerminalQuota(rows,{backend:'codex',model:'gpt-6',account:'b'}).rows[0].windows[0].remaining,10);
 assert.equal(ctx.selectTerminalQuota(rows,{backend:'codex',model:'gpt-6'}).rows.length,0);
 assert.equal(ctx.selectTerminalQuota(rows,{backend:'codex',model:'gpt-6',account:'c'}).rows.length,0);
});

test('Codex routed models use their explicit gateway provider instead of the Codex account',()=>{
 const rows=ctx.normalizeTerminalQuotas([{provider:'codex',account:'a',windows:[{name:'week',used:95}]},{provider:'grok',windows:[{name:'week',used:10}]},{provider:'deepseek',balance:'100'}]);
 assert.equal(ctx.selectTerminalQuota(rows,{backend:'codex',model:'grok/grok-4.7-build-fast',account:'a'}).rows[0].provider,'grok');
 assert.equal(ctx.selectTerminalQuota(rows,{backend:'codex',model:'deepseek/deepseek-v4',account:'a'}).rows[0].provider,'deepseek');
});
