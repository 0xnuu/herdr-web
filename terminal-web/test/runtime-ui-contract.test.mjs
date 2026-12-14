import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..');
const html = readFileSync(path.join(root, 'mini.html'), 'utf8');
const agent = readFileSync(path.join(root, 'mini-agent.js'), 'utf8');
const boot = readFileSync(path.join(root, 'mini-boot.js'), 'utf8');
const core = readFileSync(path.join(root, 'mini-core.js'), 'utf8');
const terminal = readFileSync(path.join(root, 'mini-terminal.js'), 'utf8');
const runtimeComposer = readFileSync(path.join(root, 'src', 'runtime', 'composer.js'), 'utf8');
const css = readFileSync(path.join(root, 'mini.css'), 'utf8');

function classicHelper(name) {
  const start = terminal.indexOf(`  function ${name}(`);
  assert.notEqual(start, -1, `${name} helper missing`);
  const end = terminal.indexOf('\n  }', start);
  assert.notEqual(end, -1, `${name} helper end missing`);
  return vm.runInNewContext(`(${terminal.slice(start + 2, end + 4)})`);
}

test('classic Mini tabs include Files Terminal Agent Settings', () => {
  for (const tab of ['files', 'term', 'claude', 'settings']) {
    assert.match(html, new RegExp(`data-tab="${tab}"`));
  }
  assert.match(html, /tab-label">Agent</);
  assert.match(html, /tab-label">Terminal</);
  assert.match(html, /tab-label">Files</);
  assert.match(html, /data-tab="settings"><span class="tab-label">Settings<\/span><\/div>/);
  assert.doesNotMatch(html, /tab-mark">SET<\/span>/);
});

test('initial hash restoration waits for every classic tab initializer', () => {
  const coreIndex = html.indexOf('<script src="/mini-core.js');
  const terminalIndex = html.indexOf('<script src="/mini-terminal.js');
  const bootIndex = html.indexOf('<script src="/mini-boot.js');
  assert.ok(coreIndex >= 0 && coreIndex < terminalIndex && terminalIndex < bootIndex);
  assert.match(core, /let miniInitialTabFromHash = ''/);
  assert.match(core, /miniInitialTabFromHash = m\[1\]/);
  assert.doesNotMatch(core, /applyInitialTabFromHash[\s\S]*?switchToTab\(m\[1\]/);
  assert.doesNotMatch(core, /\n\s*installMiniBackGuard\(\);/);
  assert.match(boot, /if \(miniInitialTabFromHash && miniInitialTabFromHash !== currentTab\)[\s\S]*?switchToTab\(miniInitialTabFromHash, \{ fromHistory: true \}\)[\s\S]*?installMiniBackGuard\(\)/);
});

test('agent surface keeps classic controls wired for Herdr', () => {
  for (const id of ['cl-transcript', 'cl-composer', 'cl-input', 'cl-send', 'cl-interrupt', 'cl-tmux-switch', 'cl-bottom-tmux-view']) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  assert.match(agent, /function initClaude/);
  assert.match(agent, /\/term\/runtime/);
  assert.match(agent, /selectHerdrPane|\/select/);
  assert.match(css, /#claude-panel/);
});

test('both Agent composers protect Enter shortcuts across IME event orderings', () => {
  for (const source of [agent, runtimeComposer]) {
    assert.match(source, /compositionstart/);
    assert.match(source, /compositionend/);
    assert.match(source, /isComposing/);
    assert.match(source, /(?:keyCode|legacyCode)[\s\S]*229/);
    assert.match(source, /endedAt/);
  }
});

test('terminal surface keeps host shell separate from the Herdr Agent bridge', () => {
  assert.match(html, /id="term-panel"/);
  assert.match(html, /id="home-btn"/);
  assert.match(terminal, /function initTerminal/);
  assert.match(terminal, /terminal\.input|terminalBridgePath|term\/runtime\/terminal/);
  assert.match(terminal, /TTYD_BASE\s*=\s*['"]\/ttyd['"]/);
  assert.match(terminal, /function connectTtydHostShell/);
  assert.match(terminal, /function connectTerm/);
  assert.doesNotMatch(agent + terminal, /\/term\/claude|\/term\/tmux/);
});

test('classic Terminal accepts bounded pane ids from every managed Herdr session', () => {
  const isHerdrPaneId = classicHelper('isHerdrPaneId');
  assert.equal(isHerdrPaneId('herdr:remote-code:w1:p1'), true);
  assert.equal(isHerdrPaneId('herdr:default:w1:p3'), true);
  assert.equal(isHerdrPaneId('herdr:remote-code-canary:w2:p4'), true);
  assert.equal(isHerdrPaneId('tmux:default:w1:p3'), false);
  assert.equal(isHerdrPaneId('herdr:../default:w1:p3'), false);
  assert.equal(isHerdrPaneId('herdr:default:bad pane'), false);
  assert.equal(isHerdrPaneId('herdr:default:' + 'p'.repeat(257)), false);
});

test('mobile Terminal guides Herdr Agent panes without polling or desktop leakage', () => {
  const paneSuggestsHerdrMobileHint = classicHelper('paneSuggestsHerdrMobileHint');
  const shouldShowHerdrMobileHint = classicHelper('shouldShowHerdrMobileHint');
  const isHerdrMobileHintSuppressed = classicHelper('isHerdrMobileHintSuppressed');

  assert.equal(paneSuggestsHerdrMobileHint({backend: 'claude', command: 'claude'}), true);
  assert.equal(paneSuggestsHerdrMobileHint({backend: 'codex'}), true);
  assert.equal(paneSuggestsHerdrMobileHint({pane_current_command: '/opt/bin/herdr'}), true);
  assert.equal(paneSuggestsHerdrMobileHint({command: '/opt/bin/codex-s --resume abc'}), true);
  assert.equal(paneSuggestsHerdrMobileHint({backend: 'terminal', command: 'zsh'}), false);
  assert.equal(paneSuggestsHerdrMobileHint({backend: 'terminal', command: 'echo codex'}), false);
  assert.equal(paneSuggestsHerdrMobileHint(null), false);

  const visibleContext = {
    mobile: true,
    terminalActive: true,
    targetMode: 'agent',
    transport: 'herdr',
    agentPane: true,
    suppressed: false,
  };
  assert.equal(shouldShowHerdrMobileHint(visibleContext), true);
  assert.equal(shouldShowHerdrMobileHint({...visibleContext, mobile: false}), false);
  assert.equal(shouldShowHerdrMobileHint({...visibleContext, terminalActive: false}), false);
  assert.equal(shouldShowHerdrMobileHint({...visibleContext, targetMode: 'system'}), false);
  assert.equal(shouldShowHerdrMobileHint({...visibleContext, transport: 'ttyd'}), false);
  assert.equal(shouldShowHerdrMobileHint({...visibleContext, agentPane: false}), false);
  assert.equal(shouldShowHerdrMobileHint({...visibleContext, suppressed: true}), false);

  const now = 1_000_000;
  assert.equal(isHerdrMobileHintSuppressed(String(now + 1), now), true);
  assert.equal(isHerdrMobileHintSuppressed(String(now), now), false);
  assert.equal(isHerdrMobileHintSuppressed('invalid', now), false);

  for (const id of ['hint', 'hint-link', 'hint-text', 'hint-close']) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  assert.match(terminal, /HERDR_MOBILE_HINT_MS\s*=\s*72\s*\*\s*60\s*\*\s*60\s*\*\s*1000/);
  assert.match(terminal, /localStorage\.setItem\(HERDR_MOBILE_HINT_KEY/);
  assert.match(terminal, /\.tab\[data-tab="claude"\]/);
  assert.match(terminal, /document\.documentElement\.classList\.contains\('mobile'\)/);
  assert.match(terminal, /targetMode:\s*herdrTermTargetMode/);
  assert.match(terminal, /transport:\s*ttydTransport/);
  assert.match(terminal, /requestAnimationFrame\(function \(\) \{[\s\S]*?body\.classList\.contains\('tab-term'\)[\s\S]*?panel\.classList\.contains\('active'\)[\s\S]*?getComputedStyle\(panel\)\.display === 'none'[\s\S]*?wsResize\(\)/);
  assert.doesNotMatch(terminal, /setInterval\([^)]*syncHerdrMobileHint/);
  assert.match(css, /html\.mobile body\.tab-term #term-panel > \.hint\.herdr-mobile\.on/);
  assert.match(css, /html\.mobile body\.tab-term #right-bar \.tb-btn\{[\s\S]*?width:var\(--mobile-touch-size,44px\)[\s\S]*?height:var\(--mobile-touch-size,44px\)/);
  assert.match(css, /@media \(max-width:820px\), \(hover:none\) and \(pointer:coarse\) and \(max-width:1180px\)/);
  assert.match(core, /matchMedia\('\(max-width: 820px\), \(hover: none\) and \(pointer: coarse\) and \(max-width: 1180px\)'\)/);
  assert.match(css, /html\.mobile\[data-agent-ui="v2"\] :is\(\.app-header-icon,\.app-nav-close\)\{[\s\S]*?var\(--mobile-touch-size,44px\)/);
  assert.match(css, /html\.mobile #term-panel \.tb \.tb-row > button\{[\s\S]*?min-width:var\(--mobile-touch-size,44px\)/);
  assert.match(css, /html:not\(\.mobile\) #term-panel > \.hint\.herdr-mobile/);
  assert.match(css, /html\.fold-open #claude-panel\.directory-mode \.rd-spaces\{[\s\S]*?grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(css, /#claude-panel\.workspace-mode:not\(\.picker-mode\):not\(\.split-mode\) \.cl-actions\.cl-actions-icons\{[\s\S]*?height:var\(--rd-touch-size,44px\)/);
  assert.match(css, /html\.keyboard-open\[data-agent-ui="v2"\] #claude-panel\.workspace-mode:not\(\.picker-mode\):not\(\.split-mode\) \.cl-hud\{[\s\S]*?display:none !important/);
});
