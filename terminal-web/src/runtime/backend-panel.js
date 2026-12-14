export function herdrRuntime(snapshot = {}) {
  const runtimes = Array.isArray(snapshot.runtimes) ? snapshot.runtimes : [];
  return runtimes.find(item => item?.runtime === 'herdr') || {
    runtime: 'herdr',
    runtime_session: 'remote-code',
    panes: [],
    health: { available: false, connected: false, mode: 'unavailable', message: 'Network Error: Herdr snapshot missing' },
  };
}

export const SYSTEM_WORKSPACE_LABEL = 'system';

export function isSystemWorkspaceLabel(label) {
  return String(label || '').trim().toLowerCase() === SYSTEM_WORKSPACE_LABEL;
}

export function groupPanesByWorkspace(snapshot = {}, { includeSystem = false } = {}) {
  const runtime = herdrRuntime(snapshot);
  const groups = new Map((runtime.workspaces || []).map(workspace => [String(workspace.id), {
    id: String(workspace.id),
    label: workspace.label || workspace.id,
    cwd: workspace.cwd || '',
    status: workspace.status || 'unknown',
    panes: [],
  }]));
  for (const pane of runtime.panes || []) {
    if (!String(pane?.id || '').startsWith('herdr:')) continue;
    const workspaceId = String(pane.workspace_id || 'unassigned');
    const group = groups.get(workspaceId) || {
      id: workspaceId,
      label: pane.workspace_label || workspaceId,
      cwd: pane.cwd || '',
      panes: [],
    };
    group.panes.push(pane);
    groups.set(workspaceId, group);
  }
  const list = [...groups.values()].sort((a, b) => a.label.localeCompare(b.label));
  if (includeSystem) return list;
  return list.filter(group => !isSystemWorkspaceLabel(group.label));
}

export function findSystemShellPane(snapshot = {}) {
  const groups = groupPanesByWorkspace(snapshot, { includeSystem: true });
  const system = groups.find(group => isSystemWorkspaceLabel(group.label));
  if (!system?.panes?.length) return null;
  return system.panes[0];
}

export function paneLabel(pane = {}) {
  return String(pane.label || pane.backend || pane.command || 'Agent');
}

export function paneState(pane = {}) {
  const state = String(pane.status || 'unknown').toLowerCase();
  return ['idle', 'working', 'blocked', 'done'].includes(state) ? state : 'unknown';
}
