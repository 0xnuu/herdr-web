import {
  decodeBase64Bytes,
  isProductionHerdrPaneId as isValidPaneId,
  terminalBridgePath as buildWsPath,
  terminalInputPayload as makeInputFrame,
} from './terminal-bridge-protocol.js';

/**
 * Herdr terminal bridge — browser client for /terminal-v2.
 * Copy path always targets the *browser device* clipboard, never the Mac mini host.
 */
/** Decode UTF-8 from base64 (OSC 52 payload). */
function decodeOsc52Payload(b64) {
  try {
    const raw = atob(b64);
    if (typeof TextDecoder !== 'undefined') {
      const bytes = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
      return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    }
    // eslint-disable-next-line no-restricted-globals
    return decodeURIComponent(escape(raw));
  } catch (_) {
    return '';
  }
}

/**
 * Write text to the *local browser device* clipboard.
 * Never shells out to the host (pbcopy / Mac mini).
 */
async function copyToDeviceClipboard(text) {
  const value = String(text || '');
  if (!value) return false;
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch (_) { /* fall through */ }
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(ta);
    ta.focus({ preventScroll: true });
    ta.select();
    ta.setSelectionRange(0, ta.value.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return !!ok;
  } catch (_) {
    return false;
  }
}

/**
 * Strip OSC 52 clipboard sequences from PTY output and mirror them to the
 * browser device clipboard (so tmux set-clipboard / vim / etc. land on the
 * phone/laptop that opened the page, not only the Mac mini host).
 */
function consumeOsc52(data, onClipboardText) {
  if (!data || data.indexOf('\x1b]52;') === -1) return data;
  return data.replace(
    /\x1b\]52;[^;]*;([A-Za-z0-9+/=]*)(?:\x07|\x1b\\)/g,
    (_full, b64) => {
      if (b64 && b64 !== '?') {
        const text = decodeOsc52Payload(b64);
        if (text) onClipboardText(text);
      }
      return '';
    }
  );
}

// ---- DOM ----
const terminalEl = document.getElementById('terminal');
const statusEl = document.getElementById('status');
const statusTextEl = document.getElementById('status-text');
const paneLabelEl = document.getElementById('pane-label');
const noticeEl = document.getElementById('notice');
const reconnectBtn = document.getElementById('reconnect');
const takeoverBtn = document.getElementById('takeover');
const scrollUpBtn = document.getElementById('scroll-up');
const scrollDownBtn = document.getElementById('scroll-down');
const copyBtn = document.getElementById('copy-sel');

const params = new URLSearchParams(location.search);
const paneId = String(params.get('pane') || '');
let socket = null;
let mode = 'observe'; // observe | control
let wantTakeover = params.get('takeover') === '1';
let fitTimer = 0;
let intentionalClose = false;
let lastOsc52At = 0;
let paneBackend = 'unknown';

const term = new window.Terminal({
  cursorBlink: true,
  cursorStyle: 'bar',
  fontFamily: 'Menlo, Monaco, "Courier New", monospace',
  fontSize: 14,
  lineHeight: 1.18,
  scrollback: 8000,
  allowProposedApi: false,
  theme: {
    background: '#1e1e2e',
    foreground: '#cdd6f4',
    cursor: '#a6e3a1',
    selectionBackground: '#45475a',
    black: '#181825',
    red: '#f38ba8',
    green: '#a6e3a1',
    yellow: '#f9e2af',
    blue: '#89b4fa',
    magenta: '#cba6f7',
    cyan: '#94e2d5',
    white: '#cdd6f4',
    brightBlack: '#6c7086',
  },
});
const fitAddon = new window.FitAddon.FitAddon();
term.loadAddon(fitAddon);
term.open(terminalEl);

async function resolvePaneBackend() {
  try {
    const response = await fetch('/files-api/term/runtime/snapshot', {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) return;
    const payload = await response.json();
    const pane = Array.isArray(payload.panes)
      ? payload.panes.find((candidate) => String(candidate.id || '') === paneId)
      : null;
    paneBackend = String((pane && pane.backend) || 'unknown').toLowerCase();
  } catch (_) {
    paneBackend = 'unknown';
  }
}

function setStatus(state, text) {
  statusEl.dataset.state = state;
  statusTextEl.textContent = text;
}

function setNotice(msg) {
  noticeEl.textContent = String(msg || 'Network Error: terminal unavailable');
  noticeEl.classList.toggle('show', !!msg);
}

function flashStatus(tempText, ms = 1400) {
  const prev = statusTextEl.textContent;
  const prevState = statusEl.dataset.state;
  setStatus(prevState || 'ready', tempText);
  window.setTimeout(() => {
    if (statusTextEl.textContent === tempText) {
      setStatus(prevState || 'ready', prev);
    }
  }, ms);
}

function send(frame) {
  if (!socket || socket.readyState !== WebSocket.OPEN) return false;
  socket.send(JSON.stringify(frame));
  return true;
}

function pasteContext() {
  return {
    backend: paneBackend,
    transport: 'herdr',
    paneId,
    targetKey: `herdr:${paneId}`,
    paneMatches: isValidPaneId(paneId),
    canInput: mode === 'control' && !!socket && socket.readyState === WebSocket.OPEN,
  };
}

async function fetchPasteJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    credentials: 'same-origin',
    cache: 'no-store',
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(typeof body.detail === 'string' ? body.detail : `Network Error: HTTP ${response.status}`);
  }
  return body;
}

function uploadPasteImage(file, uploadMode) {
  const form = new FormData();
  form.append('file', file, file.name || 'clipboard-image');
  form.append('mode', uploadMode);
  return fetchPasteJson('/files-api/term/image-paste', { method: 'POST', body: form });
}

function clearPasteImage(pasteId) {
  return fetchPasteJson('/files-api/term/image-paste/clear', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ paste_id: pasteId }),
  });
}

const imagePasteController = window.TerminalPaste.createController({
  getContext: pasteContext,
  upload: uploadPasteImage,
  clear: clearPasteImage,
  pastePath: (absPath, snapshot) => {
    const current = pasteContext();
    if (!current.canInput || !window.TerminalPaste.sameTarget(snapshot, current)) return false;
    term.paste(absPath);
    return true;
  },
  sendNative: (text, snapshot) => {
    const current = pasteContext();
    if (!current.canInput
      || current.backend !== 'grok'
      || !window.TerminalPaste.sameTarget(snapshot, current)) return false;
    return send(makeInputFrame(text));
  },
  readMarkers: () => window.TerminalPaste.markerCountsFromTerm(term),
  status: (message, isError) => {
    if (isError) setNotice(message);
    else {
      setNotice('');
      flashStatus(message, 2200);
    }
  },
});
window.TerminalPaste.bindPasteCapture(term.textarea, imagePasteController, (event) =>
  event.target === term.textarea && document.activeElement === term.textarea
);

function applyMode(next) {
  mode = next === 'control' ? 'control' : 'observe';
  const control = mode === 'control';
  takeoverBtn.disabled = control;
  scrollUpBtn.disabled = !control;
  scrollDownBtn.disabled = !control;
  term.options.cursorBlink = control;
  setStatus('ready', control ? '控制中' : '只读观察');
  setNotice(
    control
      ? ''
      : '当前 Herdr Agent 已有控制端。此页面保持只读观察；接管前必须明确确认。'
  );
}

function getSelectionText() {
  if (!term) return '';
  const sel = term.getSelection ? term.getSelection() : '';
  return (sel || '').replace(/\u00a0/g, ' ');
}

function getVisibleBufferText() {
  try {
    const buf = term.buffer && term.buffer.active;
    if (!buf || !buf.getLine) return '';
    const start = typeof buf.viewportY === 'number' ? buf.viewportY : 0;
    const rows = term.rows || 24;
    const lines = [];
    for (let i = start; i < start + rows; i += 1) {
      const line = buf.getLine(i);
      if (line) lines.push(line.translateToString(true));
    }
    return lines.join('\n').trimEnd();
  } catch (_) {
    return '';
  }
}

async function copySelectionToDevice(opts = {}) {
  const preferSelection = opts.preferSelection !== false;
  let text = preferSelection ? getSelectionText() : '';
  if (!text.trim()) text = getVisibleBufferText();
  if (!text.trim()) {
    flashStatus('没有可复制内容');
    return false;
  }
  const ok = await copyToDeviceClipboard(text);
  flashStatus(ok ? `已复制到本机 (${text.length} 字)` : '复制失败');
  return ok;
}

function handleRemoteClipboardText(text) {
  // Debounce bursty OSC 52 (tmux can emit multiple times).
  const now = Date.now();
  if (now - lastOsc52At < 80) return;
  lastOsc52At = now;
  copyToDeviceClipboard(text).then((ok) => {
    if (ok) flashStatus(`远程剪贴板 → 本机 (${text.length} 字)`);
  });
}

function connect({ takeover = wantTakeover } = {}) {
  clearTimeout(fitTimer);
  if (!isValidPaneId(paneId)) {
    setStatus('error', 'Agent ID 无效');
    setNotice('需要有效的 Herdr Agent 链接。请从 Agent 工作区打开原始终端。');
    return;
  }
  if (socket && socket.readyState < WebSocket.CLOSING) {
    intentionalClose = true;
    if (mode === 'control') send({ type: 'terminal.release' });
    socket.close(1000, 'reconnect');
  }
  intentionalClose = false;
  wantTakeover = !!takeover;
  fitAddon.fit();
  paneLabelEl.textContent = paneId;
  setStatus('connecting', wantTakeover ? '正在接管' : '正在连接');
  setNotice('');

  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const path = buildWsPath(paneId, {
    cols: term.cols || 100,
    rows: term.rows || 30,
    takeover: wantTakeover,
  });
  socket = new WebSocket(`${proto}//${location.host}${path}`);

  socket.addEventListener('open', () => setStatus('connecting', '正在授权'));

  socket.addEventListener('message', (ev) => {
    let frame;
    try {
      frame = JSON.parse(ev.data);
    } catch {
      setNotice('Network Error: invalid terminal bridge frame');
      return;
    }
    if (frame.type === 'terminal.ready') {
      applyMode(frame.mode);
      term.focus();
      send({ type: 'terminal.resize', cols: term.cols, rows: term.rows });
      return;
    }
    if (frame.type === 'terminal.dimensions') {
      if (mode === 'observe' && Number.isInteger(frame.width) && Number.isInteger(frame.height)
          && frame.width > 0 && frame.height > 0 && frame.width <= 500 && frame.height <= 300) {
        term.resize(frame.width, frame.height);
      }
      return;
    }
    if (frame.type === 'terminal.frame') {
      if (mode === 'observe' && frame.full && Number.isInteger(frame.width) && Number.isInteger(frame.height)
          && frame.width > 0 && frame.height > 0 && frame.width <= 500 && frame.height <= 300) term.resize(frame.width, frame.height);
      try {
        let text = '';
        // Prefer binary payload as latin1 string for OSC strip, then write.
        const bytes = decodeBase64Bytes(frame.bytes);
        if (typeof TextDecoder !== 'undefined') {
          text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
        } else {
          text = String.fromCharCode.apply(null, bytes);
        }
        text = consumeOsc52(text, handleRemoteClipboardText);
        term.write(text);
      } catch {
        setNotice('Network Error: invalid terminal frame encoding');
      }
      return;
    }
    if (frame.type === 'terminal.closed') {
      setStatus('error', '已关闭');
      setNotice(frame.reason || 'Herdr 已关闭此终端流。');
      return;
    }
    if (frame.type === 'terminal.error') {
      setStatus('error', '不可用');
      setNotice(frame.message || 'Network Error: terminal unavailable');
    }
  });

  socket.addEventListener('close', (ev) => {
    if (ev.target !== socket) return;
    if (intentionalClose) return;
    setStatus('error', ev.code === 4401 ? '需要登录' : '连接已断开');
    if (!noticeEl.classList.contains('show')) {
      setNotice('Network Error: terminal bridge disconnected');
    }
  });

  socket.addEventListener('error', () => {
    setStatus('error', 'Network Error');
    setNotice('Network Error: terminal bridge unavailable');
  });
}

// Input only in control mode
term.onData((data) => {
  if (mode !== 'control') return;
  try {
    send(makeInputFrame(data));
  } catch (err) {
    setNotice(err.message);
  }
});

term.onResize((size) => {
  if (mode === 'control') {
    send({ type: 'terminal.resize', cols: size.cols, rows: size.rows });
  }
});

// Key handling: PageUp/Down scroll; Cmd/Ctrl+C with selection → device clipboard
term.attachCustomKeyEventHandler((e) => {
  if (e.type !== 'keydown') return true;

  const key = (e.key || '').toLowerCase();
  const mod = e.metaKey || e.ctrlKey;
  // Copy selection to *this device* (do not send Ctrl+C interrupt when selected)
  if (mod && !e.altKey && key === 'c') {
    const sel = getSelectionText();
    if (sel && sel.trim()) {
      e.preventDefault();
      e.stopPropagation();
      copyToDeviceClipboard(sel).then((ok) => {
        flashStatus(ok ? `已复制到本机 (${sel.length} 字)` : '复制失败');
      });
      return false;
    }
  }
  // Cmd/Ctrl+Shift+C always copy selection or viewport
  if (mod && e.shiftKey && key === 'c') {
    e.preventDefault();
    copySelectionToDevice();
    return false;
  }

  if (mode !== 'control') return true;
  if (e.key === 'PageUp' || e.key === 'PageDown') {
    send({
      type: 'terminal.scroll',
      direction: e.key === 'PageUp' ? 'up' : 'down',
      lines: Math.max(1, term.rows - 2),
      source: 'page_key',
    });
    return false;
  }
  return true;
});

// Browser copy event: force selection text onto the device clipboard
document.addEventListener('copy', (e) => {
  const sel = getSelectionText();
  if (!sel) return;
  try {
    if (e.clipboardData) {
      e.clipboardData.setData('text/plain', sel);
      e.preventDefault();
    }
  } catch (_) { /* ignore */ }
  // Also async-write for browsers that ignore clipboardData in some contexts
  copyToDeviceClipboard(sel);
});

// Paste stays on the device → terminal path (browser paste event)
document.addEventListener('paste', (e) => {
  if (mode !== 'control') return;
  const text = (e.clipboardData || window.clipboardData)?.getData('text');
  if (!text) return;
  e.preventDefault();
  try {
    send(makeInputFrame(text));
  } catch (err) {
    setNotice(err.message);
  }
});

scrollUpBtn.addEventListener('click', () =>
  send({ type: 'terminal.scroll', direction: 'up', lines: 5 })
);
scrollDownBtn.addEventListener('click', () =>
  send({ type: 'terminal.scroll', direction: 'down', lines: 5 })
);

if (copyBtn) {
  copyBtn.addEventListener('click', () => {
    copySelectionToDevice();
  });
}

terminalEl.addEventListener(
  'wheel',
  (e) => {
    if (mode !== 'control' || Math.abs(e.deltaY) < 1) return;
    const lines = Math.min(20, Math.max(1, Math.round(Math.abs(e.deltaY) / 24)));
    send({
      type: 'terminal.scroll',
      direction: e.deltaY < 0 ? 'up' : 'down',
      lines,
      source: 'wheel',
    });
  },
  { passive: true }
);

reconnectBtn.addEventListener('click', () => connect({ takeover: false }));
takeoverBtn.addEventListener('click', () => {
  if (confirm('接管当前 Herdr Agent？现有控制端会被替换。')) {
    connect({ takeover: true });
  }
});

window.addEventListener('resize', () => {
  clearTimeout(fitTimer);
  fitTimer = window.setTimeout(() => fitAddon.fit(), 80);
});

window.addEventListener('pagehide', () => {
  intentionalClose = true;
  if (mode === 'control') send({ type: 'terminal.release' });
  if (socket) socket.close(1000, 'page hidden');
});

fitAddon.fit();
resolvePaneBackend();
connect();
