import { byId, setText } from '../core/dom.js';
import { activatePanel } from '../core/shell.js';
import { runtimeStore } from '../core/store.js';
import { closePane, closeWorkspace, renamePane, renameWorkspace, selectPane, suggestPaneName } from './actions.js';
import { groupPanesByWorkspace, herdrRuntime, paneLabel, paneState } from './backend-panel.js';
import { openAgentInTerminal } from './terminal-panel.js';

const elements = {
  panel: byId('agent-panel'),
  list: byId('workspace-list'),
  count: byId('workspace-count'),
  error: byId('runtime-error'),
  title: byId('agent-title'),
  meta: byId('agent-meta'),
  state: byId('agent-state-dot'),
  rename: byId('rename-agent'),
  suggest: byId('suggest-agent-name'),
  terminal: byId('open-terminal'),
  close: byId('close-agent'),
  back: byId('agent-back'),
};

let selectedPane = null;
let selectionCallback = () => {};
let refreshCallback = () => {};

function isMobileLayout() {
  return window.matchMedia('(max-width: 899px)').matches;
}

function setDetailOpen(open) {
  runtimeStore.setState({ agentDetailOpen: Boolean(open) });
  elements.panel?.classList.toggle('is-detail', Boolean(open));
}

function actionButton(label, title, handler, danger = false) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `icon-button${danger ? ' danger' : ''}`;
  button.setAttribute('aria-label', label);
  button.title = label;
  button.textContent = title;
  button.addEventListener('click', event => {
    event.stopPropagation();
    handler();
  });
  return button;
}

function statusDot(state) {
  const dot = document.createElement('span');
  dot.className = 'agent-state-dot';
  dot.dataset.state = ['idle', 'done'].includes(state) ? 'ready' : (state === 'blocked' ? 'error' : 'working');
  dot.setAttribute('aria-hidden', 'true');
  return dot;
}

function renderAgent(pane) {
  const button = document.createElement('button');
  const state = paneState(pane);
  button.type = 'button';
  button.className = `agent-row${selectedPane?.id === pane.id ? ' is-selected' : ''}`;
  button.dataset.paneId = pane.id;
  button.setAttribute('aria-label', `选择 Agent：${paneLabel(pane)}`);
  button.append(statusDot(state));

  const copy = document.createElement('span');
  copy.className = 'agent-row-copy';
  const title = document.createElement('strong');
  title.textContent = paneLabel(pane);
  const detail = document.createElement('span');
  detail.textContent = `${state} · ${pane.cwd || 'cwd unknown'}`;
  copy.append(title, detail);
  button.append(copy);

  const badge = document.createElement('span');
  badge.className = 'agent-backend';
  badge.textContent = pane.backend || 'agent';
  button.append(badge);
  button.addEventListener('click', () => choosePane(pane));
  return button;
}

function renderWorkspace(group) {
  const section = document.createElement('section');
  section.className = 'workspace-group';
  section.dataset.workspaceId = group.id;
  const heading = document.createElement('header');
  heading.className = 'workspace-heading';
  const copy = document.createElement('div');
  const title = document.createElement('strong');
  title.textContent = group.label;
  const detail = document.createElement('span');
  detail.textContent = `${group.panes.length} Agent · ${group.cwd || group.id}`;
  copy.append(title, detail);
  heading.append(copy);
  heading.append(actionButton(`重命名工作区 ${group.label}`, '✎', async () => {
    const value = prompt('工作区名称', group.label);
    if (!value?.trim() || value.trim() === group.label) return;
    await runAction(() => renameWorkspace(group.id, value.trim()), '工作区名称已更新');
  }));
  heading.append(actionButton(`关闭工作区 ${group.label}`, '×', async () => {
    if (!confirm(`关闭工作区“${group.label}”及其中全部 Agent？此操作不可撤销。`)) return;
    await runAction(() => closeWorkspace(group.id), '工作区已关闭');
  }, true));
  section.append(heading);
  const agents = document.createElement('div');
  agents.className = 'workspace-agents';
  for (const pane of group.panes) agents.append(renderAgent(pane));
  section.append(agents);
  return section;
}

function renderEmpty(available) {
  const empty = document.createElement('div');
  empty.className = 'workspace-empty';
  const copy = document.createElement('div');
  const title = document.createElement('strong');
  title.textContent = available ? '还没有 Agent' : 'Herdr 暂时不可用';
  const message = document.createElement('p');
  message.textContent = available
    ? '使用 +Agent 创建工作区和 Agent，或使用 +W 先准备工作目录。'
    : 'Network Error。页面停留在 Herdr 目标，不会切换到其他 Runtime。';
  copy.append(title, message);
  if (available) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button button-primary';
    button.textContent = '创建 Agent';
    button.addEventListener('click', () => byId('new-agent')?.click());
    copy.append(button);
  }
  empty.append(copy);
  return empty;
}

function syncSelection(panes) {
  const selectedId = runtimeStore.getState().selectedPaneId;
  selectedPane = panes.find(pane => pane.id === selectedId) || null;
  const automaticallySelected = !selectedPane && panes.length > 0 && !isMobileLayout();
  if (automaticallySelected) selectedPane = panes[0];
  runtimeStore.setState({ selectedPaneId: selectedPane?.id || '' });
  setText(elements.title, selectedPane ? paneLabel(selectedPane) : '选择一个 Agent');
  setText(elements.meta, selectedPane
    ? `${selectedPane.backend || 'agent'} · ${selectedPane.status || 'unknown'} · ${selectedPane.cwd || ''}`
    : '从目录选择，或创建新的');
  elements.state.dataset.state = selectedPane ? (['idle', 'done'].includes(paneState(selectedPane)) ? 'ready' : 'working') : '';
  for (const button of [elements.rename, elements.suggest, elements.terminal, elements.close]) {
    if (button) button.disabled = !selectedPane;
  }
  if (automaticallySelected) {
    selectPane(selectedPane.id, selectedPane.backend).catch(error => {
      document.dispatchEvent(new CustomEvent('app:toast', { detail: { message: error?.message || 'Network Error', error: true } }));
    });
  }
  if (isMobileLayout()) {
    if (!selectedPane) setDetailOpen(false);
    else if (runtimeStore.getState().agentDetailOpen) setDetailOpen(true);
  } else {
    setDetailOpen(false);
  }
}

export async function choosePane(pane) {
  if (!pane?.id) return;
  await runAction(() => selectPane(pane.id, pane.backend), 'Agent 已选择', false);
  selectedPane = pane;
  runtimeStore.setState({ selectedPaneId: pane.id, attachments: [] });
  if (isMobileLayout()) setDetailOpen(true);
  selectionCallback(pane);
  renderWorkspaceSnapshot(runtimeStore.getState().snapshot);
}

async function runAction(action, successMessage, refresh = true) {
  try {
    await action();
    if (successMessage) document.dispatchEvent(new CustomEvent('app:toast', { detail: { message: successMessage } }));
    if (refresh) await refreshCallback();
  } catch (error) {
    document.dispatchEvent(new CustomEvent('app:toast', { detail: { message: error?.message || 'Network Error', error: true } }));
  }
}

export function renderWorkspaceSnapshot(snapshot) {
  const runtime = herdrRuntime(snapshot);
  const groups = groupPanesByWorkspace(snapshot);
  const panes = groups.flatMap(group => group.panes);
  syncSelection(panes);
  elements.list.replaceChildren();
  for (const group of groups) elements.list.append(renderWorkspace(group));
  if (!groups.length) elements.list.append(renderEmpty(runtime.health?.available === true));
  const workspaceWord = groups.length === 1 ? 'workspace' : 'workspaces';
  setText(elements.count, `${groups.length} ${workspaceWord} · ${panes.length} Agent`);
  const message = runtime.health?.available === false ? (runtime.health.message || 'Network Error: Herdr unavailable') : '';
  setText(elements.error, message);
  elements.error.hidden = !message;
  if (selectedPane) selectionCallback(selectedPane, { quiet: true });
}

export function initWorkspaceView({ onSelected, onRefresh }) {
  selectionCallback = onSelected || (() => {});
  refreshCallback = onRefresh || (() => {});
  elements.rename.addEventListener('click', async () => {
    if (!selectedPane) return;
    const value = prompt('Agent 名称', paneLabel(selectedPane));
    if (!value?.trim()) return;
    await runAction(() => renamePane(selectedPane.id, value.trim()), '显示名称已更新');
  });
  elements.suggest.addEventListener('click', () => selectedPane && runAction(() => suggestPaneName(selectedPane.id), 'Agent 已命名'));
  elements.terminal.addEventListener('click', () => {
    if (!selectedPane) return;
    if (openAgentInTerminal()) activatePanel('terminal');
  });
  elements.close.addEventListener('click', async () => {
    if (!selectedPane || !confirm(`关闭 Agent“${paneLabel(selectedPane)}”？此操作不可撤销。`)) return;
    await runAction(() => closePane(selectedPane.id), 'Agent 已关闭');
    if (isMobileLayout()) setDetailOpen(false);
  });
  elements.back?.addEventListener('click', () => setDetailOpen(false));
  byId('refresh-runtime')?.addEventListener('click', () => refreshCallback());
  window.addEventListener('resize', () => {
    if (!isMobileLayout()) setDetailOpen(false);
  });
}

export function currentPane() {
  return selectedPane;
}
