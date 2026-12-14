import { apiFetch } from '../core/api.js';
import { API_PREFIX } from '../core/config.js';
import { findSystemShellPane, SYSTEM_WORKSPACE_LABEL } from './backend-panel.js';

const JSON_HEADERS = Object.freeze({ 'content-type': 'application/json' });
const runtimePath = suffix => `${API_PREFIX}/term/runtime${suffix}`;

export function assertHerdrPaneId(paneId) {
  const value = String(paneId || '').trim();
  if (!/^herdr:[^:]+:[^\s]+$/.test(value) && !/^core:core:t[0-9a-z]+$/.test(value)) throw new Error('Network Error: invalid Herdr Agent identity');
  return value;
}

function json(method, body) {
  return { method, headers: JSON_HEADERS, body: JSON.stringify(body) };
}

export function snapshot() {
  return apiFetch(runtimePath('/snapshot'));
}

export function health() {
  return apiFetch(runtimePath('/health'));
}

export function terminalStatus() {
  return apiFetch(runtimePath('/terminal/status'));
}

export function selectPane(paneId, backend = 'unknown') {
  return apiFetch(runtimePath('/select'), json('POST', { pane_id: assertHerdrPaneId(paneId), backend }));
}

export function readPane(paneId, { source = 'recent_unwrapped', lines = 160 } = {}) {
  const id = encodeURIComponent(assertHerdrPaneId(paneId));
  return apiFetch(runtimePath(`/panes/${id}?source=${encodeURIComponent(source)}&lines=${Math.max(1, Math.min(1000, Number(lines) || 160))}`));
}

export function readTranscript(paneId, { cursor = '', limit = 160 } = {}) {
  const id = encodeURIComponent(assertHerdrPaneId(paneId));
  const query = new URLSearchParams({ limit: String(Math.max(1, Math.min(300, Number(limit) || 160))) });
  if (cursor) query.set('cursor', cursor);
  return apiFetch(runtimePath(`/panes/${id}/transcript?${query}`));
}

export function sendText(paneId, text, submit = true) {
  return apiFetch(runtimePath('/send'), json('POST', {
    pane_id: assertHerdrPaneId(paneId),
    text: String(text || ''),
    submit: Boolean(submit),
  }));
}

export function sendKeys(paneId, keys) {
  return apiFetch(runtimePath('/keys'), json('POST', {
    pane_id: assertHerdrPaneId(paneId),
    keys: Array.isArray(keys) ? keys.map(String) : [],
  }));
}

export function interrupt(paneId) {
  return apiFetch(runtimePath('/interrupt'), json('POST', { pane_id: assertHerdrPaneId(paneId) }));
}

export function scroll(paneId, direction, amount = 1) {
  return apiFetch(runtimePath('/scroll'), json('POST', {
    pane_id: assertHerdrPaneId(paneId),
    direction: String(direction || 'down'),
    amount: Math.max(1, Math.min(200, Number(amount) || 1)),
  }));
}

export function createWorkspace({ cwd, label }) {
  return apiFetch(runtimePath('/workspaces'), json('POST', {
    runtime: 'herdr',
    cwd: String(cwd || ''),
    label: String(label || ''),
  }));
}

export function moveWorkspaceBlock({ workspaceIds, beforeWorkspaceId = null, runtimeSession }) {
  return apiFetch(runtimePath('/workspaces/move-block'), json('POST', {
    runtime: runtimeSession === 'core' ? 'core' : 'herdr',
    runtime_session: String(runtimeSession || ''),
    workspace_ids: Array.isArray(workspaceIds) ? workspaceIds.map(String) : [],
    before_workspace_id: beforeWorkspaceId == null ? null : String(beforeWorkspaceId),
  }));
}

export function listWorktrees({ workspaceId, runtimeSession }) {
  const query = new URLSearchParams({
    runtime: 'herdr',
    workspace_id: String(workspaceId || ''),
  });
  if (runtimeSession) query.set('runtime_session', String(runtimeSession));
  return apiFetch(runtimePath(`/worktrees?${query}`));
}

export function createWorktree({ workspaceId, runtimeSession, branch, base, path, label }) {
  return apiFetch(runtimePath('/worktrees'), json('POST', {
    runtime: runtimeSession === 'core' ? 'core' : 'herdr',
    runtime_session: String(runtimeSession || ''),
    workspace_id: String(workspaceId || ''),
    branch: String(branch || ''),
    base: String(base || ''),
    path: String(path || ''),
    label: String(label || ''),
  }));
}

export function openWorktree({ workspaceId, runtimeSession, path, label }) {
  return apiFetch(runtimePath('/worktrees/open'), json('POST', {
    runtime: runtimeSession === 'core' ? 'core' : 'herdr',
    runtime_session: String(runtimeSession || ''),
    workspace_id: String(workspaceId || ''),
    path: String(path || ''),
    label: String(label || ''),
  }));
}

/** Fixed system shell workspace for Terminal tab (label = system). */
export const SYSTEM_SHELL_CWD = '';

async function resolveSystemShellCwd() {
  try {
    const response = await fetch('/files-api/ping', { cache: 'no-store' });
    if (!response.ok) return SYSTEM_SHELL_CWD;
    const data = await response.json();
    if (data && data.file_root) return String(data.file_root);
  } catch (_) {}
  return SYSTEM_SHELL_CWD;
}

export async function ensureSystemShell(snapshot) {
  const existing = findSystemShellPane(snapshot);
  if (existing?.id) {
    assertHerdrPaneId(existing.id);
    return existing;
  }
  const cwd = await resolveSystemShellCwd();
  const workspace = await createWorkspace({
    cwd,
    label: SYSTEM_WORKSPACE_LABEL,
  });
  const rootId = String(workspace?.root_pane_id || '').trim();
  if (rootId) {
    assertHerdrPaneId(rootId);
    return {
      id: rootId,
      label: 'system',
      workspace_id: workspace.id,
      cwd: workspace.cwd || cwd,
      backend: 'shell',
    };
  }
  throw new Error('Network Error: system shell workspace missing root pane');
}

export async function createAgent({ cwd, label, command, backend }) {
  const pane = await apiFetch(runtimePath('/panes'), json('POST', {
    runtime: 'herdr',
    workspace_id: null,
    command: String(command || backend || 'codex'),
    cwd: String(cwd || ''),
    label: String(label || ''),
  }));
  assertHerdrPaneId(pane?.id);
  let selectionError = '';
  try {
    await selectPane(pane.id, pane.backend || backend || 'unknown');
  } catch (error) {
    selectionError = String(error?.message || 'Network Error');
  }
  return {
    workspace: { id: pane.workspace_id, cwd: String(cwd || ''), label: String(label || '') },
    pane,
    selection_error: selectionError,
  };
}

export function renamePane(paneId, label) {
  return apiFetch(runtimePath(`/panes/${encodeURIComponent(assertHerdrPaneId(paneId))}`), json('PATCH', {
    label: String(label || ''),
  }));
}

export function suggestPaneName(paneId) {
  return apiFetch(runtimePath(`/panes/${encodeURIComponent(assertHerdrPaneId(paneId))}/suggest-name`), json('POST', { apply: true }));
}

export function closePane(paneId) {
  return apiFetch(runtimePath(`/panes/${encodeURIComponent(assertHerdrPaneId(paneId))}`), { method: 'DELETE' });
}

export function renameWorkspace(workspaceId, label) {
  return apiFetch(runtimePath('/workspaces'), json('PATCH', {
    runtime: 'herdr', workspace_id: String(workspaceId || ''), label: String(label || ''),
  }));
}

export function closeWorkspace(workspaceId) {
  return apiFetch(runtimePath('/workspaces'), json('DELETE', {
    runtime: 'herdr', workspace_id: String(workspaceId || ''),
  }));
}

export async function uploadAttachment(paneId, file) {
  const form = new FormData();
  form.append('file', file, file.name);
  return apiFetch(runtimePath(`/panes/${encodeURIComponent(assertHerdrPaneId(paneId))}/attachments`), {
    method: 'POST', body: form, timeoutMs: 60_000,
  });
}

export function rawTerminalUrl(paneId) {
  return `/terminal-v2?pane=${encodeURIComponent(assertHerdrPaneId(paneId))}`;
}
