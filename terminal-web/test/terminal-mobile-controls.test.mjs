import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('../mini.html', import.meta.url), 'utf8');
const terminal = readFileSync(new URL('../mini-terminal.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../mini.css', import.meta.url), 'utf8');

test('H opens an accessible live Herdr Session-only picker', () => {
  assert.match(html, /id="tmux-picker"[^>]*role="dialog"[^>]*aria-modal="true"[^>]*aria-hidden="true"/);
  assert.match(html, /id="tmux-picker-title"[^>]*>选择 Session</);
  assert.match(html, /id="tmux-host-switch"/);
  assert.doesNotMatch(html, /选择 Session \/ Agent/);
  assert.match(terminal, /function openHerdrSessionPicker\s*\(/);
  assert.match(terminal, /__herdrHostSwitch/);
  assert.match(terminal, /tab: 'term'/);
  assert.match(terminal, /\/files-api\/term\/runtime\/herdr-sessions\?include_snapshot=1/);
  assert.match(terminal, /home\.addEventListener\('click',[\s\S]{0,500}openHerdrSessionPicker\(\)/);
  assert.match(css, /#tmux-host-switch\.rd-host-switch/);
});

test('picker renders one button per running Session and attaches the full Session TUI by name', () => {
  const render = terminal.match(/function renderHerdrSessionPicker\s*\(data\)\s*\{([\s\S]*?)\n  async function openHerdrSessionPicker/);
  assert.ok(render, 'Session picker renderer must exist');
  assert.match(render[1], /filter\(function \(session\) \{ return !!\(session && session\.running && session\.available\); \}\)/);
  assert.match(render[1], /row\.dataset\.runtimeSession\s*=\s*sessionName/);
  assert.doesNotMatch(render[1], /panes\.forEach\(function \(pane\)/);
  const select = terminal.match(/async function selectHerdrSession\s*\(session, button\)\s*\{([\s\S]*?)\n  function renderHerdrSessionPicker/);
  assert.ok(select, 'Session selection transaction must exist');
  assert.match(terminal, /function terminalSessionBridgePath\s*\(sessionName, opts\)/);
  assert.match(terminal, /function connectHerdrSessionTui\s*\(sessionName, opts\)/);
  assert.match(select[1], /connectHerdrSessionTui\(sessionName/);
  assert.doesNotMatch(select[1], /focused_pane_id|herdrSessionFocusedPane|connectTerm|__herdrSelectTerminalPane/);
  assert.match(terminal, /selectHerdrSession\(session, row\)/);
  assert.match(terminal, /function restoreTemporaryButtons\s*\(/);
  assert.match(terminal, /if \(cancel\) cancel\.disabled = false/);
  assert.match(terminal, /function closeHerdrSessionPicker\s*\(/);
  assert.match(terminal, /document\.addEventListener\('keydown'/);
  assert.match(terminal, /if \(picker\.getAttribute\('aria-hidden'\) === 'true'\) return/);
  assert.match(terminal, /document\.addEventListener\('focusin'/);
});

test('toolbar has stable primary, scrollable context, and docked utility groups', () => {
  assert.match(terminal, /className\s*=\s*'tb-row tb-row-primary'/);
  assert.match(terminal, /className\s*=\s*'tb-row tb-row-secondary'/);
  assert.match(terminal, /className\s*=\s*'tb-tools'/);
  assert.match(terminal, /\{\s*t:\s*'Enter',\s*k:\s*'\\r'/);
  assert.match(terminal, /agentKeys/);
  assert.match(terminal, /shellKeys/);
  assert.match(terminal, /Shift-Tab/);
  assert.match(terminal, /Agent 通用导航快捷键/);
  assert.match(terminal, /toolbarTools\.appendChild\(rightBar\)/);
  assert.match(terminal, /toolbarTools\.appendChild\(toggle\)/);
  assert.match(terminal, /toggle\.addEventListener\('click'/);
  assert.match(terminal, /mini_terminal_toolbar_collapsed_v1/);
  assert.match(css, /\.tb-row-secondary\s*\{[^}]*overflow-x:auto/s);
  assert.match(css, /html\.mobile #term-panel \.tb-row-primary button\s*\{[^}]*min-height:var\(--mobile-touch-size,44px\)/s);
  assert.match(html, /class="right-shortcut-label">Session</);
});

test('terminal toolbar reserves panel space and uses desktop, touch, and landscape layouts', () => {
  assert.match(css, /#term-panel\{min-height:0\}/);
  assert.match(css, /#term-panel #terminal\s*\{[^}]*min-height:0[^}]*flex:1 1 auto/s);
  assert.match(css, /\.tb-tools\s*\{[^}]*grid-template-columns:minmax\(0,1fr\) max-content max-content/s);
  assert.match(css, /html\.mobile \.scale-root #term-panel \.tb-tools #right-bar,[\s\S]*?position:static !important;inset:auto !important/);
  assert.match(css, /@media\(min-width:960px\) and \(hover:hover\) and \(pointer:fine\)[\s\S]*?\.tb \.tb-row-primary\{display:flex;width:auto/s);
  assert.match(css, /#term-panel #right-bar \.tb-btn\{width:auto/);
  assert.match(css, /@media\(orientation:landscape\) and \(max-height:500px\) and \(min-width:600px\)/);
  assert.match(css, /#right-bar\s*\{[^}]*position:static/s);
  assert.match(css, /#tb-toggle\s*\{[^}]*position:static/s);
  assert.match(css, /#term-panel \.tb\s*\{\s*max-height:none;\s*overflow:hidden;/s);
  assert.match(css, /env\(safe-area-inset-left,0px\)/);
  assert.match(css, /env\(safe-area-inset-right,0px\)/);
  assert.match(css, /html\.mobile \.scale-root #term-panel \.tb\s*\{\s*padding-right:8px;padding-left:8px/);
  assert.match(css, /html\.mobile \.scale-root #term-panel \.tb\{padding-right:6px;padding-left:6px\}/);
});

test('mobile shortcuts do not summon a closed keyboard and viewport changes refit xterm', () => {
  assert.match(terminal, /function restoreTerminalFocusAfterToolbar\s*\(/);
  assert.match(terminal, /if \(!coarsePointer \|\| document\.documentElement\.classList\.contains\('keyboard-open'\)\)/);
  assert.match(terminal, /window\.visualViewport\.addEventListener\('resize', scheduleTerminalResize/);
  assert.match(terminal, /new ResizeObserver\(scheduleTerminalResize\)/);
  assert.match(terminal, /className: 'interrupt-btn'/);
  assert.match(terminal, /className: 'enter-btn'/);
});

test('touch taps, swipes, long-press selection and the switch shortcut map to the visual cell', () => {
  const pick = name => {
    const start = terminal.indexOf('  function ' + name + '(');
    assert.ok(start >= 0, name);
    const next = terminal.indexOf('\n  function ', start + 10);
    return terminal.slice(start, next);
  };
  const handlers = {};
  const events = [];
  const selects = [];
  const timers = [];
  let focused = 0;
  let navigator_ = 0;
  let selection = '';
  // 56x47 terminal whose visual rect is 0.8x its layout size (page scale).
  const lines = {};
  lines[1] = ' 1 working · 3 idle                           │ switch  ';
  const mkLine = text => ({
    getCell: col => {
      const ch = text[col] === undefined ? ' ' : text[col];
      return { getWidth: () => 1, getChars: () => ch };
    },
  });
  const term = {
    cols: 56, rows: 47,
    modes: { mouseTrackingMode: 'any' },
    buffer: { active: { cursorY: 40, viewportY: 0, getLine: row => mkLine(lines[row] || 'hello world   /tmp/path-a.txt   done') } },
    element: { dataset: {}, addEventListener(type, fn) { handlers[type] = fn; } },
    select: (c, r, n) => { selects.push([c, r, n]); selection = 'x'; },
    hasSelection: () => !!selection,
    clearSelection: () => { selection = ''; },
    onSelectionChange: () => {},
    _core: {
      screenElement: { getBoundingClientRect: () => ({ left: 0, top: 132, width: 377.6, height: 601.6 }) },
      coreMouseService: { triggerMouseEvent: e => events.push(e) },
    },
  };
  const ctx = {
    term, Date, Math, Array, Object,
    herdrTermTargetMode: 'session',
    focusTerminal() { focused += 1; },
    openHerdrNavigator() { navigator_ += 1; },
    document: { getElementById: () => null },
    navigator: {},
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    clearTimeout: () => {},
  };
  vm.runInNewContext(
    ['terminalTouchCell', 'terminalMouseTracking', 'triggerTerminalMouse', 'terminalRowCells', 'terminalAbsRow',
      'terminalCharClass', 'terminalWordBounds', 'terminalLineBounds', 'applyTerminalSelection',
      'extendTerminalSelection', 'hideTerminalSelectionBar', 'clearTerminalSelection', 'showTerminalSelectionBar',
      'isHerdrSwitchTap', 'bindHerdrTouchMouseBridge'].map(pick).join('\n')
      + '\nvar termSelectionRange = null; var TERMINAL_LONG_PRESS_MS = 420; var TERMINAL_LONG_PRESS_SLOP = 10;'
      + '\nbindHerdrTouchMouseBridge();', ctx);
  const cellW = 377.6 / 56, cellH = 601.6 / 47;
  const at = (col, row, id = 1) => ({ identifier: id, clientX: (col + 0.5) * cellW, clientY: 132 + (row + 0.5) * cellH });
  const evt = (touches, changed) => ({ touches, changedTouches: changed || touches, prevented: false, preventDefault() { this.prevented = true; } });
  // Tap on "switch" (cols 49-54, row 1) opens the large native list, not a Herdr click.
  handlers.touchstart(evt([at(51, 1)]));
  const switchTap = evt([], [at(51, 1)]);
  handlers.touchend(switchTap);
  assert.equal(switchTap.prevented, true);
  assert.equal(navigator_, 1);
  assert.equal(events.length, 0);
  // Any other tap reports the real cell, not the unscaled one.
  handlers.touchstart(evt([at(30, 10)]));
  handlers.touchend(evt([], [at(30, 10)]));
  assert.deepEqual(events.map(e => [e.col, e.row, e.button, e.action]), [[30, 10, 0, 1], [30, 10, 0, 0]]);
  // Tap on the cursor line opens the keyboard.
  handlers.touchstart(evt([at(5, 41)]));
  handlers.touchend(evt([], [at(5, 41)]));
  assert.equal(focused, 1);
  // Finger down three rows reveals earlier output: wheel-up reports, no click.
  events.length = 0;
  handlers.touchstart(evt([at(20, 10)]));
  const move = evt([at(20, 13)]);
  handlers.touchmove(move);
  assert.equal(move.prevented, true);
  handlers.touchend(evt([], [at(20, 13)]));
  assert.ok(events.length >= 2);
  assert.ok(events.every(e => e.button === 4 && e.action === 0));
  // Long press selects the path-like word under the finger and never focuses the textarea.
  events.length = 0;
  focused = 0;
  handlers.touchstart(evt([at(16, 20)]));
  assert.equal(timers.length > 0, true);
  timers.pop()();
  assert.deepEqual(selects.at(-1), [14, 20, 15]);
  const drag = evt([at(34, 20)]);
  handlers.touchmove(drag);
  assert.equal(drag.prevented, true);
  assert.deepEqual(selects.at(-1), [14, 20, 21]);
  const release = evt([], [at(34, 20)]);
  handlers.touchend(release);
  assert.equal(release.prevented, true);
  assert.equal(focused, 0);
  assert.equal(events.length, 0);
  // A tap while text is selected only dismisses it and is not forwarded to Herdr.
  handlers.touchstart(evt([at(30, 10)]));
  const dismiss = evt([], [at(30, 10)]);
  handlers.touchend(dismiss);
  assert.equal(dismiss.prevented, true);
  assert.equal(selection, '');
  assert.equal(events.length, 0);
  // Without mouse tracking nothing is intercepted, but a long press still selects.
  term.modes.mouseTrackingMode = 'none';
  handlers.touchstart(evt([at(1, 1)]));
  const plainTap = evt([], [at(1, 1)]);
  handlers.touchend(plainTap);
  assert.equal(plainTap.prevented, false);
  assert.equal(events.length, 0);
  selects.length = 0;
  handlers.touchstart(evt([at(3, 5)]));
  timers.pop()();
  assert.equal(selects.length, 1);
  assert.match(terminal, /bindHerdrTouchMouseBridge\(\)/);
});

test('mobile toolbar is a three-row grid and the queue panel is self-drawn and keyboard operable', () => {
  assert.match(terminal, /className: 'tb-extra'/);
  assert.match(css, /html\.mobile #term-panel \.tb:not\(\[data-profile="system"\]\) \.tb-row-secondary\{[^}]*grid-template-columns:repeat\(5,minmax\(0,1fr\)\)/);
  assert.match(html, /id="term-queue-btn"/);
  assert.match(html, /id="term-queue-panel"[^>]*role="dialog"[^>]*aria-modal="true"/);
  assert.match(html, /id="term-selection-bar"[^>]*role="toolbar"/);
  assert.match(terminal, /mode: 'simple'/);
  assert.match(terminal, /event\.key === 'Escape'/);
  assert.doesNotMatch(terminal, /\bconfirm\(/);
  assert.match(css, /\.terminal-herdr-nav-option\{min-height:max\(76px/);
});

test('mobile Terminal exposes a native Herdr Workspace and tab switcher when the desktop TUI clips targets', () => {
  assert.match(html, /id="herdr-nav-btn"[^>]*aria-label="切换 Herdr Workspace 或 tab"/);
  assert.match(html, /id="herdr-nav-picker"[^>]*role="dialog"[^>]*aria-modal="true"/);
  assert.match(terminal, /function openHerdrNavigator\s*\(/);
  assert.match(terminal, /function renderHerdrNavigator\s*\(session\)/);
  assert.match(terminal, /\/files-api\/term\/runtime\/herdr-sessions\?include_snapshot=1/);
  assert.match(terminal, /\/files-api\/term\/runtime\/focus/);
  assert.match(terminal, /runtime_session:\s*sessionName/);
  assert.match(terminal, /workspace_id:\s*workspaceId/);
  assert.match(terminal, /tab_id:\s*tabId/);
  assert.match(terminal, /releaseMiniTerminalControl\(\)/);
  assert.match(terminal, /ensureTerminalConnected\('session'\)/);
  assert.match(css, /\.terminal-herdr-nav-option\s*\{[^}]*touch-action:manipulation/s);
  assert.match(css, /html\.mobile \.terminal-herdr-nav-option,[\s\S]{0,180}min-height:var\(--mobile-touch-size,44px\)/s);
});

test('X exits the Session to the system terminal without reconnecting an existing system shell', () => {
  assert.match(terminal, /if \(herdrTermTargetMode === 'system'\)[\s\S]{0,180}当前已在系统终端/);
  assert.match(terminal, /退出 Session，返回系统终端/);
});

test('transport switching ignores stale sockets and follows the exact selected pane', () => {
  assert.match(terminal, /if \(evt\.target !== active \|\| active !== ws\) return/);
  assert.match(terminal, /if \(event\.target !== active \|\| active !== herdrTermWs\) return/);
  assert.match(terminal, /selectedId === String\(herdrTermConnectedPaneId \|\| ''\)/);
  assert.match(terminal, /ttydConnectGeneration \+= 1/);
  assert.match(terminal, /connectionGeneration !== ttydConnectGeneration \|\| ttydTransport !== 'ttyd'/);
});

test('Herdr reconnect budget resets only after a validated terminal.ready', () => {
  const bind = terminal.match(/function bindHerdrBridgeSocket\s*\(active, expected\)\s*\{([\s\S]*?)\n  function connectTerm/);
  assert.ok(bind, 'Herdr WebSocket binding must exist');
  const openHandler = bind[1].match(/active\.addEventListener\('open',[\s\S]*?\n    \}\);/);
  const readyHandler = bind[1].match(/if \(payload\.type === 'terminal\.ready'\) \{([\s\S]*?)\n        updateTermMode/);
  assert.ok(openHandler && readyHandler, 'open and terminal.ready handlers must exist');
  assert.doesNotMatch(openHandler[0], /herdrTermAutoRetry\s*=\s*0/);
  assert.match(readyHandler[1], /herdrTermAutoRetry\s*=\s*0/);
});

test('Session reconnect never silently falls back to the ttyd host shell', () => {
  const ensure = terminal.match(/function ensureTerminalConnected\s*\(prefer\)\s*\{([\s\S]*?)\n  function focusTerminal/);
  const resolve = terminal.match(/async function resolveTermTarget\s*\(preferMode\)\s*\{([\s\S]*?)\n  function terminalPaneBackend/);
  assert.ok(ensure && resolve, 'terminal target routing functions must exist');
  assert.match(ensure[1], /prefer === 'session'[\s\S]*herdrTermConnectedSession[\s\S]*connectHerdrSessionTui/);
  assert.doesNotMatch(ensure[1], /resolveTermTarget\(prefer === 'agent' \? 'agent' : 'system'\)/);
  assert.match(resolve[1], /mode === 'session'/);
  assert.match(resolve[1], /Session 目标丢失/);
});

test('observe and disconnected modes disable only terminal input while keeping copy available', () => {
  assert.match(terminal, /setToolbarEnabled\(writable\)/);
  assert.match(terminal, /#tb \[data-terminal-input="1"\]/);
  assert.match(terminal, /button\.dataset\.terminalInput = '1'/);
  assert.match(terminal, /copyBtn\.className = 'tb-btn copy-btn'/);
});
