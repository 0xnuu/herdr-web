import { apiFetch } from '../core/api.js';
import { API_PREFIX } from '../core/config.js';
import { byId, setText } from '../core/dom.js';
import { setHtml } from '../core/sanitize.js';

const list = byId('file-list');
const preview = byId('file-preview');
const pathLabel = byId('file-path');
let currentPath = '';

const joinPath = (base, name) => [base, name].filter(Boolean).join('/');

function row(item) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'file-row';
  const kind = document.createElement('span');
  kind.className = 'file-kind';
  kind.textContent = item.type === 'dir' ? 'DIR' : 'FILE';
  const name = document.createElement('span');
  name.className = 'file-name';
  name.textContent = item.name;
  const meta = document.createElement('span');
  meta.className = 'file-meta';
  meta.textContent = item.mtime || '';
  button.append(kind, name, meta);
  button.addEventListener('click', () => item.type === 'dir'
    ? loadFiles(joinPath(currentPath, item.name))
    : loadPreview(joinPath(currentPath, item.name), item.name));
  return button;
}

function showPreviewMessage(title, message = '') {
  const box = document.createElement('div');
  box.className = 'empty-state';
  const strong = document.createElement('strong');
  strong.textContent = title;
  const paragraph = document.createElement('p');
  paragraph.textContent = message;
  box.append(strong, paragraph);
  preview.replaceChildren(box);
}

export async function loadFiles(path = currentPath) {
  try {
    const data = await apiFetch(`${API_PREFIX}/ls?path=${encodeURIComponent(path)}`);
    currentPath = data.path || '';
    setText(pathLabel, `/${currentPath}`);
    list.replaceChildren(...(data.items || []).map(row));
    if (!data.items?.length) showPreviewMessage('此目录为空');
  } catch (error) {
    list.replaceChildren();
    showPreviewMessage(error?.message || 'Network Error: files unavailable');
  }
}

async function loadPreview(path, name) {
  const suffix = name.toLowerCase().split('.').pop();
  if (['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(suffix)) {
    const image = document.createElement('img');
    image.alt = name;
    image.src = `${API_PREFIX}/read?path=${encodeURIComponent(path)}`;
    preview.replaceChildren(image);
    return;
  }
  try {
    const data = await apiFetch(`${API_PREFIX}/read?path=${encodeURIComponent(path)}`);
    if (data.html) {
      const article = document.createElement('article');
      article.className = 'file-preview-markdown';
      setHtml(article, data.html, 'markdown');
      preview.replaceChildren(article);
      return;
    }
    const pre = document.createElement('pre');
    pre.textContent = data.raw || '';
    preview.replaceChildren(pre);
  } catch (error) {
    showPreviewMessage(error?.message || 'Network Error: preview unavailable');
  }
}

export function initFiles() {
  byId('file-refresh')?.addEventListener('click', () => loadFiles());
  byId('file-up')?.addEventListener('click', () => {
    const parts = currentPath.split('/').filter(Boolean);
    parts.pop();
    loadFiles(parts.join('/'));
  });
}
