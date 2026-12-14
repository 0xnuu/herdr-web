import createDOMPurify from 'dompurify';

const windowObject = typeof window === 'undefined' ? undefined : window;
export const sanitizer = windowObject
  ? (typeof createDOMPurify.sanitize === 'function' ? createDOMPurify : createDOMPurify(windowObject))
  : null;

const BASE_CONFIG = Object.freeze({
  ALLOWED_TAGS: [
    'a', 'b', 'blockquote', 'br', 'button', 'code', 'dd', 'details', 'div', 'dl', 'dt',
    'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'input', 'kbd',
    'label', 'li', 'mark', 'ol', 'p', 'pre', 's', 'small', 'span', 'strong', 'summary',
    'table', 'tbody', 'td', 'th', 'thead', 'tr', 'ul',
  ],
  ALLOWED_ATTR: [
    'alt', 'aria-atomic', 'aria-hidden', 'aria-label', 'aria-live', 'aria-pressed',
    'class', 'colspan', 'data-action', 'data-backend', 'data-command', 'data-id',
    'data-key', 'data-pane-id', 'data-runtime', 'disabled', 'height', 'href', 'id',
    'open', 'rel', 'role', 'rowspan', 'src', 'tabindex', 'target', 'title', 'type',
    'value', 'width',
  ],
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: true,
  FORBID_TAGS: ['iframe', 'math', 'object', 'script', 'style', 'svg'],
  FORBID_ATTR: ['style'],
  ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto):|[^a-z]|[a-z+.-]+(?:[^a-z+.-:]|$))/i,
});

const PROFILES = Object.freeze({
  ui: BASE_CONFIG,
  markdown: { ...BASE_CONFIG, ADD_ATTR: ['checked'], ADD_TAGS: ['del'] },
  transcript: { ...BASE_CONFIG, ADD_ATTR: ['data-kind', 'data-role'] },
});

export function sanitizeHtml(value, profile = 'ui') {
  if (!sanitizer) throw new Error('DOMPurify unavailable');
  return sanitizer.sanitize(String(value ?? ''), PROFILES[profile] || BASE_CONFIG);
}

export function setHtml(node, value, profile = 'ui') {
  if (!node) return '';
  const clean = sanitizeHtml(value, profile);
  node.innerHTML = clean;
  return clean;
}
