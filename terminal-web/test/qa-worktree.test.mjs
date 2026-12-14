import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {JSDOM} from 'jsdom';

const source = readFileSync(new URL('../mini-more.js', import.meta.url), 'utf8');
function code(name) {
  const start = source.indexOf('  async function ' + name + '(') >= 0
    ? source.indexOf('  async function ' + name + '(') : source.indexOf('  function ' + name + '(');
  assert.ok(start >= 0);
  return source.slice(start, source.indexOf('\n  }', start) + 4);
}

test('dashboard uses scoped native Herdr worktrees and preserves partial failures', async () => {
  const read = vm.runInNewContext('(' + code('readNativeWorktreeDashboard') + ')', {URLSearchParams});
  const calls = [];
  const data = await read(async path => {
    calls.push(path);
    if (path.includes('herdr-sessions')) return {sessions: [
      {name:'off', running:false},
      {name:'unavailable', running:true, available:false},
      {name:'qa', running:true, available:true, workspaces:[
        {id:'herdr:qa:w1', cwd:'/repo', repo_root:'/repo'},
        {id:'herdr:qa:w2', cwd:'/repo/sub', repo_root:'/repo'},
        {id:'herdr:qa:w3', cwd:'/not-git', label:'scratch'},
      ]},
    ]};
    const query = new URL('https://test/' + path).searchParams;
    assert.equal(query.get('runtime_session'), 'qa');
    if (query.get('workspace_id') === 'herdr:qa:w3') throw new Error('HTTP 409');
    return {source:{repo_root:'/repo'}, worktrees:[{path:'/repo', branch:'main', open_workspace_id:'w1'}]};
  });
  assert.equal(calls.length, 3);
  assert.equal(data.worktrees.length, 1);
  assert.equal(data.errors.length, 2);
  assert.equal(data.worktrees[0].session, 'qa');
  assert.ok(calls.every(path => !path.includes('worktree-dashboard')));
});

test('native dashboard renders paths as text and marks unobserved workspaces', () => {
  const dom = new JSDOM('<div id="body"></div>');
  const ctx = {document:dom.window.document, worktreeBody:dom.window.document.querySelector('#body'), worktreeDashboardData:null};
  vm.runInNewContext(code('renderNativeWorktreeDashboard'), ctx);
  ctx.renderNativeWorktreeDashboard({worktrees:[{path:'<img src=x onerror=alert(1)>',session:'qa',branch:'main'}],errors:[{session:'qa',workspace:'scratch',message:'HTTP 409'}]});
  assert.equal(ctx.worktreeBody.querySelector('img'), null);
  assert.match(ctx.worktreeBody.textContent, /HTTP 409/);
  assert.match(ctx.worktreeBody.textContent, /未打开/);
  assert.equal(ctx.worktreeBody.querySelectorAll('[data-wt-copy]').length, 2);
  dom.window.close();
});
