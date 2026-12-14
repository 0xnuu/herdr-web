import { byId, setText } from './dom.js';
import { runtimeStore } from './store.js';

const panels = Object.freeze({
  agent: byId('agent-panel'),
  files: byId('files-panel'),
  terminal: byId('terminal-panel'),
  system: byId('system-panel'),
});

const titles = Object.freeze({
  agent: 'Agent',
  files: 'Files',
  terminal: 'Terminal',
  system: 'System',
});

export function activatePanel(name) {
  if (!panels[name]) return;
  for (const [key, panel] of Object.entries(panels)) {
    const active = key === name;
    panel.hidden = !active;
    panel.classList.toggle('is-active', active);
  }
  for (const button of document.querySelectorAll('[data-panel]')) {
    const active = button.dataset.panel === name;
    button.classList.toggle('is-active', active);
    if (button.getAttribute('role') === 'tab') button.setAttribute('aria-selected', String(active));
  }
  document.title = `Mini · ${titles[name] || name}`;
  runtimeStore.setState({ activePanel: name });
  document.dispatchEvent(new CustomEvent('app:panel', { detail: { name } }));
}

export function initShell() {
  for (const button of document.querySelectorAll('[data-panel]')) {
    button.addEventListener('click', () => activatePanel(button.dataset.panel));
  }
  activatePanel(runtimeStore.getState().activePanel || 'agent');
}

export function updateConnection({ connected, error, lastSnapshotAt }) {
  const ready = connected && !error;
  const dot = byId('connection-dot');
  if (dot) dot.dataset.state = ready ? 'ready' : (error ? 'error' : '');
  setText(byId('connection-label'), ready ? '已连接' : (error ? 'Network Error' : '连接中'));
  setText(byId('connection-age'), lastSnapshotAt ? new Date(lastSnapshotAt).toLocaleTimeString() : '等待快照');
}

export function initToast() {
  const toast = byId('toast');
  let timer = 0;
  document.addEventListener('app:toast', event => {
    clearTimeout(timer);
    toast.textContent = String(event.detail?.message || '完成');
    toast.dataset.state = event.detail?.error ? 'error' : 'ready';
    toast.hidden = false;
    timer = setTimeout(() => { toast.hidden = true; }, 4_000);
  });
}

export function toast(message, error = false) {
  document.dispatchEvent(new CustomEvent('app:toast', { detail: { message, error } }));
}
