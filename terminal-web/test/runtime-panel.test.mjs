import assert from 'node:assert/strict';
import test from 'node:test';

import {
  findSystemShellPane,
  groupPanesByWorkspace,
  herdrRuntime,
  paneLabel,
  paneState,
} from '../src/runtime/backend-panel.js';

const snapshot = {
  default_runtime: 'herdr',
  runtimes: [{
    runtime: 'herdr',
    runtime_session: 'remote-code',
    health: { available: true, connected: true, mode: 'socket' },
    workspaces: [
      { id: 'w1', label: 'core', cwd: '/tmp/core', status: 'working' },
      { id: 'sys', label: 'system', cwd: '/Users/dev', status: 'idle' },
    ],
    panes: [
      { id: 'herdr:remote-code:p1', workspace_id: 'w1', workspace_label: 'core', label: 'API', status: 'working' },
      { id: 'herdr:remote-code:p2', workspace_id: 'w1', workspace_label: 'core', backend: 'codex', status: 'idle' },
      { id: 'herdr:remote-code:shell', workspace_id: 'sys', workspace_label: 'system', label: 'shell', status: 'idle' },
    ],
  }],
};

test('view model exposes only Herdr runtime and groups stable pane ids', () => {
  assert.equal(herdrRuntime(snapshot).runtime_session, 'remote-code');
  const groups = groupPanesByWorkspace(snapshot);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].id, 'w1');
  assert.deepEqual(groups[0].panes.map(pane => pane.id), ['herdr:remote-code:p1', 'herdr:remote-code:p2']);
  assert.equal(paneLabel(groups[0].panes[0]), 'API');
  assert.equal(paneState(groups[0].panes[1]), 'idle');
});

test('system workspace is hidden from agent catalog but discoverable for terminal', () => {
  assert.equal(groupPanesByWorkspace(snapshot).some(group => group.label === 'system'), false);
  const shell = findSystemShellPane(snapshot);
  assert.equal(shell.id, 'herdr:remote-code:shell');
});

test('missing runtime becomes an explicit unavailable Herdr state', () => {
  const runtime = herdrRuntime({ runtimes: [] });
  assert.equal(runtime.runtime, 'herdr');
  assert.equal(runtime.health.available, false);
  assert.match(runtime.health.message, /Network Error/);
});
