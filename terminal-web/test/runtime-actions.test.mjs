import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  assertHerdrPaneId,
  createAgent,
  createWorkspace,
  createWorktree,
  listWorktrees,
  moveWorkspaceBlock,
  openWorktree,
  rawTerminalUrl,
  renameWorkspace,
} from '../src/runtime/actions.js';

function response(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
}

test('live transcript growth keeps the previous-question reading position stable', () => {
  const source = readFileSync(new URL('../mini-agent.js', import.meta.url), 'utf8');
  const start = source.indexOf('  function transcriptScrollTopAfterRender(');
  const end = source.indexOf('\n  }', start);

  assert.ok(start > 0 && end > start, 'scroll preservation helper must exist');
  const calculate = Function(`return (${source.slice(start + 2, end + 4)})`)();
  assert.equal(calculate(false, 640, 2000, 2400), 640,
    'normal live growth below the viewport must not push the reader');
  assert.equal(calculate(true, 640, 2000, 2400), 1040,
    'prepending older history must preserve the visible content anchor');
});

test('composer model label keeps the complete live Codex model tier', () => {
  const source = readFileSync(new URL('../mini-agent.js', import.meta.url), 'utf8');
  const start = source.indexOf('  function formatModelLabel(');
  const end = source.indexOf('\n  }', start);

  assert.ok(start > 0 && end > start, 'model label helper must exist');
  const format = Function(`return (${source.slice(start + 2, end + 4)})`)();
  assert.equal(
    format({ model: 'gpt-5.6-sol', reasoning_effort: 'ultra' }, 'codex'),
    'gpt-5.6-sol ultra',
  );
  assert.equal(
    format({ model_alias: 'gpt-5.6-sol ultra', reasoning_effort: 'ultra' }, 'codex'),
    'gpt-5.6-sol ultra',
  );
  assert.equal(
    format({ model: 'gpt-5.6-sol-super-long-variant-name', reasoning_effort: 'ultra' }, 'codex'),
    'gpt-5.6-sol-super-long-variant-name ultra',
    'the footer data must not be irreversibly truncated in JavaScript',
  );
});

test('classic Agent dialog also uses the atomic pane endpoint', () => {
  const source = readFileSync(new URL('../mini-agent.js', import.meta.url), 'utf8');
  const start = source.indexOf('async function confirmCreate()');
  const end = source.indexOf('function openRenameDialog', start);
  const confirmCreate = source.slice(start, end);

  assert.ok(start > 0 && end > start);
  assert.equal((confirmCreate.match(/rtFetch\('\/workspaces'/g) || []).length, 1);
  assert.match(confirmCreate, /workspace_id:\s*workspaceId\s*\|\|\s*null/);
  assert.match(confirmCreate, /label,[\s\S]*?request_id: requestId/);
  assert.doesNotMatch(confirmCreate, /createdWorkspace/);
});

test('classic Agent creation uses the guarded local pane navigation path', () => {
  const source = readFileSync(new URL('../mini-agent.js', import.meta.url), 'utf8');
  const start = source.indexOf('async function confirmCreate()');
  const end = source.indexOf('function openRenameDialog', start);
  const confirmCreate = source.slice(start, end);
  assert.match(confirmCreate, /selectHerdrPane\(\{ \.\.\.pane/);
  assert.doesNotMatch(confirmCreate, /await refreshClaude|await loadTranscriptQuiet|method: 'PATCH'/);
});

test('Herdr +Agent uses atomic pane creation before select', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const replies = [
    { id: 'herdr:remote-code:p2', workspace_id: 'w1', backend: 'codex' },
    { ok: true },
  ];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), body: options.body ? JSON.parse(options.body) : null });
    return response(replies.shift());
  };
  try {
    const result = await createAgent({ cwd: '/Users/dev/workspace/repos/example', label: 'example', command: 'codex', backend: 'codex' });
    assert.equal(result.pane.id, 'herdr:remote-code:p2');
    assert.deepEqual(calls.map(call => call.url), [
      '/files-api/term/runtime/panes',
      '/files-api/term/runtime/select',
    ]);
    assert.deepEqual(calls[0].body, {
      runtime: 'herdr', workspace_id: null, command: 'codex',
      cwd: '/Users/dev/workspace/repos/example', label: 'example',
    });
    assert.equal(result.selection_error, '');
    assert.ok(calls.every(call => call.body?.runtime !== 'tmux'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Agent creation stays successful when only automatic selection fails', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), body: options.body ? JSON.parse(options.body) : null });
    if (calls.length === 1) {
      return response({ id: 'herdr:remote-code:p9', workspace_id: 'w9', backend: 'codex' });
    }
    return response({ detail: { message: 'Network Error: select unavailable' } }, 503);
  };
  try {
    const result = await createAgent({ cwd: '/Users/dev/workspace/repos/example', label: 'example', command: 'codex' });
    assert.equal(result.pane.id, 'herdr:remote-code:p9');
    assert.match(result.selection_error, /select unavailable/);
    assert.deepEqual(calls.map(call => call.url), [
      '/files-api/term/runtime/panes',
      '/files-api/term/runtime/select',
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Herdr +Workspace creates only a workspace', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), body: JSON.parse(options.body) });
    return response({ id: 'w2', runtime: 'herdr' });
  };
  try {
    await createWorkspace({ cwd: '/Users/dev/workspace/repos/example', label: 'example' });
    assert.deepEqual(calls.map(call => call.url), ['/files-api/term/runtime/workspaces']);
    assert.equal(calls[0].body.runtime, 'herdr');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('native worktree actions keep exact Workspace and named Session scope', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null });
    return response({ type: 'ok' });
  };
  try {
    await listWorktrees({ workspaceId: 'w7', runtimeSession: 'default' });
    await createWorktree({
      workspaceId: 'w7', runtimeSession: 'default', branch: 'fix/web', base: 'main',
      path: '/Users/dev/workspace/worktrees/example-web', label: 'example-web',
    });
    await openWorktree({
      workspaceId: 'w7', runtimeSession: 'default',
      path: '/Users/dev/workspace/worktrees/example-open', label: 'example-open',
    });
    assert.match(calls[0].url, /^\/files-api\/term\/runtime\/worktrees\?/);
    const listQuery = new URLSearchParams(calls[0].url.split('?')[1]);
    assert.equal(listQuery.get('runtime'), 'herdr');
    assert.equal(listQuery.get('runtime_session'), 'default');
    assert.equal(listQuery.get('workspace_id'), 'w7');
    assert.deepEqual(calls[1], {
      url: '/files-api/term/runtime/worktrees',
      method: 'POST',
      body: {
        runtime: 'herdr', runtime_session: 'default', workspace_id: 'w7',
        branch: 'fix/web', base: 'main',
        path: '/Users/dev/workspace/worktrees/example-web', label: 'example-web',
      },
    });
    assert.deepEqual(calls[2], {
      url: '/files-api/term/runtime/worktrees/open',
      method: 'POST',
      body: {
        runtime: 'herdr', runtime_session: 'default', workspace_id: 'w7',
        path: '/Users/dev/workspace/worktrees/example-open', label: 'example-open',
      },
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('native workspace block reorder keeps exact order and named Session scope', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method, body: JSON.parse(options.body) });
    return response({ type: 'workspace_reordered', workspace_ids: ['w2', 'w3', 'w1'] });
  };
  try {
    await moveWorkspaceBlock({
      workspaceIds: ['w2', 'w3'],
      beforeWorkspaceId: 'w1',
      runtimeSession: 'remote-code',
    });
    assert.deepEqual(calls, [{
      url: '/files-api/term/runtime/workspaces/move-block',
      method: 'POST',
      body: {
        runtime: 'herdr',
        runtime_session: 'remote-code',
        workspace_ids: ['w2', 'w3'],
        before_workspace_id: 'w1',
      },
    }]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('workspace rename stays on the Herdr Runtime endpoint', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({url: String(url), method: options.method, body: JSON.parse(options.body)});
    return response({id: 'w2', label: 'renamed'});
  };
  try {
    await renameWorkspace('w2', 'renamed');
    assert.deepEqual(calls, [{
      url: '/files-api/term/runtime/workspaces',
      method: 'PATCH',
      body: {runtime: 'herdr', workspace_id: 'w2', label: 'renamed'},
    }]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('unavailable stops after first failed Herdr request', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async url => {
    calls.push(String(url));
    return response({ detail: { code: 'herdr_socket_unavailable', message: 'Network Error: Herdr Runtime unavailable' } }, 503);
  };
  try {
    await assert.rejects(createAgent({ cwd: '/Users/dev', label: 'home', command: 'codex' }), /Network Error/);
    assert.deepEqual(calls, ['/files-api/term/runtime/panes']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('non-Herdr identities are rejected before network or terminal navigation', () => {
  for (const id of ['', '%7', 'other:default:p1']) assert.throws(() => assertHerdrPaneId(id), /Network Error/);
  assert.equal(assertHerdrPaneId('herdr:remote-code:p1'), 'herdr:remote-code:p1');
  assert.equal(rawTerminalUrl('herdr:remote-code:p1'), '/terminal-v2?pane=herdr%3Aremote-code%3Ap1');
});
