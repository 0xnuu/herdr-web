import { byId, setText } from '../core/dom.js';
import { runtimeStore } from '../core/store.js';
import { interrupt, sendText, uploadAttachment } from './actions.js';

const form = byId('composer');
const prompt = byId('prompt');
const send = byId('send-prompt');
const stop = byId('interrupt-agent');
const input = byId('attachment-input');
const attachmentsRoot = byId('attachment-list');
const hint = byId('composer-hint');
let paneProvider = () => null;
let sentCallback = () => {};
const IME_GUARD_MS = 180;
const imeState = { active: false, endedAt: 0 };

function shouldDeferPromptKeydown(event, now = Date.now()) {
  const legacyCode = Number(event?.keyCode || event?.which || 0);
  if (event?.isComposing || imeState.active || legacyCode === 229) return true;
  if (event?.key !== 'Enter' && event?.key !== 'Tab') return false;
  return imeState.endedAt > 0
    && now - imeState.endedAt >= 0
    && now - imeState.endedAt < IME_GUARD_MS;
}

function shouldPreventPromptKeydownDefault(event, now = Date.now()) {
  if (!shouldDeferPromptKeydown(event, now)) return false;
  const legacyCode = Number(event?.keyCode || event?.which || 0);
  if (event?.isComposing || imeState.active || legacyCode === 229) return false;
  return event?.key === 'Enter' || event?.key === 'Tab';
}

function setBusy(busy) {
  const available = Boolean(paneProvider());
  prompt.disabled = busy || !available;
  send.disabled = busy || !available;
  input.disabled = busy || !available;
  stop.hidden = !busy;
  setText(hint, busy ? 'Agent 正在处理请求' : (available ? 'Herdr Runtime' : '请选择 Agent'));
}

function resizePrompt() {
  prompt.style.height = 'auto';
  prompt.style.height = `${Math.min(180, prompt.scrollHeight)}px`;
}

function renderAttachments() {
  const attachments = runtimeStore.getState().attachments || [];
  attachmentsRoot.replaceChildren(...attachments.map((attachment, index) => {
    const pill = document.createElement('span');
    pill.className = 'attachment-pill';
    const label = document.createElement('span');
    label.textContent = attachment.name;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.setAttribute('aria-label', `移除附件 ${attachment.name}`);
    remove.textContent = '×';
    remove.addEventListener('click', () => {
      runtimeStore.setState({ attachments: attachments.filter((_, itemIndex) => itemIndex !== index) });
      renderAttachments();
    });
    pill.append(label, remove);
    return pill;
  }));
}

async function submit() {
  const pane = paneProvider();
  const text = prompt.value.trim();
  if (!pane || !text) return;
  const attachments = runtimeStore.getState().attachments || [];
  const suffix = attachments.length ? `\n\n附件：\n${attachments.map(item => item.path).join('\n')}` : '';
  setBusy(true);
  try {
    await sendText(pane.id, `${text}${suffix}`, true);
    prompt.value = '';
    runtimeStore.setState({ attachments: [] });
    renderAttachments();
    resizePrompt();
    sentCallback(pane);
  } catch (error) {
    document.dispatchEvent(new CustomEvent('app:toast', { detail: { message: error?.message || 'Network Error', error: true } }));
  } finally {
    setBusy(false);
  }
}

export function initComposer({ getPane, onSent }) {
  paneProvider = getPane || paneProvider;
  sentCallback = onSent || sentCallback;
  form.addEventListener('submit', event => {
    event.preventDefault();
    submit();
  });
  prompt.addEventListener('input', resizePrompt);
  prompt.addEventListener('compositionstart', () => {
    imeState.active = true;
    imeState.endedAt = 0;
  });
  prompt.addEventListener('compositionend', () => {
    imeState.active = false;
    imeState.endedAt = Date.now();
  });
  prompt.addEventListener('keydown', event => {
    if (shouldDeferPromptKeydown(event)) {
      if (shouldPreventPromptKeydownDefault(event)) event.preventDefault();
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  });
  stop.addEventListener('click', async () => {
    const pane = paneProvider();
    if (!pane) return;
    try {
      await interrupt(pane.id);
      document.dispatchEvent(new CustomEvent('app:toast', { detail: { message: '已发送停止指令' } }));
    } catch (error) {
      document.dispatchEvent(new CustomEvent('app:toast', { detail: { message: error?.message || 'Network Error', error: true } }));
    } finally {
      setBusy(false);
    }
  });
  input.addEventListener('change', async () => {
    const pane = paneProvider();
    if (!pane) return;
    setBusy(true);
    try {
      const uploaded = [];
      for (const file of input.files || []) uploaded.push(await uploadAttachment(pane.id, file));
      runtimeStore.setState(state => ({ ...state, attachments: [...(state.attachments || []), ...uploaded] }));
      renderAttachments();
    } catch (error) {
      document.dispatchEvent(new CustomEvent('app:toast', { detail: { message: error?.message || 'Network Error', error: true } }));
    } finally {
      input.value = '';
      setBusy(false);
    }
  });
  setBusy(false);
}

export function syncComposer() {
  setBusy(false);
  renderAttachments();
}
