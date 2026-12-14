import { byId, setText } from '../core/dom.js';
import { runtimeStore } from '../core/store.js';
import { toast } from '../core/shell.js';
import {
  ensureSystemShell,
  rawTerminalUrl,
} from './actions.js';
import { paneLabel } from './backend-panel.js';
import {
  decodeBase64Bytes,
  isProductionHerdrPaneId,
  terminalBridgePath,
  terminalInputPayload,
} from './terminal-bridge-protocol.js';

const elements = {
  host: byId('terminal-host'),
  target: byId('terminal-target-label'),
  status: byId('terminal-status-text'),
  notice: byId('terminal-notice'),
  h: byId('terminal-h'),
  takeover: byId('terminal-takeover'),
  reconnect: byId('terminal-reconnect'),
  popout: byId('terminal-popout'),
};

let term = null;
let fitAddon = null;
let socket = null;
let mode = 'observe';
let connectedPaneId = '';
let takeoverRequested = false;
let manualClose = false;
let resizeTimer = 0;
let ensuring = false;
let getSelectedPane = () => null;
let refreshSnapshot = async () => null;

function setStatus(text) {
  setText(elements.status, text);
}

function showNotice(message) {
  const text = String(message || '');
  setText(elements.notice, text);
  elements.notice.hidden = !text;
}

function send(payload) {
  if (!socket || socket.readyState !== WebSocket.OPEN) return false;
  socket.send(JSON.stringify(payload));
  return true;
}

function updateMode(nextMode) {
  mode = nextMode === 'control' ? 'control' : 'observe';
  const writable = mode === 'control';
  elements.takeover.disabled = writable || !connectedPaneId;
  if (term) term.options.cursorBlink = writable;
  setStatus(writable ? '控制中' : '只读观察');
  if (!writable) showNotice('当前目标已有控制端。此页只读；接管前需确认。');
  else showNotice('');
}

function ensureTerm() {
  if (term) return term;
  if (!window.Terminal || !window.FitAddon?.FitAddon) {
    throw new Error('Network Error: xterm unavailable');
  }
  term = new window.Terminal({
    cursorBlink: true,
    cursorStyle: 'bar',
    fontFamily: 'Menlo, Monaco, "Courier New", monospace',
    fontSize: 13,
    lineHeight: 1.18,
    scrollback: 5000,
    allowProposedApi: false,
    theme: {
      background: '#1e1e2e',
      foreground: '#cdd6f4',
      cursor: '#a6e3a1',
      selectionBackground: '#45475a',
    },
  });
  fitAddon = new window.FitAddon.FitAddon();
  term.loadAddon(fitAddon);
  term.open(elements.host);
  term.onData(text => {
    if (mode !== 'control') return;
    try { send(terminalInputPayload(text)); }
    catch (error) { showNotice(error.message); }
  });
  term.onResize(size => {
    if (mode === 'control') send({ type: 'terminal.resize', cols: size.cols, rows: size.rows });
  });
  return term;
}

function disconnect() {
  manualClose = true;
  if (mode === 'control') send({ type: 'terminal.release' });
  if (socket && socket.readyState < WebSocket.CLOSING) socket.close(1000, 'switch target');
  socket = null;
  connectedPaneId = '';
  manualClose = false;
}

function connect(paneId, { takeover = false } = {}) {
  if (!isProductionHerdrPaneId(paneId)) {
    setStatus('Agent ID 无效');
    showNotice('需要有效的 Herdr pane。');
    return;
  }
  ensureTerm();
  if (socket && connectedPaneId === paneId && socket.readyState === WebSocket.OPEN && !takeover) {
    fitAddon?.fit();
    return;
  }
  if (socket) disconnect();
  takeoverRequested = Boolean(takeover);
  fitAddon.fit();
  if (term) term.reset();
  connectedPaneId = paneId;
  setStatus(takeoverRequested ? '正在接管' : '正在连接');
  showNotice('');
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const path = terminalBridgePath(paneId, {
    cols: term.cols || 100,
    rows: term.rows || 30,
    takeover: takeoverRequested,
  });
  socket = new WebSocket(`${scheme}//${location.host}${path}`);
  const active = socket;
  socket.addEventListener('open', () => setStatus('正在授权'));
  socket.addEventListener('message', event => {
    if (active !== socket) return;
    let payload;
    try { payload = JSON.parse(event.data); }
    catch { showNotice('Network Error: invalid terminal bridge frame'); return; }
    if (payload.type === 'terminal.ready') {
      updateMode(payload.mode);
      term.focus();
      send({ type: 'terminal.resize', cols: term.cols, rows: term.rows });
      return;
    }
    if (payload.type === 'terminal.dimensions') {
      if (mode === 'observe' && Number.isInteger(payload.width) && Number.isInteger(payload.height)
          && payload.width > 0 && payload.height > 0 && payload.width <= 500 && payload.height <= 300) {
        term.resize(payload.width, payload.height);
      }
      return;
    }
    if (payload.type === 'terminal.frame') {
      if (mode === 'observe' && payload.full && Number.isInteger(payload.width) && Number.isInteger(payload.height)
          && payload.width > 0 && payload.height > 0 && payload.width <= 500 && payload.height <= 300) term.resize(payload.width, payload.height);
      try { term.write(decodeBase64Bytes(payload.bytes)); }
      catch { showNotice('Network Error: invalid terminal frame encoding'); }
      return;
    }
    if (payload.type === 'terminal.closed') {
      setStatus('已关闭');
      showNotice(payload.reason || 'Herdr 已关闭此终端流。');
      return;
    }
    if (payload.type === 'terminal.error') {
      setStatus('不可用');
      showNotice(payload.message || 'Network Error: terminal unavailable');
    }
  });
  socket.addEventListener('close', event => {
    if (event.target !== socket) return;
    if (manualClose) return;
    setStatus(event.code === 4401 ? '需要登录' : '连接已断开');
    if (elements.notice.hidden) showNotice('Network Error: terminal bridge disconnected');
  });
  socket.addEventListener('error', () => {
    setStatus('Network Error');
    showNotice('Network Error: terminal bridge unavailable');
  });
}

function syncTargetLabel() {
  const state = runtimeStore.getState();
  if (state.terminalMode === 'agent') {
    const selected = getSelectedPane();
    setText(elements.target, selected ? `Agent · ${paneLabel(selected)}` : 'Agent（未选中）');
  } else {
    setText(elements.target, '系统终端');
  }
}

async function resolveAndConnect({ preferMode } = {}) {
  if (ensuring) return;
  ensuring = true;
  try {
    const state = runtimeStore.getState();
    let modeNext = preferMode || state.terminalMode || 'system';
    let paneId = '';

    if (modeNext === 'agent') {
      const selected = getSelectedPane();
      if (!selected?.id) {
        toast('请先在 Agent 选中会话', true);
        modeNext = 'system';
      } else {
        paneId = selected.id;
      }
    }

    if (modeNext === 'system') {
      let shellId = state.systemShellPaneId;
      if (!shellId || !isProductionHerdrPaneId(shellId)) {
        setStatus('准备系统终端');
        const snapshot = state.snapshot || await refreshSnapshot();
        const shell = await ensureSystemShell(snapshot);
        shellId = shell.id;
        runtimeStore.setState({ systemShellPaneId: shellId });
      }
      paneId = shellId;
    }

    runtimeStore.setState({ terminalMode: modeNext });
    syncTargetLabel();
    connect(paneId);
  } catch (error) {
    setStatus('Network Error');
    showNotice(error?.message || 'Network Error: system shell unavailable');
    toast(error?.message || 'Network Error', true);
  } finally {
    ensuring = false;
  }
}

function toggleH() {
  const state = runtimeStore.getState();
  if (state.terminalMode === 'system') {
    const selected = getSelectedPane();
    if (!selected?.id) {
      toast('请先在 Agent 选中会话', true);
      return;
    }
    resolveAndConnect({ preferMode: 'agent' });
    return;
  }
  resolveAndConnect({ preferMode: 'system' });
}

export function openAgentInTerminal() {
  const selected = getSelectedPane();
  if (!selected?.id) {
    toast('请先在 Agent 选中会话', true);
    return false;
  }
  runtimeStore.setState({ terminalMode: 'agent' });
  return true;
}

export function initTerminalPanel({ getPane, onRefreshSnapshot }) {
  getSelectedPane = getPane || getSelectedPane;
  refreshSnapshot = onRefreshSnapshot || refreshSnapshot;

  elements.h?.addEventListener('click', toggleH);
  elements.reconnect?.addEventListener('click', () => {
    if (connectedPaneId) connect(connectedPaneId, { takeover: false });
    else resolveAndConnect();
  });
  elements.takeover?.addEventListener('click', () => {
    if (!connectedPaneId) return;
    if (!confirm('接管当前终端？现有控制端会被替换。')) return;
    connect(connectedPaneId, { takeover: true });
  });
  elements.popout?.addEventListener('click', () => {
    if (!connectedPaneId) {
      toast('终端尚未连接', true);
      return;
    }
    window.open(rawTerminalUrl(connectedPaneId), '_blank', 'noopener');
  });

  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => fitAddon?.fit(), 80);
  });

  document.addEventListener('app:panel', event => {
    if (event.detail?.name === 'terminal') {
      resolveAndConnect();
      requestAnimationFrame(() => fitAddon?.fit());
    }
  });

  syncTargetLabel();
  runtimeStore.subscribe(() => {
    if (runtimeStore.getState().activePanel === 'terminal') syncTargetLabel();
  });
}
