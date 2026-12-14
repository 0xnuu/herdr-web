import { byId } from '../core/dom.js';
import { readTranscript } from './actions.js';

const root = byId('transcript');
let requestToken = 0;

function messageKey(message, index) {
  return String(message.id || `${message.role || 'assistant'}:${message.ts || index}:${message.text || ''}`);
}

export function mergeTranscript(current = [], incoming = []) {
  const byKey = new Map(current.map((message, index) => [messageKey(message, index), message]));
  incoming.forEach((message, index) => byKey.set(messageKey(message, index), message));
  return [...byKey.values()];
}

function renderMessage(message) {
  const article = document.createElement('article');
  article.className = 'message';
  article.dataset.role = message.role === 'user' ? 'user' : 'assistant';
  const meta = document.createElement('div');
  meta.className = 'message-meta';
  meta.textContent = `${article.dataset.role === 'user' ? 'YOU' : 'AGENT'} · ${message.kind || 'message'}`;
  const body = document.createElement('pre');
  body.className = 'message-body';
  body.textContent = String(message.text || message.content || '');
  article.append(meta, body);
  return article;
}

function loading(message) {
  const box = document.createElement('div');
  box.className = 'empty-state';
  const strong = document.createElement('strong');
  strong.textContent = message;
  box.append(strong);
  root.replaceChildren(box);
}

export async function loadTranscript(pane, { quiet = false } = {}) {
  if (!pane?.id) return;
  const token = ++requestToken;
  if (!quiet) loading('正在读取 Herdr Agent 对话');
  try {
    const result = await readTranscript(pane.id, { limit: 200 });
    if (token !== requestToken) return;
    const messages = Array.isArray(result.messages) ? result.messages : [];
    if (!messages.length) {
      loading('Agent 已连接，暂无可显示的对话记录');
      return;
    }
    root.replaceChildren(...messages.map(renderMessage));
    root.scrollTop = root.scrollHeight;
  } catch (error) {
    if (token !== requestToken) return;
    loading(error?.message || 'Network Error: transcript unavailable');
  }
}

export function showNoSelection() {
  requestToken += 1;
  const empty = byId('conversation-empty');
  if (empty) root.replaceChildren(empty);
}
