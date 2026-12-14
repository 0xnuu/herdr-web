import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';

const source = readFileSync(new URL('../mini-agent.js', import.meta.url), 'utf8');
const window = {};
vm.runInNewContext(source, {
  window, document: { getElementById: () => null },
  console, setTimeout, clearTimeout, setInterval, clearInterval,
});
const model = window.__herdrCardModel;
test('Core plain text never becomes a legacy composer lock or choice menu', async () => {
  assert.equal(model.nativeComposerBlocked({ id: 'core:core:t4', backend: 'codex', status: 'idle', content: { composer: { state: 'unknown' } } }), false);
  const context = {
    cliChoiceProbeTimer: 0, escPaneSwitchGuard: null,
    isCorePane: pane => /^core:core:t/.test(pane.id),
    setPaneCliChoiceActive(id, active) { context.choice = active; },
    syncRewindComposerUi() { context.synced = true; },
  };
  const start = source.indexOf('  async function maybeOpenCliChoice(');
  const end = source.indexOf('\n  function refreshRewindCandidates(', start);
  vm.runInNewContext(source.slice(start, end), context);
  assert.equal(await context.maybeOpenCliChoice('core:core:t4'), false);
  assert.equal(context.choice, false);
  assert.equal(context.synced, true);
});
const pane = { id: 'herdr:qa:w1:p1', backend: 'codex', agent_process_id: '12', agent_session_value: 'thread-1' };
const state = () => ({
  messages: [{ id: 'old', role: 'user', text: '正在阅读的历史问题' }],
  session: 'thread-1', historyRevision: 'history-3',
  hasMoreBefore: true, beforeCursor: 'before-80', cursor: 'tail-90',
  userCursor: 'user-10', windowDetached: false,
  stickBottom: false, mode: 'chat', signature: 'rendered',
});

test('returning to a pane restores the existing DOM and reading position immediately', () => {
  const dom = new JSDOM('<main><article>历史问题</article><details open>工具输出</details></main>');
  const root = dom.window.document.querySelector('main');
  const article = root.firstChild;
  const details = root.lastChild;
  root.scrollTop = 340;
  const cache = new Map();
  model.cachePaneTranscriptView(cache, pane, root, state(), 1000);
  root.replaceChildren(dom.window.document.createTextNode('另一个窗口'));
  const view = model.restorePaneTranscriptView(cache, pane, root, 1100);
  assert.strictEqual(root.firstChild, article, 'warm navigation must not rebuild message nodes');
  assert.strictEqual(root.lastChild, details);
  assert.equal(details.open, true);
  assert.equal(root.scrollTop, 340);
  assert.equal(view.stickBottom, false);
  assert.equal(cache.has(pane.id), false, 'the active DOM is not kept as an inactive cache entry');
});

test('cached history becomes reusable only after a fresh exact session and revision match', () => {
  const dom = new JSDOM('<main>旧历史</main>');
  const root = dom.window.document.querySelector('main');
  const cache = new Map();
  model.cachePaneTranscriptView(cache, pane, root, state(), 1000);
  const view = model.restorePaneTranscriptView(cache, pane, root, 1100);
  const live = { session: 'thread-1', history_revision: 'history-3' };
  const restored = model.validatedPaneViewHistory(view, pane, live);
  assert.equal(restored.messages[0].text, '正在阅读的历史问题');
  assert.equal(restored.beforeCursor, 'before-80');
  assert.equal(model.validatedPaneViewHistory(view, pane, { ...live, session: 'thread-2' }), null);
  assert.equal(model.validatedPaneViewHistory(view, pane, { ...live, history_revision: 'history-4' }), null);
  assert.equal(model.validatedPaneViewHistory(view, pane, { session: 'thread-1' }), null);
  assert.equal(model.validatedPaneViewHistory(view, { ...pane, agent_process_id: '99' }, live), null);
});

test('pane view cache is bounded and rejects expired, replaced and oversized views', () => {
  const dom = new JSDOM('<main>history</main>');
  const root = dom.window.document.querySelector('main');
  const cache = new Map();
  for (let i = 0; i < 8; i++) model.cachePaneTranscriptView(cache, { ...pane, id: String(i) }, root, state(), 1000);
  assert.equal(cache.size, 3);
  assert.equal(model.restorePaneTranscriptView(cache, { ...pane, id: '7', agent_process_id: '99' }, root, 1100), null);
  assert.equal(model.restorePaneTranscriptView(cache, { ...pane, id: '6' }, root, 302000), null);
  model.cachePaneTranscriptView(cache, pane, root, { ...state(), messages: [{ text: 'x'.repeat(1000001) }] }, 1000);
  assert.equal(model.restorePaneTranscriptView(cache, pane, root, 1100), null);
});

function creationHarness() {
  const calls = [];
  const selected = [];
  let resolveCreate;
  let rejectCreate;
  const context = {
    createBusy: false, createOperation: null,
    herdrClaudeEls: { createCustom: { value: '/study/repos/qa' }, createModal: { _mode: 'agent' }, createConfirm: {} },
    document: { getElementById: () => ({ value: '测试任务' }) },
    createDialogMode: 'agent', createTargetSession: 'qa', herdrPrimarySession: 'qa',
    createTargetWorkspaceId: 'w1', createResumeCommand: '', createNewCommand: 'codex', createBackend: 'codex',
    paneSelectRequestSeq: 2, STUDY_ROOT: '/study', herdrSessionInventory: [], pickerExpandedSessions: new Set(),
    isCreateCwdAllowed: () => true, backendNewCommand: () => 'codex', securePromptSuffix: () => 'a'.repeat(24),
    setCreateStatus() {}, toast() {}, ensurePickerExpandSet() {},
    localStorage: { setItem() {} },
    rtFetch(url, options) {
      calls.push({ url, ...JSON.parse(options.body) });
      return new Promise((resolve, reject) => { resolveCreate = resolve; rejectCreate = reject; });
    },
    selectHerdrPane(pane) { selected.push(pane); return new Promise(() => {}); },
    closeCreateDialog() { context.closed = true; },
    loadSnapshot() { context.refreshed = true; return new Promise(() => {}); },
  };
  const start = source.indexOf('  async function confirmCreate()');
  const end = source.indexOf('\n  function openRenameDialog()', start);
  const runtimeStart = source.indexOf('  function runtimeForSession(');
  const runtimeEnd = source.indexOf('\n  function groupKey(', runtimeStart);
  vm.runInNewContext(source.slice(runtimeStart, runtimeEnd), context);
  vm.runInNewContext(source.slice(start, end), context);
  return { context, calls, selected, resolve: pane => resolveCreate(pane), reject: error => rejectCreate(error) };
}

test('creation opens its returned pane and closes the dialog without waiting for selection or inventory RTT', async () => {
  const h = creationHarness();
  const request = h.context.confirmCreate();
  await h.context.confirmCreate();
  assert.equal(h.calls.length, 1, 'double clicks must share the outstanding creation');
  assert.equal(h.context.herdrClaudeEls.createConfirm.disabled, true);
  h.resolve({ id: 'herdr:qa:p2', backend: 'codex' });
  await request;
  assert.equal(h.selected[0].id, 'herdr:qa:p2');
  assert.equal(h.context.closed, true);
  assert.equal(h.context.refreshed, true);
  assert.deepEqual(h.calls.map(call => call.url), ['/panes'], 'no redundant rename or serial select');
});

test('Core creation uses the selected runtime and keeps legacy sessions on Herdr', async () => {
  const h = creationHarness();
  h.context.herdrSessionInventory = [{ name: 'core', runtime: 'core' }];
  h.context.createTargetSession = 'core';
  const request = h.context.confirmCreate();
  assert.equal(h.calls[0].runtime, 'core');
  assert.equal(h.calls[0].runtime_session, 'core');
  h.resolve({ id: 'core:core:t1', runtime: 'core' });
  await request;
  assert.equal(h.selected[0].id, 'core:core:t1');
  assert.equal(h.context.runtimeForSession('qa'), 'herdr');
});

test('a retry reuses its creation receipt and a slow creation does not steal a later selection', async () => {
  const h = creationHarness();
  const first = h.context.confirmCreate();
  const requestId = h.calls[0].request_id;
  h.reject(new Error('connection lost'));
  await first;
  const retry = h.context.confirmCreate();
  assert.equal(h.calls[1].request_id, requestId);
  h.context.paneSelectRequestSeq += 1;
  h.resolve({ id: 'herdr:qa:p2' });
  await retry;
  assert.equal(h.selected.length, 0);
  assert.equal(h.context.createOperation, null);
});
