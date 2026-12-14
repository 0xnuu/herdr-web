import { byId, setText } from '../core/dom.js';
import { createAgent, createWorkspace } from './actions.js';

const dialog = byId('create-dialog');
const form = byId('create-form');
const title = byId('create-title');
const cwd = byId('create-cwd');
const label = byId('create-label');
const backend = byId('create-backend');
const backendRow = byId('create-backend-row');
const status = byId('create-status');
const submit = byId('create-submit');
let mode = 'agent';
let completedCallback = () => {};

function defaultCwd() {
  try { return localStorage.getItem('remote-code.cwd') || ''; }
  catch { return ''; }
}

export function openCreateDialog(nextMode = 'agent') {
  mode = nextMode === 'workspace' ? 'workspace' : 'agent';
  setText(title, mode === 'workspace' ? '创建工作区' : '创建 Agent');
  setText(submit, mode === 'workspace' ? '创建工作区' : '创建 Agent');
  backendRow.hidden = mode === 'workspace';
  cwd.value = defaultCwd();
  label.value = '';
  status.textContent = '';
  status.dataset.state = '';
  dialog.showModal();
  label.focus();
}

export function initCreateDialog({ onCompleted }) {
  completedCallback = onCompleted || completedCallback;
  byId('new-agent')?.addEventListener('click', () => openCreateDialog('agent'));
  byId('empty-new-agent')?.addEventListener('click', () => openCreateDialog('agent'));
  byId('new-workspace')?.addEventListener('click', () => openCreateDialog('workspace'));
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (event.submitter?.value === 'cancel') {
      dialog.close();
      return;
    }
    const payload = { cwd: cwd.value.trim(), label: label.value.trim() };
    if (!payload.cwd || !payload.label) return;
    submit.disabled = true;
    status.dataset.state = '';
    setText(status, mode === 'workspace' ? '正在创建 Herdr 工作区' : '正在创建 Herdr Agent');
    try {
      try { localStorage.setItem('remote-code.cwd', payload.cwd); } catch {}
      const result = mode === 'workspace'
        ? await createWorkspace(payload)
        : await createAgent({ ...payload, command: backend.value, backend: backend.value });
      dialog.close();
      document.dispatchEvent(new CustomEvent('app:toast', { detail: { message: mode === 'workspace' ? '工作区已创建' : 'Agent 已创建' } }));
      await completedCallback(result, mode);
    } catch (error) {
      status.dataset.state = 'error';
      setText(status, error?.message || 'Network Error: Herdr create failed');
    } finally {
      submit.disabled = false;
    }
  });
}
