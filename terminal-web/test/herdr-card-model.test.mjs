import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';

const root = path.resolve(import.meta.dirname, '..');
const source = readFileSync(path.join(root, 'mini-agent.js'), 'utf8');
const coreSource = readFileSync(path.join(root, 'mini-core.js'), 'utf8');
const moreSource = readFileSync(path.join(root, 'mini-more.js'), 'utf8');
const terminalSource = readFileSync(path.join(root, 'mini-terminal.js'), 'utf8');
const css = readFileSync(path.join(root, 'mini.css'), 'utf8');
const html = readFileSync(path.join(root, 'mini.html'), 'utf8');
const grokBackendSource = readFileSync(path.join(root, '..', 'file-server', 'agent_backends', 'grok_contract.py'), 'utf8');
const codexBackendSource = readFileSync(path.join(root, '..', 'file-server', 'agent_backends', 'codex.py'), 'utf8');
const usageBackendSource = readFileSync(path.join(root, '..', 'file-server', 'routers', 'usage.py'), 'utf8');
const grokUsageSource = readFileSync(path.join(root, '..', 'file-server', 'services', 'grok_usage.py'), 'utf8');
const queueBackendSource = readFileSync(path.join(root, '..', 'file-server', 'services', 'herdr_queue.py'), 'utf8');
const windowStub = {};
const context = {
  window: windowStub,
  document: {
    getElementById() { return null; },
  },
  console,
  encodeURIComponent,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
};
windowStub.window = windowStub;
vm.runInNewContext(source, context, { filename: 'mini-agent.js' });

const model = windowStub.__herdrCardModel;
const plain = value => JSON.parse(JSON.stringify(value));

test('same-thread Codex rewind requires verified lineage and exact canonical prefix', () => {
  const points = [{receipt:'a', turn_initial:true, text:'first'}, {receipt:'b', turn_initial:true, text:'second'}];
  const record = {backend:'codex', previousSession:'same', previousHistoryRevision:'old',
    historySource:'canonical-rewind-points-v1', previousUserKeys:plain(model.rewindCanonicalPointKeys(points)),
    candidate:{historyIndex:1, text:'second'}};
  const observed = {paneExists:true, responseSession:'same', historyBaseThread:'same',
    historyRevision:'new', rewindPoints:points.slice(0,1)};
  assert.equal(model.rewindPendingReconcileDecision(record, observed), 'complete-same-thread');
  for (const changed of [{historyRevision:'old'}, {historyBaseThread:'other'}, {rewindPoints:points}, {historyIncomplete:true}]) {
    assert.equal(model.rewindPendingReconcileDecision(record, {...observed, ...changed}), 'wait');
  }
});

test('invalid named session is rejected before closing the input dialog', () => {
  for (const name of ['qa space/中文', '../escape', '.hidden', 'default', 'a'.repeat(64)]) assert.ok(model.sessionNameError(name));
  assert.equal(model.sessionNameError('qa-0923_session.1'), '');
});

test('session dialog retains invalid and server-rejected input until successful submission', async () => {
  const dom = new JSDOM('<div id="scale-root"><div id="cl-prompt-modal"><input id="cl-prompt-input"><span id="cl-prompt-status"></span><button id="cl-prompt-ok"></button></div></div>');
  const ctx = {document:dom.window.document, promptResolver:null, promptOptions:{}, promptSubmitting:false, setTimeout};
  for (const name of ['showPromptDialog', 'closePromptDialog', 'submitPromptDialog', 'sessionNameError']) {
    const match = source.match(new RegExp('  (?:async )?function ' + name + '\\([\\s\\S]*?\\n  \\}'));
    assert.ok(match); vm.runInNewContext(match[0], ctx);
  }
  let fail = true, calls = 0;
  const result = ctx.showPromptDialog({validate:ctx.sessionNameError, onSubmit:async () => {calls++; if(fail) throw new Error('already exists');}});
  const input = ctx.document.querySelector('input');
  input.value = 'qa space/中文'; await ctx.submitPromptDialog();
  assert.equal(calls, 0); assert.ok(ctx.document.querySelector('.show'));
  input.value = 'qa-session'; await ctx.submitPromptDialog();
  assert.equal(input.value, 'qa-session'); assert.ok(ctx.document.querySelector('.show'));
  assert.match(ctx.document.querySelector('#cl-prompt-status').textContent, /already exists/);
  fail = false; await ctx.submitPromptDialog();
  assert.equal(await result, 'qa-session'); assert.equal(calls, 2);
  dom.window.close();
});

test('real Codex trust heading is not a third selected option', () => {
  const text = '>─You are in /tmp/qa\nDo you trust the contents of this directory?\n  1. Yes, continue\n› 2. No, quit\nPress enter to continue';
  const view = plain(model.terminalChoiceOptions(text, 'codex'));
  assert.deepEqual(view.options.map(x => [x.label, x.selected]), [['Yes, continue', false], ['No, quit', true]]);
});

test('Codex 0.159 model picker excludes the banner and keeps numbers and descriptions', () => {
  const text = [
    '╭──────────────────────────────────────╮',
    '│ >_ OpenAI Codex (v0.159.0)           │',
    '│ model:     gpt-6.1-sol   /model to change │',
    '╰──────────────────────────────────────╯',
    'Select Model and Effort',
    'Warning: switching models mid-conversation may degrade quality',
    '› 1. GPT-6.1-Sol (default)                     Latest workhorse model for everyday coding.',
    '  2. GPT-6-Astra                               Frontier intelligence for hard problems.',
    '  3. GPT-6-Astra-Mini                          Faster, cheaper Astra.',
    '  4. GPT-6.1-Sol-Mini                          Small and quick.',
    '  5. GPT-6-Codex                               Optimized for agentic coding.',
    '  6. GPT-5.6                                   Previous generation.',
    '  7. GPT-5.5-Codex                             Legacy agentic model.',
    '  8. GPT-5.5                                   Legacy coding model.',
    '↓',
    '  enter select · esc back',
  ].join('\n');
  assert.equal(model.cliChoiceState(text, 'codex').active, true);
  const view = plain(model.terminalChoiceOptions(text, 'codex'));
  assert.equal(view.options.length, 8);
  assert.deepEqual(view.options.map(x => x.number), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(view.selectedIndex, 0);
  assert.deepEqual([view.options[0].label, view.options[0].detail, view.options[0].selected],
    ['GPT-6.1-Sol (default)', 'Latest workhorse model for everyday coding.', true]);
  assert.ok(!view.options.some(x => /OpenAI Codex/.test(x.label)));
});

test('Codex effort picker with "enter default · s session" footer is an active choice', () => {
  const text = '  Select Reasoning Level for Grok 4.7 Fast · Grok (SuperGrok)\n\n\n  1. Low\n› 2. Medium (default)\n  3. High\n  4. Extra high\n\n  enter default · s session · esc back';
  const state = plain(model.cliChoiceState(text, 'codex'));
  assert.equal(state.active, true);
  assert.deepEqual(state.shortcuts, ['s']);
  assert.equal(plain(model.terminalChoiceOptions(text, 'codex')).selectedIndex, 1);
});

test('Codex update startup menu blocks normal composer even without Esc hint', () => {
  const text = 'Update available! 0.153.3 -> 0.153.4\n› 1. Update now\n  2. Skip\n  3. Skip until next version\nPress enter to continue';
  assert.equal(model.cliChoiceState(text, 'codex').active, true);
});

test('Codex current update footer opens its three choices without treating it as a composer', () => {
  const text = "Update available · 0.156.1 → 0.157.0\nRelease notes: https://github.com/openai/codex/releases/latest\n› 1. Update now (runs installer\n     wrapped command)\n  2. Skip\n  3. Skip until next version\nenter continue · esc skip\n";
  assert.equal(model.cliChoiceState(text, 'codex').reason, 'codex-update');
  const view = plain(model.terminalChoiceOptions(text, 'codex'));
  assert.equal(view.options.length, 3);
  assert.deepEqual(view.options.map(x => x.number), [1, 2, 3]);
  assert.equal(view.options[0].selected, true);
  assert.equal(model.cliChoiceState(text + '\n› Ask Codex to do anything', 'codex').active, false);
  assert.notEqual(model.cliChoiceState(text.replace('  2. Skip', 'not an option'), 'codex').reason, 'codex-update');
});

test('OpenCode native model search is a choice even without numbered rows', () => {
  const text = 'Select model\nSearch\nRecent\nGemini 3.7 Flash\nGPT-6 Astra\nesc\nctrl+a show all  ctrl+f favorite';
  assert.equal(model.cliChoiceState(text, 'opencode').active, true);
});

test('Kimi undo shows every candidate, not just the highlighted last item', () => {
  const text = 'Select messages to undo\n↑↓ navigate · Enter select · Esc cancel\n  first task\n  second task\n❯ third task\n─────────────────\nNever Ask K3\ncontext: 3%';
  assert.deepEqual(plain(model.terminalChoiceOptions(text, 'kimi')).options.map(x => [x.label, x.selected]),
    [['first task', false], ['second task', false], ['third task', true]]);
});

test('Kimi folder trust and model candidates retain nonhighlighted alternatives', () => {
  const trust = "Trust this folder?\n↑↓ navigate · Enter select · Esc exit\n/tmp/repo\nProject-level MCP servers are disabled\n❯ Trust this folder\nEnable project MCP servers. Remembered for this folder.\nDon't trust\nExit Kimi Code. Asked again next launch.";
  assert.equal(model.cliChoiceState(trust, 'kimi').active, true);
  assert.deepEqual(plain(model.terminalChoiceOptions(trust, 'kimi')).options.map(x => x.label), ['Trust this folder', "Don't trust"]);
  const models = 'Select a model (type to search)\nTab toggle provider · ↑↓ navigate · Enter select · Esc cancel\nNote: Switching models invalidates the existing cache.\nwrapped explanatory continuation\nAll   Kimi Code\nK2.7 Coding  Kimi Code\n❯ K3  Kimi Code ← current\nK3-256k  Kimi Code\nThinking (←→ to switch)\nLow [High] Max';
  assert.equal(model.terminalChoiceOptions(models, 'kimi').options.length, 3);
});

test('Grok model alternatives are selectable even without a current marker', () => {
  const text = '❯ Grok 4.6 (current) Frontier\n  Grok 4.5 Previous\n│ ❯ /model <model> [effort] │\nEnter:send │ Shift+Tab:mode │ Ctrl+.:shortcuts';
  assert.deepEqual(plain(model.terminalChoiceOptions(text, 'grok')).options.map(x => x.label), ['Grok 4.6 (current) Frontier', 'Grok 4.5 Previous']);
});

test('confirmation content has bounded scrolling instead of hiding phone actions', () => {
  assert.match(css, /\.cl-confirm-content[\s\S]{0,500}?max-height:\s*100%/);
  assert.match(css, /\.cl-confirm-message[\s\S]{0,350}?overflow-y:\s*auto/);
  const {window} = new JSDOM('<div id="scale-root"><div id="cl-body"><div id="cl-confirm-modal"><span id="cl-confirm-message"></span></div></div></div>');
  vm.runInNewContext(classicFunction(source, 'showConfirmDialog') + '\nshowConfirmDialog({});', {
    document: window.document, confirmResolver: null, closeConfirmDialog() {},
  });
  assert.equal(window.document.querySelector('#cl-confirm-modal').parentElement.id, 'scale-root');
  window.close();
});

function classicFunction(fileSource, name) {
  const start = fileSource.indexOf(`  function ${name}(`);
  assert.notEqual(start, -1, `${name} helper missing`);
  const end = fileSource.indexOf('\n  }', start);
  assert.notEqual(end, -1, `${name} helper end missing`);
  return vm.runInNewContext(`(${fileSource.slice(start + 2, end + 4)})`);
}

test('normalizes only whitespace and trailing slashes', () => {
  assert.equal(model.normalizeWorkspaceCwd(), '(unknown)');
  assert.equal(model.normalizeWorkspaceCwd('  /Users/dev/workspace/repos/demo///  '), '/Users/dev/workspace/repos/demo');
  assert.equal(model.normalizeWorkspaceCwd('/'), '/');
});

test('builds collision-free worktree defaults from the selected repository', () => {
  const payload = {
    source: {
      repo_name: 'remote_code',
      repo_root: '/Users/dev/workspace/repos/remote_code',
      source_checkout_path: '/Users/dev/workspace/repos/remote_code',
    },
    worktrees: [
      {
        path: '/Users/dev/workspace/repos/remote_code',
        branch: 'main',
        open_workspace_id: 'w1',
      },
      {
        path: '/Users/dev/workspace/worktrees/remote_code-worktree-20260803-0704',
        branch: 'worktree/20260803-0704',
      },
    ],
  };
  assert.deepEqual(plain(model.worktreeCreateDefaults(
    { branch: 'main' },
    payload,
    new Date(2026, 7, 3, 7, 4),
  )), {
    branch: 'worktree/20260803-0704-2',
    base: 'main',
    path: '/Users/dev/workspace/worktrees/remote_code-worktree-20260803-0704-2',
    label: 'worktree-20260803-0704-2',
  });
  assert.deepEqual(
    plain(model.worktreeDialogItems(payload, 'MAIN')).map(item => item.branch),
    ['main'],
  );
  assert.deepEqual(
    plain(model.worktreeDialogItems(payload, 'worktrees/')).map(item => item.branch),
    ['worktree/20260803-0704'],
  );
});

test('selects the workspace root as a first-class generic workspace directory', () => {
  assert.deepEqual(plain(model.createDirectorySelection(
    '',
    '/Users/dev/workspace/repos/sample-service',
    'sample-service',
  )), {
    rel: '',
    abs: '',
    name: 'workspace',
  });
  assert.equal(
    model.createDirectorySelection(
      '',
      '/Users/dev/workspace/repos/sample-service',
      '通用工作区',
    ).name,
    '通用工作区',
  );
  assert.equal(model.isCreateCwdAllowed('/Users/dev/workspace', '/Users/dev/workspace'), true);
  assert.equal(model.isCreateCwdAllowed('/Users/dev/workspace/repos/demo', '/Users/dev/workspace'), true);
  assert.equal(model.isCreateCwdAllowed('/Users/dev/workspace2', '/Users/dev/workspace'), false);
  assert.match(html, /id="cl-create-selected-path"/);
  assert.match(html, /id="cl-create-advanced"/);
  assert.match(source, /通用 Workspace · 根目录/);
  assert.match(source, /使用此目录 · /);
  assert.match(source, /window\.matchMedia\('\(max-width: 520px\)'\)\.matches/);
  assert.match(source, /if \(!compactCreateViewport && \(opts\.focusSearch \|\| !createDirFilter\)\)/);
  assert.match(css, /\.cl-create-modal\.is-workspace-create \.cl-create-session-list\{display:none !important\}/);
});

test('uses stable backend launchers for new Agent sessions', () => {
  assert.equal(model.backendNewCommand('codex'), 'codex');
  assert.equal(model.backendNewCommand('claude'), 'claude');
  assert.equal(model.backendNewCommand('grok'), 'grok');
  assert.equal(model.backendNewCommand('kimi'), 'kimi');
  assert.match(source, /Codex \/ Claude \/ Grok \/ Cursor \/ Kimi/);
  assert.match(source, /data\.new_command \|\| backendNewCommand\(createBackend\)/);
  assert.match(
    source,
    /createResumeCommand \|\| createNewCommand \|\| backendNewCommand\(createBackend\)/,
  );
});

test('detects Codex and Grok CLI choice screens and keeps exact remote keys', () => {
  const codex = plain(model.cliChoiceState(
    [
      'Would you like to run the following command?',
      '› 1. Yes, proceed',
      '  2. No, and tell Codex what to do differently',
      'Press enter to confirm or esc to cancel',
    ].join('\n'),
    'codex',
  ));
  assert.equal(codex.active, true);
  assert.equal(codex.backend, 'codex');
  assert.deepEqual(codex.shortcuts, []);

  const trustMenu = [
    'Do you trust the contents of this directory?',
    'Working with untrusted contents comes with higher',
    'risk of prompt injection.',
    '› 1. Yes, continue',
    '  2. No, quit',
    'Press enter to continue',
  ].join('\n');
  const trust = plain(model.cliChoiceState(trustMenu, 'codex'));
  assert.equal(trust.active, true, 'Codex directory-trust prompt must open web choice');
  assert.equal(trust.reason, 'codex-trust');
  assert.deepEqual(
    plain(model.terminalChoiceOptions(trustMenu, 'codex')).options.map(option => ({
      number: option.number,
      label: option.label,
      selected: option.selected,
    })),
    [
      { number: 1, label: 'Yes, continue', selected: true },
      { number: 2, label: 'No, quit', selected: false },
    ],
  );

  const fasterModelMenu = [
    'Our systems are thinking a bit more about this request before responding.',
    'Hang tight or retry with a faster model for a quicker response, though it may be less capable of handling complex requests.',
    '',
    '  1. Retry with a faster model',
    '› 2. Dismiss and keep waiting',
    '  3. Learn more',
    '',
    'No action is required. Codex will keep waiting, and this menu will close when the response is ready.',
  ].join('\n');
  const fasterModel = plain(model.cliChoiceState(fasterModelMenu, 'codex'));
  assert.equal(fasterModel.active, true);
  assert.equal(fasterModel.reason, 'faster-model-wait');
  assert.equal(model.codexNativeComposerState(fasterModelMenu, ''), 'choice');
  assert.deepEqual(
    plain(model.terminalChoiceOptions(fasterModelMenu)).options.map(option => ({
      number: option.number,
      label: option.label,
      selected: option.selected,
    })),
    [
      { number: 1, label: 'Retry with a faster model', selected: false },
      { number: 2, label: 'Dismiss and keep waiting', selected: true },
      { number: 3, label: 'Learn more', selected: false },
    ],
  );
  assert.equal(
    model.cliChoiceState([
      'A normal answer mentions these actions:',
      '  1. Retry with a faster model',
      '› 2. Dismiss and keep waiting',
      '  3. Learn more',
    ].join('\n'), 'codex').active,
    false,
    'numbered prose without the Codex wait notice must not open choice mode',
  );

  const grok = plain(model.cliChoiceState(
    [
      'Grok Build Beta 0.2.111',
      'New worktree                                                                               ctrl+w',
      'Resume session                                                                             ctrl+s',
      'Changelog',
      'Quit                                                                                       ctrl+q',
    ].join('\n'),
    'grok',
  ));
  assert.equal(grok.active, false);
  assert.equal(grok.backend, 'grok');
  assert.equal(grok.reason, 'grok-home-ready');
  assert.deepEqual(grok.shortcuts, []);

  const grokModelMenu = [
    '❯ 仅回复 QA_GROK_AFTER_NEW_OK',
    "❯ Grok 4.5 (current) SpaceXAI's new frontier model",
    '────────────────────────────────────────────────',
    '│ ❯ /model <model> [effort]                      │',
    '╰───────────── Grok 4.5 (high) · always-approve ─╯',
    'Enter:send  │  Shift+Tab:mode  │  Ctrl+.:shortcuts',
  ].join('\n');
  const grokModelChoice = plain(model.cliChoiceState(grokModelMenu, 'grok'));
  assert.equal(grokModelChoice.active, true);
  assert.equal(grokModelChoice.reason, 'grok-model-choice');
  assert.deepEqual(
    plain(model.terminalChoiceOptions(grokModelMenu, 'grok')).options.map(option => option.label),
    ["Grok 4.5 (current) SpaceXAI's new frontier model"],
  );
  const grokEffortMenu = [
    '❯ High Effort (active) Highest implementation quality with extensive reasoning',
    '  Medium Effort Balanced effort with standard reasoning',
    '│ ❯ /model Grok 4.5                              │',
    '╰───────────── Grok 4.5 (high) · always-approve ─╯',
    'Enter:send  │  Shift+Tab:mode  │  Ctrl+.:shortcuts',
  ].join('\n');
  assert.equal(model.cliChoiceState(grokEffortMenu, 'grok').active, true);
  assert.deepEqual(
    plain(model.terminalChoiceOptions(grokEffortMenu, 'grok')).options.map(option => option.label),
    [
      'High Effort (active) Highest implementation quality with extensive reasoning',
      'Medium Effort Balanced effort with standard reasoning',
    ],
  );

  const longModelMenu = [
    'Select Model and Effort',
    '› 1. gpt-5.6-sol (current)',
    '   Latest frontier agentic coding model.',
    '   Best for difficult multi-file changes.',
    '  2. gpt-5.6-terra',
    '   Balanced everyday coding model.',
    '   Faster for routine work.',
    '  3. gpt-5.4',
    '   General purpose model.',
    '  4. gpt-5.3-codex',
    '   Previous Codex generation.',
    '  5. gpt-5.3-codex-spark',
    '   Fast coding model.',
    '  6. gpt-5.2-codex',
    '   Compatibility model.',
    '  7. gpt-5.1-codex-mini',
    '   Compact model.',
    'Press enter to confirm or esc to go back',
  ].join('\n');
  const modelChoice = plain(model.cliChoiceState(longModelMenu, 'codex'));
  assert.equal(modelChoice.active, true);
  assert.equal(modelChoice.reason, 'generic-choice');
  assert.equal(model.isCodexModelPicker(longModelMenu), false);
  assert.equal(plain(model.terminalChoiceOptions(longModelMenu)).options.length, 7);
  const modelMenuWithoutEsc = [
    'Select Model and Effort',
    '› 1. gpt-5.6-sol (current)',
    '  2. gpt-5.4',
    'Press enter to confirm',
  ].join('\n');
  const modelChoiceNoEsc = plain(model.cliChoiceState(modelMenuWithoutEsc, 'codex'));
  assert.equal(modelChoiceNoEsc.active, true);
  assert.equal(modelChoiceNoEsc.reason, 'codex-model-choice');
  assert.equal(model.isCodexModelPicker(modelMenuWithoutEsc), true);

  const wrappedCodexModelMenu = [
    '',
    '',
    '› 1. gpt-5.6-sol (current)  Latest',
    '                            frontier',
    '                            agentic',
    '                            coding model.',
    '  2. gpt-5.6-terra          Balanced',
    '                            agentic',
    '                            coding model',
    '                            for everyday',
    '                            work.',
    '  3. gpt-5.6-luna           Fast and',
    '                            affordable',
    '                            agentic',
    '                            coding model.',
    '  4. gpt-5.5                Frontier',
    '                            model for',
    '                            complex',
    '                            coding,',
    '                            research, and',
    '                            real-world',
    '                            work.',
    '  5. gpt-5.4                Strong model',
    '                            for everyday',
    '                            coding.',
    '  6. gpt-5.4-mini           Small, fast,',
    '                            and cost-',
    '                            efficient',
    '                            model for',
    '                            simpler',
    '                            coding tasks.',
    '  7. gpt-5.3-codex-spark    Ultra-fast',
    '                            coding model.',
    '',
    '  Press enter to confirm or esc to go back',
    '',
  ].join('\n');
  const wrappedModelChoice = plain(model.cliChoiceState(wrappedCodexModelMenu, 'codex'));
  assert.equal(
    wrappedModelChoice.active,
    true,
    'narrow wrapped Codex /model screens must still open the web choice overlay',
  );
  assert.equal(wrappedModelChoice.reason, 'generic-choice');
  assert.equal(
    plain(model.terminalChoiceOptions(wrappedCodexModelMenu)).options[0].label.includes('gpt-5.6-sol'),
    true,
  );

  const cursorModelMenu = [
    '  → Add a follow-up',
    '',
    ' Available models                       Max mode: OFF',
    '',
    ' Filter:',
    '',
    ' →  Auto',
    '    Cursor Grok 4.6          High Fast',
    '    Composer 2.5             Fast',
    '    Opus 5                   300K High',
    '    Fable 5                  1M High',
    '',
    ' 1-10 of 34',
    '',
    ' Type to filter • Enter to select • Tab to edit',
  ].join('\n');
  assert.equal(model.isCursorModelPicker(cursorModelMenu), true);
  const cursorChoice = plain(model.cliChoiceState(cursorModelMenu, 'cursor'));
  assert.equal(cursorChoice.active, true, 'cursor /model picker must lock the composer');
  assert.equal(cursorChoice.reason, 'cursor-model-choice');
  const cursorOptions = plain(model.terminalChoiceOptions(cursorModelMenu, 'cursor'));
  assert.equal(cursorOptions.options.length, 5);
  assert.equal(cursorOptions.options[0].label, 'Auto');
  assert.equal(cursorOptions.options[0].selected, true);
  assert.equal(cursorOptions.options[4].label.includes('Fable 5'), true);
  const cursorComposerIdle = plain(model.cliChoiceState([
    '  Cursor Agent',
    '  v2026.08.11-e8db854',
    '',
    '  → Plan, search, build anything',
    '',
    '  Fable 5 1M Thinking (NO ZDR) · MAX',
    '  ~/study/repos/remote_code · main',
  ].join('\n'), 'cursor'));
  assert.equal(
    cursorComposerIdle.active,
    false,
    'the cursor composer arrow is navigation chrome, never a blocking choice',
  );
  assert.equal(model.isLocalControlCommand('cursor', '/model', 0), true);
  assert.equal(model.isTranscriptResetCommand('cursor', '/new-chat', 0), true);
  assert.equal(model.isTranscriptResetCommand('cursor', '/new', 0), false);
  assert.deepEqual(
    plain(model.parseToolArgs('Read {"path":"/Users/example/apps/page.js"}')),
    { path: '/Users/example/apps/page.js' },
  );
  assert.equal(
    model.toolCopyPath({ path: '/Users/example/apps/page.js' }, 'Read {"path":"/tmp/x"}'),
    '/Users/example/apps/page.js',
  );
  assert.equal(
    model.shareableCopyPath('/Users/dev/workspace/repos/demo-app'),
    '~/workspace/repos/demo-app',
  );
  assert.equal(
    model.shareableCopyPath('/Users/dev/workspace/worktrees/demo-app-foo-20260814'),
    '~/workspace/worktrees/demo-app-foo-20260814',
  );
  assert.equal(model.shareableCopyPath('/Users/dev/workspace'), '~/workspace');
  assert.equal(model.shareableCopyPath('/tmp/scratch'), '/tmp/scratch');
  assert.equal(
    model.shareableHerdrLocation({
      runtimeSession: 'default',
      workspaceId: 'w1K',
      name: 'demo-app',
      cwd: '/Users/dev/workspace/repos/demo-app',
    }, {
      id: 'herdr:default:w1K:p9',
      runtime_session: 'default',
      workspace_id: 'w1K',
      label: 'cursor_grok_qqqbot',
      tab_number: 9,
    }),
    'session default · workspace demo-app (w1K) · window cursor_grok_qqqbot #9 · herdr:default:w1K:p9',
  );
  assert.equal(
    model.shareableHerdrLocation({
      runtimeSession: 'remote-code',
      workspaceId: 'w21',
      name: 'remote_code',
    }, null),
    'session remote-code · workspace remote_code (w21)',
  );
  assert.equal(model.backendNewCommand('cursor'), 'cursor-agent --trust');
  assert.deepEqual(
    plain(model.workspaceTabProviderMeta({ backend: 'cursor' })),
    { backend: 'cursor', icon: 'cursor', label: 'Cursor' },
  );
  assert.equal(model.formatModelLabel(null, 'cursor'), 'Cursor');
  assert.equal(model.backendNewCommand('kimi'), 'kimi');
  assert.deepEqual(
    plain(model.workspaceTabProviderMeta({ backend: 'kimi' })),
    { backend: 'kimi', icon: 'kimi', label: 'Kimi Code' },
  );
  assert.equal(model.formatModelLabel(null, 'kimi'), 'Kimi');
  assert.equal(
    model.formatModelLabel({ model: 'claude-fable-5', model_alias: 'Fable 5 1M High' }, 'cursor'),
    'Fable 5 1M High',
  );

  const cursorApprovalMenu = [
    '  $ echo FULLTEST_TOOL_OK Waiting for approval...',
    '',
    ' Run this command?',
    ' Not in allowlist: echo',
    '  → Run (once) (y)',
    '    Add Shell(echo) to allowlist? (tab)',
    '    Run Everything (shift+tab)',
    '    Skip & tell the agent what to do instead (esc or n)',
  ].join('\n');
  assert.equal(model.isCursorCommandApproval(cursorApprovalMenu), true);
  const cursorApproval = plain(model.cliChoiceState(cursorApprovalMenu, 'cursor'));
  assert.equal(cursorApproval.active, true, 'cursor shell approval must lock the composer');
  assert.equal(cursorApproval.reason, 'cursor-command-approval');
  const cursorApprovalOptions = plain(model.terminalChoiceOptions(cursorApprovalMenu, 'cursor'));
  assert.equal(cursorApprovalOptions.options[0].label.includes('Run (once)'), true);
  assert.equal(cursorApprovalOptions.options[0].selected, true);
  assert.equal(
    model.isCursorCommandApproval([
      '  Cursor Agent',
      '  → Plan, search, build anything',
      '  Auto · 9.4%',
      '  ~/study/repos/remote_code · main',
    ].join('\n')),
    false,
    'idle composer chrome is not a command-approval prompt',
  );

  const plainOutput = plain(model.cliChoiceState('Task complete.\nReady for the next prompt.', 'codex'));
  assert.equal(plainOutput.active, false);
  assert.deepEqual(plainOutput.shortcuts, []);
  const quotedInstructions = plain(model.cliChoiceState([
    '普通 Assistant 输出：',
    'Press Enter to continue or Esc to cancel.',
    '这只是说明文字，并不是终端选项。',
  ].join('\n'), 'codex'));
  assert.equal(
    quotedInstructions.active,
    false,
    'plain transcript prose must never be treated as a live CLI choice',
  );
  assert.equal(model.choiceAwarePaneStatus('idle', 'pane-4', 'pane-4', true), 'blocked');
  assert.equal(model.choiceAwarePaneStatus('working', 'pane-4', 'pane-4', true), 'blocked');
  assert.equal(model.choiceAwarePaneStatus('idle', 'pane-4', 'pane-5', true), 'idle');
  assert.equal(model.choiceAwarePaneStatus('idle', 'pane-4', 'pane-4', false), 'idle');
  assert.equal(
    model.shouldProbeCliChoice('pane.output_changed', 'pane-4', 'pane-4', false),
    true,
  );
  assert.equal(
    model.shouldProbeCliChoice('pane.output_changed', 'pane-4', 'pane-5', false),
    false,
  );
  assert.equal(
    model.shouldProbeCliChoice('pane.output_changed', 'pane-4', 'pane-4', true),
    false,
  );
  assert.equal(
    model.shouldProbeCliChoice('pane.updated', 'pane-4', 'pane-4', false),
    true,
  );
  assert.equal(
    model.shouldProbeCliChoice('transcript.changed', 'pane-4', 'pane-4', false),
    false,
  );
  assert.match(
    source,
    /pane\.updated[\s\S]*shouldProbeCliChoice\([\s\S]*scheduleCliChoiceProbe\(/,
    'a selected pane output redraw must schedule automatic CLI choice detection',
  );
  assert.equal(model.rewindOpenSnapshotDecision(null, 7), 'unavailable');
  assert.equal(
    model.rewindOpenSnapshotDecision({ active: false }, null),
    'unavailable',
  );
  assert.equal(
    model.rewindOpenSnapshotDecision({ active: false }, 7),
    'send',
  );
  assert.equal(
    model.rewindOpenSnapshotDecision({ active: true }, 7),
    'existing-choice',
  );
  assert.equal(model.cliChoiceFailureStrategy({ status: 409 }), 'refresh');
  assert.equal(model.cliChoiceFailureStrategy(new Error('response lost')), 'cancel-and-lock');
  assert.equal(
    model.cliChoiceCancelRetryDecision({
      status: 409,
      code: 'stale_cli_choice',
    }),
    'refresh-retry',
  );
  assert.equal(
    model.cliChoiceCancelRetryDecision({
      status: 409,
      code: 'another_conflict',
    }),
    'hold',
  );
  assert.equal(
    model.cliChoiceCancelRetryDecision({
      status: 500,
      code: 'stale_cli_choice',
    }),
    'hold',
  );
  assert.equal(
    model.cliChoiceCancelRetryDecision(new Error('response lost')),
    'hold',
  );
  assert.equal(model.paneSwitchSurfaceDecision({ open: false }), 'none');
  assert.equal(model.paneSwitchSurfaceDecision({
    open: true,
    mode: 'choice',
    remoteMenuOpen: true,
  }), 'preserve-choice');
  assert.equal(model.paneSwitchSurfaceDecision({
    open: true,
    mode: 'choice',
    remoteMenuOpen: true,
    dismissPending: true,
  }), 'dismiss-remote');
  assert.equal(model.paneSwitchSurfaceDecision({
    open: true,
    mode: 'rewind',
    remoteMenuOpen: true,
    rewindMenuActive: true,
  }), 'dismiss-remote');
  assert.equal(model.paneSwitchSurfaceDecision({
    open: true,
    mode: 'choice',
  }), 'hide-local');
  assert.deepEqual(
    plain(model.rewindAtomicKeyPlan(0, 128)),
    {
      state: 'ready',
      steps: 0,
      keys: ['Right', 'Escape', 'Escape', 'Enter'],
    },
    'the newest prompt is opened and confirmed in one normalized transaction',
  );
  assert.deepEqual(
    plain(model.rewindAtomicKeyPlan(2, 128)),
    {
      state: 'ready',
      steps: 2,
      keys: ['Right', 'Escape', 'Escape', 'Left', 'Left', 'Enter'],
    },
    'an older prompt is opened, selected and confirmed in one ordered transaction',
  );
  assert.deepEqual(
    plain(model.rewindAtomicKeyPlan(125, 128)),
    { state: 'too-deep', steps: 125, keys: [] },
    'the browser must not split a rewind across multiple writes',
  );
  assert.deepEqual(
    plain(model.rewindAtomicKeyPlan(-1, 128)),
    { state: 'invalid', steps: -1, keys: [] },
  );
  assert.equal(
    model.rewindOlderLoadMessage(true),
    '读取更早提问未完成，可再次点击“更早”重试；现有回退点仍可使用。',
  );
  assert.equal(model.rewindOlderLoadMessage(false), '已到最早提问。');

  const compact = plain(model.terminalChoiceOptions([
    'Choose where to rewind',
    '› 1. 修复登录状态',
    '  2. 调整移动端布局',
    'Press enter to confirm or esc to cancel',
  ].join('\n')));
  assert.deepEqual(compact, {
    options: [
      { index: 0, number: 1, label: '修复登录状态', selected: true },
      { index: 1, number: 2, label: '调整移动端布局', selected: false },
    ],
    selectedIndex: 0,
  });
  assert.match(html, /id="cl-rewind-options"[^>]+role="listbox"/);
  assert.match(html, /id="cl-rewind-up"[^>]+data-rewind-key="Left"/);
  assert.match(html, /id="cl-rewind-down"[^>]+data-rewind-key="Right"/);
  assert.match(html, /id="cl-rewind-confirm"/);
  assert.match(html, /id="cl-rewind-cancel"/);
  assert.match(html, /id="cl-cli-left"[^>]+data-cli-key="Left"/);
  assert.match(html, /id="cl-cli-right"[^>]+data-cli-key="Right"/);
  assert.match(html, /id="cl-cli-confirm"[^>]+data-cli-key="Enter"/);
  assert.match(html, /id="cl-cli-escape"[^>]+data-cli-key="Escape"/);
  assert.doesNotMatch(html, /id="cl-esc-preview-text"[^>]*>\s*<pre/);
  assert.doesNotMatch(source, /lines\.slice\(-42\)/);
  const candidates = plain(model.rewindCandidates([
    { id: 'a1', role: 'assistant', text: 'answer' },
    { id: 'u1', role: 'user', text: '第一个问题' },
    { id: 'u2', role: 'user', text: '第二个问题\n继续说明' },
  ], 8));
  assert.deepEqual(candidates.map(item => item.label), ['第一个问题', '第二个问题 继续说明']);
  const priorHistory = [
    { id: 'u1', role: 'user', text: 'one' },
    { id: 'u2', role: 'user', text: 'two' },
    { id: 'u3', role: 'user', text: 'three' },
  ];
  const priorKeys = plain(model.transcriptUserKeys(priorHistory));
  assert.equal(model.rewindBranchHistoryMatches(
    priorKeys,
    2,
    priorHistory.slice(0, 2),
  ), true);
  assert.equal(model.rewindBranchHistoryMatches(
    priorKeys,
    1,
    [priorHistory[0], priorHistory[2]],
  ), false);
  const duplicateHistory = [
    { role: 'user', text: '继续' },
    { role: 'user', text: '继续' },
    { role: 'user', text: '最后一个问题' },
  ];
  const duplicateCandidates = plain(model.rewindCandidates(duplicateHistory, 8));
  assert.deepEqual(duplicateCandidates.map(item => item.historyIndex), [0, 1, 2]);
  assert.equal(model.rewindBranchHistoryMatches(
    plain(model.transcriptUserKeys(duplicateHistory)),
    duplicateCandidates[1].historyIndex,
    duplicateHistory.slice(0, 1),
  ), true);
  const forkSource = [
    { id: 'm-codex-41', role: 'user', text: '保留的问题' },
    { id: 'm-codex-57', role: 'user', text: '需要回退的问题' },
  ];
  const forkResult = [
    { id: 'm-codex-3', role: 'user', text: '保留的问题' },
  ];
  const forkKeys = plain(model.transcriptUserKeys(forkSource));
  assert.doesNotMatch(forkKeys.join('\n'), /m-codex-/);
  assert.equal(model.rewindBranchHistoryMatches(forkKeys, 1, forkResult), true);
  const canonicalSource = [
    { receipt: 'receipt-a', turn_initial: true, text: '问题 A' },
    { receipt: 'receipt-b', turn_initial: true, text: '问题 B' },
    { receipt: 'receipt-c', turn_initial: true, text: '问题 C' },
  ];
  const canonicalSourceKeys = plain(model.rewindCanonicalPointKeys(canonicalSource));
  assert.equal(canonicalSourceKeys.length, 3);
  assert.doesNotMatch(
    canonicalSourceKeys.join('\n'),
    /receipt-/,
    'branch history is semantic because inherited fork receipts can be reserialized',
  );
  assert.equal(
    model.rewindBranchCanonicalHistoryMatches(
      canonicalSourceKeys,
      1,
      [{ ...canonicalSource[0], receipt: 'forked-receipt-a' }],
      { firstPromptReset: false, historyTruncated: false },
    ),
    true,
    'a canonical branch ending before B is proven from native receipts',
  );
  assert.equal(
    model.rewindBranchCanonicalHistoryMatches(
      canonicalSourceKeys,
      1,
      [],
      { firstPromptReset: false, historyTruncated: false },
    ),
    false,
    'an empty bounded or incomplete response cannot falsely confirm the B branch',
  );
  assert.equal(model.codexBacktrackScreenState('No previous message to edit.').state, 'failed');
  assert.equal(model.codexBacktrackScreenState('normal transcript overlay').state, 'inactive');
  assert.equal(model.codexBacktrackScreenState([
    '/ T R A N S C R I P T /',
    'q to quit   esc/← to edit prev   → to edit next   enter to edit message',
  ].join('\n')).state, 'selecting');
  assert.equal(model.codexBacktrackScreenState([
    '/ T R A N S C R I P T /   2/3',
    '↑/↓ to scroll   pgup/pgdn to page   home/end to jump',
    'q to quit   esc/← to edit prev   → to edit next   ent',
  ].join('\n')).state, 'selecting', 'the real narrow Codex footer must remain cancellable');
  assert.equal(model.codexBacktrackScreenState([
    '普通回复在解释快捷键：',
    'q to quit   esc/← to edit prev   → to edit next   enter to edit message',
  ].join('\n')).state, 'inactive', 'quoted shortcut prose is not a live transcript overlay');
  const emptyComposerAnsi = [
    '\u001b[0m\u001b[48;2;244;241;230m                    \u001b[0m',
    '\u001b[1m»\u001b[0m\u001b[48;2;244;241;230m \u001b[0m\u001b[2m'
      + '\u001b[48;2;244;241;230mExplain this codebase\u001b[0m',
    '  \u001b[38;2;213;144;48mgpt-5.6-sol ultra fast\u001b[0m'
      + '\u001b[2m · \u001b[0m/tmp/demo',
  ].join('\n');
  const typedPlaceholderAnsi = [
    '\u001b[0m\u001b[48;2;244;241;230m                    \u001b[0m',
    '\u001b[1m»\u001b[0m\u001b[48;2;244;241;230m Explain this codebase\u001b[0m',
    '  \u001b[38;2;213;144;48mgpt-5.6-sol ultra fast\u001b[0m'
      + '\u001b[2m · \u001b[0m/tmp/demo',
  ].join('\n');
  assert.equal(
    model.codexNativeComposerState(
      '\n» Explain this codebase\n\n  gpt-5.6-sol ultra fast · /tmp/demo',
      emptyComposerAnsi,
    ),
    'empty-main',
    'the dim Codex placeholder proves an empty native composer',
  );
  assert.equal(
    model.codexNativeComposerState(
      '\n» Ask Codex anything\n\n  gpt-5.6-sol ultra fast · /tmp/demo',
      emptyComposerAnsi.replace('Explain this codebase', 'Ask Codex anything'),
    ),
    'empty-main',
    'any fully dim Codex placeholder proves an empty native composer',
  );
  assert.equal(model.codexNativeComposerState(
    '\n› Ask Codex to do anything\n  gpt-6-astra high · /tmp/demo',
    '\u001b[0m\u001b[1m›\u001b[0m \u001b[0m\u001b[2mAsk Codex to do anything\u001b[0m\r\n  gpt-6-astra high · /tmp/demo',
  ), 'empty-main', 'Codex 0.153 uses a single-angle marker');
  assert.equal(model.codexNativeComposerState(
    '\n› Ask Codex to do anything',
    '\u001b[1m›\u001b[0m Ask Codex to do anything\u001b[0m',
  ), 'draft');
  assert.equal(
    model.codexNativeComposerState(
      '\n» Explain this codebase\n\n  gpt-5.6-sol ultra fast · /tmp/demo',
      typedPlaceholderAnsi,
    ),
    'draft',
    'typed text equal to a placeholder must not be mistaken for an empty composer',
  );
  const unclosedDimComposerAnsi = [
    '\u001b[1m»\u001b[0m \u001b[2mAsk Codex anything',
    '  gpt-5.6-sol ultra fast · /tmp/demo',
  ].join('\n');
  assert.equal(
    model.codexNativeComposerState(
      '\n» Ask Codex anything\n\n  gpt-5.6-sol ultra fast · /tmp/demo',
      unclosedDimComposerAnsi,
    ),
    'draft',
    'a clipped ANSI line with an unclosed dim span cannot prove an empty composer',
  );
  const mixedStyleComposerAnsi = [
    '\u001b[1m»\u001b[0m \u001b[2mAsk \u001b[22mCodex\u001b[0m',
    '  gpt-5.6-sol ultra fast · /tmp/demo',
  ].join('\n');
  assert.equal(
    model.codexNativeComposerState(
      '\n» Ask Codex\n\n  gpt-5.6-sol ultra fast · /tmp/demo',
      mixedStyleComposerAnsi,
    ),
    'draft',
    'mixed dim and normal prompt text must fail closed as a draft',
  );
  assert.equal(
    model.codexNativeComposerState(
      '\n» 未发送的中文草稿\n\n  gpt-5.6-sol ultra fast · /tmp/demo',
      typedPlaceholderAnsi.replace('Explain this codebase', '未发送的中文草稿'),
    ),
    'draft',
  );
  assert.equal(
    model.codexNativeComposerState(
      'Do you trust the contents of this directory?\n'
        + '› 1. Yes, continue\n  2. No, quit\nPress enter to continue',
      '',
    ),
    'trust',
  );
  assert.equal(
    model.codexNativeComposerState(
      '/ T R A N S C R I P T /\n'
        + 'q to quit   esc/← to edit prev   → to edit next   enter to edit message',
      emptyComposerAnsi,
    ),
    'rewind',
  );
  const rewindEpochPayload = {
    session: 'session-current',
    session_meta: {
      id: 'session-current',
      forked_from_id: 'session-parent',
    },
    cursor: 'cursor-42',
    user_turn_cursor: 'rewind-receipt-b',
    has_more_before: false,
    rewind_has_more_before: false,
    rewind_points: [
      {
        receipt: 'rewind-receipt-a',
        turn_id: 'turn-a',
        text: '问题 A',
      },
      {
        receipt: 'rewind-receipt-b',
        turn_id: 'turn-b',
        text: '问题 B',
      },
    ],
    messages: [
      { role: 'user', payload_id: 'receipt-a', text: '问题 A' },
      { role: 'user', payload_id: 'receipt-steer', text: '同回合追加，不是回退点' },
      { role: 'assistant', payload_id: 'answer-a', text: '回答 A' },
      { role: 'user', payload_id: 'receipt-b', text: '问题 B' },
    ],
  };
  const rewindEpochSnapshot = plain(model.rewindTranscriptSnapshot(rewindEpochPayload));
  const rewindEpoch = {
    ...rewindEpochSnapshot,
    tailUserKeys: rewindEpochSnapshot.userKeys.slice(),
  };
  assert.equal(rewindEpoch.sessionId, 'session-current');
  assert.equal(rewindEpoch.sessionMetaId, 'session-current');
  assert.equal(rewindEpoch.forkedFromSession, 'session-parent');
  assert.equal(rewindEpoch.hasMoreBefore, false);
  assert.deepEqual(
    rewindEpoch.userKeys,
    ['rewind-receipt-a', 'rewind-receipt-b'],
    'the native turn receipts, not all visible user rows, bind rewind distance',
  );
  assert.deepEqual(
    plain(model.rewindCandidates(rewindEpoch.rewindPoints, 8))
      .map(candidate => candidate.label),
    ['问题 A', '问题 B'],
    'a same-turn steer row is visible in transcript but absent from native rewind choices',
  );
  assert.equal(
    model.rewindTranscriptEpochMatches(rewindEpoch, rewindEpochPayload),
    true,
    'an unchanged transcript epoch must remain executable',
  );
  assert.equal(
    model.rewindTranscriptEpochMatches(rewindEpoch, {
      ...rewindEpochPayload,
      cursor: 'cursor-43',
    }),
    true,
    'assistant/tool output may change the rollout cursor without changing native rewind points',
  );
  assert.equal(
    model.rewindTranscriptEpochMatches(rewindEpoch, {
      ...rewindEpochPayload,
      user_turn_cursor: 'rewind-receipt-c',
      rewind_points: rewindEpochPayload.rewind_points.concat({
        receipt: 'rewind-receipt-c',
        turn_id: 'turn-c',
        text: '问题 C',
      }),
    }),
    false,
    'a newer user turn must invalidate the bound rewind distance',
  );
  let confirmationPrepared = true;
  confirmationPrepared = model.rewindPreparationSurvivesObservation(
    confirmationPrepared,
    {
      includeStyle: false,
      composerState: 'unknown',
      canonicalEpochMatches: true,
    },
  );
  assert.equal(confirmationPrepared, true, 'ordinary output/poll drift keeps first confirm armed');
  assert.equal(model.rewindConfirmIntent(1000, 4500), 'execute');
  confirmationPrepared = model.rewindPreparationSurvivesObservation(
    confirmationPrepared,
    { canonicalEpochMatches: false },
  );
  assert.equal(confirmationPrepared, false, 'a new canonical user turn disables execution');
  assert.equal(
    model.rewindPreparationSurvivesObservation(true, {
      includeStyle: true,
      composerState: 'draft',
      canonicalEpochMatches: true,
    }),
    false,
    'a freshly proved native draft also disables execution',
  );
  assert.equal(
    model.rewindTranscriptSnapshot({
      ...rewindEpochPayload,
      session_meta: {},
    }),
    null,
    'missing session metadata must fail closed',
  );
  const projectedWithBootstrap = plain(model.rewindCandidates([
    {
      id: 'bootstrap',
      role: 'user',
      kind: 'text',
      text: '# AGENTS.md instructions for /tmp/demo\n<INSTRUCTIONS>\ninternal\n</INSTRUCTIONS>',
    },
    {
      id: 'env',
      role: 'user',
      kind: 'text',
      text: '<environment_context>\n<cwd>/tmp/demo</cwd>\n</environment_context>',
    },
    { id: 'real-1', role: 'user', kind: 'text', text: '第一个真实问题' },
    { id: 'real-2', role: 'user', kind: 'text', text: '第二个真实问题' },
  ], 8));
  assert.deepEqual(
    projectedWithBootstrap.map(item => item.label),
    ['第一个真实问题', '第二个真实问题'],
  );
  assert.equal(model.cliChoiceCancelKey('rewind', 'codex'), 'q');
  assert.equal(model.cliChoiceCancelKey('choice', 'codex'), 'Escape');
  assert.match(source, /\/panes\/' \+ encodeURIComponent\(paneId\) \+ '\/rewind'/);
  assert.match(source, /selected_rewind_receipt:\s*selectedCandidate\.receipt/);
  assert.doesNotMatch(source, /keys:\s*keyPlan\.keys[\s\S]*expected_revision/);
  assert.match(source, /expected_user_turn_cursor:\s*boundEpoch\.userTurnCursor/);
  assert.match(source, /transcript\?limit=300&rewind=true/);
  assert.match(source, /const operationSeq = \+\+escOperationSeq/);
  assert.match(source, /operationSeq === escOperationSeq[\s\S]*String\(claudeTarget\.id \|\| ''\) === paneId/);
  assert.match(
    source,
    /selected_rewind_receipt:\s*selectedCandidate\.receipt/,
  );
  assert.match(source, /if \(!isCurrentOperation\(\)\) return false/);
  assert.match(source, /visibleChoice && visibleChoice\.genericActive[\s\S]*showEscNav\('choice'\)[\s\S]*return true;/);
  assert.match(source, /uiKey === 'Left' \? -1 : \(uiKey === 'Right' \? 1 : 0\)/);
  assert.match(source, /keys:\s*\[uiKey\]/);
  assert.match(source, /interaction:\s*true/);
  assert.match(source, /expected_revision:\s*expectedRevision/);
  assert.doesNotMatch(source, /policy\.nav\s*&&\s*policy\.nav\[uiKey\]/);
  assert.match(
    source,
    /createTargetSession = String\(\s*createOptions\.session\s*\|\|\s*activeDirectorySession\s*\|\|\s*createTargetSession/,
  );
});

test('restores a persisted rewind point by distance from the newest prompt without fallback', () => {
  const rows = Array.from({ length: 10 }, (_, index) => ({
    key: `prompt-${index}`,
    label: `问题 ${index}`,
  }));
  assert.deepEqual(
    plain(model.rewindPersistedSelection(rows.slice(-3), {
      selectedKey: 'prompt-2',
      selectedIndex: 2,
      selectedFromEnd: 7,
    }, true)),
    { state: 'needs-older', index: -1 },
  );
  assert.deepEqual(
    plain(model.rewindPersistedSelection(rows, {
      selectedKey: 'prompt-2',
      selectedIndex: 2,
      selectedFromEnd: 7,
    }, true)),
    { state: 'resolved', index: 2 },
  );
  assert.deepEqual(
    plain(model.rewindPersistedSelection(rows.slice(-3), {
      selectedKey: 'missing-key',
      selectedIndex: 1,
    }, false)),
    { state: 'unresolved', index: -1 },
    'a stale page-local selectedIndex must never select a different prompt',
  );
  assert.equal(model.transcriptNextBeforeCursor({ next_before: 160 }), '160');
  assert.equal(model.transcriptNextBeforeCursor({ has_more_before: true }), null);
  assert.match(source, /selectedFromEnd:\s*record\.selectedFromEnd/);
  assert.match(source, /restorePersistedRewindSelection/);
  assert.doesNotMatch(
    source.match(/async function maybeOpenCliChoice\([\s\S]*?\n  \}\n\n  function refreshRewindCandidates/)[0],
    /activeMarker\.selectedIndex/,
  );
  assert.match(source, /const beforeCursor = transcriptBeforeCursor/);
  assert.match(source, /data\.next_before/);
  assert.doesNotMatch(
    source.match(/async function loadOlderTranscript\([\s\S]*?\n  \}\n\n  function renderBottomStrip/)[0],
    /String\(transcriptCache\.length\)/,
  );
});

test('projects the transcript to the exact branch boundary selected for rewind', () => {
  assert.equal(typeof model.rewindBranchProjectedMessages, 'function');
  const messages = [
    { id: 'user-a', role: 'user', text: '问题 A' },
    { id: 'assistant-a', role: 'assistant', text: 'ACK_A' },
    { id: 'user-b', role: 'user', text: '问题 B' },
    { id: 'assistant-b', role: 'assistant', text: 'ACK_B' },
    { id: 'user-c', role: 'user', text: '问题 C' },
    { id: 'assistant-c', role: 'assistant', text: 'ACK_C' },
  ];
  const candidates = plain(model.rewindCandidates(messages, 8));

  assert.deepEqual(
    plain(model.rewindBranchProjectedMessages(messages, candidates[1])),
    messages.slice(0, 2),
    'selecting B keeps only the complete A turn before the branch boundary',
  );
  assert.deepEqual(
    plain(model.rewindBranchProjectedMessages(messages, candidates[0])),
    [],
    'selecting the first real question projects an empty conversation',
  );

  const duplicateMessages = [
    { id: 'duplicate-user-1', role: 'user', text: '继续' },
    { id: 'duplicate-answer-1', role: 'assistant', text: 'ACK_1' },
    { id: 'duplicate-user-2', role: 'user', text: '继续' },
    { id: 'duplicate-answer-2', role: 'assistant', text: 'ACK_2' },
    { id: 'duplicate-user-3', role: 'user', text: '继续' },
    { id: 'duplicate-answer-3', role: 'assistant', text: 'ACK_3' },
  ];
  const duplicateCandidates = plain(model.rewindCandidates(duplicateMessages, 8));
  assert.deepEqual(
    plain(model.rewindBranchProjectedMessages(
      duplicateMessages,
      duplicateCandidates[1],
    )),
    duplicateMessages.slice(0, 2),
    'duplicate prompt text must truncate by candidate.historyIndex, not a text search',
  );

  const missingCandidateProjection = model.rewindBranchProjectedMessages(messages, null);
  assert.deepEqual(
    plain(missingCandidateProjection),
    messages,
    'a missing candidate must fail closed without hiding any transcript history',
  );
  assert.notStrictEqual(
    missingCandidateProjection,
    messages,
    'the fail-closed result is an independent list and cannot mutate the source',
  );
  assert.deepEqual(
    plain(model.rewindBranchProjectedMessages(messages, { historyIndex: 99 })),
    messages,
    'an out-of-range candidate must also fail closed to an unchanged projection',
  );
  assert.deepEqual(
    plain(model.rewindBranchProjectedMessages(messages, {
      historyIndex: 1,
      receipt: 'canonical-receipt-outside-bounded-page',
    })),
    messages,
    'a missing canonical receipt must not reinterpret its index inside a bounded transcript',
  );

  const steerMessages = [
    {
      id: 'user-a',
      receipt: 'receipt-a',
      turn_id: 'turn-a',
      turn_initial: true,
      role: 'user',
      text: '问题 A',
    },
    { id: 'assistant-a', role: 'assistant', text: 'ACK_A' },
    {
      id: 'steer-a',
      receipt: 'receipt-steer',
      turn_id: 'turn-a',
      turn_initial: false,
      role: 'user',
      text: '同回合补充',
    },
    { id: 'assistant-steer', role: 'assistant', text: 'ACK_STEER' },
    {
      id: 'user-b',
      receipt: 'receipt-b',
      turn_id: 'turn-b',
      turn_initial: true,
      role: 'user',
      text: '问题 B',
    },
    { id: 'assistant-b', role: 'assistant', text: 'ACK_B' },
  ];
  const canonicalB = plain(model.rewindCandidates([
    steerMessages[0],
    steerMessages[4],
  ], 8))[1];
  assert.deepEqual(
    plain(model.rewindBranchProjectedMessages(steerMessages, canonicalB)),
    steerMessages.slice(0, 4),
    'selecting B preserves the complete A turn including its same-turn steer',
  );
  assert.deepEqual(
    plain(model.rewindCandidates(steerMessages, 8)).map(candidate => candidate.receipt),
    ['receipt-a', 'receipt-b'],
    'same-turn steer is not exposed as an 上问 or rewind point',
  );
});

test('revalidates the active transcript and snapshot after a verified rewind submission', () => {
  const completion = source.match(
    /function completeRewindRemoteSubmission\([\s\S]*?\n  \}\n\n  function scheduleRewindRemoteSubmissionVerification/,
  );
  assert.ok(completion, 'verified rewind completion path must be present');
  const block = completion[0];
  const clearIndex = block.indexOf('clearRewindRemoteComposer(id)');
  const transcriptRefreshIndex = block.indexOf('loadTranscriptQuiet({');
  const snapshotRefreshIndex = block.indexOf('loadSnapshot({ revalidate: true })');

  assert.ok(clearIndex >= 0, 'verified submission must clear the remote composer lock');
  assert.ok(
    transcriptRefreshIndex > clearIndex,
    'the unprojected transcript must be revalidated after the remote composer lock is cleared',
  );
  assert.match(
    block,
    /loadTranscriptQuiet\(\{\s*force:\s*true,\s*forceBottom:\s*true,\s*revalidate:\s*true,\s*\}\)\.catch/,
    'the refresh must bypass cached projected DOM and follow any in-flight transcript request',
  );
  assert.ok(
    snapshotRefreshIndex > clearIndex,
    'activity state must be revalidated after verified submission',
  );
  assert.match(
    block,
    /schedulePostRewindSettleRefresh\(id\)/,
    'verified completion must keep a bounded refresh path alive after optimistic state clears',
  );

  const scheduler = source.match(
    /function schedulePostRewindSettleRefresh\(paneId\) \{[\s\S]*?\n  \}\n\n  function messageKind/,
  );
  assert.ok(scheduler, 'dedicated post-rewind settle scheduler must be present');
  assert.match(
    source,
    /POST_REWIND_SETTLE_DELAYS_MS = \[1500, 3500, 10000, 15000, 30000\]/,
    'settle refreshes must stay low-frequency and stop after about one minute',
  );
  assert.match(
    scheduler[0],
    /refresh\.attempt >= POST_REWIND_SETTLE_DELAYS_MS\.length/,
    'the settle loop must have a fixed attempt bound',
  );
  assert.match(scheduler[0], /!stillCurrent \|\| !claudeUiIsActive\(\)/);
  assert.match(
    scheduler[0],
    /loadTranscriptQuiet\(\{[\s\S]*?revalidate:\s*true,[\s\S]*?loadSnapshot\(\{ revalidate: true \}\)/,
    'each settle pass must refresh both transcript content and runtime status',
  );
  assert.doesNotMatch(
    scheduler[0],
    /optimisticMessagesForPane|rewindRemoteComposerRecord|setInterval/,
    'settling must not depend on state that completion just cleared or become an unbounded poll',
  );

  const paneSwitchCancellation = source.match(
    /function cancelOptimisticTranscriptRefreshesForPane\(paneId\) \{[\s\S]*?\n  \}/,
  );
  assert.ok(paneSwitchCancellation);
  assert.match(
    paneSwitchCancellation[0],
    /cancelPostRewindSettleRefresh\(paneId\)/,
    'switching panes must cancel the old pane settle loop',
  );
  const visibilityLifecycle = source.match(
    /function bindClaudeVisibilityLifecycle\(\) \{[\s\S]*?\n  \}\n\n  function revokeAttachmentPreview/,
  );
  assert.ok(visibilityLifecycle);
  assert.match(
    visibilityLifecycle[0],
    /if \(!claudeUiIsActive\(\)\)[\s\S]*cancelPostRewindSettleRefreshes\(\)/,
    'hiding the Agent page must cancel all settle loops immediately',
  );
});

test('keeps rewind locks fail-closed across metadata drift, cancellation, navigation, and branch failure', async () => {
  assert.equal(model.rewindPaneGenerationConflict('generation-a', 'generation-b'), true);
  assert.equal(model.rewindPaneGenerationConflict('', 'generation-b'), false);
  assert.equal(model.rewindPaneGenerationConflict('generation-a', ''), false);
  const markerRecords = new Map([['pane-a', { active: true }]]);
  assert.equal(model.clearRewindMenuActiveRecord(markerRecords, 'pane-a'), true);
  assert.equal(markerRecords.has('pane-a'), false);
  assert.equal(model.clearRewindMenuActiveRecord(markerRecords, 'pane-a'), false);
  let releaseOldDismiss;
  const delayedOldDismiss = new Promise(resolve => { releaseOldDismiss = resolve; });
  const newPaneMarkers = new Map([['pane-new', { active: true }]]);
  const lateDismiss = delayedOldDismiss.then(() => {
    const mayHide = model.escSurfaceDismissOwnsCurrent(
      'pane-old',
      7,
      'pane-new',
      'pane-new',
      8,
    );
    if (mayHide) newPaneMarkers.delete('pane-new');
    return mayHide;
  });
  releaseOldDismiss(true);
  assert.equal(await lateDismiss, false);
  assert.equal(
    newPaneMarkers.has('pane-new'),
    true,
    'a delayed old-pane q response must not close or clear the new-pane surface',
  );
  const clearMarker = source.match(
    /function clearRewindMenuActive\(paneId\) \{[\s\S]*?\n  \}\n\n  function abortRewindHistoryLoad/,
  );
  assert.ok(clearMarker, 'active marker clear path must be present');
  assert.doesNotMatch(clearMarker[0], /\bconfirmed\b/);

  const snapshotReconcile = source.match(
    /function reconcileRewindStateWithSnapshot\([\s\S]*?\n  \}\n\n  async function reconcileRewindRemoteComposer/,
  );
  assert.ok(snapshotReconcile, 'snapshot rewind reconciliation must be present');
  assert.match(snapshotReconcile[0], /activeFingerprintConflicts/);
  assert.match(snapshotReconcile[0], /reconcileActiveRewindMarkerForPane/);
  assert.match(snapshotReconcile[0], /dismissFingerprintConflicts/);
  assert.match(snapshotReconcile[0], /reconcileChoiceDismissPendingForPane/);

  const activeMarkerReconcile = source.match(
    /async function reconcileActiveRewindMarkerForPane\([\s\S]*?\n  \}\n\n  function reconcileRewindStateWithSnapshot/,
  );
  assert.ok(activeMarkerReconcile, 'active rewind marker verifier must be present');
  assert.match(activeMarkerReconcile[0], /REWIND_MENU_PAINT_GUARD_MS/);
  assert.match(activeMarkerReconcile[0], /paintGuardRemaining/);
  assert.match(activeMarkerReconcile[0], /inactiveObservations \+= 1/);
  assert.match(activeMarkerReconcile[0], /inactiveObservations >= 2/);
  assert.match(activeMarkerReconcile[0], /inactiveRevision/);

  const dismissReconcile = source.match(
    /async function reconcileChoiceDismissPendingForPane\([\s\S]*?\n  \}\n\n  function startEscPreview/,
  );
  assert.ok(dismissReconcile, 'dismiss reconciliation must be present');
  assert.match(dismissReconcile[0], /rewindPaneGenerationConflict/);
  assert.match(dismissReconcile[0], /cancelRemoteChoiceForPane/);
  assert.doesNotMatch(dismissReconcile[0], /rewindFingerprintsConflict/);
  assert.match(dismissReconcile[0], /escSurfaceDismissOwnsCurrent/);
  assert.ok(
    dismissReconcile[0].indexOf('escSurfaceDismissOwnsCurrent(')
      < dismissReconcile[0].indexOf('hideEscNav(id, record.surfaceGeneration)'),
    'a background cancel retry may hide the component only after fresh confirmation',
  );

  const dismiss = source.match(
    /async function dismissEscNav\(\) \{[\s\S]*?\n  \}\n\n  function choiceDismissRetryDelay/,
  );
  assert.ok(dismiss, 'rewind cancel handler must be present');
  assert.ok(
    dismiss[0].indexOf('const cancelled = await cancelRemoteChoiceForPane')
      < dismiss[0].indexOf('hideEscNav(paneId, surfaceGeneration)', dismiss[0].indexOf('const cancelled')),
    'the component must remain visible until q is proven closed',
  );
  assert.match(dismiss[0], /取消未确认/);
  assert.match(dismiss[0], /const surfaceGeneration = escSurfaceOperationGeneration/);
  assert.match(dismiss[0], /escSurfaceDismissOwnsCurrent/);

  const paneSelect = source.match(
    /async function selectHerdrPane\(pane, opts\) \{[\s\S]*?\n  \}\n\n  async function refreshClaude/,
  );
  assert.ok(paneSelect, 'pane selection handler must be present');
  assert.match(paneSelect[0], /const nextPaneId = String\(pane\.id \|\| ''\)/);
  assert.match(paneSelect[0], /const inheritedSwitchFromPaneId = escPaneSwitchGuard/);
  assert.match(paneSelect[0], /let switchDismissFromPaneId = ''/);
  assert.match(paneSelect[0], /let switchDismissPromise = null/);
  assert.match(paneSelect[0], /paneSwitchSurfaceDecision\(\{/);
  assert.match(
    paneSelect[0],
    /switchSurfaceDecision === 'preserve-choice'[\s\S]*?setPaneCliChoiceActive\(previousPaneId, true\)[\s\S]*?hideEscNav\(previousPaneId, escSurfaceOperationGeneration\)/,
  );
  assert.doesNotMatch(
    paneSelect[0].match(
      /if \(switchSurfaceDecision === 'preserve-choice'\) \{[\s\S]*?\n        \}/,
    )[0],
    /dismissEscNav\(/,
    'switching away from an ordinary native choice must not send Escape to its pane',
  );
  assert.match(paneSelect[0], /switchDismissPromise = dismissEscNav\(\)/);
  assert.match(paneSelect[0], /beginEscPaneSwitchGuard\(guardFromPaneId/);
  assert.match(paneSelect[0], /finishEscPaneSwitchGuard\(guardFromPaneId\)/);
  const sessionLanding = source.match(
    /function prepareSessionLanding\(\) \{[\s\S]*?\n  \}\n\n  function returnToSessionLanding/,
  );
  assert.ok(sessionLanding, 'session landing handler must be present');
  assert.doesNotMatch(sessionLanding[0], /\bpane\.id\b/);
  assert.doesNotMatch(sessionLanding[0], /\bswitchDismissPromise\b/);
  assert.match(
    source,
    /async function finishEscPaneSwitchGuard\([\s\S]*switchGuardGeneration/,
  );
  const cancelRemote = source.match(
    /async function cancelRemoteChoiceForPane\([\s\S]*?\n  \}\n\n  function beginChoiceDismissPending/,
  );
  assert.ok(cancelRemote, 'remote choice cancellation must be present');
  assert.match(cancelRemote[0], /REWIND_MENU_PAINT_GUARD_MS/);
  assert.match(cancelRemote[0], /inactiveRevision/);
  assert.match(cancelRemote[0], /let cancelAttempted/);
  assert.match(cancelRemote[0], /pendingRecord\.cancelAttemptedAt = Date\.now\(\)/);
  assert.match(
    cancelRemote[0],
    /cliChoiceCancelRetryDecision\(error\) === 'refresh-retry'/,
  );
  assert.match(cancelRemote[0], /cancelAttempted = false/);
  assert.match(cancelRemote[0], /pendingRecord\.cancelAttemptedAt = 0/);
  assert.match(cancelRemote[0], /pendingRecord\.cancelAcknowledgedAt = 0/);
  assert.match(cancelRemote[0], /pendingRecord\.lastAttemptAt = 0/);
  assert.equal(
    (cancelRemote[0].match(/await sendCancel\(revision, screenToken\)/g) || []).length,
    1,
    'dismiss must keep one bounded send site and only revisit it after a fresh read',
  );
  assert.match(
    cancelRemote[0],
    /cliChoiceCancelRetryDecision\(error\) === 'refresh-retry'[\s\S]*?continue;[\s\S]*?throw error;/,
  );
  assert.doesNotMatch(cancelRemote[0], /sendAttempts/);
  assert.ok(
    dismiss[0].indexOf('stopEscPreview()')
      < dismiss[0].indexOf('const cancelled = await cancelRemoteChoiceForPane'),
    'dismiss must stop the competing preview poll before verification',
  );
  assert.match(source, /cancelAttemptedAt: Number\(raw\.cancelAttemptedAt\) \|\| 0/);
  assert.match(source, /const allowSend = !Number\(record\.cancelAttemptedAt \|\| 0\)/);
  assert.match(source, /function runtimePaneScreenToken\(pane\)/);
  assert.match(source, /expected_screen_token: expectedScreenToken/);
  assert.equal(
    (source.match(
      /interaction:\s*true,\s*\n\s*expected_revision:[^,\n]+,\s*\n\s*expected_screen_token:[^,\n]+,/g,
    ) || []).length,
    (source.match(/interaction:\s*true/g) || []).length,
    'every interactive CLI key path must provide revision and exact screen token CAS',
  );

  const keySend = source.match(
    /async function sendCliKey\(uiKey\) \{[\s\S]*?\n  \}\n\n  async function navigateRewindSelection/,
  );
  assert.ok(keySend, 'CLI navigation sender must be present');
  assert.match(keySend[0], /stopEscPreview\(\)/);
  assert.match(keySend[0], /await failClosedCliChoice/);

  const branchWait = source.match(
    /function scheduleRewindBranchWait\([\s\S]*?\n  \}\n\n  function scheduleRewindLongPoll/,
  );
  assert.ok(branchWait, 'branch confirmation scheduler must be present');
  assert.match(branchWait[0], /reconcilePendingRewindTerminalState/);
  assert.ok(
    branchWait[0].indexOf('reconcilePendingRewindTerminalState(id, record)')
      < branchWait[0].indexOf('!claudeUiIsActive()'),
    'read-only branch reconciliation must run even while the page is backgrounded',
  );
  const branchFailure = source.match(
    /async function reconcilePendingRewindTerminalState\([\s\S]*?\n  \}\n\n  function scheduleRewindBranchWait/,
  );
  assert.ok(branchFailure, 'accepted Enter must have a fresh terminal failure path');
  assert.match(branchFailure[0], /codexRewindBranchComposerReady/);
  assert.match(branchFailure[0], /!branchReady && state\.state !== 'failed'/);
  assert.match(branchFailure[0], /rewindScreenProvesComposer/);
  assert.match(branchFailure[0], /rewindBranchPendingByPane\.delete\(id\)/);
  assert.match(branchFailure[0], /rewindRemoteComposerByPane\.set\(id, remoteComposer\)/);
  assert.match(branchFailure[0], /failedBranchRecovery:\s*!branchReady/);
  assert.match(branchFailure[0], /preRolloutBranch:\s*!!branchReady/);
  assert.match(branchFailure[0], /只可原样提交/);
});

test('presents every rewind point as an 上问-style selectable row', () => {
  assert.equal(typeof model.rewindQuestionListView, 'function');
  const view = plain(model.rewindQuestionListView([
    { label: '第一个问题' },
    { label: '第二个问题，包含更完整的说明' },
    { label: '第三个问题' },
  ], 1));
  assert.deepEqual(view, {
    options: [
      {
        index: 0,
        number: null,
        label: '第一个问题',
        selected: false,
        position: '1 / 3',
        relativeLabel: '3 问前',
      },
      {
        index: 1,
        number: null,
        label: '第二个问题，包含更完整的说明',
        selected: true,
        position: '2 / 3',
        relativeLabel: '2 问前',
      },
      {
        index: 2,
        number: null,
        label: '第三个问题',
        selected: false,
        position: '3 / 3',
        relativeLabel: '上一问',
      },
    ],
    selectedIndex: 1,
    total: 3,
  });
  assert.match(html, /data-icon="history-rewind"/);
  assert.match(html, /id="cl-rewind-options"[^>]+role="listbox"[^>]+tabindex="0"/);
  assert.match(source, /rewindOptions\.addEventListener\('keydown'/);
  assert.match(source, /event\.key === 'ArrowUp'[\s\S]*navigateRewindSelection\('Left'\)/);
  assert.match(source, /event\.key === 'ArrowDown'[\s\S]*navigateRewindSelection\('Right'\)/);
  assert.match(source, /event\.key === 'Enter'[\s\S]*confirmRewindSelection\(\)/);
  assert.match(source, /event\.repeat/);
  assert.equal(model.rewindConfirmIntent(1_000, 0), 'arm');
  assert.equal(model.rewindConfirmIntent(1_000, 4_000), 'execute');
  assert.equal(model.rewindConfirmIntent(4_001, 4_000), 'arm');
  const confirmSource = source.match(
    /async function confirmRewindSelection\(\) \{[\s\S]*?\n  \}\n\n  \/\/ ── Queue/,
  );
  assert.ok(confirmSource, 'rewind confirmation handler must be present');
  assert.match(
    confirmSource[0],
    /rewindConfirmIntent\(Date\.now\(\), escArmedUntil\) === 'arm'/,
    'the first confirmation must arm without sending native keys',
  );
  assert.doesNotMatch(confirmSource[0], /const keyPlan = rewindAtomicKeyPlan/);
  assert.doesNotMatch(confirmSource[0], /keys:\s*keyPlan\.keys/);
  assert.match(confirmSource[0], /selected_rewind_receipt:\s*selectedCandidate\.receipt/);
  assert.match(confirmSource[0], /const surfaceGeneration = escSurfaceOperationGeneration/);
  assert.match(confirmSource[0], /const ownsSurface = \(\) => escSurfaceDismissOwnsCurrent/);
  assert.match(
    confirmSource[0],
    /if \(ownsSurface\(\)\) \{[\s\S]*?hideEscNav\(paneId, surfaceGeneration\)/,
    'a delayed confirmation may close only the pane generation that submitted Enter',
  );
  const navigationSource = source.match(
    /async function navigateRewindSelection\(uiKey\) \{[\s\S]*?\n  \}\n\n  async function navigateCliChoiceRow/,
  );
  assert.ok(navigationSource, 'rewind navigation handler must be present');
  assert.match(navigationSource[0], /resetEscConfirm\(\)/);
  assert.doesNotMatch(navigationSource[0], /sendCliKey|rtFetch|\/keys/);
  assert.match(navigationSource[0], /rewindSelectedIndex = nextIndex/);
  assert.doesNotMatch(
    navigationSource[0],
    /markRewindMenuActive/,
    'local selection changes must not claim that the native rewind menu is open',
  );
  assert.doesNotMatch(
    html.match(/<div class="cl-esc-preview[\s\S]*?<\/div>\s*<div class="cl-esc-nav/)[0],
    /id="cl-esc-preview"[^>]+aria-live/,
    'the listbox container must not repeatedly announce every rewind row',
  );
  assert.match(
    html,
    /id="cl-esc-preview-meta"[^>]+role="status"[^>]+aria-live="polite"/,
  );
  assert.doesNotMatch(
    source,
    /function loadRewindCandidateHistory[\s\S]*for \(let page = 0; page <= 12; page \+= 1\)/,
    'opening rewind must never synchronously exhaust transcript history',
  );
  assert.match(source, /showEscNav\('rewind', true\)[\s\S]*requestCodexRewindMenu/);
  const olderLoadSource = source.match(
    /async function loadOlderRewindCandidates\(\) \{[\s\S]*?\n  \}\n\n  async function requestCodexRewindMenu/,
  );
  assert.ok(olderLoadSource, 'older rewind pagination must be present');
  assert.match(
    olderLoadSource[0],
    /catch \(error\) \{[\s\S]*rewindOlderLoadMessage\(epoch\.hasMoreBefore\)/,
    'a failed older-page read must restore a stable retry message before returning',
  );
  assert.match(source, /data-rewind-index/);
  assert.match(source, /navigateRewindToIndex/);
  assert.match(source, /REWIND_MENU_ACTIVE_KEY/);
  assert.match(source, /markRewindMenuActive\(paneId, backend\)/);
  const requestSource = source.match(
    /async function requestCodexRewindMenu\([\s\S]*?\n  \}\n\n  async function openRewind/,
  );
  assert.ok(requestSource, 'rewind preparation handler must be present');
  assert.doesNotMatch(
    requestSource[0],
    /await rtFetch\('\/keys'/,
    'opening the web list must not open or move the native rewind menu',
  );
  assert.match(
    requestSource[0],
    /refreshEscPreview\(\{\s*includeStyle:\s*true/,
    'rewind preparation must request the ANSI screen needed to prove an empty native composer',
  );
  assert.match(
    requestSource[0],
    /composerState !== 'empty-main'/,
    'unknown, draft, trust and other native surfaces must fail closed',
  );
  assert.match(
    requestSource[0],
    /rewindPreparedRevision = escPreviewRevision[\s\S]*rewindPreparedScreenToken = escPreviewScreenToken[\s\S]*rewindPreparedStyleScreenToken = visibleChoice\.styleScreenToken[\s\S]*rewindPreparedForExecution = true/,
    'the empty-composer screen must be pinned for the later atomic transaction',
  );
  const openSource = source.match(
    /async function openRewind\(\) \{[\s\S]*?\n  \}\n\n  function toggleRewindControl/,
  );
  assert.ok(openSource, 'rewind opener must be present');
  assert.match(
    openSource[0],
    /fetchFreshRewindTranscript\(paneId,\s*8000\)[\s\S]*rewindTranscriptEpoch = \{/,
    'opening rewind must bind an independently fetched latest transcript epoch',
  );
  assert.doesNotMatch(
    openSource[0],
    /rewindChoiceCandidates = rewindCandidates\(\s*transcriptCache/,
    'rewind distance must never be derived from a stale global transcript cache',
  );
  assert.match(
    source,
    /nativeAnchorKnown:\s*false,[\s\S]*nativeAnchorFromEnd:\s*null/,
    'a persisted menu must reload without trusting an invisible native highlight',
  );
  assert.doesNotMatch(
    source,
    /type === 'transcript\.changed' \|\| type === 'pane\.output_changed'[\s\S]{0,500}invalidateRewindPreparation/,
    'assistant streaming and terminal redraws must not reset the first rewind confirmation',
  );
  assert.match(
    confirmSource[0],
    /rewindAtomicWriteInFlight = true[\s\S]*rewindPreparedForExecution = false[\s\S]*await rtFetch\('\/panes\/' \+ encodeURIComponent\(paneId\) \+ '\/rewind'/,
    'starting an atomic rewind write must invalidate the prepared screen before the response can be lost',
  );
  const dismissSource = source.match(
    /async function dismissEscNav\(\) \{[\s\S]*?\n  \}\n\n  function choiceDismissRetryDelay/,
  );
  assert.ok(dismissSource, 'rewind dismissal handler must be present');
  assert.match(
    dismissSource[0],
    /if \(rewindAtomicWriteInFlight\) \{[\s\S]*return false/,
    'cancel must not race a native open/select/confirm transaction',
  );
  assert.match(
    source,
    /button\.disabled = cancel\s*\?\s*rewindAtomicWriteInFlight/,
    'the visible cancel control must be disabled during the atomic transaction',
  );
  assert.match(
    source,
    /if \(mode !== 'rewind'\) renderEscChoiceOptions\(null\)/,
    'a transient preview failure must preserve the local rewind rows',
  );
  assert.match(
    source,
    /if \(!\(mode === 'rewind' && escArmedUntil > Date\.now\(\)\)\) \{[\s\S]*setEscPreview\(/,
    'background terminal refreshes must not hide the second-confirmation warning',
  );
  assert.match(source, /cliChoiceCancelKey\(mode, backend\)/);
  assert.doesNotMatch(source, /setInterval\(refreshEscPreview/);
  assert.match(source, /await refreshEscPreview\(\);[\s\S]*schedule\(1200\)/);
  assert.match(css, /\.cl-rewind-option-kicker/);
  assert.match(css, /\.cl-rewind-option-position/);
  assert.match(css, /\.cl-rewind-options:focus-visible \.cl-rewind-option\.selected/);
  assert.match(css, /-webkit-line-clamp:3/);
});

test('reconciles a stale accepted send before deciding whether rewind is blocked', () => {
  const openSource = source.match(
    /async function openRewind\(\) \{[\s\S]*?\n  \}\n\n  function toggleRewindControl/,
  );
  assert.ok(openSource, 'rewind opener must be present');
  const freshTranscriptIndex = openSource[0].indexOf(
    'const fresh = await fetchFreshRewindTranscript(paneId, 8000)',
  );
  const journalReconcileIndex = openSource[0].indexOf(
    'reconcileOptimisticJournalFromTranscript(paneId, fresh.snapshot.messages)',
  );
  const unresolvedJournalIndex = openSource[0].indexOf(
    'hasUnconfirmedOptimisticSend(',
  );
  assert.ok(
    freshTranscriptIndex >= 0
      && journalReconcileIndex > freshTranscriptIndex
      && unresolvedJournalIndex > journalReconcileIndex,
    'a fresh transcript must reconcile stale accepted sends before rewind rejects an unresolved journal',
  );
  assert.doesNotMatch(
    openSource[0].slice(0, freshTranscriptIndex),
    /hasUnconfirmedOptimisticSend\(/,
    'a stale local send journal must not block rewind before the latest transcript is checked',
  );
});

test('pane previews are bounded, expire and never cross process or session identities', () => {
  const cache = new Map();
  const pane = { id: 'herdr:qa:w1:p1', agent_process_id: '10', agent_session_value: 's1' };
  const messages = [{ id: 'u1', role: 'user', text: 'previous conversation' }];
  model.cachePaneTranscriptPreview(cache, pane, messages, 1000);
  assert.deepEqual(plain(model.readPaneTranscriptPreview(cache, pane, 2000)), messages);
  assert.equal(model.readPaneTranscriptPreview(cache, { ...pane, agent_process_id: '11' }, 2000), null);
  assert.equal(model.readPaneTranscriptPreview(cache, { ...pane, agent_session_value: 's2' }, 2000), null);
  assert.equal(model.readPaneTranscriptPreview(cache, pane, 302000), null);
  for (let i = 0; i < 10; i++) model.cachePaneTranscriptPreview(cache, { ...pane, id: String(i) }, messages, 1000);
  assert.equal(cache.size, 6);
  model.cachePaneTranscriptPreview(cache, pane, [{ text: 'x'.repeat(600000) }], 1000);
  assert.equal(model.readPaneTranscriptPreview(cache, pane, 1001), null);
  model.cachePaneTranscriptPreview(cache, pane, messages, 1000);
  model.cachePaneTranscriptPreview(cache, pane, [], 1001);
  assert.equal(model.readPaneTranscriptPreview(cache, pane, 1002), null, 'empty/reset state invalidates older preview');
});

test('delayed transcript and phone clock skew do not falsely reject a received prompt', () => {
  const serverSentAt = Date.now() - 20_000;
  const pending = model.createOptimisticUserMessage([], 'mobile task', 'mobile task', 'mobile-send', {
    sentAt: Date.now() + 120_000,
    acceptedAt: Date.now() - 15_000,
    transportAccepted: true,
    submissionMode: 'turn',
    serverSentAt,
  });
  const delayed = model.reconcileOptimisticUserMessages([], [pending]);
  assert.equal(delayed.pending[0]._uncertain, false, 'a slow transcript is not a send rejection');
  assert.equal(delayed.pending[0].pending, true);
  const confirmed = model.reconcileOptimisticUserMessages([
    { id: 'new-user', role: 'user', text: 'mobile task', ts: serverSentAt + 100 },
  ], [pending]);
  assert.equal(confirmed.pending.length, 0, 'receipt and transcript use the same server clock');
  const old = model.reconcileOptimisticUserMessages([
    { id: 'old-user', role: 'user', text: 'mobile task', ts: serverSentAt - 1000 },
  ], [pending]);
  assert.equal(old.pending.length, 1, 'a previous identical prompt cannot confirm this send');
  const expired = model.reconcileOptimisticUserMessages([], [{
    ...pending, _acceptedAt: Date.now() - 65_000,
  }]);
  assert.equal(expired.pending[0]._uncertain, true, 'missing receipt still remains visible');
  assert.match(model.optimisticSendStateText(expired.pending[0]), /终端已接收/);
});

test('transport acceptance remains unconfirmed until a durable user turn appears', () => {
  assert.equal(typeof model.hasUnconfirmedOptimisticSend, 'function');
  assert.equal(typeof model.sendInFlightBlocksRewind, 'function');
  assert.equal(model.sendInFlightBlocksRewind(null), false);
  assert.equal(
    model.sendInFlightBlocksRewind({ transcriptResetCommand: false }),
    false,
    'an ordinary in-flight request must be reconciled against the fresh transcript first',
  );
  assert.equal(
    model.sendInFlightBlocksRewind({ transcriptResetCommand: true }),
    true,
    'a session reset has no optimistic chat row and must remain an early hard lock',
  );
  assert.equal(model.hasUnconfirmedOptimisticSend([]), false);
  assert.equal(
    model.optimisticSendStateText({
      _transportAccepted: true,
      _uncertain: true,
      _submissionMode: '',
    }),
    '历史发送记录未分类，请以当前 Agent 状态为准',
  );
  assert.equal(
    model.optimisticSendStateText({
      _optimistic: true,
      _transportAccepted: true,
      _uncertain: false,
      _submissionMode: 'steer',
    }),
    '已送入当前工作轮次',
  );
  assert.equal(
    model.hasUnconfirmedOptimisticSend([
      {
        id: 'transport-accepted-only',
        pending: true,
        _transportAccepted: true,
        _uncertain: false,
        _sessionId: 'session-a',
        _baselineUserTurnCursor: 'user-r0',
      },
    ], [], {
      sessionId: 'session-a',
      userTurnCursor: 'user-r0',
    }),
    true,
    'agent.prompt transport acceptance cannot replace a durable Agent user turn',
  );
  assert.equal(
    model.hasUnconfirmedOptimisticSend([
      {
        id: 'transport-confirmed-by-new-cursor',
        pending: true,
        _transportAccepted: true,
        _uncertain: false,
        _sessionId: 'session-a',
        _baselineUserTurnCursor: 'user-r0',
      },
    ], [], {
      sessionId: 'session-a',
      userTurnCursor: 'user-r1',
    }),
    false,
    'a newer durable user-turn receipt releases the fail-closed lock',
  );
  assert.equal(
    model.hasUnconfirmedOptimisticSend([
      {
        id: 'accepted-current-turn-steer',
        pending: false,
        _transportAccepted: true,
        _submissionMode: 'steer',
        _uncertain: false,
      },
    ]),
    false,
    'an atomic steer into an already-working Agent does not create a new user-turn cursor',
  );
  assert.equal(
    model.hasUnconfirmedOptimisticSend([
      {
        id: 'request-still-pending',
        pending: true,
        _transportAccepted: false,
        _uncertain: false,
      },
    ]),
    true,
  );
  assert.equal(
    model.hasUnconfirmedOptimisticSend([
      {
        id: 'network-result-unknown',
        pending: false,
        _transportAccepted: false,
        _uncertain: true,
      },
    ]),
    true,
    'an unknown transport result must continue to fail closed',
  );
  const sentAt = Date.parse('2026-07-26T02:12:00.000Z');
  assert.equal(
    model.hasUnconfirmedOptimisticSend(
      [{
        id: 'legacy-unknown-superseded',
        pending: false,
        _transportAccepted: false,
        _uncertain: true,
        _sentAt: sentAt,
      }],
      [{
        id: 'later-user',
        role: 'user',
        text: '后续提问',
        ts: '2026-07-26T08:42:14.320Z',
      }],
    ),
    false,
    'a later real user turn supersedes an old identity-less uncertain send',
  );
  assert.equal(
    model.hasUnconfirmedOptimisticSend(
      [{
        id: 'cursor-bound-unknown',
        pending: false,
        _transportAccepted: false,
        _uncertain: true,
        _sentAt: sentAt,
        _sessionId: 'session-a',
        _baselineUserTurnCursor: 'user-r0',
      }],
      [],
      {
        sessionId: 'session-a',
        userTurnCursor: 'user-r1',
      },
    ),
    false,
    'a newer user receipt in the same session supersedes the old uncertain send',
  );
  assert.equal(
    model.hasUnconfirmedOptimisticSend(
      [{
        id: 'current-unknown',
        pending: false,
        _transportAccepted: false,
        _uncertain: true,
        _sentAt: sentAt,
        _sessionId: 'session-a',
        _baselineUserTurnCursor: 'user-r1',
      }],
      [],
      {
        sessionId: 'session-a',
        userTurnCursor: 'user-r1',
      },
    ),
    true,
    'an unresolved send in the current transcript epoch must remain fail closed',
  );
  assert.equal(
    model.hasUnconfirmedOptimisticSend(
      [{
        id: 'current-unknown-with-clock-skew',
        pending: false,
        _transportAccepted: false,
        _uncertain: true,
        _sentAt: sentAt,
        _sessionId: 'session-a',
        _baselineUserTurnCursor: 'user-r1',
      }],
      [{
        id: 'clock-skewed-user',
        role: 'user',
        text: '客户端发送前已有的提问',
        ts: '2026-07-27T08:42:14.320Z',
      }],
      {
        sessionId: 'session-a',
        userTurnCursor: 'user-r1',
      },
    ),
    true,
    'session-bound receipts must not be superseded by cross-device timestamp skew',
  );
  const openSource = source.match(
    /async function openRewind\(\) \{[\s\S]*?\n  \}\n\n  function toggleRewindControl/,
  );
  assert.ok(openSource);
  const freshTranscriptIndex = openSource[0].indexOf(
    'const fresh = await fetchFreshRewindTranscript(paneId, 8000)',
  );
  assert.doesNotMatch(
    openSource[0].slice(0, freshTranscriptIndex),
    /sendInFlightByPane\.has\(/,
    'ordinary sendInFlight state must not reject rewind before transcript reconciliation',
  );
});

test('keeps screenshot references aligned with attachment order in the prompt', () => {
  const sent = model.buildSendText('比较截图 1 和截图 2', [
    { path: '/Users/dev/workspace/Screenshot/first.png' },
    { path: '/Users/dev/workspace/Screenshot/second.png' },
  ]);
  assert.equal(
    sent,
    '比较截图 1 和截图 2\n'
      + '请看最新截图（下列路径顺序依次对应截图 1、截图 2……）：\n'
      + '/Users/dev/workspace/Screenshot/first.png\n'
      + '/Users/dev/workspace/Screenshot/second.png',
  );
  assert.ok(sent.indexOf('first.png') < sent.indexOf('second.png'));
});

test('clamps persisted directory rail dimensions to usable bounds', () => {
  assert.equal(model.clampDirectorySidebarWidth(undefined, 1400), 300);
  assert.equal(model.clampDirectorySidebarWidth(120, 1400), 240);
  assert.equal(model.clampDirectorySidebarWidth(700, 1000), 520);
  assert.equal(model.clampDirectorySidebarWidth(500, 800), 320);
  assert.equal(model.clampDirectorySpacesRatio(null), null);
  assert.equal(model.clampDirectorySpacesRatio('bad'), null);
  assert.equal(model.clampDirectorySpacesRatio(0.1), 0.18);
  assert.equal(model.clampDirectorySpacesRatio(0.5), 0.5);
  assert.equal(model.clampDirectorySpacesRatio(0.9), 0.78);
});

test('uses live Herdr status before selected transcript state', () => {
  assert.equal(model.resolvePaneActivityState('idle', 'working', true, true), 'idle');
  assert.equal(model.resolvePaneActivityState('working', 'idle', true, true), 'working');
  assert.equal(model.resolvePaneActivityState('idle', 'working', false, true), 'idle');
  assert.equal(model.resolvePaneActivityState('unknown', 'working', true, true), 'working');
  assert.equal(model.resolvePaneActivityState('unknown', 'working', true, false), 'idle');
});

test('uses one truthful breathing-light state contract across Agent surfaces', () => {
  assert.equal(typeof model.indicatorActivityState, 'function');
  assert.equal(typeof model.indicatorCompletionIsFresh, 'function');
  assert.equal(model.normalizeIndicatorTimestamp(0), 0);
  assert.equal(model.normalizeIndicatorTimestamp('0'), 0);
  assert.equal(model.normalizeIndicatorTimestamp(1_784_000_000), 1_784_000_000_000);
  assert.equal(model.normalizeIndicatorTimestamp(1_784_000_000_000), 1_784_000_000_000);
  assert.equal(typeof model.reconcileIndicatorActivity, 'function');
  assert.equal(typeof model.beginIndicatorActivity, 'function');
  assert.equal(typeof model.activityStatusFromPayload, 'function');
  assert.equal(typeof model.activityProbeFingerprint, 'function');
  assert.equal(typeof model.boundedActivityProbeDelay, 'function');
  assert.equal(typeof model.activityProbeValidityMs, 'function');
  assert.equal(typeof model.shouldStopSettledActivityProbe, 'function');
  assert.equal(typeof model.hasDefinitiveSettledProbe, 'function');
  assert.equal(typeof model.statusWithActivityProbe, 'function');
  const now = 2_000_000_000_000;
  const ttl = 3 * 60 * 60 * 1000;
  assert.equal(model.indicatorActivityState('working', true, false, null, now), 'working');
  assert.equal(model.indicatorActivityState('thinking', true, false, null, now), 'working');
  // A cold page load has no trustworthy completion edge. Historical idle/done
  // Agents must stay dark instead of turning every Workspace blue.
  assert.equal(model.indicatorActivityState('idle', true, false, null, now), 'idle');
  assert.equal(model.indicatorActivityState('done', true, false, {}, now), 'idle');
  assert.equal(model.indicatorActivityState('idle', true, false, {
    completedAt: now - ttl + 1,
  }, now), 'done');
  assert.equal(model.indicatorActivityState('idle', true, false, {
    completedAt: now - ttl,
    lastInteractionAt: 0,
  }, now), 'idle');
  assert.equal(model.indicatorActivityState('done', true, false, {
    completedAt: now - (4 * 60 * 60 * 1000),
    lastInteractionAt: now - (60 * 60 * 1000),
  }, now), 'done');
  assert.equal(model.indicatorCompletionIsFresh({
    completedAt: now - ttl,
    lastInteractionAt: 0,
  }, now, ttl), false);
  assert.equal(model.indicatorActivityState('blocked', true, false, null, now), 'blocked');
  assert.equal(model.indicatorActivityState('unknown', true, false, null, now), 'idle');
  assert.equal(model.indicatorActivityState('idle', false, false, null, now), 'idle');
  assert.equal(model.indicatorActivityState('idle', true, true, null, now), 'working');

  const workspaceStates = plain(model.computeWorkspaces([
    {
      id: 'expired',
      workspace_id: 'w1',
      runtime_session: 'default',
      cwd: '/tmp/w1',
      directory_state: 'idle',
    },
    {
      id: 'fresh',
      workspace_id: 'w2',
      runtime_session: 'default',
      cwd: '/tmp/w2',
      directory_state: 'done',
    },
    {
      id: 'busy',
      workspace_id: 'w3',
      runtime_session: 'default',
      cwd: '/tmp/w3',
      directory_state: 'working',
    },
    {
      id: 'expired-with-busy',
      workspace_id: 'w3',
      runtime_session: 'default',
      cwd: '/tmp/w3',
      directory_state: 'idle',
    },
  ])).map(workspace => [workspace.id, workspace.state]);
  assert.deepEqual(workspaceStates, [
    ['w1', 'idle'],
    ['w2', 'done'],
    ['w3', 'working'],
  ]);

  const sentButNeverBusy = plain(model.reconcileIndicatorActivity('idle', {
    workingSince: 1_000,
    optimisticUntil: 181_000,
    lastBusy: false,
  }, 14_001));
  assert.equal(sentButNeverBusy.optimistic, false);
  assert.deepEqual(sentButNeverBusy.activity, {
    workingSince: 0,
    optimisticUntil: 0,
    lastBusy: false,
  });

  const completedAfterBusy = plain(model.reconcileIndicatorActivity('idle', {
    workingSince: 1_000,
    optimisticUntil: 61_000,
    lastBusy: true,
  }, 2_000));
  assert.equal(completedAfterBusy.optimistic, false);
  assert.deepEqual(completedAfterBusy.activity, {
    workingSince: 0,
    optimisticUntil: 0,
    lastBusy: false,
  });

  const unknownNeverBusy = plain(model.reconcileIndicatorActivity('unknown', {
    workingSince: 1_000,
    optimisticUntil: 181_000,
    lastBusy: false,
  }, 14_001));
  assert.equal(unknownNeverBusy.optimistic, true);
  assert.deepEqual(unknownNeverBusy.activity, {
    workingSince: 1_000,
    optimisticUntil: 181_000,
    lastBusy: false,
  });

  const nextGeneration = plain(model.beginIndicatorActivity({
    generation: 7,
    workingSince: 100,
    optimisticUntil: 200,
    lastBusy: true,
    probeStatus: 'working',
    probeObservedAt: 150,
  }, 2_000));
  assert.equal(nextGeneration.generation, 8);
  assert.equal(nextGeneration.workingSince, 2_000);
  assert.equal(nextGeneration.optimisticUntil, Number.MAX_SAFE_INTEGER);
  assert.equal(nextGeneration.lastBusy, false);
  assert.equal(nextGeneration.probeStatus, '');
  assert.equal(nextGeneration.probeObservedAt, 0);
  assert.equal(nextGeneration.probeCursor, '');
  assert.equal(nextGeneration.probeSignature, '');
  assert.equal(nextGeneration.probeRawStatus, '');
  assert.equal(nextGeneration.probeValidUntil, 0);
  assert.equal(nextGeneration.probeFailures, 0);
  assert.equal(nextGeneration.probeAttempts, 0);
  assert.equal(nextGeneration.probeRemaining, 12);
  assert.equal(nextGeneration.probeReason, 'optimistic');
  assert.equal(nextGeneration.monitorActivity, true);
  const explicitGeneration = plain(model.beginIndicatorActivity({}, 3_000, 42));
  assert.equal(explicitGeneration.generation, 42);
  assert.equal(model.activityStatusFromPayload({
    state: { status: 'unknown', busy: true },
  }), 'working');
  assert.equal(model.activityStatusFromPayload({
    state: { ui_status: 'idle', busy: false },
  }), 'idle');
  assert.equal(model.hasDefinitiveSettledProbe({
    probeStatus: 'idle', probeObservedAt: 2_000,
  }), true);
  assert.equal(model.hasDefinitiveSettledProbe({
    probeStatus: 'unknown', probeObservedAt: 2_000,
  }), false);
  assert.equal(model.hasDefinitiveSettledProbe({
    probeStatus: 'idle', probeObservedAt: 0,
  }), false);
  const settledCache = {
    probeStatus: 'idle', probeObservedAt: 2_000, probeRawStatus: 'working',
    probeValidUntil: 3_000, optimisticUntil: 0,
  };
  assert.equal(
    model.statusWithActivityProbe('working', settledCache, 2_500),
    'working',
    'a settled projection must never override a live working runtime',
  );
  assert.equal(model.statusWithActivityProbe('blocked', settledCache, 2_500), 'blocked');
  assert.equal(model.statusWithActivityProbe('unknown', settledCache, 2_500), 'unknown');
  assert.equal(model.statusWithActivityProbe('idle', {
    probeStatus: 'working', probeObservedAt: 2_000, probeRawStatus: 'idle',
    probeValidUntil: 3_000, optimisticUntil: Number.MAX_SAFE_INTEGER,
  }, 2_500), 'working');
  assert.equal(model.statusWithActivityProbe('done', {
    probeStatus: 'working', probeObservedAt: 2_000, probeRawStatus: 'done',
    probeValidUntil: 3_000, optimisticUntil: 0,
  }, 2_500), 'working');
  assert.equal(model.statusWithActivityProbe('idle', {
    probeStatus: 'unknown', probeObservedAt: 2_000, probeRawStatus: 'idle',
    probeValidUntil: 3_000, optimisticUntil: Number.MAX_SAFE_INTEGER,
  }, 2_500), 'unknown');
  assert.equal(model.statusWithActivityProbe('done', {
    probeStatus: 'working', probeObservedAt: 2_000, probeRawStatus: 'idle',
    probeValidUntil: 99_000, optimisticUntil: 0,
  }, 2_500), 'done', 'a probe captured before a raw transition cannot override done');
  assert.equal(model.statusWithActivityProbe('done', {
    probeStatus: 'working', probeObservedAt: 2_000, probeRawStatus: 'done',
    probeValidUntil: 2_400, optimisticUntil: 0,
  }, 2_500), 'done', 'expired probe working cannot pin a completed raw state');
  const slowWorkingProbeDelay = model.rawBusyActivityWatchDelay(
    'done',
    'settled-verify',
    'working',
  );
  const workingProbeValidityMs = model.activityProbeValidityMs('working');
  assert.ok(
    workingProbeValidityMs > slowWorkingProbeDelay,
    'durable working evidence must remain valid through the next scheduled probe',
  );
  assert.equal(model.activityProbeValidityMs('blocked'), workingProbeValidityMs);
  assert.equal(model.statusWithActivityProbe('done', {
    probeStatus: 'working',
    probeObservedAt: 20_000,
    probeRawStatus: 'done',
    probeValidUntil: 20_000 + workingProbeValidityMs,
    optimisticUntil: 0,
  }, 20_000 + slowWorkingProbeDelay + 1), 'working');
  assert.equal(
    model.shouldStopSettledActivityProbe(true, false, false),
    false,
    'a live settled-status monitor must survive inventory refreshes',
  );
  assert.equal(model.shouldStopSettledActivityProbe(false, false, false), true);
  assert.equal(model.shouldStopSettledActivityProbe(false, true, false), false);
  assert.equal(model.shouldStopSettledActivityProbe(false, false, true), false);
  assert.match(
    source,
    /if \(shouldStopSettledActivityProbe\(\s*!!\(state && state\.monitorActivity\),/,
    'settled inventory reconciliation must use the active-monitor guard',
  );
  assert.equal(model.activityProbeFingerprint('working', 'cursor-1'), 'working');
  assert.equal(
    model.activityProbeFingerprint('working', 'cursor-2'),
    model.activityProbeFingerprint('working', 'cursor-1'),
    'stream cursor growth must not rebuild status-light DOM while status is unchanged',
  );
  assert.equal(model.boundedActivityProbeDelay('unknown', 1, 1), 700);
  assert.equal(model.boundedActivityProbeDelay('unknown', 9, 9), 5000);
  assert.equal(model.boundedActivityProbeDelay('idle', 0, 1), -1);
  assert.equal(
    model.shouldStartActivityProbe('working', false, false, '', false),
    true,
    'an unselected Workspace busy pane receives one bounded reconciliation generation',
  );
  assert.equal(
    model.shouldStartActivityProbe('working', false, false, 'working', false),
    false,
    'a completed busy generation is not re-polled forever',
  );
  assert.equal(model.shouldStartActivityProbe('idle', false, false, '', false), false);
  assert.equal(model.shouldStartActivityProbe('done', true, false, '', false), false);
  assert.equal(model.shouldStartActivityProbe('unknown', false, false, '', false), false);
  const backgroundDurableDone = {
    probeStatus: 'done',
    probeObservedAt: 2_000,
    probeRawStatus: 'working',
    probeValidUntil: Number.MAX_SAFE_INTEGER,
  };
  assert.equal(
    model.statusWithActivityProbe('working', backgroundDurableDone, 99_000),
    'working',
    'one settled probe must never suppress a continuously working runtime',
  );
  assert.equal(
    model.statusWithActivityProbe('working', backgroundDurableDone, 2_001),
    'working',
    'the no-false-blue invariant also holds immediately after the probe',
  );

  assert.match(css, /--agent-status-working:\s*#[0-9a-f]{6}/i);
  assert.match(css, /--agent-status-done:\s*#[0-9a-f]{6}/i);
  assert.match(css, /\.rd-space-dot\.working\{[^}]*background:var\(--agent-status-working\)/s);
  assert.match(css, /\.rd-space-dot\.done\{[^}]*background:var\(--agent-status-done\)/s);
  assert.match(css, /\.rd-agent-mark\.done\{[^}]*animation:rdAgentMarkPulse 1\.8s/s);
  assert.match(css, /\.ws-tab-dot\.working\{[^}]*background:var\(--agent-status-working\)/s);
  assert.match(css, /\.ws-tab-dot\.done\{[^}]*background:var\(--agent-status-done\)/s);
  assert.match(css, /\.cl-pill\.is-working\{[^}]*var\(--agent-status-working\)/s);
  assert.match(css, /\.cl-pill\.is-done\{[^}]*var\(--agent-status-done\)/s);
  assert.match(css, /\.herdr-agent-row-compact\.is-working\{[^}]*var\(--agent-status-working\)/s);
  assert.match(css, /\.herdr-agent-row-compact\.is-done\{[^}]*var\(--agent-status-done\)/s);
  assert.match(css, /html\[data-agent-ui="v2"\] #claude-panel \.cl-pill\.is-working\{[^}]*var\(--agent-status-working\)/s);
  assert.match(css, /html\[data-agent-ui="v2"\] #claude-panel \.cl-pill\.is-done\{[^}]*var\(--agent-status-done\)/s);
  assert.match(css, /#claude-panel\.picker-mode \.herdr-agent-row\.is-working,[\s\S]*?var\(--agent-status-working\)/);
  assert.match(css, /#claude-panel\.picker-mode \.herdr-agent-row\.is-done,[\s\S]*?var\(--agent-status-done\)/);
  assert.doesNotMatch(css, /\.ws-tab\.active \.ws-tab-dot\s*,?\s*\n?\s*\.ws-tab-dot\.idle\{display:none\}/);

  const tabsBlock = source.match(
    /function renderWsTabs\(force\) \{[\s\S]*?\n  \}\n\n  function renderWsStatusline/,
  );
  assert.ok(tabsBlock, 'renderWsTabs source must be present');
  assert.match(tabsBlock[0], /directory_state:\s*paneIndicatorState\(pane\)/);
  const directoryPanesBlock = source.match(
    /function directoryAgentPanes\(\) \{[\s\S]*?\n  \}\n\n  function directoryFilteredModel/,
  );
  assert.ok(directoryPanesBlock, 'directoryAgentPanes source must be present');
  assert.match(directoryPanesBlock[0], /directory_state:\s*paneIndicatorState\(pane\)/);
  assert.match(source, /const indicatorStates = \(group\.panes \|\| \[\]\)\.map\(paneIndicatorState\)/);
  assert.match(source, /const anyWorking = indicatorStates\.includes\(['"]working['"]\)/);
  assert.match(source, /const anyDone = indicatorStates\.includes\(['"]done['"]\)/);
  assert.match(source, /const activityByWorkspace = new Map\(\)/);
  assert.match(source, /workspace\.state = states\.includes\('working'\) \? 'working'/);
  const signatureBlock = source.match(
    /function snapshotSignature\(groups, selectedId, forcePicker\) \{[\s\S]*?\n  \}\n\n  function transcriptSignature/,
  );
  assert.ok(signatureBlock, 'snapshotSignature source must be present');
  assert.match(signatureBlock[0], /paneIndicatorState\(p\)/);
  assert.match(source, /activityReconcileTimerByPane = new Map\(\)/);
  assert.match(source, /activityProbeInflightByPane = new Map\(\)/);
  assert.match(source, /activityRawStateByPane = new Map\(\)/);
  assert.match(source, /activityGenerationEpoch = 0/);
  const indicatorBlock = source.match(
    /function paneIndicatorState\(pane\) \{[\s\S]*?\n  \}\n\n  function stateLabel/,
  );
  assert.ok(indicatorBlock, 'paneIndicatorState source must be present');
  assert.doesNotMatch(
    indicatorBlock[0],
    /armPaneActivityProbe|scheduleActivityIndicatorReconcile|rtFetch|Object\.assign/,
  );
  assert.match(source, /function currentActivityProbePaneIds\(\)/);
  assert.match(source, /function syncActivityIndicatorMonitors\(\)/);
  assert.match(source, /const relevant = currentActivityProbePaneIds\(\)/);
  const monitorSyncBlock = source.match(
    /function syncActivityIndicatorMonitors\(\) \{[\s\S]*?\n  \}\n\n  async function probeActivityIndicator/,
  );
  assert.ok(monitorSyncBlock, 'activity monitor lifecycle source must be present');
  assert.match(
    monitorSyncBlock[0],
    /if \(raw === 'idle' \|\| raw === 'done'\) \{[\s\S]*?settledValidationPending[\s\S]*?armPaneActivityProbe\(/,
  );
  assert.match(source, /function notePaneOutputActivity\(paneId, reason\)/);
  assert.equal(typeof model.shouldHandlePaneOutputActivity, 'function');
  let acceptedOutputEvents = 0;
  let lastAcceptedOutputAt = 0;
  for (let index = 0; index < 50; index += 1) {
    const now = 10_000 + index * 20;
    if (model.shouldHandlePaneOutputActivity(lastAcceptedOutputAt, now, 250)) {
      acceptedOutputEvents += 1;
      lastAcceptedOutputAt = now;
    }
  }
  assert.equal(
    acceptedOutputEvents,
    4,
    '50 high-frequency output events are coalesced before probing or redrawing',
  );
  assert.equal(model.activitySettledProbeSupersededByOutput(true, 'idle'), true);
  assert.equal(model.activitySettledProbeSupersededByOutput(true, 'done'), true);
  assert.equal(model.activitySettledProbeSupersededByOutput(true, 'working'), false);
  assert.equal(model.activitySettledProbeSupersededByOutput(false, 'idle'), false);
  const outputActivityBlock = source.match(
    /function notePaneOutputActivity\(paneId, reason\) \{[\s\S]*?\n  \}\n\n  function armPaneActivityProbe/,
  );
  assert.ok(outputActivityBlock, 'output activity gate source must be present');
  assert.match(outputActivityBlock[0], /shouldHandlePaneOutputActivity\(/);
  assert.match(outputActivityBlock[0], /armPaneActivityProbe\([\s\S]*?4, 0, true\)/);
  assert.doesNotMatch(
    outputActivityBlock[0],
    /markPaneIndicatorWorking|markPaneIndicatorCompleted|invalidateActivityIndicatorViews|optimisticUntil/,
    'output paint events only schedule bounded validation; they do not mutate lights directly',
  );
  assert.match(outputActivityBlock[0], /dueAt > timestamp \+ 250[\s\S]*?scheduleActivityIndicatorReconcile\(id, state\.generation, 250\)/);
  assert.match(source, /activitySettledProbeSupersededByOutput\([\s\S]*?current\.outputRefreshPending[\s\S]*?status/);
  assert.match(source, /if \(settledSupersededByOutput\) \{[\s\S]*?probeRemaining = Math\.max/);
  assert.match(source, /if \(current\.outputRefreshPending\) \{[\s\S]*?scheduleActivityIndicatorReconcile\(id, generation, 0\)/);
  assert.match(source, /dueAt: Date\.now\(\) \+ boundedDelay/);
  assert.match(source, /notePaneOutputActivity\(resourceId, 'output-progress'\)/);
  assert.match(source, /notePaneOutputActivity\(paneId, 'transcript-progress'\)/);
  assert.match(source, /rtFetch\('\/panes\/' \+ encodeURIComponent\(id\) \+ '\/activity'\)/);
  const markSource = source.match(
    /function markActivityWorking\(paneId\) \{[\s\S]*?\n  \}\n\n  function hideActivityBar/,
  );
  assert.ok(markSource, 'markActivityWorking source must be present');
  assert.match(markSource[0], /Object\.assign\(state, beginIndicatorActivity\(state, Date\.now\(\), nextGeneration\)\)/);
  assert.match(markSource[0], /armPaneActivityProbe\(id, 'optimistic', 12, 180, false\)/);
  assert.match(markSource[0], /\+\+activityGenerationEpoch/);
  assert.match(source, /const rawChanged = previousRaw != null && previousRaw !== raw/);
  assert.match(
    monitorSyncBlock[0],
    /if \(raw === 'working' \|\| raw === 'blocked'\)[\s\S]*?armPaneActivityProbe\([\s\S]*?12/,
  );
  assert.ok(
    monitorSyncBlock[0].indexOf("if (raw === 'working' || raw === 'blocked')")
      < monitorSyncBlock[0].indexOf('if (!relevant.has(id))'),
    'background raw busy panes must reconcile before selected-scope filtering',
  );
  assert.match(source, /activityProbeAllowsBackground\(state\.probeReason\)/);
  assert.match(source, /initialDeadline = state\.probeReason === 'optimistic'[\s\S]*?12000 : 60000/);
  assert.match(source, /normalizePaneActivityState\(completedRawStatus\) !== raw/);
  assert.equal(model.rawBusyActivityWatchDelay('working', 'busy-first', 'working'), 15000);
  assert.equal(model.rawBusyActivityWatchDelay('blocked', 'busy-reconcile', 'unknown'), 30000);
  assert.equal(model.rawBusyActivityWatchDelay('done', 'busy-first', 'working'), -1);
  assert.equal(model.rawBusyActivityWatchDelay('working', 'visible', 'working'), -1);
  const slowWatchBlock = source.match(
    /function scheduleRawBusyActivityWatch\(paneId, state, generation\) \{[\s\S]*?\n  \}/,
  );
  assert.ok(slowWatchBlock, 'raw busy slow-watch scheduler must be present');
  assert.match(slowWatchBlock[0], /state\.probeRemaining = 1/);
  assert.match(slowWatchBlock[0], /state\.generation[\s\S]*?generation/);
  assert.match(slowWatchBlock[0], /scheduleActivityIndicatorReconcile\(id, generation, delay\)/);
  assert.match(
    source,
    /elapsed >= deadline\) \{[\s\S]*?scheduleRawBusyActivityWatch\(id, current, generation\)/,
  );
  assert.match(source, /Number\.MAX_SAFE_INTEGER/);
  assert.match(source, /if \(viewChanged\) invalidateActivityIndicatorViews\(\)/);
  assert.match(source, /current\.probeRemaining = Math\.max\(Number\(current\.probeRemaining \|\| 0\), 6\)/);
  assert.match(source, /function pauseActivityIndicatorProbes\(\)/);
  assert.match(source, /function resumeActivityIndicatorProbes\(\)/);
  assert.match(source, /activityStateByPane\.clear\(\)/);
  assert.match(source, /activityRawStateByPane\.clear\(\)/);
  const stopPollingBlock = source.match(
    /function stopClaudePolling\(\) \{[\s\S]*?\n  \}\n\n  function startClaudeTmuxSync/,
  );
  assert.ok(stopPollingBlock, 'Agent polling stop source must be present');
  assert.match(stopPollingBlock[0], /pauseActivityIndicatorProbes\(\)/);
  assert.match(source, /backend !== 'terminal' && !isTerminalBackend\(backend\)/);
  assert.match(source, /activityProbeInflightByPane\.delete\(id\)/);
  const stopProbeBlock = source.match(
    /function stopPaneActivityProbe\(paneId, clearOptimistic\) \{[\s\S]*?\n  \}\n\n  function completePaneActivityProbe/,
  );
  assert.ok(stopProbeBlock, 'activity probe stop lifecycle must be present');
  assert.match(stopProbeBlock[0], /state\.generation = \+\+activityGenerationEpoch/);
  assert.match(source, /const livePaneIds = new Set\(herdrPanes\.map\(pane => String\(pane\.id \|\| ''\)\)\)/);
  assert.match(source, /activityStateByPane\.forEach\(\(_state, paneId\) => \{/);
  assert.doesNotMatch(source, /const settledMonitor = current\.monitorActivity/);
});

test('lets the selected transcript live runtime status replace a stale inventory status', () => {
  assert.equal(typeof model.effectivePaneRuntimeStatus, 'function');
  assert.equal(model.effectivePaneRuntimeStatus('working', 1, 'idle', 2, true), 'idle');
  assert.equal(model.effectivePaneRuntimeStatus('working', 2, 'idle', 1, true), 'working');
  assert.equal(model.effectivePaneRuntimeStatus('idle', 1, 'working', 2, true), 'working');
  assert.equal(model.effectivePaneRuntimeStatus('working', 1, 'idle', 2, false), 'working');
  assert.equal(model.effectivePaneRuntimeStatus('working', 1, 'unknown', 2, true), 'working');
  assert.match(source, /transcriptRuntimeStatus = normalizePaneActivityState\(st\.runtime_status\)/);
  const effectiveBlock = source.match(
    /function effectivePaneRuntimeStatus\([\s\S]*?\n  \}\n\n  function isCurrentTranscriptResponse/,
  );
  assert.ok(effectiveBlock, 'effectivePaneRuntimeStatus source must be present');
  assert.doesNotMatch(effectiveBlock[0], /Date\.parse|runtimeObservationMs|cachedAt|liveAt/);
  assert.match(
    source,
    /effectivePaneRuntimeStatus\([\s\S]*?pane && pane\.status,[\s\S]*?paneRuntimeObservationByPane\.get\(paneId\)[\s\S]*?transcriptRuntimeStatus,[\s\S]*?transcriptRuntimeObservationSeq,[\s\S]*?transcriptMatches/,
  );
  assert.match(source, /const inventoryObservationSeq = \+\+runtimeObservationSeq/);
  assert.match(source, /Number\(newer\.seq \|\| 0\) > inventoryObservationSeq/);
});

test('treats normal Grok and Codex interruption notices as neutral system events', () => {
  assert.equal(model.systemEventSeverity({ severity: 'error', code: 'interrupted' }), 'info');
  assert.equal(model.systemEventSeverity({ severity: 'error', raw_type: 'turn_aborted' }), 'info');
  assert.equal(model.systemEventSeverity({ severity: 'error', code: 'error' }), 'error');
  assert.equal(model.systemEventSeverity({ severity: 'warning', code: 'rate_limit' }), 'warning');
  assert.match(grokBackendSource, /['"]cancelled['"]:\s*\{\s*['"]severity['"]:\s*['"]info['"]/);
  assert.match(codexBackendSource, /['"]turn_aborted['"]:\s*\{\s*['"]severity['"]:\s*['"]info['"]/);
  assert.match(grokBackendSource, /tail_state in \{['"]cancelled['"], ['"]error['"], ['"]rate_limit['"]\}/);
});

test('keeps long semantic Assistant reports even when they contain terminal box art', () => {
  assert.equal(typeof model.shouldKeepTranscriptMessage, 'function');
  const boxTable = Array.from({ length: 24 }, (_value, index) => (
    '│ 审计结果 ' + index + ' │ 正常 │\n'
  )).join('');
  const finalReport = '安全阶段已完成\n' + boxTable + '结论：' + '已验证。'.repeat(900);
  assert.ok(finalReport.length > 4000);
  assert.equal(model.shouldKeepTranscriptMessage({
    role: 'assistant',
    kind: 'text',
    text: finalReport,
  }, true), true);
  assert.equal(model.shouldKeepTranscriptMessage({
    role: 'tool',
    kind: 'tool_result',
    text: finalReport,
  }, true), false);
  assert.equal(model.shouldKeepTranscriptMessage({
    role: 'user',
    kind: 'text',
    text: finalReport,
  }, true), true);
  assert.match(
    source,
    /const cleaned = list\.filter\(msg => shouldKeepTranscriptMessage\(msg, claudeShowTools\)\)/,
  );
});

test('renders strict Assistant Markdown tables for Grok Codex and Claude without touching command output', () => {
  assert.equal(typeof model.renderMessageText, 'function');
  const fixtures = {
    grok: [
      '| 旧飞书 | TG 现状 |',
      '|---|:---:|',
      '| 0xAA交流群 | ✅ 有（`0xAA（MEME）全员群`） |',
      '| 头部玩家 | **没有活的 TG 全员替代** |',
    ].join('\n'),
    codex: [
      '| Check | Result |',
      '|:---|---:|',
      '| Tests | 190 |',
    ].join('\n'),
    claude: [
      'Component | Status',
      '---|---',
      'API | Healthy',
    ].join('\n'),
  };
  Object.entries(fixtures).forEach(([backend, markdown]) => {
    const rendered = model.renderMessageText(markdown, { tables: true });
    assert.match(rendered, /class="cl-md-table-scroll"/, backend);
    assert.match(rendered, /<table class="cl-md-table">/, backend);
    assert.match(rendered, /<thead><tr><th scope="col"/, backend);
    assert.match(rendered, /<tbody><tr>/, backend);
    assert.doesNotMatch(rendered, /\|---/, backend);
  });

  const escaped = model.renderMessageText([
    '| Value | Notes |',
    '|:---:|---:|',
    '| `alpha|beta` | one \\| two |',
    '| <img src=x onerror=alert(1)> | safe |',
    '| &lt;5s &amp; healthy | &lt;img src=x onerror=alert(1)&gt; |',
  ].join('\n'), { tables: true });
  assert.match(escaped, /class="align-center"/);
  assert.match(escaped, /class="align-right"/);
  assert.match(escaped, /<code>alpha\|beta<\/code>/);
  assert.match(escaped, /one \| two/);
  assert.doesNotMatch(escaped, /<img/);
  assert.match(escaped, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(escaped, /&lt;5s &amp; healthy/);
  assert.doesNotMatch(escaped, /&amp;lt;5s/);

  const disabled = model.renderMessageText(fixtures.grok, { tables: false });
  assert.doesNotMatch(disabled, /cl-md-table/);
  assert.match(disabled, /\|---\|:---:\|/);
  const fenced = model.renderMessageText([
    '```md',
    '| A | B |',
    '|---|---|',
    '| 1 | 2 |',
    '```',
  ].join('\n'), { tables: true });
  assert.match(fenced, /class="cl-code-block"/);
  assert.doesNotMatch(fenced, /cl-md-table/);
  assert.doesNotMatch(
    model.renderMessageText('Run `cat file | jq .`\nexit: 0', { tables: true }),
    /cl-md-table/,
  );

  assert.match(source, /tables: semantic === 'assistant' && kind === 'text'/);
  assert.match(css, /\.cl-bubble \.cl-md-table-scroll\{[\s\S]*overflow-x:auto/);
  assert.match(css, /\.cl-bubble \.cl-md-table\{[\s\S]*width:max-content;min-width:100%/);
});

test('rejects late transcript responses after a pane switch or newer request', () => {
  assert.equal(model.isCurrentTranscriptResponse('pane-a', 4, 'pane-b', 4), false);
  assert.equal(model.isCurrentTranscriptResponse('pane-b', 3, 'pane-b', 4), false);
  assert.equal(model.isCurrentTranscriptResponse('pane-b', 4, 'pane-b', 4), true);
});

test('walks 上问 by stable message key and requests older transcript pages when needed', () => {
  assert.equal(typeof model.previousQuestionStep, 'function');
  assert.equal(typeof model.previousQuestionClickStep, 'function');
  assert.deepEqual(plain(model.previousQuestionStep(['old', 'current'], 'current', true)), {
    targetKey: 'old',
    needsOlder: false,
    wrapped: false,
  });
  assert.deepEqual(plain(model.previousQuestionStep(['current'], 'current', true)), {
    targetKey: '',
    needsOlder: true,
    wrapped: false,
  });
  assert.deepEqual(plain(model.previousQuestionStep(['current'], 'current', false)), {
    targetKey: 'current',
    needsOlder: false,
    wrapped: true,
  });
  assert.deepEqual(plain(model.previousQuestionStep([], '', true)), {
    targetKey: '',
    needsOlder: true,
    wrapped: false,
  });
  // First click always steps to the previous question (never re-centers current).
  assert.deepEqual(plain(model.previousQuestionClickStep(
    ['old', 'current'],
    'current',
    true,
    true,
  )), {
    targetKey: 'old',
    needsOlder: false,
    wrapped: false,
  });
  assert.deepEqual(plain(model.previousQuestionClickStep(
    ['old', 'current'],
    'current',
    true,
    false,
  )), {
    targetKey: 'old',
    needsOlder: false,
    wrapped: false,
  });
  assert.equal(typeof model.previousQuestionPreviewIndex, 'function');
  assert.deepEqual(plain(model.previousQuestionPreviewIndex(3, 2, false)), {
    index: 1,
    needsOlder: false,
    atOldest: false,
  });
  assert.deepEqual(plain(model.previousQuestionPreviewIndex(1, 0, true)), {
    index: -1,
    needsOlder: true,
    atOldest: false,
  });
  assert.deepEqual(plain(model.previousQuestionPreviewIndex(1, 0, false)), {
    index: 0,
    needsOlder: false,
    atOldest: true,
  });
  assert.match(source, /prevQPendingClicks/);
  assert.match(source, /Fast path: step within already-loaded user turns/);

  const clickSource = source.match(
    /async function runPreviousQuestionSearch\(options\)[\s\S]*?\n  }\n\n  async function onPrevQuestionClick\(\)[\s\S]*?\n  }\n\n  function notifyAppChromeSync/,
  );
  assert.ok(clickSource, '上问 shared lookup and click handler must be async');
  assert.match(clickSource[0], /loadOlderTranscript\(\{/);
  assert.match(clickSource[0], /historyController\.abort\(\)/);
  assert.match(clickSource[0], /msgKey\(/);
  assert.match(source, /function resetTranscriptCache\(\)[\s\S]*?resetPrevQuestionNavigation\(\)/);
  assert.match(source, /if \(!shouldShowPreviousQuestion\(/);
  assert.match(source, /点击继续查找上一问/);
  assert.match(
    source,
    /group\.dataset\.rewindCandidate = isRewindCandidateMessage\(msg\) \? '1' : '0'/,
    'each rendered user bubble must expose whether it is a native first-turn question',
  );
  const viewportSync = source.match(
    /function syncPrevQuestionBarToViewport\(\)[\s\S]*?\n  \}\n\n  function scrollToUserMessageAt/,
  );
  assert.ok(viewportSync, '上问 viewport synchronizer must be present');
  assert.match(
    viewportSync[0],
    /role-user\[data-rewind-candidate="1"\]/,
    'viewport indexes must exclude same-turn steer bubbles',
  );
  const scrollSource = source.match(
    /function scrollToUserMessageAt\(index\)[\s\S]*?\n  \}\n\n  async function onPrevQuestionClick/,
  );
  assert.ok(scrollSource, '上问 scroll helper must be present');
  assert.match(
    scrollSource[0],
    /data-rewind-candidate="1"\]\[data-msg-key="/,
    '上问 click must map its stable key to the matching native first-turn bubble',
  );
});

test('isolates an in-flight 上问 request from later pane navigation', () => {
  assert.equal(typeof model.isCurrentPrevQuestionNavigation, 'function');
  assert.equal(model.isCurrentPrevQuestionNavigation(4, 4, 'pane-b', 'pane-b'), true);
  assert.equal(model.isCurrentPrevQuestionNavigation(3, 4, 'pane-b', 'pane-b'), false);
  assert.equal(model.isCurrentPrevQuestionNavigation(4, 4, 'pane-a', 'pane-b'), false);
  assert.match(
    source,
    /function resetPrevQuestionNavigation\(\)[\s\S]*?prevQNavigationGeneration \+= 1;[\s\S]*?button\.disabled = false;[\s\S]*?button\.removeAttribute\('aria-busy'\)/,
  );
  assert.match(
    source,
    /finally \{[\s\S]*?isCurrentPrevQuestionNavigation\([\s\S]*?prevQNavigationInFlight = false;/,
  );
  assert.match(
    source,
    /for \(let page = 0; page <= PREV_QUESTION_SEARCH_MAX_PAGES; page \+= 1\) \{[\s\S]*?isCurrentPrevQuestionNavigation\(/,
  );
});

test('automatically resolves an older 上问 preview instead of leaving a search placeholder', () => {
  assert.equal(typeof model.shouldAutoLookupPreviousQuestion, 'function');
  assert.equal(model.shouldAutoLookupPreviousQuestion(true, 0, true, true, false, false), true);
  assert.equal(model.shouldAutoLookupPreviousQuestion(true, 1, true, true, false, false), false);
  assert.equal(model.shouldAutoLookupPreviousQuestion(true, 0, false, true, false, false), false);
  assert.equal(model.shouldAutoLookupPreviousQuestion(true, 0, true, false, false, false), false);
  assert.equal(model.shouldAutoLookupPreviousQuestion(true, 0, true, true, true, false), false);
  assert.equal(model.shouldAutoLookupPreviousQuestion(true, 0, true, true, false, true), false);

  const barSource = source.match(
    /function updatePrevQuestionBar\(\)[\s\S]*?\n  }\n\n  \/\*\* Map current transcript scroll/,
  );
  assert.ok(barSource, '上问 bar updater must be present');
  assert.match(barSource[0], /runPreviousQuestionSearch\(\{ jump: false, announce: false }\)/);
  assert.match(barSource[0], /正在查找上一问/);
  assert.match(barSource[0], /点击继续查找上一问/);

  const lookupSource = source.match(
    /async function runPreviousQuestionSearch\(options\)[\s\S]*?\n  }\n\n  async function onPrevQuestionClick/,
  );
  assert.ok(lookupSource, 'shared 上问 history lookup must be present');
  assert.match(lookupSource[0], /pageSize: searchPageSize/);
  assert.match(lookupSource[0], /preserveSparseCursor: searchPageSize > TRANSCRIPT_PAGE/);
  assert.match(lookupSource[0], /searchPageSize = TRANSCRIPT_PAGE/);
  assert.match(lookupSource[0], /skipRender: true/);
  assert.match(lookupSource[0], /preserveScroll: true/);
  assert.match(source, /var PREV_QUESTION_SEARCH_PAGE = 300;/);
  assert.match(
    source,
    /opts\.preserveSparseCursor && backendHasMoreBefore[\s\S]*?transcriptBeforeCursor = beforeCursor/,
    'a sparse wide page must retry the same cursor instead of pretending history ended',
  );
  assert.match(
    source,
    /function resetPrevQuestionNavigation\(\)[\s\S]*?prevQNavigationController\.abort\(\)/,
    'pane changes must abort an automatic history lookup',
  );
  assert.match(
    source,
    /if \(sessionChanged\) \{[\s\S]*?resetPrevQuestionNavigation\(\)/,
    'a new CLI session in the same pane must reset the lookup lifecycle',
  );
});

test('hides 上问 until the selected pane tail has actually loaded', () => {
  assert.equal(typeof model.shouldShowPreviousQuestion, 'function');
  assert.equal(model.shouldShowPreviousQuestion(false, 1, true, true), false);
  assert.equal(model.shouldShowPreviousQuestion(true, 0, true, false), false);
  assert.equal(model.shouldShowPreviousQuestion(true, 0, true, true), true);
  assert.equal(model.shouldShowPreviousQuestion(true, 1, false, false), true);
  assert.match(source, /transcriptTailReady = true;[\s\S]*?renderTranscriptWithOptimisticUserMessages/);
});

test('lets only the snapshot that started with a target clear that same target', () => {
  assert.equal(model.snapshotCanClearTarget('pane-a', 'pane-a'), true);
  assert.equal(model.snapshotCanClearTarget('pane-a', 'pane-b'), false);
  assert.equal(model.snapshotCanClearTarget('', 'pane-new'), false);
  assert.equal(model.snapshotCanClearTarget('pane-a', ''), false);
});

test('keeps same cwd in different Herdr named sessions separate', () => {
  const workspaces = plain(model.computeWorkspaces([
    {
      id: 'herdr:default:w1:p1',
      native_pane_id: 'w1:p1',
      runtime_session: 'default',
      workspace_id: 'w1',
      workspace_label: 'demo',
      cwd: '/Users/dev/workspace/repos/demo',
      status: 'idle',
    },
    {
      id: 'herdr:remote-code:w1:p1',
      native_pane_id: 'w1:p1',
      runtime_session: 'remote-code',
      workspace_id: 'w1',
      workspace_label: 'demo',
      cwd: '/Users/dev/workspace/repos/demo',
      status: 'idle',
    },
  ]));
  assert.equal(workspaces.length, 2);
  assert.deepEqual(new Set(workspaces.map(ws => ws.key)), new Set(['default::w1', 'remote-code::w1']));
});

test('keeps native worktree branches and sanitizes ephemeral terminal titles', () => {
  const workspaces = plain(model.computeWorkspaces([], [{
    id: 'w1',
    runtime_session: 'default',
    cwd: '/Users/dev/workspace/repos/remote_code',
    branch: 'fix/herdr-075-web-20260802',
  }]));
  assert.equal(workspaces[0].branch, 'fix/herdr-075-web-20260802');
  assert.equal(
    model.directoryTerminalTitle({
      label: 'grok',
      terminal_title_stripped: 'Review\nHerdr\u0000upgrade - grok',
    }, 80),
    'Review Herdr upgrade - grok',
  );
  assert.equal(
    model.directoryTerminalTitle({ label: 'grok', terminal_title_stripped: 'grok' }, 80),
    '',
  );
});

test('nests linked worktree Workspaces under their native repository Workspace', () => {
  const repoKey = '/Users/dev/workspace/repos/remote_code/.git';
  const workspaces = plain(model.computeWorkspaces([], [
    {
      id: 'w1', runtime_session: 'default', label: 'remote_code',
      cwd: '/Users/dev/workspace/repos/remote_code', branch: 'main',
      repo_key: repoKey, repo_name: 'remote_code',
      repo_root: '/Users/dev/workspace/repos/remote_code', is_linked_worktree: false,
    },
    {
      id: 'w2', runtime_session: 'default', label: 'demo-ops',
      cwd: '/Users/dev/workspace/repos/demo-ops', branch: 'main',
      repo_key: '/Users/dev/workspace/repos/demo-ops/.git',
      repo_name: 'demo-ops', repo_root: '/Users/dev/workspace/repos/demo-ops',
      is_linked_worktree: false,
    },
    {
      id: 'wC', runtime_session: 'default', label: 'worktree-ui',
      cwd: '/Users/dev/workspace/worktrees/remote-code-worktree-ui-20260803',
      branch: 'feat/worktree-ui-20260803', repo_key: repoKey,
      repo_name: 'remote_code', repo_root: '/Users/dev/workspace/repos/remote_code',
      is_linked_worktree: true,
    },
  ]));
  assert.deepEqual(workspaces.map(workspace => workspace.name), [
    'remote_code', 'worktree-ui', 'demo-ops',
  ]);
  assert.equal(workspaces[0].hasWorktreeChildren, true);
  assert.equal(workspaces[0].worktreeChildCount, 1);
  assert.equal(workspaces[1].parentKey, workspaces[0].key);
  assert.equal(workspaces[1].depth, 1);
  assert.equal(workspaces[2].parentKey, '');
});

test('keeps primary click as activation and opens menus only via secondary gestures', () => {
  assert.equal(model.directoryClickDisposition(1, true), 'activate');
  assert.equal(model.directoryClickDisposition(1, false), 'activate');
  assert.equal(model.directoryClickDisposition(2, false), 'cancel');
  // Double-click must not open Workspace / Agent action menus (mis-tap source).
  assert.doesNotMatch(
    source,
    /addEventListener\(['"]dblclick['"][\s\S]{0,180}openWorkspaceContextMenu/,
  );
  assert.doesNotMatch(
    source,
    /addEventListener\(['"]dblclick['"][\s\S]{0,180}openMenu\(/,
  );
  assert.match(source, /pointerType === ['"]mouse['"]/);
  assert.match(source, /if \(workspaceContextMenu && root\.childElementCount\)/);
  assert.match(source, /directoryRenderPendingWhileMenu = true/);
  assert.match(source, /setTimeout\(\(\) => renderDirectoryPage\(force\), 0\)/);
});

test('selects a sibling Agent tab after closing the current one in a multi-tab Workspace', () => {
  const panes = [
    {
      id: 'herdr:default:w1:p1',
      runtime_session: 'default',
      workspace_id: 'w1',
      label: '1',
      window_index: 1,
      status: 'idle',
    },
    {
      id: 'herdr:default:w1:p2',
      runtime_session: 'default',
      workspace_id: 'w1',
      label: 'remote_code',
      window_index: 2,
      status: 'idle',
    },
    {
      id: 'herdr:default:w1:p3',
      runtime_session: 'default',
      workspace_id: 'w1',
      label: '3',
      window_index: 3,
      status: 'working',
    },
    {
      id: 'herdr:default:w2:p9',
      runtime_session: 'default',
      workspace_id: 'w2',
      label: 'other',
      window_index: 1,
      status: 'idle',
    },
  ];
  const closedMiddle = panes[1];
  const next = model.nextPaneAfterClose(closedMiddle, panes);
  assert.equal(next && next.id, 'herdr:default:w1:p3');
  const closedLast = panes[2];
  const previous = model.nextPaneAfterClose(closedLast, panes);
  assert.equal(previous && previous.id, 'herdr:default:w1:p2');
  assert.equal(
    model.nextPaneAfterClose(panes[0], [panes[0]]),
    null,
  );
  assert.match(source, /fallbackPane = wasSelected\s*\?\s*nextPaneAfterClose/);
  assert.match(source, /await selectHerdrPane\(live\)/);
});

test('aggregates state and keeps Agent chips in terminal tab order', () => {
  const workspaces = plain(model.computeWorkspaces([
    {
      id: 'herdr:remote-code:w2:p8',
      runtime_session: 'remote-code',
      workspace_id: 'w2',
      workspace_label: 'remote_code',
      cwd: '/Users/dev/workspace/repos/remote_code',
      tab_id: 't8',
      status: 'idle',
      label: 'idle agent',
    },
    {
      id: 'herdr:remote-code:w2:p4',
      runtime_session: 'remote-code',
      workspace_id: 'w2',
      workspace_label: 'remote_code',
      cwd: '/Users/dev/workspace/repos/remote_code',
      tab_id: 't4',
      status: 'done',
      label: 'done agent',
      done_at: 22,
    },
    {
      id: 'herdr:remote-code:w2:p6',
      runtime_session: 'remote-code',
      workspace_id: 'w2',
      workspace_label: 'remote_code',
      cwd: '/Users/dev/workspace/repos/remote_code',
      tab_id: 't6',
      status: 'working',
      label: 'working six',
      last_session_mtime: 31,
    },
    {
      id: 'herdr:remote-code:w2:p2',
      runtime_session: 'remote-code',
      workspace_id: 'w2',
      workspace_label: 'remote_code',
      cwd: '/Users/dev/workspace/repos/remote_code',
      tab_id: 't2',
      status: 'blocked',
      label: 'working two',
    },
  ]));
  assert.equal(workspaces[0].state, 'working');
  assert.equal(workspaces[0].latestMtime, 31);
  assert.deepEqual(
    workspaces[0].panes.map(pane => pane.label),
    ['working two', 'done agent', 'working six', 'idle agent'],
  );
});

test('preserves Herdr workspace order when branch and activity time are absent', () => {
  const hints = [
    {
      id: 'w-z',
      runtime_session: 'remote-code',
      label: 'Zulu',
      cwd: '/Users/dev/workspace/repos/zulu',
    },
    {
      id: 'w-a',
      runtime_session: 'remote-code',
      label: 'Alpha',
      cwd: '/Users/dev/workspace/repos/alpha',
    },
  ];
  const first = plain(model.computeWorkspaces([], hints));
  const second = plain(model.computeWorkspaces([], hints));
  assert.deepEqual(first.map(ws => ws.name), ['Zulu', 'Alpha']);
  assert.deepEqual(first, second);
  assert.equal(first[0].branch, null);
  assert.equal(first[0].latestMtime, 0);
});

test('does not let a pane tab number replace Herdr workspace order', () => {
  const workspaces = plain(model.computeWorkspaces([
    {
      id: 'herdr:default:w-late:p1',
      runtime_session: 'default',
      workspace_id: 'w-late',
      cwd: '/tmp/late',
      number: 1,
    },
  ], [
    {
      id: 'w-first',
      runtime_session: 'default',
      cwd: '/tmp/first',
      number: 2,
    },
    {
      id: 'w-late',
      runtime_session: 'default',
      cwd: '/tmp/late',
      number: 4,
    },
  ]));
  assert.deepEqual(workspaces.map(ws => ws.workspaceId), ['w-first', 'w-late']);
  assert.deepEqual(workspaces.map(ws => ws.order), [2, 4]);
});

test('does not treat completion time as workspace activity time', () => {
  const workspaces = plain(model.computeWorkspaces([
    {
      runtime_session: 'remote-code',
      workspace_id: 'w1',
      workspace_label: 'demo',
      cwd: '/Users/dev/workspace/repos/demo',
      status: 'done',
      done_at: 999,
    },
  ]));
  assert.equal(workspaces[0].latestMtime, 0);
});

test('sorts the cross-workspace Agents list by state, activity and stable ties', () => {
  const rows = plain(model.computeDirectoryAgents([
    {
      name: 'Zulu',
      panes: [
        { label: 'idle-new', status: 'idle', last_session_mtime: 50, tab_id: 't4' },
        { label: 'working-old', status: 'working', last_session_mtime: 10, tab_id: 't3' },
      ],
    },
    {
      name: 'Alpha',
      panes: [
        {
          label: 'done-earlier',
          status: 'done',
          done_at: 20,
          last_session_mtime: 900,
          tab_id: 't2',
        },
        {
          label: 'done-later',
          status: 'done',
          done_at: 40,
          last_session_mtime: 1,
          tab_id: 't5',
        },
        { label: 'working-new', status: 'working', last_session_mtime: 60, tab_id: 't1' },
      ],
    },
  ]));
  assert.deepEqual(
    rows.map(row => row.pane.label),
    ['working-new', 'working-old', 'done-later', 'done-earlier', 'idle-new'],
  );
});

test('keeps the Phase 2 directory DOM contract and legacy management renderer', () => {
  for (const className of [
    'rd-head',
    'rd-chips',
    'rd-spaces',
    'rd-spaces-head',
    'rd-space',
    'rd-space-head',
    'rd-workspace-footer',
    'rd-directory-section-resizer',
    'rd-workspace-menu',
    'rd-agents-head',
    'rd-agents',
    'rd-agent-row',
    'rd-fold',
  ]) {
    assert.match(source, new RegExp(`['"]${className}(?: |['"])`));
    assert.match(css, new RegExp(`\\.${className}(?:[\\s,{:.]|$)`));
  }
  for (const id of ['rd-new-btn', 'rd-spaces', 'rd-agents', 'rd-usage-fold', 'rd-tmux-fold']) {
    assert.match(source, new RegExp(`['"]${id}['"]`));
  }
  assert.match(source, /async function renderLegacyPicker\(force, targetRoot\)/);
  assert.match(source, /async function renderPicker\(force\) \{\s*return renderDirectoryPage\(force\);/);
  const workspaceTabsSource = source.match(/function computeWorkspaceTabs\([\s\S]*?\n  function clampDirectorySidebarWidth/);
  assert.ok(workspaceTabsSource, 'computeWorkspaceTabs source must be present');
  assert.doesNotMatch(workspaceTabsSource[0], /filter\([^)]*terminal|return backend !== ['"]terminal['"]/);
  assert.doesNotMatch(source.slice(source.indexOf('  async function renderDirectoryPage('), source.indexOf('  async function renderLegacyPicker(')), /\/transcript\?limit=1/);
  assert.match(source, /\/suggest-name/);
  assert.match(source, /fetchUsage\(tool, body\)/);
  assert.match(source, /renderLegacyPicker\(true, root\)/);
  assert.match(css, /--rd-touch-size/);
});

test('mirrors the Herdr workspace rail without per-workspace add buttons', () => {
  assert.doesNotMatch(source, /className = ['"]rd-agent-chip add['"]/);
  assert.match(source, /function appendWorkspaceRailFooter\(/);
  assert.match(source, /className = ['"]rd-workspace-footer['"]/);
  assert.match(source, /function openWorkspaceContextMenu\(/);
  assert.match(source, /addEventListener\(['"]contextmenu['"]/);
  assert.match(source, /addWorkspaceMenuItem\([^\n]+['"]New tab['"]/);
  assert.match(source, /addWorkspaceMenuItem\([^\n]+['"]Rename['"]/);
  assert.match(source, /addWorkspaceMenuItem\([^\n]+['"]Copy path['"]/);
  assert.match(source, /shareableHerdrLocation\(workspace, pane\)/);
  assert.match(source, /addWorkspaceMenuItem\([^\n]+['"]New worktree['"]/);
  assert.match(source, /addWorkspaceMenuItem\([^\n]+['"]Open worktree…['"]/);
  assert.match(source, /isDirectoryWorkspaceCollapsed\(workspace\) \? ['"]Expand['"] : ['"]Collapse['"]/);
  assert.match(source, /addWorkspaceMenuItem\([^\n]+['"]Close['"]/);
  assert.match(source, /addItem\(['"]新建 Workspace['"]/);
  assert.match(source, /closeWorkspaceContextMenu\(false\);\s*root\.innerHTML = ['"]['"]/);
  assert.match(css, /\.rd-workspace-footer\{/);
  assert.doesNotMatch(source, /rd-workspace-footer-signal/);
  assert.doesNotMatch(css, /rd-workspace-footer-signal/);
  assert.match(css, /\.rd-workspace-menu\{/);
  assert.match(source, /rtFetch\('\/worktrees\?' \+ query\.toString\(\)\)/);
  assert.match(source, /endpoint = ['"]\/worktrees['"]/);
  assert.match(source, /endpoint = ['"]\/worktrees\/open['"]/);
  assert.match(source, /workspace\.hasWorktreeChildren/);
  assert.match(source, /className = ['"]rd-space-collapse['"]/);
  assert.match(source, /isDirectoryWorkspaceCollapsed\(workspace\) \? ['"]▸['"] : ['"]▾['"]/);
  assert.match(source, /isLastChild \? ['"]└['"] : ['"]├['"]/);
  assert.match(source, /className = ['"]rd-space-tree['"]/);
  assert.doesNotMatch(source, /rd-space-collapse-spacer/);
  assert.match(source, /workspace\.parentKey \? ['"] is-worktree-child['"]/);
  assert.match(source, /HERDR_COLLAPSED_WORKSPACES_KEY/);
  for (const id of [
    'rd-worktree-modal',
    'rd-worktree-filter',
    'rd-worktree-list',
    'rd-worktree-branch',
    'rd-worktree-base',
    'rd-worktree-path',
    'rd-worktree-label',
  ]) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  assert.match(css, /\.rd-worktree-modal\{/);
  assert.match(css, /\.rd-space\.is-worktree-child\{/);
  assert.match(css, /--rd-space-tree-indent:12px/);
  assert.match(css, /\.rd-space-tree\{/);
  assert.match(css, /\.rd-spaces\{[\s\S]*?scrollbar-width:none/);
  assert.match(css, /\.rd-agents\{[\s\S]*?scrollbar-width:none/);
  assert.match(css, /@media \(max-width:620px\)/);
  assert.doesNotMatch(css, /\.rd-agent-chip\.add/);
  assert.match(css, /\.rd-space\{(?=[^}]*border:0;)(?=[^}]*background:transparent;)[^}]*\}/);
  assert.match(
    css,
    /\.cl-state-bar\.claude-mode\{[\s\S]*?margin:2px 14px 6px;[\s\S]*?align-self:flex-start;/,
  );
  assert.match(source, /source\.severity \|\| ['"]['"]/);
  assert.match(source, /source\.code \|\| ['"]['"]/);
});

test('uses exact terminal names and order for workspace Agent tabs', () => {
  const panes = [
    {
      id: 'herdr:default:w1:p6',
      native_pane_id: 'w1:p6',
      runtime_session: 'default',
      workspace_id: 'w1',
      tab_id: 'w1:t6',
      label: '4',
      backend: 'codex',
      status: 'working',
    },
    {
      id: 'herdr:default:w1:p3',
      native_pane_id: 'w1:p3',
      runtime_session: 'default',
      workspace_id: 'w1',
      tab_id: 'w1:t3',
      label: 'grok',
      backend: 'grok',
      status: 'idle',
    },
    {
      id: 'herdr:default:w1:p7',
      native_pane_id: 'w1:p7',
      runtime_session: 'default',
      workspace_id: 'w1',
      tab_id: 'w1:t7',
      label: '5',
      backend: 'terminal',
      status: 'idle',
    },
    {
      id: 'herdr:default:w1:p5',
      native_pane_id: 'w1:p5',
      runtime_session: 'default',
      workspace_id: 'w1',
      tab_id: 'w1:t5',
      label: 'claude',
      backend: 'claude',
      status: 'done',
    },
    {
      id: 'herdr:default:w1:p4',
      native_pane_id: 'w1:p4',
      runtime_session: 'default',
      workspace_id: 'w1',
      tab_id: 'w1:t4',
      label: 'codex',
      backend: 'codex',
      status: 'working',
    },
  ];
  const tabs = plain(model.computeWorkspaceTabs(panes, 'herdr:default:w1:p5'));

  assert.deepEqual(tabs.map(tab => tab.pane.id), [
    'herdr:default:w1:p3',
    'herdr:default:w1:p4',
    'herdr:default:w1:p5',
    'herdr:default:w1:p6',
    'herdr:default:w1:p7',
  ]);
  assert.deepEqual(tabs.map(tab => tab.name), ['grok', 'codex', 'claude', '4', '5']);
  assert.deepEqual(tabs.map(tab => tab.state), ['idle', 'working', 'done', 'working', 'idle']);
  assert.deepEqual(tabs.map(tab => tab.active), [false, false, true, false, false]);
  assert.deepEqual(tabs.map(tab => tab.terminal), [false, false, false, false, true]);
  assert.deepEqual(
    tabs.map(tab => plain(model.workspaceTabProviderMeta(tab.pane))),
    [
      { backend: 'grok', icon: 'grok', label: 'Grok' },
      { backend: 'codex', icon: 'codex', label: 'Codex' },
      { backend: 'claude', icon: 'claude', label: 'Claude Code' },
      { backend: 'codex', icon: 'codex', label: 'Codex' },
      { backend: 'terminal', icon: 'terminal', label: 'Terminal' },
    ],
  );
  assert.deepEqual(
    plain(model.workspaceTabProviderMeta({ backend: 'opencode' })),
    { backend: 'opencode', icon: 'opencode', label: 'OpenCode' },
  );

  const terminalSelected = plain(model.computeWorkspaceTabs(panes, 'herdr:default:w1:p7'));
  assert.deepEqual(
    terminalSelected.map(tab => tab.active),
    [false, false, false, false, true],
  );
});

test('adds compact automatic CLI marks without changing Herdr tab labels', () => {
  const renderTabs = source.match(/function renderWsTabs\(force\)[\s\S]*?\n  function renderWsStatusline/);
  assert.ok(renderTabs, 'workspace tab renderer must be present');
  assert.match(renderTabs[0], /workspaceTabProviderMeta\(tab\.pane\)/);
  assert.match(renderTabs[0], /provider\.backend,\s*provider\.icon/);
  assert.match(renderTabs[0], /tab\.dataset\.providerIcon = provider\.icon/);
  assert.match(renderTabs[0], /providerLogo\.className = ['"]ws-tab-provider-logo['"]/);
  assert.match(renderTabs[0], /providerLogo\.setAttribute\(['"]aria-hidden['"], ['"]true['"]\)/);
  assert.match(renderTabs[0], /tab\.setAttribute\(\s*['"]aria-label['"]/);

  const logoCss = css.match(/\.ws-tab-provider-logo\{[\s\S]*?\.ws-tab\.active \.ws-tab-provider-logo\{[^}]*\}/);
  assert.ok(logoCss, 'compact provider logo CSS must be present');
  assert.match(logoCss[0], /width:12px/);
  assert.match(logoCss[0], /height:12px/);
  assert.match(logoCss[0], /background:currentColor/);
  assert.match(logoCss[0], /provider-codex\.svg/);
  assert.match(logoCss[0], /provider-grok\.svg/);
  assert.match(logoCss[0], /provider-claude\.svg/);
  assert.match(logoCss[0], /provider-cursor\.svg/);
  assert.match(logoCss[0], /provider-terminal\.svg/);
  assert.doesNotMatch(logoCss[0], /blur\(/);
  assert.match(css, /\.ws-tab\{\s*gap:4px;\s*padding-inline:8px;/);
});

test('workspace tab names preserve descenders while retaining horizontal ellipsis', () => {
  const nameCss = css.match(/\.ws-tab-name\{[^}]*\}/);
  assert.ok(nameCss, 'workspace tab name CSS must be present');
  assert.match(nameCss[0], /line-height:1\.25/);
  assert.match(nameCss[0], /overflow:hidden/);
  assert.match(nameCss[0], /text-overflow:ellipsis/);
  assert.match(nameCss[0], /white-space:nowrap/);
});

test('does not reset the selected Agent during top-page lifecycle refreshes', () => {
  const startSync = source.match(/function startClaudeTmuxSync\(\)[\s\S]*?\n  }/);
  const init = source.match(/function initClaude\(\)[\s\S]*?\n  }/);
  const refresh = source.match(/async function refreshClaude\(opts\)[\s\S]*?\n  }/);
  const switchTabs = coreSource.match(/function switchToTab\(name, options\)[\s\S]*?\n  function installMiniBackGuard/);
  const pageshow = coreSource.match(/window\.addEventListener\(['"]pageshow['"][\s\S]*?\n  }\);/);

  assert.ok(startSync, 'startClaudeTmuxSync source must be present');
  assert.ok(init, 'initClaude source must be present');
  assert.ok(refresh, 'refreshClaude source must be present');
  assert.ok(switchTabs, 'switchToTab source must be present');
  assert.ok(pageshow, 'pageshow source must be present');
  assert.match(startSync[0], /startClaudePolling\(\)/);
  assert.doesNotMatch(startSync[0], /prepareSessionLanding\(\)/);
  assert.match(init[0], /const restoreWorkspace = isHerdrInWorkspaceSession\(\)/);
  assert.match(init[0], /claudeForcePicker = !restoreWorkspace/);
  assert.doesNotMatch(init[0], /prepareSessionLanding\(\)/);
  assert.doesNotMatch(refresh[0], /prepareSessionLanding\(\)/);
  assert.doesNotMatch(switchTabs[0], /claudeForcePicker = true/);
  assert.match(switchTabs[0], /refreshClaude\(\{ preserveDirectorySession: true \}\)/);
  assert.doesNotMatch(pageshow[0], /claudeForcePicker = true/);
  assert.doesNotMatch(pageshow[0], /switchToTab\(['"]claude['"]/);
  assert.match(pageshow[0], /refreshClaude\(\{ preserveDirectorySession: true \}\)/);
  assert.match(source, /function returnToSessionLanding\(\) \{\s*prepareSessionLanding\(\);/);
});

test('leaving Terminal releases its hidden Herdr controller without losing the target', () => {
  const switchTabs = coreSource.match(/function switchToTab\(name, options\)[\s\S]*?\n  function installMiniBackGuard/);
  const release = terminalSource.match(/function releaseMiniTerminalControl\(\)[\s\S]*?\n  }/);

  assert.ok(switchTabs, 'switchToTab source must be present');
  assert.ok(release, 'releaseMiniTerminalControl source must be present');
  assert.match(
    switchTabs[0],
    /if \(name !== 'term'\)[\s\S]*?window\.releaseMiniTerminalControl\(\)/,
  );
  assert.match(release[0], /disconnectHerdr\(\{ preserveTarget: true \}\)/);
  assert.match(terminalSource, /window\.releaseMiniTerminalControl = releaseMiniTerminalControl/);
  assert.match(
    coreSource,
    /visibilitychange[\s\S]*?document\.hidden[\s\S]*?window\.releaseMiniTerminalControl\(\)/,
  );
});

test('restores the last live pane independently for each Herdr workspace', () => {
  assert.equal(typeof model.preferredWorkspacePane, 'function');
  const workspace = {
    runtimeSession: 'remote-code',
    workspaceId: 'w1',
    panes: [
      { id: 'herdr:remote-code:w1:p1', runtime_session: 'remote-code', workspace_id: 'w1' },
      { id: 'herdr:remote-code:w1:p4', runtime_session: 'remote-code', workspace_id: 'w1' },
    ],
  };
  assert.equal(
    model.preferredWorkspacePane(workspace, 'herdr:remote-code:w1:p4').id,
    'herdr:remote-code:w1:p4',
  );
  assert.equal(
    model.preferredWorkspacePane(workspace, 'herdr:remote-code:w2:p4').id,
    'herdr:remote-code:w1:p1',
  );
  assert.equal(
    model.preferredWorkspacePane(workspace, 'herdr:default:w1:p4').id,
    'herdr:remote-code:w1:p1',
  );
  assert.equal(model.preferredWorkspacePane({ ...workspace, panes: [] }, 'missing'), null);
});

test('routes a workspace to its live Agent or Terminal pane without stale content', () => {
  assert.equal(typeof model.workspaceOpenTarget, 'function');
  const workspace = {
    key: 'default::w5',
    runtimeSession: 'default',
    workspaceId: 'w5',
    panes: [],
  };
  const terminalOne = {
    id: 'herdr:default:w5:p1',
    runtime_session: 'default',
    workspace_id: 'w5',
    backend: 'terminal',
    label: '1',
  };
  const terminalTwo = {
    id: 'herdr:default:w5:p2',
    runtime_session: 'default',
    workspace_id: 'w5',
    backend: 'terminal',
    label: '2',
  };
  const agent = {
    id: 'herdr:default:w5:p3',
    runtime_session: 'default',
    workspace_id: 'w5',
    backend: 'codex',
    label: 'codex',
  };

  const terminalOnly = model.workspaceOpenTarget(workspace, [{
    id: 'w5',
    runtime_session: 'default',
    panes: [terminalOne, terminalTwo],
  }], '');
  assert.equal(terminalOnly.pane.id, terminalOne.id);
  assert.equal('destination' in terminalOnly, false);

  const mixedDefault = model.workspaceOpenTarget(workspace, [{
    id: 'w5',
    runtime_session: 'default',
    panes: [terminalOne, agent],
  }], '');
  assert.equal(mixedDefault.pane.id, agent.id);
  assert.equal('destination' in mixedDefault, false);

  const mixedRememberedTerminal = model.workspaceOpenTarget(workspace, [{
    id: 'w5',
    runtime_session: 'default',
    panes: [terminalOne, agent],
  }], terminalOne.id);
  assert.equal(mixedRememberedTerminal.pane.id, terminalOne.id);
  assert.equal('destination' in mixedRememberedTerminal, false);

  const foreignMemory = model.workspaceOpenTarget(workspace, [{
    id: 'w5',
    runtime_session: 'default',
    panes: [terminalOne, agent],
  }], 'herdr:default:w4:p9');
  assert.equal(foreignMemory.pane.id, agent.id);
  assert.equal('destination' in foreignMemory, false);
  assert.equal(model.workspaceOpenTarget(workspace, [], ''), null);
});

test('keeps Terminal panes inside the Agent workspace surface', () => {
  const directorySelectBlock = source.match(
    /function selectDirectoryWorkspace\(workspace\) \{[\s\S]*?\n  \}\n\n  function appendDirectorySpace/,
  );
  const workspaceBlock = source.match(
    /function appendDirectorySpace\(root, workspace(?:, options)?\) \{[\s\S]*?\n  \}\n\n  function appendWorkspaceRailFooter/,
  );
  const selectBlock = source.match(
    /async function selectHerdrPane\(pane, opts\) \{[\s\S]*?\n  \}\n\n  async function refreshClaude/,
  );
  const terminalBlock = source.match(
    /function openPaneInTerminalTab\(pane\) \{[\s\S]*?\n  \}\n\n  function openInTerminalTab/,
  );
  const tabsBlock = source.match(
    /function renderWsTabs\(force\) \{[\s\S]*?\n  \}\n\n  function renderWsStatusline/,
  );
  const restoreBlock = source.match(
    /function restoreHerdrTargetFromStorage\(\) \{[\s\S]*?\n  \}\n\n  function prepareSessionLanding/,
  );
  const snapshotBlock = source.match(
    /async function loadSnapshotOnce\(\) \{[\s\S]*?\n  \}\n\n  function cancelTranscriptRequestForPane/,
  );
  assert.ok(directorySelectBlock, 'selectDirectoryWorkspace source must be present');
  assert.ok(workspaceBlock, 'appendDirectorySpace source must be present');
  assert.ok(selectBlock, 'selectHerdrPane source must be present');
  assert.ok(terminalBlock, 'openPaneInTerminalTab source must be present');
  assert.ok(tabsBlock, 'renderWsTabs source must be present');
  assert.ok(restoreBlock, 'restoreHerdrTargetFromStorage source must be present');
  assert.ok(snapshotBlock, 'loadSnapshotOnce source must be present');
  assert.match(workspaceBlock[0], /selectDirectoryWorkspace\(workspace\)/);
  assert.match(directorySelectBlock[0], /workspaceOpenTarget\(workspace, herdrGroups/);
  assert.match(directorySelectBlock[0], /selectHerdrPane\(target\.pane\)/);
  assert.doesNotMatch(workspaceBlock[0], /openPaneInTerminalTab\(target\.pane\)/);
  assert.match(directorySelectBlock[0], /showDirectoryWorkspaceWithoutPanes\(workspace\)/);
  assert.doesNotMatch(selectBlock[0], /openPaneInTerminalTab\(/);
  assert.match(selectBlock[0], /claudeTarget = \{/);
  assert.match(selectBlock[0], /renderTranscript\(preview \|\| \[\], \{ force: true, forceBottom: true \}\)/);
  assert.match(selectBlock[0], /cachePaneTranscriptPreview\(paneTranscriptPreviews, claudeTarget, transcriptCache/);
  assert.match(tabsBlock[0], /bindDirectoryPaneAction\(tab, pane\)/);
  assert.doesNotMatch(tabsBlock[0], /openPaneInTerminalTab\(pane\)/);
  assert.doesNotMatch(
    restoreBlock[0],
    /paneBackend\(pane\) === ['"]terminal['"]|isTerminalBackend\(paneBackend\(pane\)\)/,
  );
  assert.match(snapshotBlock[0], /if \(still\) \{\s*claudeTarget = still;/);
  assert.doesNotMatch(
    snapshotBlock[0],
    /paneBackend\(still\) !== ['"]terminal['"]|!isTerminalBackend\(paneBackend\(still\)\)/,
  );
  assert.doesNotMatch(terminalBlock[0], /rememberWorkspacePane\(pane\)/);
  assert.match(terminalBlock[0], /window\.__herdrTerminalRequestedPane = pane/);
  assert.match(terminalBlock[0], /window\.switchMiniTab\(['"]term['"]/);
});

test('persists per-workspace pane memory and switches locally before select RTT', () => {
  assert.match(source, /HERDR_WORKSPACE_TARGETS_KEY = ['"]_herdr_workspace_targets_v1['"]/);
  assert.match(source, /sessionStorage\.setItem\(HERDR_WORKSPACE_TARGETS_KEY/);
  assert.match(source, /function rememberedWorkspacePane\(/);
  assert.match(source, /const target = workspaceOpenTarget\(workspace, herdrGroups, rememberedPaneId\)/);

  const selectSource = source.match(
    /async function selectHerdrPane\(pane, opts\) \{[\s\S]*?\n  }\n\n  async function refreshClaude/,
  );
  assert.ok(selectSource, 'selectHerdrPane source must be present');
  const localTarget = selectSource[0].indexOf('claudeTarget = {');
  const remoteSelect = selectSource[0].indexOf("rtFetch('/select'");
  assert.ok(localTarget >= 0, 'local target update must be present');
  assert.ok(remoteSelect >= 0, 'remote select request must be present');
  assert.ok(localTarget < remoteSelect, 'local target must update before the select request waits on RTT');
  assert.match(selectSource[0], /paneSelectAbortController/);
  assert.match(
    selectSource[0],
    /selectedSseCovered = sseCoversPane\([\s\S]*?if \(!selectedSseCovered\) loadSnapshot\(\{ revalidate: true \}\)/,
  );
  assert.match(selectSource[0], /服务器选择同步失败/);
  assert.doesNotMatch(selectSource[0], /refreshComposerHud\(/);
});

test('keeps workspace-scoped Agent creation on the workspace cwd', () => {
  assert.equal(typeof model.workspaceAgentCreateOptions, 'function');
  assert.deepEqual(plain(model.workspaceAgentCreateOptions({
    cwd: '/Users/dev/workspace/repos/demo-ops',
    label: 'demo-ops',
  })), {
    cwd: '/Users/dev/workspace/repos/demo-ops',
    name: 'demo-ops',
  });
  assert.match(
    source,
    /openCreateDialog\('agent', workspaceAgentCreateOptions\(selectedGroup\)\)/,
  );
  assert.match(
    source,
    /openCreateDialog\('agent', workspaceAgentCreateOptions\(ws\)\)/,
  );
});

test('returns to the cached Spaces directory before waiting for remote refresh', () => {
  const block = source.match(/function returnToDirectory\(\) \{[\s\S]*?\n  \}/);
  assert.ok(block, 'returnToDirectory must exist');
  assert.match(
    block[0],
    /claudeForcePicker = true;[\s\S]*?enterPickerMode\(true\);[\s\S]*?syncHeader\(\);[\s\S]*?renderPicker\(false\)[\s\S]*?refreshClaude\(/,
  );
});

test('coalesces Agent refresh work and keeps SSE polling as a low-frequency fallback', () => {
  assert.equal(typeof model.sseCoversPane, 'function');
  assert.equal(typeof model.claudePollDelay, 'function');
  assert.equal(typeof model.hasUncoveredHerdrSessions, 'function');
  assert.equal(model.sseCoversPane('remote-code', 'remote-code'), true);
  assert.equal(model.sseCoversPane('remote-code', 'default'), false);
  assert.equal(model.sseCoversPane('remote-code', 'default', true), true);
  assert.equal(model.claudePollDelay(false, true), 1200);
  assert.equal(model.claudePollDelay(false, false), 2000);
  assert.equal(model.claudePollDelay(true, true), 15000);
  assert.equal(model.claudePollDelay(true, false), 30000);
  assert.equal(model.claudePollDelay(true, true, false), 1200);
  assert.equal(model.claudePollDelay(true, false, false), 2000);
  assert.equal(model.hasUncoveredHerdrSessions('remote-code', [
    { name: 'remote-code', running: true, available: true },
    { name: 'default', running: true, available: true },
  ]), true);
  assert.equal(model.hasUncoveredHerdrSessions('remote-code', [
    { name: 'remote-code', running: true, available: true },
    { name: 'default', running: false, available: true },
  ]), false);
  assert.equal(typeof model.acceptRuntimeEventRevision, 'function');
  const revisions = new Map();
  assert.equal(model.acceptRuntimeEventRevision(revisions, 'default', 4), true);
  assert.equal(model.acceptRuntimeEventRevision(revisions, 'default', 4), false);
  assert.equal(model.acceptRuntimeEventRevision(revisions, 'default', 3), false);
  assert.equal(model.acceptRuntimeEventRevision(revisions, 'default', 5), true);
  assert.equal(model.acceptRuntimeEventRevision(revisions, 'remote-code', 1), true);
  assert.equal(model.runtimeEventAgentStatus({ payload: { agent_status: 'working' } }), 'working');
  assert.equal(model.runtimeEventAgentStatus({ payload: { pane: { agent_status: 'done' } } }), 'done');
  assert.equal(model.runtimeEventResetsRevision('runtime.connected'), true);
  assert.equal(model.runtimeEventResetsRevision('runtime.disconnected'), true);
  assert.equal(model.runtimeEventResetsRevision('runtime.snapshot_invalidated'), true);
  assert.equal(model.runtimeEventResetsRevision('agent.status_changed'), false);
  const resetRevisions = new Map([['default', 91], ['remote-code', 42]]);
  assert.equal(model.resetRuntimeEventRevisions(resetRevisions, 'all'), true);
  assert.equal(resetRevisions.size, 0);
  assert.equal(
    model.acceptRuntimeEventRevision(resetRevisions, 'default', 1),
    true,
    'a named runtime low revision is accepted after a server-wide reset',
  );
  resetRevisions.set('remote-code', 8);
  assert.equal(model.resetRuntimeEventRevisions(resetRevisions, 'remote-code'), true);
  assert.equal(resetRevisions.has('remote-code'), false);
  assert.equal(resetRevisions.get('default'), 1);
  assert.match(source, /function startUncoveredSessionPolling\(\)/);
  assert.match(source, /const needsRailFallback = !claudeSseHealthy && hasUncoveredHerdrSessions/);
  assert.match(source, /await loadSnapshot\(\{ revalidate: true \}\);[\s\S]*?return 2000/);
  assert.match(source, /claudeRailPollLoop = createCompletionScheduledLoop\(/);
  assert.match(source, /transcriptInflightByPane/);
  assert.match(source, /composerHudInflightByPane/);
  assert.match(source, /snapshotInflight/);
  assert.match(source, /snapshotRevalidateRequested/);
  assert.match(source, /targetChangedDuringRefresh/);
  assert.match(source, /function scheduleClaudeSseRefresh\(/);
  assert.match(source, /claudeSseRefreshTimer = setTimeout/);
  assert.match(source, /loadSnapshot\(\{ revalidate: true \}\)/);
  assert.match(source, /function claudeUiIsActive\(/);
  assert.match(source, /if \(!claudeUiIsActive\(\)\) return;/);
  assert.match(source, /paneScoped && affectsActivePane/);
  assert.match(source, /if \(type === 'agent\.status_changed'\)[\s\S]*?patchPaneStatusFromRuntimeEvent\(data\)/);
  assert.match(
    source,
    /resetRuntimeEventRevisions\(claudeSseRevisionBySession, runtimeSession\)/,
  );
  const resetRevisionBlock = source.match(
    /function resetRuntimeEventRevisions\(revisions, runtimeSession\) \{[\s\S]*?\n  \}/,
  );
  assert.ok(resetRevisionBlock, 'runtime revision reset helper must be present');
  assert.match(resetRevisionBlock[0], /session === 'all'\) revisions\.clear\(\)/);
  const sseOpenBlock = source.match(/source\.onopen = \(\) => \{[\s\S]*?\n      \};/);
  assert.ok(sseOpenBlock, 'SSE open lifecycle must be present');
  assert.doesNotMatch(sseOpenBlock[0], /claudeSseRevisionBySession\.clear/);
  assert.match(source, /function bindClaudeVisibilityLifecycle\(/);
  assert.match(source, /visibilitychange[\s\S]*refreshClaudePickerUsage\(true\)/);
  assert.match(source, /const source = new EventSource\(/);
  assert.match(source, /source\.onopen = \(\) =>/);
  assert.match(source, /if \(claudeEvents !== source\) return;/);
  assert.match(source, /const wasHealthy = claudeSseHealthy/);
  assert.match(source, /if \(wasHealthy && claudeUiIsActive\(\)\) startClaudePolling\(\)/);
  assert.match(source, /claudeSseHealthy = false/);
  assert.match(source, /entry\.followup && claudeUiIsActive\(\)/);
  assert.match(source, /const selectionUnchanged = refreshSelectSeq === paneSelectRequestSeq/);
  assert.match(source, /if \(claudeTarget && !claudeForcePicker\)[\s\S]*showBanner[\s\S]*return;/);
  assert.match(coreSource, /if \(name !== ['"]claude['"]\)[\s\S]*stopClaudeAgentEvents\(\)/);
  assert.match(coreSource, /startClaudeTmuxSync\(\);[\s\S]*startClaudeEvents\(\);[\s\S]*refreshClaude\(/);

  const pollSource = source.match(/function startClaudePolling\(\)[\s\S]*?\n  function stopClaudePolling/);
  assert.ok(pollSource, 'polling source must be present');
  assert.doesNotMatch(pollSource[0], /refreshComposerHud\(/);
  assert.match(pollSource[0], /sseCoversPane\(herdrPrimarySession, targetSession, claudeSseHealthy\)/);
  assert.match(pollSource[0], /claudePollDelay\(claudeSseHealthy, busy, sseCovered\)/);

  const transcriptSource = source.match(
    /async function loadTranscriptQuietOnce\(paneId, entry\) \{[\s\S]*?\n  \}\n\n  async function selectHerdrPane/,
  );
  assert.ok(transcriptSource, 'transcript loader source must be present');
  assert.match(transcriptSource[0], /catch \(e\)[\s\S]*isCurrentTranscriptResponse\([\s\S]*showBanner/);
  assert.match(source, /runtimeObservationSeq: \+\+runtimeObservationSeq/);
  assert.match(source, /applyTranscriptState\(data, paneId, entry\.runtimeObservationSeq\)/);
  assert.equal(model.acceptsRuntimeObservation(8, 7), false);
  assert.equal(model.acceptsRuntimeObservation(8, 8), true);
  assert.equal(model.acceptsRuntimeObservation(8, 9), true);
});

test('schedules secondary-session rail polls after completion without overlap', async () => {
  assert.equal(typeof model.createCompletionScheduledLoop, 'function');
  let now = 0;
  let nextId = 1;
  const timers = new Map();
  const fakeSetTimeout = (callback, delay) => {
    const id = nextId++;
    timers.set(id, { callback, at: now + Math.max(0, Number(delay) || 0) });
    return id;
  };
  const fakeClearTimeout = id => timers.delete(id);
  const advance = async milliseconds => {
    const target = now + milliseconds;
    while (true) {
      const due = [...timers.entries()]
        .filter(([, timer]) => timer.at <= target)
        .sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
      if (!due) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].callback();
      await Promise.resolve();
    }
    now = target;
    await Promise.resolve();
  };

  const completions = [];
  let calls = 0;
  const loop = model.createCompletionScheduledLoop({
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    idleDelay: 10_000,
    task: () => {
      calls += 1;
      return new Promise(resolve => completions.push(resolve));
    },
  });

  loop.start(0);
  await advance(0);
  assert.equal(calls, 1);
  assert.equal(loop.isRunning(), true);
  await advance(60_000);
  assert.equal(calls, 1, 'an in-flight request cannot overlap itself');
  completions.shift()(2_000);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(loop.isRunning(), false);
  await advance(1_999);
  assert.equal(calls, 1, 'delay starts after request completion');
  await advance(1);
  assert.equal(calls, 2);
  loop.stop();
  completions.shift()(2_000);
  await Promise.resolve();
  await Promise.resolve();
  await advance(60_000);
  assert.equal(calls, 2, 'stopping during a request prevents rescheduling');

  let busyWatchCalls = 0;
  const busyWatch = model.createCompletionScheduledLoop({
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    task: () => {
      busyWatchCalls += 1;
      return model.rawBusyActivityWatchDelay('working', 'busy-first', 'working');
    },
  });
  busyWatch.start(0);
  await advance(75_001);
  assert.ok(busyWatchCalls >= 6, 'raw-busy completion checks continue beyond 60 seconds');
  busyWatch.stop();
  const callsAtGenerationStop = busyWatchCalls;
  await advance(60_000);
  assert.equal(
    busyWatchCalls,
    callsAtGenerationStop,
    'generation stop cancels the pending slow-watch timer',
  );
});

test('keeps duplicate terminal labels exact instead of inventing suffixes', () => {
  const tabs = plain(model.computeWorkspaceTabs([
    {
      id: 'herdr:remote-code:w2:t9',
      runtime_session: 'remote-code',
      workspace_id: 'w2',
      tab_id: 't9',
      label: 'same-long-agent-name',
      backend: 'codex',
      status: 'idle',
    },
    {
      id: 'herdr:remote-code:w2:t2',
      runtime_session: 'remote-code',
      workspace_id: 'w2',
      tab_id: 't2',
      label: 'same-long-agent-name',
      backend: 'claude',
      status: 'working',
    },
    {
      id: 'herdr:remote-code:w2:t4',
      runtime_session: 'remote-code',
      workspace_id: 'w2',
      tab_id: 't4',
      label: 'shell',
      backend: 'terminal',
      status: 'idle',
    },
  ], 'herdr:remote-code:w2:t2'));

  assert.deepEqual(tabs.map(tab => tab.pane.id), [
    'herdr:remote-code:w2:t2',
    'herdr:remote-code:w2:t4',
    'herdr:remote-code:w2:t9',
  ]);
  assert.deepEqual(tabs.map(tab => tab.name), ['same-long-agent-name', 'shell', 'same-long-agent-name']);
  assert.deepEqual(tabs.map(tab => tab.state), ['working', 'idle', 'idle']);
  assert.deepEqual(tabs.map(tab => tab.active), [true, false, false]);
  assert.deepEqual(tabs.map(tab => tab.terminal), [false, true, false]);
});

test('keeps the Phase 3 workspace chrome, legacy strip toggle, and tab restore contract', () => {
  for (const id of [
    'ws-name',
    'ws-branch',
    'ws-tabs',
    'ws-statusline',
    'ws-sl-model',
    'ws-sl-cwd',
    'ws-sl-session',
    'setting-show-bottom-tmux',
  ]) {
    assert.match(html, new RegExp(`id=["']${id}["']`));
  }
  for (const className of [
    'workspace-mode',
    'ws-identity',
    'ws-back',
    'ws-tabs',
    'ws-tab',
    'ws-tab-dot',
    'ws-tab-add',
    'ws-statusline',
  ]) {
    assert.match(css + source, new RegExp(`\\.${className}|['"]${className}(?: |['"])`));
  }
  assert.match(source, /function renderWorkspaceHeader\(/);
  assert.match(source, /function renderWsTabs\(/);
  assert.match(source, /function renderWsStatusline\(/);
  assert.match(source, /cwd: group\.cwd \|\| \(claudeTarget && claudeTarget\.cwd\) \|\| ''/);
  assert.match(source, /mini_show_bottom_tmux/);
  assert.match(source, /sessionStorage\.getItem\(HERDR_IN_WORKSPACE_SESSION_KEY\)/);
  assert.match(source, /HERDR_TAB_TARGET_KEY = ['"]_herdr_tab_target_v1['"]/);
  assert.match(source, /sessionStorage\.setItem\(HERDR_TAB_TARGET_KEY/);
  assert.match(source, /const tabStored = readStoredHerdrTabTarget\(\)/);
  assert.match(source, /tabStored\.present \? tabStored\.target : loadStoredHerdrTarget\(\)/);
  assert.match(source, /sessionStorage\.removeItem\(HERDR_TAB_TARGET_KEY\)/);
  assert.match(source, /localStorage\.setItem\(HERDR_TARGET_KEY/);
  assert.match(source, /if \(!isHerdrInWorkspaceSession\(\)\) return false;/);
  assert.match(source, /function bindWorkspaceAgentProxies\(\)/);
  assert.match(source, /wsAgentProxyBound === ['"]1['"]/);
  assert.match(source, /window\.__herdrTerminalPreferAgent && typeof window\.initTerminal === ['"]function['"]/);
  assert.match(source, /window\.initTerminal\(\)/);
  assert.doesNotMatch(html, /cl-split-btn|cl-split-workspace|data-(?:ws-)?agent-proxy=["']cl-split-btn["']/);
  assert.match(source, /function openPaneInTerminalTab\(pane\)/);
  assert.match(source, /window\.__herdrTerminalRequestedPane = pane/);
  assert.match(source, /window\.switchMiniTab\(['"]term['"]/);
  assert.doesNotMatch(source, /window\.open\(['"]\/terminal-v2/);
  assert.match(terminalSource, /function terminalRequestedPane\(\)/);
  assert.match(terminalSource, /window\.__herdrTerminalRequestedPane \|\| window\.__herdrSelectedPane/);
  assert.equal((terminalSource.match(/var (?:selected|selectedPane|pane) = terminalRequestedPane\(\)/g) || []).length >= 3, true);
  assert.doesNotMatch(html, /class=["'][^"']*ws-mobile-menu-action[^"']*["'][^>]*data-agent-proxy=/);
  assert.match(css, /:is\(\.phone-narrow,\.phone-wide\)[^{]+\.cl-status-actions > \.cl-desktop-agent-menu > summary/);
  assert.match(source, /renderWsTabs\(!!forceRender\)/);
  assert.match(source, /renderWsStatusline\(true\)/);
  assert.match(html, /id=["']cl-bottom-tmux-view["']/);
  assert.match(source, /function renderBottomStrip\(/);
});

test('keeps one picker DOM across the Phase 6 desktop directory rail', () => {
  assert.equal((html.match(/id=["']cl-picker["']/g) || []).length, 1);
  assert.match(source, /HERDR_DESKTOP_DIRECTORY_MEDIA = ['"]\(min-width: 1024px\)['"]/);
  assert.match(source, /function ensureDesktopDirectoryLayout\(/);
  assert.match(source, /document\.createElement\(['"]aside['"]\)/);
  assert.match(source, /herdrDesktopDirectorySidebar\.appendChild\(picker\)/);
  assert.match(source, /home\.insertBefore\(picker, herdrPickerHomeAnchor\.nextSibling\)/);
  assert.match(source, /function syncDirectorySelection\(/);
  assert.match(source, /\.herdr-agent-row\[data-pane-id\]/);
  assert.match(source, /row\.dataset\.paneId = pane\.id;/);
  assert.match(source, /amain\.dataset\.paneId = pane\.id;/);
  assert.match(source, /node\.querySelector\(['"]\.herdr-agent-main['"]\)/);
  assert.match(source, /function directoryPickerSignature\(/);
  assert.match(source, /function captureDirectoryRenderState\(/);
  assert.match(source, /function restoreDirectoryRenderState\(/);
  assert.match(source, /await renderLegacyPicker\(true, legacyHost\);\s*syncDirectorySelection\(\);/);
  assert.match(source, /directorySelectedWorkspaceKey/);
  assert.match(source, /appendWorkspaceRailFooter\(root, model\.workspaces\)/);
  assert.match(source, /lastPickerSig = directoryPickerSignature\(\);/);
  assert.match(source, /if \(isHerdrDesktopDirectoryLayout\(\)\) await renderPicker\(!!forceRender\)/);
  assert.match(css, /Phase 6 · desktop Herdr directory rail[\s\S]*?@media \(min-width:1024px\)/);
  assert.match(css, /#claude-panel\.desktop-directory-layout\.active\{[\s\S]*?grid-template-columns:var\(--rd-directory-sidebar-width,300px\) minmax\(0,1fr\)/);
  assert.match(css, /#claude-panel\.desktop-directory-layout > \.rd-desktop-sidebar\{[\s\S]*?grid-row:1 \/ 7/);
  assert.match(css, /#claude-panel\.desktop-directory-layout > \.cl-session-panel\{[\s\S]*?grid-row:1 \/ 7/);
  assert.match(css, /#claude-panel\.desktop-directory-layout > #cl-body\{[\s\S]*?grid-column:2;[\s\S]*?grid-row:5/);
  assert.match(css, /#claude-panel\.desktop-directory-layout \.rd-desktop-sidebar \.rd-spaces\{[\s\S]*?display:block;[\s\S]*?grid-template-columns:none;/);
});

test('supports persistent pointer and keyboard resizing for the desktop directory rail', () => {
  assert.match(source, /HERDR_DIRECTORY_RAIL_PREF_KEY = ['"]_herdr_directory_rail_v1['"]/);
  assert.match(source, /className = ['"]rd-desktop-sidebar-resizer['"]/);
  assert.match(source, /className = ['"]rd-directory-section-resizer['"]/);
  assert.match(source, /setAttribute\(['"]role['"], ['"]separator['"]\)/);
  assert.match(source, /setAttribute\(['"]aria-orientation['"], ['"]vertical['"]\)/);
  assert.match(source, /setAttribute\(['"]aria-orientation['"], ['"]horizontal['"]\)/);
  assert.match(source, /setPointerCapture\(event\.pointerId\)/);
  assert.match(source, /window\.addEventListener\(['"]pointerup['"], finish\)/);
  assert.match(source, /window\.addEventListener\(['"]blur['"], finish\)/);
  assert.match(source, /function scheduleDirectoryRailGeometrySync\(\)/);
  assert.match(source, /window\.requestAnimationFrame/);
  assert.match(source, /scheduleDirectoryRailGeometrySync\(\);/);
  assert.match(source, /if \(directoryRailResizeActive\s*\|\| !isHerdrDesktopDirectoryLayout\(\)/);
  assert.match(source, /if \(!directoryRailResizeActive\) \{\s*applyDirectorySidebarWidth/);
  assert.match(source, /event\.key === ['"]ArrowLeft['"]/);
  assert.match(source, /event\.key === ['"]ArrowDown['"]/);
  assert.match(source, /directoryRailResizeActive/);
  assert.match(source, /spacesScrollTop: spaces \? spaces\.scrollTop : 0/);
  assert.match(source, /agentsScrollTop: agents \? agents\.scrollTop : 0/);
  assert.match(css, /\.rd-desktop-sidebar-resizer\{[\s\S]*?cursor:col-resize;/);
  assert.match(css, /\.rd-directory-section-resizer\{[\s\S]*?cursor:row-resize;/);
  assert.match(css, /\.rd-spaces\{[\s\S]*?flex:0 1 auto;[\s\S]*?max-height:min\(40vh,320px\);/);
  assert.match(css, /#cl-picker\.rd-sections-resized \.rd-spaces\{[\s\S]*?var\(--rd-spaces-height,180px\)/);
});

test('keeps Agents in one grouped rail instead of duplicating chips inside Spaces', () => {
  assert.doesNotMatch(source, /className = ['"]rd-space-agents['"]/);
  assert.doesNotMatch(source, /className = ['"]rd-agent-chip /);
  assert.match(source, /className = ['"]rd-agent-row /);
  assert.match(css, /\.rd-agent-row\{[^}]*grid-template-columns:10px minmax\(0,1fr\) auto;/);
  assert.match(css, /\.rd-agents-head > span:last-child\{/);
  assert.match(
    css,
    /html:is\(\.phone-narrow,\.phone-wide\) #claude-panel\.directory-mode \.rd-agent-row\{\s*min-height:var\(--rd-touch-size,44px\) !important;/,
  );
});

test('adds the named-session landing before the filtered Herdr directory', () => {
  assert.match(source, /let activeDirectorySession = ['"]['"]/);
  assert.match(source, /function renderSessionLanding\(/);
  assert.match(source, /async function enterDirectorySession\(/);
  assert.match(source, /function returnToSessionLanding\(/);
  assert.match(source, /nameA === ['"]default['"]/);
  assert.match(source, /session-landing-mode/);
  assert.match(source, /session-detail-mode/);
  assert.match(source, /directoryPickerSignature\(\)[\s\S]*activeDirectorySession/);
  assert.match(css, /#rd-usage-fold,\s*#rd-tmux-fold\{display:none!important\}/);
  assert.match(css, /\.rd-space-branch\.is-path-fallback\{display:block/);
  assert.match(css, /scrollbar-width:none/);
  assert.match(css, /#cl-picker\.rd-session-landing[\s\S]*?min-height:var\(--rd-touch-size, 44px\) !important/);
});

test('session landing switches hosts without mixing them into named sessions', () => {
  assert.match(source, /function renderHostSwitch\(/);
  assert.match(source, /function hostMiniHref\(/);
  assert.match(source, /rd-host-list/);
  assert.match(source, /refreshHostDevices\(/);
  assert.match(source, /\/devices\.json/);
  assert.match(html, /id="app-host-switch"/);
  assert.match(html, /id="host-switch-card"/);
  assert.match(html, /id="tmux-host-switch"/);
  assert.match(css, /\.rd-host-list\{/);
  assert.match(css, /\.rd-host-enter\{/);
  assert.match(css, /#tmux-host-switch\.rd-host-switch/);
  assert.match(
    css,
    /#cl-picker\.rd-session-landing[\s\S]*?\.rd-host-enter[\s\S]*?min-height:var\(--rd-touch-size, 44px\) !important/,
  );
  const macbook = {
    id: 'macbook',
    lan: 'http://10.0.0.10:3000',
    wan: 'https://laptop.example.com',
    hosts: ['laptop.example.com', '10.0.0.10'],
  };
  const mini = {
    id: 'mini',
    lan: 'http://10.0.0.40:3000',
    wan: 'https://remote.example.com',
    hosts: ['remote.example.com', '10.0.0.40'],
  };
  assert.equal(model.detectCurrentHostDevice([mini, macbook], '10.0.0.10').id, 'macbook');
  assert.equal(model.detectCurrentHostDevice([mini, macbook], 'remote.example.com').id, 'mini');
  assert.equal(
    model.hostMiniHref(macbook, { lan: true, wan: false }, '10.0.0.40', ''),
    'http://10.0.0.10:3000/mini',
  );
  assert.equal(
    model.hostMiniHref(mini, { lan: false, wan: true }, 'laptop.example.com', '#tab=term'),
    'https://remote.example.com/mini#tab=term',
  );
  assert.equal(model.hostHashForTab('term'), '#tab=term');
  assert.equal(model.hostHashForTab('claude'), '#tab=claude');
  assert.equal(model.preferredHostBaseUrl(macbook, {}, '10.0.0.40'), macbook.lan);
  assert.equal(model.preferredHostBaseUrl(mini, {}, 'laptop.example.com'), mini.wan);
  assert.equal(model.sanitizeHandoffNext('/mini#tab=claude'), '/mini#tab=claude');
  assert.equal(model.sanitizeHandoffNext('https://evil.example/mini'), '/mini');
  assert.equal(model.sanitizeHandoffNext('//evil.example/mini'), '/mini');
  assert.equal(
    model.handoffAcceptHref('https://laptop.example.com', 'abc+d'),
    'https://laptop.example.com/portal-auth/accept?ticket=abc%2Bd',
  );
  assert.match(source, /\/portal-auth\/handoff/);
  assert.match(source, /MiniUiPrefs\.collect/);
  assert.match(source, /credentials: 'same-origin'/);
});

test('restores the shared server pane only on explicit matching Session entry', () => {
  const normalPane = {
    id: 'herdr:default:w1:t6',
    runtime_session: 'default',
    workspace_id: 'w1',
    backend: 'codex',
  };
  const terminalPane = {
    id: 'herdr:default:w2:t1',
    runtime_session: 'default',
    workspace_id: 'w2',
    backend: 'terminal',
  };
  const systemPane = {
    id: 'herdr:default:system:t1',
    runtime_session: 'default',
    workspace_id: 'system',
    backend: 'terminal',
  };
  const groups = [
    { id: 'w1', runtime_session: 'default', label: 'remote_code' },
    { id: 'w2', runtime_session: 'default', label: 'sample-service' },
    { id: 'system', runtime_session: 'default', label: 'system' },
  ];
  assert.equal(
    plain(model.sharedTargetPaneForSession(
      { pane_id: normalPane.id },
      'default',
      [normalPane, terminalPane, systemPane],
      groups,
    )).id,
    normalPane.id,
  );
  assert.equal(
    plain(model.sharedTargetPaneForSession(
      { pane_id: terminalPane.id },
      'default',
      [normalPane, terminalPane, systemPane],
      groups,
    )).id,
    terminalPane.id,
    'a project Terminal pane remains valid inside the Agent workspace surface',
  );
  assert.equal(model.sharedTargetPaneForSession(
    { pane_id: normalPane.id },
    'other',
    [normalPane],
    groups,
  ), null);
  assert.equal(model.sharedTargetPaneForSession(
    { pane_id: 'herdr:default:missing' },
    'default',
    [normalPane],
    groups,
  ), null);
  assert.equal(model.sharedTargetPaneForSession(
    { pane_id: systemPane.id },
    'default',
    [systemPane],
    groups,
  ), null);
  assert.equal(model.paneSelectionStillCurrent(4, 4, false, normalPane.id, normalPane.id), true);
  assert.equal(
    model.paneSelectionStillCurrent(4, 5, false, normalPane.id, normalPane.id),
    false,
    'a newer user selection cancels a delayed restore',
  );
  assert.equal(
    model.paneSelectionStillCurrent(4, 4, true, normalPane.id, normalPane.id),
    false,
    'returning to the Session picker cancels a delayed restore',
  );
  assert.equal(
    model.paneSelectionStillCurrent(4, 4, false, normalPane.id, terminalPane.id),
    false,
    'a response for another pane cannot mutate the current pane',
  );

  const sharedTarget = source.match(
    /async function sharedHerdrTargetForSession\([\s\S]*?\n  \}\n\n  async function enterDirectorySession/,
  );
  assert.ok(sharedTarget, 'shared Session target helper must be present');
  assert.match(sharedTarget[0], /rtFetch\(['"]\/target['"]/);
  assert.match(sharedTarget[0], /sharedTargetPaneForSession\(target, sessionName, herdrPanes, herdrGroups\)/);

  const sessionEntry = source.match(
    /async function enterDirectorySession\(name\) \{[\s\S]*?\n  \}\n\n  function readDirectoryRailPrefs/,
  );
  assert.ok(sessionEntry, 'async Session entry handler must be present');
  assert.match(sessionEntry[0], /\+\+directorySessionEntrySeq/);
  assert.match(sessionEntry[0], /enterPickerMode\(true\)/);
  assert.match(sessionEntry[0], /sharedHerdrTargetForSession\(sessionName\)/);
  assert.match(sessionEntry[0], /entrySeq !== directorySessionEntrySeq/);
  assert.match(sessionEntry[0], /activeDirectorySession !== sessionName/);
  assert.match(sessionEntry[0], /!claudeForcePicker/);
  assert.match(sessionEntry[0], /selectHerdrPane\(sharedPane, \{ syncTarget: false \}\)/);
  assert.match(sessionEntry[0], /cancelPaneSelection\(\)/);
  assert.match(sessionEntry[0], /catch \(_\) \{\}/);

  const cancelSelection = source.match(
    /function cancelPaneSelection\(\) \{[\s\S]*?\n  \}\n\n  async function selectHerdrPane/,
  );
  assert.ok(cancelSelection, 'pane selection cancellation helper must be present');
  assert.match(cancelSelection[0], /paneSelectRequestSeq \+= 1/);
  assert.match(cancelSelection[0], /controller\.abort\(\)/);

  const paneSelect = source.match(
    /async function selectHerdrPane\(pane, opts\) \{[\s\S]*?\n  \}\n\n  async function refreshClaude/,
  );
  assert.ok(paneSelect, 'pane selection handler must be present');
  assert.match(paneSelect[0], /opts\.syncTarget === false/);
  assert.match(paneSelect[0], /paneSelectionStillCurrent\(/);
  assert.match(paneSelect[0], /const selectedTarget = claudeTarget/);
});

test('maps only workspace cwd values inside the file API root', () => {
  const rootPath = '/Users/dev/workspace';
  assert.equal(model.workspaceCwdToFileApiRel(rootPath, rootPath), '');
  assert.equal(
    model.workspaceCwdToFileApiRel('/Users/dev/workspace/repos/remote_code/', rootPath),
    'repos/remote_code',
  );
  assert.equal(model.workspaceCwdToFileApiRel('/Users/dev/workspace2/repos/demo', rootPath), null);
  assert.equal(model.workspaceCwdToFileApiRel('/tmp/demo', rootPath), null);
  assert.equal(model.workspaceCwdToFileApiRel('repos/demo', rootPath), null);
});

test('parses bounded @ file mentions without stealing email or selections', () => {
  assert.deepEqual(plain(model.parseFileMentionToken('@', 1, 1)), {
    start: 0,
    end: 1,
    text: '@',
    fullText: '@',
    depth: 0,
    directory: '',
    query: '',
  });
  const nested = 'check @terminal-web/mini';
  assert.deepEqual(plain(model.parseFileMentionToken(nested, nested.length, nested.length)), {
    start: 6,
    end: nested.length,
    text: '@terminal-web/mini',
    fullText: '@terminal-web/mini',
    depth: 1,
    directory: 'terminal-web',
    query: 'mini',
  });
  assert.equal(model.parseFileMentionToken('mail a@b.com', 12, 12), null);
  assert.equal(model.parseFileMentionToken('@mini', 0, 5), null);
  assert.equal(model.parseFileMentionToken('@/etc', 5, 5), null);
  assert.equal(model.parseFileMentionToken('@../mini', 8, 8), null);
  assert.equal(model.parseFileMentionToken('@a/b/c', 6, 6), null);
});

test('filters one-level @ candidates and replaces the whole token at the caret', () => {
  const rootItems = plain(model.filterFileMentionItems([
    { name: 'terminal-web', type: 'dir' },
    { name: 'README.md', type: 'file' },
    { name: 'mini.html', type: 'file' },
    { name: '..', type: 'dir' },
    { name: 'bad/name', type: 'file' },
  ], 'mini.', 0));
  assert.deepEqual(rootItems.map(item => item.mentionName), ['mini.html']);
  const nestedItems = plain(model.filterFileMentionItems([
    { name: 'assets', type: 'dir' },
    { name: 'mini-agent.js', type: 'file' },
  ], '', 1));
  assert.deepEqual(nestedItems.map(item => item.mentionName), ['mini-agent.js']);

  const value = 'review @old-name.js please';
  const cursor = value.indexOf('.js');
  const range = model.parseFileMentionToken(value, cursor, cursor);
  assert.deepEqual(
    plain(model.replaceCompletionRange(value, range, '@mini-agent.js')),
    { value: 'review @mini-agent.js please', cursor: 21 },
  );
});

test('keeps prompt history per pane bounded and navigates only from an empty draft', () => {
  let items = [];
  for (let i = 1; i <= 21; i++) items = plain(model.appendPromptHistory(items, `prompt ${i}`, 20));
  assert.equal(items.length, 20);
  assert.equal(items[0], 'prompt 2');
  assert.equal(items[19], 'prompt 21');
  assert.deepEqual(plain(model.stepPromptHistory(items, items.length, 'up', '')), {
    handled: true,
    index: 19,
    value: 'prompt 21',
  });
  assert.equal(model.stepPromptHistory(items, items.length, 'up', 'draft').handled, false);
  assert.deepEqual(plain(model.stepPromptHistory(items, 19, 'down', 'prompt 21')), {
    handled: true,
    index: 20,
    value: '',
  });
  assert.equal(model.stepPromptHistory(['line 1\nline 2'], 0, 'up', 'line 1\nline 2').handled, false);
});

test('normalizes persistent pane drafts without storing blobs or File objects', () => {
  const draft = plain(model.normalizePersistedPaneDraft({
    text: 'later task',
    attachments: [{
      id: 'a1',
      name: 'shot.png',
      path: '/Users/dev/workspace/Screenshot/shot.png',
      abs_path: '/Users/dev/workspace/Screenshot/shot.png',
      rel_path: 'Screenshot/shot.png',
      mime: 'image/png',
      previewUrl: 'blob:secret',
      file: { name: 'shot.png' },
    }],
    queueDrafts: [{
      text: 'queued later',
      images: [{ id: 'q1', name: 'q.png', rel_path: 'Screenshot/q.png', previewUrl: 'blob:q' }],
    }],
    selectionStart: 3,
    selectionEnd: 8,
    revision: 7,
    updatedAt: 99,
  }));
  assert.equal(draft.text, 'later task');
  assert.equal(draft.revision, 7);
  assert.equal(draft.attachments.length, 1);
  assert.equal(draft.attachments[0].rel_path, 'Screenshot/shot.png');
  assert.equal('previewUrl' in draft.attachments[0], false);
  assert.equal('file' in draft.attachments[0], false);
  assert.equal(draft.queueDrafts[0].images[0].rel_path, 'Screenshot/q.png');
  assert.equal('previewUrl' in draft.queueDrafts[0].images[0], false);
  assert.match(draft.queueDrafts[0].id, /^qd_/);
  assert.equal(model.normalizePersistedPaneDraft(draft).queueDrafts[0].id, draft.queueDrafts[0].id);
});

test('keeps composer completion independent from queue draft edits', () => {
  const before = model.paneComposerContentSignature({
    text: 'send this once',
    attachments: [{ name: 'a.png', rel_path: 'Screenshot/a.png' }],
    queueDrafts: [{ id: 'q1', text: 'later one', images: [] }],
  });
  const afterQueueEdit = model.paneComposerContentSignature({
    text: 'send this once',
    attachments: [{ name: 'a.png', rel_path: 'Screenshot/a.png' }],
    queueDrafts: [{ id: 'q1', text: 'later changed', images: [] }],
  });
  const afterComposerEdit = model.paneComposerContentSignature({
    text: 'send this once plus more',
    attachments: [{ name: 'a.png', rel_path: 'Screenshot/a.png' }],
    queueDrafts: [{ id: 'q1', text: 'later changed', images: [] }],
  });
  assert.equal(before, afterQueueEdit);
  assert.notEqual(before, afterComposerEdit);
});

test('defers composer shortcuts while an IME composition is active or just committed', () => {
  assert.equal(typeof model.shouldDeferComposerKeydown, 'function');
  assert.equal(typeof model.shouldPreventComposerKeydownDefault, 'function');
  const ime = { active: false, endedAt: 0 };
  assert.equal(model.shouldDeferComposerKeydown({ key: 'Enter', isComposing: true }, ime, 1000), true);
  assert.equal(model.shouldDeferComposerKeydown({ key: 'Enter', keyCode: 229 }, ime, 1000), true);
  assert.equal(model.shouldDeferComposerKeydown({ key: 'ArrowDown' }, { active: true, endedAt: 0 }, 1000), true);
  assert.equal(model.shouldDeferComposerKeydown({ key: 'Enter' }, { active: false, endedAt: 950 }, 1000), true);
  assert.equal(model.shouldDeferComposerKeydown({ key: 'Tab' }, { active: false, endedAt: 950 }, 1000), true);
  assert.equal(model.shouldDeferComposerKeydown({ key: 'Enter' }, { active: false, endedAt: 700 }, 1000), false);
  assert.equal(model.shouldDeferComposerKeydown({ key: 'a' }, ime, 1000), false);
  assert.equal(
    model.shouldPreventComposerKeydownDefault(
      { key: 'Enter', isComposing: true },
      { active: true, endedAt: 0 },
      1000,
    ),
    false,
  );
  assert.equal(
    model.shouldPreventComposerKeydownDefault(
      { key: 'Enter' },
      { active: false, endedAt: 950 },
      1000,
    ),
    true,
  );
  assert.match(source, /addEventListener\(['"]compositionstart['"]/);
  assert.match(source, /addEventListener\(['"]compositionend['"]/);
  assert.match(source, /shouldDeferComposerKeydown\(e, composerImeState/);
});

test('keeps a sent prompt visible optimistically until the server transcript confirms it', () => {
  assert.equal(typeof model.createOptimisticUserMessage, 'function');
  assert.equal(typeof model.reconcileOptimisticUserMessages, 'function');
  assert.equal(
    model.messageTimestampMs('2026-07-23T09:00:17.000Z'),
    Date.parse('2026-07-23T09:00:17.000Z'),
  );
  assert.equal(model.messageTimestampMs(1774429217), 1774429217000);
  assert.equal(model.messageTimestampMs(1774429217000), 1774429217000);
  assert.equal(model.messageTimestampUpperBoundMs(1774429217), 1774429217999);
  assert.equal(model.messageTimestampUpperBoundMs(1774429217.25), 1774429217250);
  assert.equal(
    model.messageTimestampUpperBoundMs('2026-07-23T09:00:17Z'),
    Date.parse('2026-07-23T09:00:17Z') + 999,
  );
  assert.equal(
    model.messageTimestampUpperBoundMs('2026-07-23T09:00:17.000Z'),
    Date.parse('2026-07-23T09:00:17.000Z'),
  );
  const serverBefore = [{ id: 'a1', role: 'assistant', text: 'old answer' }];
  const pending = [plain(model.createOptimisticUserMessage(serverBefore, 'new task', 'new task', 'local-1'))];
  const before = plain(model.reconcileOptimisticUserMessages(serverBefore, pending));
  assert.equal(before.pending.length, 1);
  assert.equal(before.messages.at(-1).text, 'new task');
  assert.equal(before.messages.at(-1)._optimistic, true);

  const serverAfter = serverBefore.concat({ id: 'u1', role: 'user', text: 'new task' });
  const after = plain(model.reconcileOptimisticUserMessages(serverAfter, pending));
  assert.equal(after.pending.length, 0);
  assert.equal(after.messages.filter(message => message.role === 'user').length, 1);

  const repeatedBefore = [{ id: 'u-old', role: 'user', text: 'repeat task' }];
  const repeatedPending = [plain(model.createOptimisticUserMessage(
    repeatedBefore,
    'repeat task',
    'repeat task',
    'local-repeat',
  ))];
  assert.equal(
    model.reconcileOptimisticUserMessages(repeatedBefore, repeatedPending).pending.length,
    1,
  );
  assert.equal(
    model.reconcileOptimisticUserMessages(
      repeatedBefore.concat({ id: 'u-new', role: 'user', text: 'repeat task' }),
      repeatedPending,
    ).pending.length,
    0,
  );

  const imagePending = [plain(model.createOptimisticUserMessage(
    [],
    '已发送 1 个附件',
    '请看最新截图：\n/Users/dev/workspace/Screenshot/example.png',
    'local-image',
    { attachmentCount: 1 },
  ))];
  const imageConfirmed = model.reconcileOptimisticUserMessages([
    { id: 'u-image', role: 'user', text: '请看最新截图：\n[Image #1]' },
  ], imagePending);
  assert.equal(imageConfirmed.pending.length, 0);
  assert.equal(imageConfirmed.messages.length, 1);

  const repeatedImageBefore = [
    { id: 'u-image-old', role: 'user', text: '请看最新截图：\n[Image #1]' },
  ];
  const repeatedImagePending = [plain(model.createOptimisticUserMessage(
    repeatedImageBefore,
    '已发送 1 个附件',
    '请看最新截图：\n/Users/dev/workspace/Screenshot/another.png',
    'local-image-repeat',
    { attachmentCount: 1 },
  ))];
  assert.equal(
    model.reconcileOptimisticUserMessages(repeatedImageBefore, repeatedImagePending).pending.length,
    1,
  );
  assert.equal(
    model.reconcileOptimisticUserMessages(
      repeatedImageBefore.concat({
        id: 'u-image-new',
        role: 'user',
        text: '请看最新截图：\n[Image #1]',
      }),
      repeatedImagePending,
    ).pending.length,
    0,
  );

  const textImagePending = [plain(model.createOptimisticUserMessage(
    [],
    '看看这个',
    '看看这个\n请看最新截图：\n/Users/dev/workspace/Screenshot/example.png',
    'local-text-image',
    { attachmentCount: 1 },
  ))];
  const textImageConfirmed = model.reconcileOptimisticUserMessages([
    { id: 'u-text-image', role: 'user', text: '看看这个\n请看最新截图：\n[Image #1]' },
  ], textImagePending);
  assert.equal(textImageConfirmed.pending.length, 0);
  assert.equal(textImageConfirmed.messages.length, 1);

  const overlappingPending = [
    plain(model.createOptimisticUserMessage(
      [],
      '请核实这个严重问题',
      '请核实这个严重问题',
      'local-overlap-short',
    )),
    plain(model.createOptimisticUserMessage(
      [],
      '请核实这个严重问题并检查输入延迟',
      '请核实这个严重问题并检查输入延迟',
      'local-overlap-long',
    )),
  ];
  const overlapConfirmed = model.reconcileOptimisticUserMessages([
    { id: 'u-overlap', role: 'user', text: '请核实这个严重问题并检查输入延迟' },
  ], overlappingPending);
  assert.deepEqual(
    overlapConfirmed.pending.map(message => message.id),
    ['local-overlap-short'],
  );

  const expired = plain(model.createOptimisticUserMessage(
    [],
    '等待确认',
    '等待确认',
    'local-expired',
    { sentAt: Date.now() - 61_000 },
  ));
  const expiredResult = model.reconcileOptimisticUserMessages([], [expired]);
  assert.equal(expiredResult.pending[0].pending, false);
  assert.equal(expiredResult.pending[0]._uncertain, true);

  const acceptedSentAt = Date.parse('2026-07-23T09:00:17.000Z');
  const freshAcceptedAt = Date.now();
  const freshAccepted = plain(model.createOptimisticUserMessage(
    [],
    '刚被 Herdr 接收的任务',
    '刚被 Herdr 接收的任务',
    'local-fresh-accepted',
    {
      sentAt: freshAcceptedAt - 50,
      acceptedAt: freshAcceptedAt,
      transportAccepted: true,
    },
  ));
  const freshAcceptedResult = model.reconcileOptimisticUserMessages([], [freshAccepted]);
  assert.equal(freshAcceptedResult.pending[0]._uncertain, false);
  assert.equal(freshAcceptedResult.pending[0]._transportAccepted, true);
  assert.equal(freshAcceptedResult.pending[0].pending, true);

  const cursorConfirmed = model.reconcileOptimisticUserMessages([], [freshAccepted], {
    sessionId: 'session-a',
    userTurnCursor: 'user-r1',
  });
  assert.equal(cursorConfirmed.pending.length, 1, 'a missing baseline cursor is not proof');
  const cursorBoundAccepted = {
    ...freshAccepted,
    _sessionId: 'session-a',
    _baselineUserTurnCursor: 'user-r0',
  };
  const cursorAdvanced = model.reconcileOptimisticUserMessages([], [cursorBoundAccepted], {
    sessionId: 'session-a',
    userTurnCursor: 'user-r1',
  });
  assert.equal(
    cursorAdvanced.pending.length,
    0,
    'the durable user-turn cursor confirms a paged-out prompt on a long transcript',
  );
  assert.deepEqual(cursorAdvanced.messages, []);
  const cursorUnchanged = model.reconcileOptimisticUserMessages([], [cursorBoundAccepted], {
    sessionId: 'session-a',
    userTurnCursor: 'user-r0',
  });
  assert.equal(cursorUnchanged.pending.length, 1);

  const acceptedSteer = plain(model.createOptimisticUserMessage(
    [],
    '送入当前工作轮次',
    '送入当前工作轮次',
    'local-accepted-steer',
    {
      sentAt: acceptedSentAt,
      acceptedAt: acceptedSentAt + 50,
      transportAccepted: true,
      submissionMode: 'steer',
    },
  ));
  const acceptedSteerResult = model.reconcileOptimisticUserMessages([], [acceptedSteer]);
  assert.equal(acceptedSteerResult.pending[0]._submissionMode, 'steer');
  assert.equal(acceptedSteerResult.pending[0]._uncertain, false);
  assert.equal(acceptedSteerResult.pending[0].pending, false);

  const accepted = plain(model.createOptimisticUserMessage(
    [],
    '已被 Herdr 接收的长任务',
    '已被 Herdr 接收的长任务',
    'local-accepted',
    {
      sentAt: acceptedSentAt,
      acceptedAt: acceptedSentAt + 50,
      transportAccepted: true,
    },
  ));
  const pagedServer = [
    { id: 'old', role: 'assistant', text: '旧答复', ts: '2026-07-23T08:59:00.000Z' },
    { id: 'new', role: 'assistant', text: '长任务输出', ts: '2026-07-23T09:00:33.000Z' },
  ];
  const acceptedResult = model.reconcileOptimisticUserMessages(pagedServer, [accepted]);
  assert.equal(acceptedResult.pending[0]._uncertain, true);
  assert.equal(acceptedResult.pending[0]._transportAccepted, true);
  assert.equal(acceptedResult.pending[0].pending, false);
  assert.deepEqual(
    acceptedResult.messages.map(message => message.id),
    ['old', 'local-accepted', 'new'],
  );

  const numericTimestampResult = model.reconcileOptimisticUserMessages([
    { id: 'numeric-old', role: 'assistant', text: '旧输出', ts: acceptedSentAt - 17_000 },
    { id: 'numeric-new', role: 'assistant', text: '新输出', ts: acceptedSentAt + 16_000 },
  ], [accepted]);
  assert.deepEqual(
    numericTimestampResult.messages.map(message => message.id),
    ['numeric-old', 'local-accepted', 'numeric-new'],
  );

  const pageShiftPending = plain(model.createOptimisticUserMessage(
    [{ id: 'repeat-old', role: 'user', text: '分页重复任务', ts: acceptedSentAt - 5_000 }],
    '分页重复任务',
    '分页重复任务',
    'local-page-shift',
    { sentAt: acceptedSentAt, transportAccepted: true },
  ));
  const pageShiftResult = model.reconcileOptimisticUserMessages([
    { id: 'repeat-new', role: 'user', text: '分页重复任务', ts: acceptedSentAt + 100 },
  ], [pageShiftPending]);
  assert.equal(pageShiftResult.pending.length, 0);
  assert.deepEqual(pageShiftResult.messages.map(message => message.id), ['repeat-new']);

  const secondPrecisionSentAt = Math.floor(acceptedSentAt / 1000) * 1000 + 650;
  const secondPrecisionPending = plain(model.createOptimisticUserMessage(
    [],
    'Grok 同秒任务',
    'Grok 同秒任务',
    'local-grok-second',
    { sentAt: secondPrecisionSentAt, transportAccepted: true },
  ));
  const sameSecond = model.reconcileOptimisticUserMessages([
    {
      id: 'grok-same-second',
      role: 'user',
      text: 'Grok 同秒任务',
      ts: Math.floor(secondPrecisionSentAt / 1000),
    },
  ], [secondPrecisionPending]);
  assert.equal(sameSecond.pending.length, 0);
  const previousSecond = model.reconcileOptimisticUserMessages([
    {
      id: 'grok-previous-second',
      role: 'user',
      text: 'Grok 同秒任务',
      ts: Math.floor(secondPrecisionSentAt / 1000) - 1,
    },
  ], [secondPrecisionPending]);
  assert.equal(previousSecond.pending.length, 1);
  const isoSecond = model.reconcileOptimisticUserMessages([
    {
      id: 'grok-iso-same-second',
      role: 'user',
      text: 'Grok 同秒任务',
      ts: new Date(Math.floor(secondPrecisionSentAt / 1000) * 1000).toISOString().replace('.000Z', 'Z'),
    },
  ], [secondPrecisionPending]);
  assert.equal(isoSecond.pending.length, 0);
  const isoPreviousSecond = model.reconcileOptimisticUserMessages([
    {
      id: 'grok-iso-previous-second',
      role: 'user',
      text: 'Grok 同秒任务',
      ts: new Date(Math.floor(secondPrecisionSentAt / 1000) * 1000 - 1000).toISOString().replace('.000Z', 'Z'),
    },
  ], [secondPrecisionPending]);
  assert.equal(isoPreviousSecond.pending.length, 1);

  const mergedJournal = plain(model.mergeOptimisticSendJournalRecords([
    { paneId: 'pane-a', id: 'same', transportAccepted: true },
  ], [
    { paneId: 'pane-a', id: 'same', uncertain: true },
    { paneId: 'pane-b', id: 'legacy-only', uncertain: true, text: '保留旧任务' },
  ]));
  assert.deepEqual(mergedJournal, [
    { paneId: 'pane-a', id: 'same', transportAccepted: true },
    { paneId: 'pane-b', id: 'legacy-only', uncertain: true, text: '保留旧任务' },
  ]);

  assert.equal(typeof model.isDefinitiveSendFailure, 'function');
  assert.equal(model.isDefinitiveSendFailure({ status: 422 }), true);
  assert.equal(model.isDefinitiveSendFailure({ status: 503 }), false);
  assert.equal(model.isDefinitiveSendFailure(new Error('Network Error')), false);

  assert.match(source, /renderTranscriptWithOptimisticUserMessages\(/);
  assert.match(source, /revalidate:\s*true/);
  const sendSource = source.match(/async function sendPrompt\(\)[\s\S]*?\n  }\n\n  function resetInterruptConfirm/);
  assert.ok(sendSource, 'sendPrompt source must be present');
  assert.ok(sendSource[0].indexOf('addOptimisticUserMessage(') < sendSource[0].indexOf("await rtFetch('/send'"));
  assert.doesNotMatch(
    sendSource[0],
    /acknowledgedStatus === 'working'[\s\S]*?markActivityWorking\(sentPaneId\)/,
    'transport acknowledgement must not invent an Agent working state',
  );
  assert.match(sendSource[0], /sendAck\.submission_mode/);
  assert.match(source, /已送入当前工作轮次/);
  assert.doesNotMatch(sendSource[0], /structuredTranscript\s*\?\s*addOptimisticUserMessage/);
  assert.match(
    sendSource[0],
    /addOptimisticUserMessage\([\s\S]*?attachmentsSnapshot\.length,[\s\S]*?structuredTranscript,[\s\S]*?\)/,
  );
  assert.match(
    sendSource[0],
    /if \(structuredTranscript\) \{[\s\S]*?submission_mode[\s\S]*?scheduleOptimisticTranscriptRefresh\(sentPaneId\);[\s\S]*?\} else \{\s*removeOptimisticUserMessage\(sentPaneId, optimisticMessage\.id, false\)/,
  );
  assert.match(sendSource[0], /if \(!structuredTranscript\) scheduleTerminalTranscriptRefresh\(sentPaneId\)/);
  const terminalRefreshSource = source.match(
    /function scheduleTerminalTranscriptRefresh\(paneId\) \{[\s\S]*?\n  \}/,
  );
  assert.ok(terminalRefreshSource, 'terminal transcript refresh scheduler must be present');
  assert.match(terminalRefreshSource[0], /\[80, 320, 900\]/);
  assert.match(
    terminalRefreshSource[0],
    /loadTranscriptQuiet\(\{ force: true, forceBottom: true, revalidate: true \}\)/,
  );
  assert.doesNotMatch(terminalRefreshSource[0], /setInterval/);
  assert.doesNotMatch(
    sendSource[0].slice(0, sendSource[0].indexOf("const sendAck = await rtFetch('/send'")),
    /markActivityWorking\(sentPaneId\)/,
    'the pre-acknowledgement path must never claim that the Agent is working',
  );
  assert.match(sendSource[0], /loadSnapshot\(\{ revalidate: true \}\)/);
  assert.ok(sendSource[0].indexOf('clearComposerDraft(sentPaneId') < sendSource[0].indexOf("await rtFetch('/send'"));
  assert.match(sendSource[0], /restoreComposerDraftAfterFailedSend\(sentPaneId, sentDraft\)/);
  assert.match(sendSource[0], /isDefinitiveSendFailure\(e\)/);
  assert.match(sendSource[0], /markOptimisticUserMessageUncertain\(/);
  assert.match(sendSource[0], /markOptimisticUserMessageAccepted\(/);
  assert.match(source, /HERDR_PENDING_SENDS_KEY = ['"]_herdr_pending_sends_v2['"]/);
  const journalLoader = source.match(
    /function ensureOptimisticSendJournalLoaded\(\) \{[\s\S]*?\n  \}\n\n  function persistOptimisticSendJournal/,
  );
  assert.ok(journalLoader, 'optimistic send journal loader must be present');
  assert.match(journalLoader[0], /mergeOptimisticSendJournalRecords\(records, parsed\)/);
  assert.match(journalLoader[0], /const persisted = persistOptimisticSendJournal\(\)/);
  assert.ok(
    journalLoader[0].indexOf('persistOptimisticSendJournal()')
      < journalLoader[0].indexOf('removeItem(HERDR_PENDING_SENDS_LEGACY_KEY)'),
  );
  assert.match(
    source,
    /querySelectorAll\(['"]\.cl-terminal-local-send['"]\)\.forEach\(node => node\.remove\(\)\)/,
  );
  assert.match(source, /function removeOptimisticUserMessage\(paneId, messageId, renderNow\)/);
});

test('keeps send and optimistic activity state isolated by Herdr pane', () => {
  assert.equal(typeof model.activityStateForPane, 'function');
  const paneA = model.activityStateForPane('test-pane-a', true);
  paneA.workingSince = 100;
  paneA.optimisticUntil = 500;
  paneA.lastBusy = true;
  const paneB = model.activityStateForPane('test-pane-b', true);
  assert.deepEqual(plain(paneB), {
    generation: 0,
    workingSince: 0,
    optimisticUntil: 0,
    lastBusy: false,
    probeStatus: '',
    probeObservedAt: 0,
    probeCursor: '',
    probeSignature: '',
    probeRawStatus: '',
    probeValidUntil: 0,
    probeFailures: 0,
    probeAttempts: 0,
    probeRemaining: 0,
    probeReason: '',
    probeStartedAt: 0,
    lastProbeAt: 0,
    busyBudgetExtended: false,
    probeCompletedRawStatus: '',
    outputRefreshPending: false,
    lastRawStatus: '',
    monitorActivity: false,
  });
  assert.equal(model.activityStateForPane('test-pane-a', false).optimisticUntil, 500);
  assert.match(source, /activityStateByPane = new Map\(\)/);
  assert.doesNotMatch(source, /var activityWorkingSince = 0/);
  assert.match(source, /function markActivityWorking\(paneId\)/);
  assert.doesNotMatch(source, /markActivityWorking\(sentPaneId\)/);
  assert.match(source, /sendInFlightByPane = new Map\(\)/);
  assert.match(source, /sendLastAtByPane = new Map\(\)/);
  assert.doesNotMatch(source, /var sendInFlight = false/);
});

test('uses a cancellable serial optimistic transcript refresh without forced rerenders', () => {
  assert.match(source, /optimisticTranscriptRefreshByPane = new Map\(\)/);
  const refreshSource = source.match(
    /function scheduleOptimisticTranscriptRefresh\([\s\S]*?\n  }\n\n  function cancelCompletionTranscriptSettle/,
  );
  assert.ok(refreshSource, 'optimistic transcript refresh source must be present');
  assert.match(refreshSource[0], /cancelOptimisticTranscriptRefresh\(/);
  assert.doesNotMatch(refreshSource[0], /force:\s*true/);
  assert.doesNotMatch(refreshSource[0], /forceBottom:\s*true/);
  assert.doesNotMatch(refreshSource[0], /\.forEach\(/);
  assert.match(source, /cancelTranscriptRequestForPane\(previousPaneId\)/);
});

test('settles the final transcript after an Agent completion edge without reloading the page', () => {
  assert.equal(model.isAgentCompletionTransition('working', 'idle'), true);
  assert.equal(model.isAgentCompletionTransition('blocked', 'done'), true);
  assert.equal(model.isAgentCompletionTransition('idle', 'idle'), false);
  assert.equal(model.isAgentCompletionTransition('done', 'done'), false);
  assert.equal(model.isAgentCompletionTransition('idle', 'working'), false);
  assert.match(source, /completionTranscriptSettleByPane = new Map\(\)/);
  assert.match(source, /COMPLETION_TRANSCRIPT_SETTLE_DELAYS_MS = \[[^\]]+\]/);
  const settleSource = source.match(
    /function scheduleCompletionTranscriptSettle\([\s\S]*?\n  }\n\n  function cancelTerminalTranscriptRefresh/,
  );
  assert.ok(settleSource, 'completion transcript settle scheduler must be present');
  assert.match(
    settleSource[0],
    /loadSnapshot\(\{ revalidate: true \}\)/,
    'a missed completion event must also reconcile the stale picker/header runtime state',
  );
  assert.match(settleSource[0], /loadTranscriptQuiet\(\{[\s\S]*?force: true[\s\S]*?revalidate: true/);
  assert.match(settleSource[0], /refresh\.attempt >= COMPLETION_TRANSCRIPT_SETTLE_DELAYS_MS\.length/);
  assert.match(settleSource[0], /claudeUiIsActive\(\)/);
  assert.match(settleSource[0], /stillCurrent/);
  assert.match(source, /if \(isAgentCompletionTransition\(patched\.beforeStatus, nextStatus\)\)[\s\S]*?scheduleCompletionTranscriptSettle\(activePaneId\)/);
  assert.match(
    source,
    /nextStatus === 'working'[\s\S]*?completionTranscriptSettleByPane\.has\(activePaneId\)[\s\S]*?scheduleCompletionTranscriptSettle\(activePaneId\)/,
    'a delayed working event must preserve or establish the bounded completion fallback',
  );
  assert.doesNotMatch(
    source,
    /nextStatus === 'working'[\s\S]{0,250}cancelCompletionTranscriptSettle\(activePaneId\)/,
  );
  assert.match(source, /snapshotCompletionTransition[\s\S]*?scheduleCompletionTranscriptSettle\(currentTargetId\)/);
  assert.match(
    source,
    /submission_mode[\s\S]*?!== 'control'[\s\S]*?scheduleCompletionTranscriptSettle\(sentPaneId\)/,
    'an accepted prompt must settle even when a named-session SSE completion edge is missed',
  );
  assert.match(source, /cancelCompletionTranscriptSettle\(previousPaneId\)/);
});

test('keeps composer and queue state scoped to the selected Herdr pane', () => {
  assert.match(source, /HERDR_PANE_DRAFTS_KEY = ['"]_herdr_pane_drafts_v1['"]/);
  assert.match(source, /function capturePaneDraft\(/);
  assert.match(source, /function restorePaneDraft\(/);
  assert.match(source, /capturePaneDraft\(previousPaneId/);
  assert.match(source, /restorePaneDraft\(String\(claudeTarget\.id/);
  assert.match(source, /clearComposerDraft\(sentPaneId, sentComposerSignature, \{/);
  assert.match(source, /revokeAttachments:\s*false/);
  assert.match(source, /findQueueDraftIndexById\(queueDrafts, draftId\)/);
  assert.doesNotMatch(source, /handleQueueImageUpload\(files, idx\)/);
  assert.match(source, /uploadPaneId/);
  assert.match(source, /queueRequestSeq/);
  assert.match(source, /isCurrentQueueResponse\(/);
  assert.match(source, /sessionStorage\.setItem\(HERDR_PANE_DRAFTS_KEY/);
});

test('adds a one-click simple queue action without consuming drafts on failure', () => {
  assert.match(html, /id=["']cl-queue-current["']/);
  const toolbarMatch = html.match(/<div class="cl-actions cl-actions-icons"[\s\S]*?<\/div>\s*<\/div>/);
  assert.ok(toolbarMatch, 'composer icon toolbar must exist');
  assert.match(toolbarMatch[0], /class="cl-ico-btn queue-current-btn" id="cl-queue-current"/);
  assert.match(toolbarMatch[0], /id="cl-queue-btn"[^>]*\bhidden\b/);
  assert.doesNotMatch(html, /id=["']cl-queue-prompt(?:-panel)?["']/);
  assert.doesNotMatch(html, /id=["']cl-queue-refresh["']/);
  const quickQueueSource = source.match(
    /async function enqueueComposerAsSimpleTask\(\)[\s\S]*?\n  async function resetQueue\(/,
  );
  assert.ok(quickQueueSource, 'quick simple-queue function must be present');
  assert.match(quickQueueSource[0], /items:\s*\[payload\]/);
  assert.match(quickQueueSource[0], /mode:\s*['"]simple['"]/);
  assert.match(quickQueueSource[0], /clearComposerDraft\(paneId, composerSignature\)/);
  assert.match(quickQueueSource[0], /queueData = body && body\.queue \? body\.queue : null;\s*renderQueue\(\)/);
  assert.doesNotMatch(quickQueueSource[0], /setQueueOpen\(true\)/);
  assert.doesNotMatch(quickQueueSource[0], /并打开管理/);
  assert.match(source, /setQueueOpen\(!queueOpen\)/);
});

test('keeps waiting queue deletion visible before collapsed diagnostics', () => {
  assert.equal(model.queueItemCanDelete(
    { id: 'q1', mode: 'simple' },
    { id: 'i2', status: 'waiting' },
  ), true);
  assert.equal(model.queueItemCanDelete(
    { id: 'q1', mode: 'simple' },
    { id: 'i2', status: 'running' },
  ), false);
  assert.equal(model.queueItemCanDelete(
    { id: 'q1', mode: 'formal' },
    { id: 'i2', status: 'waiting' },
  ), true);
  assert.equal(model.queueItemCanDelete(null, { id: 'i2', status: 'waiting' }), false);
  assert.ok(
    html.indexOf('id="cl-queue-items"') < html.indexOf('id="cl-queue-drafts"'),
    'submitted queue tasks must appear before the draft editor',
  );
  assert.ok(
    html.indexOf('id="cl-queue-items"') < html.indexOf('id="cl-queue-log"'),
    'waiting task controls must appear before diagnostics',
  );
  assert.match(html, /<details class="cl-queue-diagnostics" id="cl-queue-diagnostics">/);
  assert.match(source, /if \(queueItemCanDelete\(q, it\)\)/);
  assert.match(source, /herdrClaudeEls\.queueLog\.innerHTML = ''/);
  assert.match(source, /queueDiagnostics\.hidden = queueEvents\.length === 0/);
  const apiFetchSource = source.match(
    /function apiFetch\(path, opts\) \{[\s\S]*?\n  \}\n\n  function toast/,
  );
  assert.ok(apiFetchSource, 'file API fetch helper must be present');
  assert.match(apiFetchSource[0], /error\.status = Number\(r\.status \|\| 0\)/);
  assert.match(apiFetchSource[0], /error\.code = code/);
  assert.match(source, /Number\(error && error\.status\) === 409[\s\S]*任务已经开始，不能删除/);
});

test('makes queue and rewind mutually exclusive and closes both from the composer input', () => {
  const setQueueBlock = source.match(
    /function setQueueOpen\(open\) \{[\s\S]*?\n  \}\n\n  function closeComposerAuxiliaryPanels/,
  );
  assert.ok(setQueueBlock, 'queue auxiliary state helper must be present');
  assert.match(setQueueBlock[0], /if \(open && escNavOpen\) dismissEscNav\(\)/);
  const showRewindBlock = source.match(
    /function showEscNav\(mode, deferPreview\) \{[\s\S]*?\n  \}\n\n  function hideEscNav/,
  );
  assert.ok(showRewindBlock, 'rewind surface opener must be present');
  assert.match(showRewindBlock[0], /setQueueOpen\(false\)/);
  assert.ok(
    showRewindBlock[0].indexOf('setCliKeysBusy(true)')
      < showRewindBlock[0].indexOf('startEscPreview()'),
    'rewind controls must stay disabled until the remote choice screen is proven ready',
  );
  assert.match(source, /input\.addEventListener\('pointerdown', closeComposerAuxiliaryPanels/);
  assert.match(source, /input\.addEventListener\('click', closeComposerAuxiliaryPanels/);
  assert.match(source, /input\.addEventListener\('focus', \(\) => \{\s*closeComposerAuxiliaryPanels\(\)/);
  assert.match(source, /function dismissEscNav\(\)/);
  assert.match(source, /async function cancelRemoteChoiceForPane\([\s\S]*paneId,[\s\S]*expectedRevision,[\s\S]*allowSend/);
  assert.match(source, /cliChoiceState\(text, backend\)\.active/);
  const cancelChoiceSource = source.match(
    /async function cancelRemoteChoiceForPane\([\s\S]*?\n  \}\n\n  function beginChoiceDismissPending/,
  );
  assert.ok(cancelChoiceSource, 'choice cancellation handler must be present');
  assert.doesNotMatch(cancelChoiceSource[0], /sendCancel\(expectedRevision\)/);
  assert.ok(
    cancelChoiceSource[0].indexOf('const pane = await rtFetchWithTimeout')
      < cancelChoiceSource[0].indexOf('await sendCancel(revision, screenToken)'),
    'cancel must fresh-read and prove the live choice before sending q or Escape',
  );
  assert.match(source, /const confirmed = await cancelRemoteChoiceForPane\(/);
  assert.match(source, /choiceDismissPendingByPane\.set\(id, record\)/);
  assert.match(source, /scheduleChoiceDismissRetry\(paneId\)/);
  assert.match(source, /choiceDismissRetryDelay\(record\)/);
  assert.match(source, /button\.disabled = cancel[\s\S]*\? rewindAtomicWriteInFlight[\s\S]*rewindConfirm/);
  assert.match(source, /mode === 'choice'\) escRemoteMenuOpen = !!choice\.active/);
  assert.match(source, /choice && !choice\.active\) hideEscNav\(\)/);
  assert.match(source, /function hasBlockingRewindWrite\(paneId\)/);
  assert.match(source, /escRemoteMenuOpen[\s\S]*blockWriteDuringRewind\(sentPaneId\)/);
  assert.match(source, /async function submitQueue\(mode\)[\s\S]*blockWriteDuringRewind\(paneId\)/);
  assert.match(source, /async function enqueueComposerAsSimpleTask\(\)[\s\S]*blockWriteDuringRewind\(paneId\)/);
  assert.match(source, /async function openRewind\(\)[\s\S]*hasBlockingRewindWrite\(paneId\)/);
  assert.match(
    source,
    /const branchWait = beginRewindBranchWait\([\s\S]*await rtFetch\('\/panes\/' \+ encodeURIComponent\(paneId\) \+ '\/rewind'/,
  );
  assert.match(source, /回退确认的发送结果未知，已锁定输入与队列并继续核验/);
  assert.match(source, /escRewindFailed = true[\s\S]*setCliKeysBusy\(false\)/);
});

test('shows when the durable queue gate is waiting for the current turn', () => {
  assert.match(source, /waiting_for_current_turn/);
  assert.match(source, /等待当前任务完成/);
  assert.match(source, /queueDisplayLabel\(q\)/);
  const labelBlock = source.match(
    /function queueDisplayLabel\(queue\) \{[\s\S]*?\n  \}/,
  );
  assert.ok(labelBlock, 'queueDisplayLabel source must be present');
  assert.ok(
    labelBlock[0].indexOf('infrastructure_blocked')
      < labelBlock[0].indexOf('waiting_for_current_turn'),
    'terminal/error status must not be hidden by the waiting gate label',
  );
});

test('simple queue sends original tasks and exposes ordered waiting actions', () => {
  assert.doesNotMatch(queueBackendSource, /_wrap_simple|_wrap_formal/);
  assert.match(queueBackendSource, /text = str\(waiting\["raw_text"\]/);
  assert.doesNotMatch(html, /id="cl-queue-submit"/);
  assert.match(source, /async function moveWaitingQueueItem/);
  assert.match(source, /expected_order: expected/);
});

test('treats transcript reset commands as controls and replaces cache on session change', () => {
  assert.equal(model.isTranscriptResetCommand('codex', '/new', 0), true);
  assert.equal(model.isTranscriptResetCommand('codex', '/clear', 0), true);
  assert.equal(model.isTranscriptResetCommand('grok', '/new', 0), true);
  assert.equal(model.isTranscriptResetCommand('claude', '/clear', 0), true);
  assert.equal(model.isTranscriptResetCommand('codex', '/new please', 0), false);
  assert.match(
    source,
    /function beginRewindBranchWait\(\s*paneId,\s*previousSession,\s*candidate,\s*previousRewindPoints,\s*\)/,
  );
  assert.match(source, /function completeRewindBranchIfConfirmed\([\s\S]*responseUserCursor/);
  assert.match(source, /transcriptSessionChanged\(pending\.previousSession, responseSession\)/);
  assert.match(source, /rewindBranchHistoryMatches\(/);
  assert.match(source, /restoreRewindPromptDraft\(id, pending\.candidate\)/);
  assert.match(source, /rewindRemoteComposerByPane\.set\(id, remoteComposer\)/);
  assert.match(source, /captureRewindRemoteComposerRevision\(id, remoteComposer\)/);
  assert.match(source, /async function submitRewindRemoteComposer\(paneId, record\)/);
  assert.match(source, /keys:\s*\['Enter'\],[\s\S]*interaction:\s*true,[\s\S]*expected_revision:\s*record\.expectedRevision/);
  assert.match(source, /inputText !== String\(record\.text \|\| ''\)/);
  assert.match(source, /confirmRewindRemoteSubmissionFromTranscript\(\s*paneId,\s*responseSession,\s*list,\s*responseUserCursor/);
  assert.match(source, /REWIND_BRANCH_PENDING_KEY = ['"]_herdr_rewind_branch_pending_v1['"]/);
  assert.match(source, /REWIND_REMOTE_COMPOSER_KEY = ['"]_herdr_rewind_remote_composer_v1['"]/);
  assert.match(source, /正在创建回退分支。确认成功前不会清空网页对话/);
  assert.match(
    source,
    /historySource:\s*['"]canonical-rewind-points-v1['"]/,
    'new pending records must identify their persisted history as canonical',
  );
  assert.match(
    source,
    /needsCanonicalRewindHistory[\s\S]*&rewind=true/,
    'pending branch polling must request canonical rewind history',
  );
  const transcriptLoader = source.match(
    /async function loadTranscriptQuietOnce\(paneId, entry\) \{[\s\S]*?\n  \}\n\n  async function selectHerdrPane/,
  );
  assert.ok(transcriptLoader, 'transcript loader must be present');
  assert.ok(
    transcriptLoader[0].indexOf('pendingDecision')
      < transcriptLoader[0].indexOf('const sessionChanged'),
    'persisted rewind state must be reconciled before committing a changed session',
  );
  assert.match(transcriptLoader[0], /pendingDecision === 'clear-external-session'/);
  const rewindWait = source.match(
    /function scheduleRewindBranchWait\(paneId, record\) \{[\s\S]*?\n  \}\n\n  function beginRewindBranchWait/,
  );
  assert.ok(rewindWait, 'rewind branch wait scheduler must be present');
  assert.match(rewindWait[0], /record\.deferred = true/);
  assert.match(rewindWait[0], /record\.timedOut = true/);
  assert.doesNotMatch(rewindWait[0], /rewindBranchPendingByPane\.delete/);
  assert.doesNotMatch(source, /function beginTranscriptRewind\(/);
  assert.doesNotMatch(source, /pendingReset\.kind === ['"]rewind['"]/);
  assert.equal(model.isTranscriptResetCommand('codex', '/new', 1), false);
  assert.equal(model.isLocalControlCommand('codex', '/model', 0), true);
  assert.equal(model.isLocalControlCommand('grok', '/model', 0), true);
  assert.equal(model.isLocalControlCommand('claude', '/model', 0), true);
  assert.equal(model.isLocalControlCommand('codex', '/model gpt-5.4', 0), false);
  assert.equal(model.isLocalControlCommand('codex', '/model', 1), false);
  assert.equal(model.isLocalControlCommand('terminal', '/model', 0), false);
  assert.match(source, /localControlCommand\s*=\s*isLocalControlCommand/);
  assert.match(source, /suppressOptimisticTurn\s*=\s*transcriptResetCommand\s*\|\|\s*localControlCommand/);
  assert.match(source, /scheduleCliChoiceProbeSeries\(sentPaneId/);
  assert.match(source, /preferRecent:\s*true/);
  assert.match(source, /source=' \+ source \+ '&lines=80&include_style=true'/);
  assert.match(source, /showEscNav\('choice', true\)/);
  assert.match(source, /escChoicePreferRecentUntil = Date.now\(\) \+ 4500/);
  assert.match(source, /source=recent_unwrapped&lines=80/);
  assert.match(source, /\.filter\(Boolean\)\s*\.slice\(-48\)/);
  assert.match(source, /text === '\/model'/);
  assert.equal(model.transcriptSessionChanged('old-session', 'new-session'), true);
  assert.equal(model.transcriptSessionChanged('same-session', 'same-session'), false);
  assert.equal(model.transcriptSessionChanged('', 'new-session'), false);
  assert.match(source, /transcriptResetCommand\s*=\s*isTranscriptResetCommand/);
  assert.match(source, /data\.session/);
  assert.match(source, /sessionChanged[\s\S]*transcriptCache\s*=\s*renderList\.slice\(\)/);
  assert.match(source, /isTranscriptResetJournalEntry/);
  assert.match(source, /HERDR_TRANSCRIPT_RESETS_KEY/);
  assert.match(source, /上下文已清空 · 当前是新会话/);
  assert.match(source, /新会话已就绪 · 当前没有历史内容/);
  assert.doesNotMatch(source, /pendingResetExpired/);
  assert.match(
    source,
    /data\.source\) \|\| ''\) === 'session_pending'[\s\S]*transcriptCache\.length[\s\S]*return;/,
    'a transient session_pending poll must keep the last structured transcript',
  );
});

test('reconciles persisted rewind state across reload, session change, and pane reuse', () => {
  const before = [
    { role: 'user', id: 'prompt-1', text: '第一个问题' },
    { role: 'user', id: 'prompt-2', text: '需要回退的第二个问题' },
  ];
  const pending = {
    previousSession: 'session-old',
    previousUserKeys: plain(model.transcriptUserKeys(before)),
    candidate: { historyIndex: 1, text: '需要回退的第二个问题' },
    paneFingerprint: 'pane-fingerprint-a',
    paneGeneration: 'generation-a',
  };
  assert.equal(model.rewindPendingReconcileDecision(pending, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-a',
    responseSession: 'session-old',
    messages: before,
  }), 'wait', 'reload before branch confirmation must preserve the write lock');
  assert.equal(model.rewindPendingReconcileDecision(pending, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-a',
    responseSession: 'session-branch',
    messages: [before[0]],
  }), 'complete');
  assert.equal(model.rewindPendingReconcileDecision(pending, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-a',
    responseSession: 'session-external',
    messages: [{ role: 'user', id: 'other-prompt', text: '外部新会话' }],
  }), 'observe-external-session');
  assert.equal(model.rewindPendingReconcileDecision({
    ...pending,
    observedSession: 'session-external',
    incompatibleCount: 2,
    incompatibleStartedAt: 100,
  }, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-a',
    responseSession: 'session-external',
    messages: [{ role: 'user', id: 'other-prompt', text: '外部新会话' }],
    now: 1400,
  }), 'clear-external-session');
  assert.equal(model.rewindPendingReconcileDecision(pending, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-a',
    responseSession: 'session-external',
    messages: [],
  }), 'wait-mismatch', 'an empty new rollout must not unlock a pending branch');
  assert.equal(model.rewindPendingReconcileDecision(pending, {
    paneExists: false,
  }), 'wait-pane', 'one missing inventory observation is not proof the pane was deleted');
  assert.equal(model.rewindPendingReconcileDecision(pending, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-reused',
    paneGeneration: 'generation-a',
    responseSession: 'session-old',
    messages: before,
  }), 'wait', 'mutable backend/cwd drift must not unlock an uncertain Enter');
  assert.equal(model.rewindPendingReconcileDecision(pending, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-reused',
    paneGeneration: 'generation-b',
    responseSession: 'session-old',
    messages: before,
  }), 'clear-pane', 'an immutable pane generation change may clear the old lock');
  const codexPending = { ...pending, backend: 'codex' };
  assert.equal(model.rewindPendingReconcileDecision(codexPending, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-a',
    responseSession: 'session-branch',
    sessionMetaAvailable: false,
    messages: [before[0]],
  }), 'wait-lineage');
  assert.equal(model.rewindPendingReconcileDecision(codexPending, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-a',
    responseSession: 'session-branch',
    sessionMetaAvailable: true,
    forkedFromSession: 'session-old',
    messages: [before[0]],
  }), 'complete');
  assert.equal(model.rewindPendingReconcileDecision(codexPending, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-a',
    responseSession: 'session-external',
    sessionMetaAvailable: true,
    forkedFromSession: '',
    messages: [before[0]],
  }), 'clear-external-session');
  const canonicalPending = {
    ...codexPending,
    historySource: 'canonical-rewind-points-v1',
    previousUserKeys: plain(model.rewindCanonicalPointKeys([
      { receipt: 'receipt-a', turn_initial: true, text: '第一个问题' },
      { receipt: 'receipt-b', turn_initial: true, text: '需要回退的第二个问题' },
    ])),
    candidate: {
      historyIndex: 1,
      canonicalHistoryIndex: 1,
      receipt: 'receipt-b',
      text: '需要回退的第二个问题',
    },
  };
  assert.equal(model.rewindPendingReconcileDecision(canonicalPending, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-a',
    responseSession: 'session-branch',
    sessionMetaAvailable: true,
    forkedFromSession: 'session-old',
    messages: [{ role: 'assistant', id: 'tail-answer', text: '长工具尾部' }],
  }), 'wait-canonical');
  assert.equal(model.rewindPendingReconcileDecision(canonicalPending, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-a',
    responseSession: 'session-branch',
    sessionMetaAvailable: true,
    forkedFromSession: 'session-old',
    messages: [{ role: 'assistant', id: 'tail-answer', text: '长工具尾部' }],
    rewindPoints: [
      { receipt: 'forked-receipt-a', turn_initial: true, text: '第一个问题' },
    ],
  }), 'complete', 'canonical native history completes even when bounded messages omit the receipt');
  assert.equal(model.rewindPendingReconcileDecision({
    ...canonicalPending,
    candidate: {
      ...canonicalPending.candidate,
      historyIndex: 0,
      canonicalHistoryIndex: 0,
      historyTruncated: true,
      firstPromptReset: false,
    },
  }, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-a',
    responseSession: 'session-branch',
    sessionMetaAvailable: true,
    forkedFromSession: 'session-old',
    rewindPoints: [
      { receipt: 'older-hidden-receipt', turn_initial: true, text: '更早隐藏问题' },
    ],
  }), 'wait-canonical-prefix', 'a truncated index zero stays locked until terminal proof');
  const firstPromptPending = {
    ...codexPending,
    candidate: { historyIndex: 0, text: '第一个问题' },
  };
  assert.equal(model.rewindPendingReconcileDecision(firstPromptPending, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-a',
    responseSession: 'session-first-reset',
    sessionMetaAvailable: true,
    forkedFromSession: '',
    messages: [],
  }), 'complete', 'rewinding the first prompt creates a fresh root session');
  assert.equal(model.rewindPendingReconcileDecision(firstPromptPending, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-a',
    responseSession: 'session-first-wrong-lineage',
    sessionMetaAvailable: true,
    forkedFromSession: 'session-old',
    messages: [],
  }), 'clear-external-session');
  assert.equal(model.rewindPendingReconcileDecision(firstPromptPending, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-a',
    responseSession: 'session-first-not-empty',
    sessionMetaAvailable: true,
    forkedFromSession: '',
    messages: [before[0]],
  }), 'observe-external-session');

  const remote = {
    text: '需要回退的第二个问题',
    paneFingerprint: 'pane-fingerprint-a',
    paneGeneration: 'generation-a',
    branchSession: 'session-branch',
    branchUserCount: 1,
    expectedRevision: null,
    submissionPending: true,
    submissionUncertain: true,
    submitUserCursor: 'user-before-submit',
    submitUserCursorArmed: true,
  };
  assert.equal(model.rewindRemoteReconcileDecision(remote, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-a',
    responseSession: 'session-branch',
    messages: [before[0]],
    screenText: 'OpenAI Codex\n› 需要回退的第二个问题\nmodel: gpt-5.6-sol',
    revision: 27,
  }), 'refresh-revision', 'reload before revision capture must recover from the live composer');
  assert.equal(model.rewindRemoteReconcileDecision(remote, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-a',
    responseSession: 'session-branch',
    messages: [before[0], before[1]],
    responseUserCursor: 'user-after-submit',
  }), 'submitted', 'uncertain submission must unlock after transcript evidence');
  assert.equal(model.rewindRemoteReconcileDecision(remote, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-a',
    responseSession: 'session-new',
    messages: [],
  }), 'clear-session');
  assert.equal(model.rewindRemoteReconcileDecision(remote, {
    paneExists: false,
  }), 'clear-pane');
  assert.equal(model.rewindRemoteReconcileDecision({
    ...remote,
    failedBranchRecovery: true,
    branchSession: 'session-old',
    parentSession: 'session-old',
    submissionPending: false,
    submissionUncertain: false,
    submitUserCursorArmed: false,
  }, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-a',
    paneGeneration: 'generation-a',
    responseSession: 'session-old',
    sessionMetaAvailable: true,
    forkedFromSession: '',
    messages: before,
    screenText: 'Failed to branch before the selected prompt: unavailable\n› 需要回退的第二个问题\nmodel: gpt-5.6-sol',
    revision: 33,
  }), 'refresh-revision', 'a failed branch stays locked to the proven original-session composer');
  assert.equal(model.rewindRemoteReconcileDecision(remote, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-reused',
    paneGeneration: 'generation-a',
    responseSession: 'session-branch',
    messages: [before[0]],
  }), 'wait', 'remote composer lock survives mutable metadata initialization drift');
  assert.equal(model.rewindRemoteReconcileDecision(remote, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-reused',
    paneGeneration: 'generation-b',
    responseSession: 'session-branch',
    messages: [before[0]],
  }), 'clear-pane');
  assert.equal(model.rewindScreenProvesComposer(
    'older output\n› 需要回退的第二个问题\nmodel: gpt-5.6-sol',
    '需要回退的第二个问题',
  ), true);
  assert.equal(model.rewindScreenProvesComposer(
    'older output only',
    '需要回退的第二个问题',
  ), false);
  const nativeBranchScreen = [
    '• You’re continuing from this point in a new',
    'conversation',
    '',
    '» 需要回退的第二个问题',
    '',
    'gpt-5.6-sol ultra',
  ].join('\n');
  assert.equal(model.rewindScreenProvesComposer(
    nativeBranchScreen,
    '需要回退的第二个问题',
  ), true, 'Codex uses » for the restored branch composer');
  assert.equal(model.codexRewindBranchComposerReady(
    nativeBranchScreen,
    '需要回退的第二个问题',
  ), true, 'wrapped native fork marker plus exact composer proves pre-rollout readiness');
  assert.equal(model.codexRewindBranchComposerReady(
    nativeBranchScreen,
    '另一个问题',
  ), false, 'native fork marker cannot prove a different prompt');
  assert.equal(model.codexRewindBranchComposerReady(
    '» 需要回退的第二个问题\n• You’re continuing from this point in a new conversation',
    '需要回退的第二个问题',
  ), false, 'an old or trailing marker after the composer is not branch proof');

  const preRolloutRemote = {
    ...remote,
    backend: 'codex',
    branchSession: '',
    parentSession: 'session-old',
    preRolloutBranch: true,
    firstPromptReset: false,
    submissionPending: false,
    submissionUncertain: false,
    submitUserCursor: 'parent-user-cursor',
    submitUserCursorArmed: true,
  };
  assert.equal(model.rewindRemoteReconcileDecision(preRolloutRemote, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-a',
    paneGeneration: 'generation-a',
    responseSession: 'session-old',
    sessionMetaAvailable: true,
    forkedFromSession: '',
    messages: before,
    screenText: nativeBranchScreen,
    revision: 0,
  }), 'refresh-revision', 'parent rollout metadata must not be mistaken for fork lineage');
  assert.equal(model.rewindRemoteReconcileDecision({
    ...preRolloutRemote,
    submissionPending: true,
  }, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-a',
    paneGeneration: 'generation-a',
    responseSession: 'session-old',
    messages: before,
    screenText: nativeBranchScreen,
    revision: 0,
  }), 'wait-submission', 'HTTP 200 stays locked even if the old composer frame remains visible');
  assert.equal(model.rewindRemoteReconcileDecision(preRolloutRemote, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-a',
    paneGeneration: 'generation-a',
    responseSession: 'session-new',
    sessionMetaAvailable: false,
    messages: before,
  }), 'wait-lineage');
  assert.equal(model.rewindRemoteReconcileDecision(preRolloutRemote, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-a',
    paneGeneration: 'generation-a',
    responseSession: 'session-new',
    sessionMetaAvailable: true,
    forkedFromSession: 'session-old',
    messages: before,
    responseUserCursor: 'branch-user-cursor',
  }), 'submitted', 'new user receipt plus exact fork lineage confirms the native branch');
  assert.equal(model.rewindRemoteReconcileDecision(preRolloutRemote, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-a',
    paneGeneration: 'generation-a',
    responseSession: 'session-wrong',
    sessionMetaAvailable: true,
    forkedFromSession: '',
    messages: before,
    responseUserCursor: 'branch-user-cursor',
  }), 'lineage-mismatch', 'an unrelated rollout must remain fail-closed');

  const fullWindow = Array.from({ length: 79 }, (_, index) => ({
    role: 'user',
    id: `window-${index}`,
    text: `old-${index}`,
  })).concat(before[1]);
  assert.equal(model.rewindRemoteReconcileDecision({
    ...remote,
    branchUserCount: 80,
    submitCursor: '100',
    submitUserCursor: 'user-before-repeat',
    submitUserCursorArmed: true,
  }, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-a',
    responseSession: 'session-branch',
    responseCursor: '120',
    responseUserCursor: 'user-after-repeat',
    messages: fullWindow,
  }), 'submitted', 'a full transcript window must confirm by a new user-turn receipt');
  assert.equal(model.rewindRemoteReconcileDecision({
    ...remote,
    submitUserCursor: 'same-user-turn',
    submitUserCursorArmed: true,
  }, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-a',
    responseSession: 'session-branch',
    responseCursor: 'assistant-output-grew',
    responseUserCursor: 'same-user-turn',
    messages: [before[0], before[1]],
  }), 'wait', 'assistant output growth alone must not confirm a repeated prompt submission');
  const firstPromptRemote = {
    ...remote,
    text: '第一个问题',
    backend: 'codex',
    parentSession: 'session-old',
    firstPromptReset: true,
    branchUserCount: 0,
    submissionPending: false,
    submissionUncertain: false,
    submitUserCursorArmed: false,
  };
  assert.equal(model.rewindRemoteReconcileDecision(firstPromptRemote, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-a',
    responseSession: 'session-branch',
    sessionMetaAvailable: true,
    forkedFromSession: '',
    messages: [],
    screenText: 'OpenAI Codex\n› 第一个问题\nmodel: gpt-5.6-sol',
    revision: 31,
  }), 'refresh-revision');
  assert.equal(model.rewindRemoteReconcileDecision(firstPromptRemote, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-a',
    responseSession: 'session-branch',
    sessionMetaAvailable: true,
    forkedFromSession: 'session-old',
    messages: [],
  }), 'clear-session');
  assert.equal(model.rewindRemoteReconcileDecision({
    ...preRolloutRemote,
    text: '第一个问题',
    firstPromptReset: true,
  }, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-a',
    paneGeneration: 'generation-a',
    responseSession: 'session-first-reset',
    sessionMetaAvailable: true,
    forkedFromSession: '',
    messages: [before[0]],
    responseUserCursor: 'first-root-user-cursor',
  }), 'submitted', 'first-prompt rewind is a new root rollout');
  assert.equal(model.rewindRemoteReconcileDecision({
    ...preRolloutRemote,
    text: '第一个问题',
    firstPromptReset: true,
  }, {
    paneExists: true,
    paneFingerprint: 'pane-fingerprint-a',
    paneGeneration: 'generation-a',
    responseSession: 'session-first-wrong-lineage',
    sessionMetaAvailable: true,
    forkedFromSession: 'session-old',
    messages: [before[0]],
    responseUserCursor: 'first-root-user-cursor',
  }), 'lineage-mismatch');

  assert.match(source, /persistRewindState\(\);[\s\S]*scheduleRewindBranchWait\(id, record\)/);
  assert.match(source, /REWIND_MENU_ACTIVE_KEY = ['"]_herdr_rewind_menu_active_v1['"]/);
  assert.match(source, /firstPromptReset:\s*!!raw\.firstPromptReset/);
  assert.match(source, /firstPromptReset:\s*!!record\.firstPromptReset/);
  assert.match(source, /preRolloutBranch:\s*!!raw\.preRolloutBranch/);
  assert.match(source, /preRolloutBranch:\s*!!record\.preRolloutBranch/);
  assert.match(source, /reconcileRewindStateWithSnapshot\(herdrPanes, herdrSessionInventory\)/);
  assert.match(source, /record\.recoveryRequired = true;[\s\S]*reconcileRewindRemoteComposer/);
  assert.match(source, /submit_prompt:\s*true/);
  assert.match(source, /prompt_text:\s*record\.text/);
  const remoteConfirm = source.match(
    /function confirmRewindRemoteSubmissionFromTranscript\([\s\S]*?\n  \}\n\n  async function submitRewindRemoteComposer/,
  );
  assert.ok(remoteConfirm);
  assert.match(remoteConfirm[0], /if \(record\.preRolloutBranch\) return false/);
  assert.match(
    remoteConfirm[0],
    /return completeRewindRemoteSubmission\(id, record, messages\)/,
    'non-pre-rollout transcript confirmation must use the shared completion boundary',
  );
  const remoteReconcile = source.match(
    /async function reconcileRewindRemoteComposer\([\s\S]*?\n  \}\n\n  function cancelRewindRemoteSubmissionVerification/,
  );
  assert.ok(remoteReconcile, 'remote composer reconciler must be present');
  assert.match(
    remoteReconcile[0],
    /if \(decision === ['"]submitted['"]\) \{\s*return completeRewindRemoteSubmission\(id, record, messages\);\s*\}/,
    'transcript reconcile submission must schedule the same settle refresh as background verification',
  );
  const reconcileClearOnly = remoteReconcile[0].match(
    /if \(decision === ['"]clear-pane['"] \|\| decision === ['"]clear-session['"]\) \{[\s\S]*?\n    \}/,
  );
  assert.ok(reconcileClearOnly, 'pane/session cleanup semantics must remain explicit');
  assert.match(reconcileClearOnly[0], /clearRewindRemoteComposer\(id\)/);
  assert.doesNotMatch(
    reconcileClearOnly[0],
    /completeRewindRemoteSubmission|clearComposerDraft/,
    'pane reuse/session cleanup must not consume a new local draft',
  );
  const remoteSubmit = source.match(
    /async function submitRewindRemoteComposer\([\s\S]*?\n  \}\n\n  async function sendPrompt/,
  );
  assert.ok(remoteSubmit);
  assert.match(
    remoteSubmit[0],
    /if \(record\.preRolloutBranch\)[\s\S]*record\.submissionPending = true/,
  );
  assert.ok(
    source.indexOf('const preRolloutRemote = rewindRemoteComposerRecord(paneId)')
      < source.indexOf('const sessionChanged = pendingDecision'),
    'pre-rollout lineage must be gated before replacing transcript session and DOM',
  );
  assert.match(source, /rewindSupported:\s*false[\s\S]*Claude 当前版本暂不支持安全网页回退/);
});

test('verifies pre-rollout rewind submission without depending on the visible Agent pane', () => {
  const verifier = source.match(
    /function scheduleRewindRemoteSubmissionVerification\([\s\S]*?\n  \}\n\n  function observeNativeComposer/,
  );
  assert.ok(verifier, 'background pre-rollout verification scheduler must be present');
  assert.match(
    verifier[0],
    /\/panes\/['"] \+ encodeURIComponent\(id\)[\s\S]*?\/transcript\?limit=/,
  );
  assert.match(verifier[0], /rewindRemoteReconcileDecision\(record/);
  assert.match(verifier[0], /decision === ['"]submitted['"]/);
  assert.match(verifier[0], /completeRewindRemoteSubmission\(id, record, messages\)/);
  assert.match(verifier[0], /decision === ['"]lineage-mismatch['"]/);
  assert.match(verifier[0], /scheduleNext\(\)/);
  assert.match(verifier[0], /REWIND_REMOTE_VERIFY_ACTIVE_MS/);
  assert.match(verifier[0], /record\.verificationPaused = true/);
  assert.match(verifier[0], /if \(!livePane\) return/);
  assert.match(verifier[0], /rewindFingerprintsConflict\(record\.paneFingerprint, liveFingerprint\)/);
  assert.match(verifier[0], /rewindPaneGenerationConflict\(record\.paneGeneration, liveGeneration\)/);
  assert.match(
    verifier[0],
    /decision === ['"]lineage-mismatch['"][\s\S]*cancelRewindRemoteSubmissionVerification\(id\)/,
  );
  const clearObservation = verifier[0].match(
    /decision === ['"]clear-pane['"] \|\| decision === ['"]clear-session['"][\s\S]*?\n          \}/,
  );
  assert.ok(clearObservation, 'stale-pane cleanup must be explicit');
  assert.doesNotMatch(
    clearObservation[0],
    /clearComposerDraft/,
    'a reused Pane id must never lose its new draft',
  );
  assert.doesNotMatch(verifier[0], /claudeUiIsActive/);
  assert.doesNotMatch(verifier[0], /loadTranscriptQuiet/);
  assert.doesNotMatch(verifier[0], /\/keys/);

  const completion = source.match(
    /function completeRewindRemoteSubmission\([\s\S]*?\n  \}\n\n  function scheduleRewindRemoteSubmissionVerification/,
  );
  assert.ok(completion, 'verified completion must clear the remote lock and pane draft');
  assert.match(completion[0], /reconcileOptimisticJournalFromTranscript/);
  assert.match(completion[0], /clearRewindRemoteComposer\(id\)/);
  assert.match(completion[0], /clearComposerDraft\(id/);
  assert.match(completion[0], /flushPaneDrafts\(\)/);

  assert.match(
    source,
    /remoteToSchedule\.forEach\(record => \{[\s\S]*scheduleRewindRemoteSubmissionVerification\(record\.paneId, record\)/,
  );
  assert.match(
    source,
    /if \(record\.preRolloutBranch\)[\s\S]*persistRewindRemoteComposers\(\);[\s\S]*scheduleRewindRemoteSubmissionVerification\(id, record\)/,
  );
  assert.match(
    source,
    /function clearRewindRemoteComposer\([\s\S]*cancelRewindRemoteSubmissionVerification\(id\)[\s\S]*rewindRemoteComposerByPane\.delete\(id\)/,
  );
  const snapshotRemote = source.match(
    /rewindRemoteComposerByPane\.forEach\([\s\S]*?\n    \}\);[\s\S]*?rewindMenuActiveByPane\.forEach/,
  );
  assert.ok(snapshotRemote, 'snapshot remote-composer reconciliation must be present');
  assert.match(
    snapshotRemote[0],
    /record\.submissionPending \|\| record\.submissionUncertain[\s\S]*record\.recoveryRequired = true;[\s\S]*record\.verificationPaused = true;/,
  );
  assert.match(
    snapshotRemote[0],
    /record\.preRolloutBranch[\s\S]*!record\.verificationPaused[\s\S]*scheduleRewindRemoteSubmissionVerification/,
  );
  const submitBlock = source.match(
    /async function submitRewindRemoteComposer\([\s\S]*?\n  \}\n\n  async function sendPrompt/,
  );
  assert.ok(submitBlock);
  assert.match(
    submitBlock[0],
    /record\.submissionPending[\s\S]*\) return;[\s\S]*record\.submissionPending = true;[\s\S]*await rtFetch\(['"]\/keys['"]/,
    'submission must arm the single-flight lock before the only Enter request',
  );
  assert.match(
    submitBlock[0],
    /if \(definitive\) \{[\s\S]*record\.submitCursor = ['"]{2};[\s\S]*record\.submitUserCursor = ['"]{2};[\s\S]*record\.submitUserCursorArmed = false;/,
    'a definitive rejection must disarm the old transcript receipt',
  );
});

test('keeps optimistic and confirmed user messages on the same card surface', () => {
  assert.match(
    css,
    /\.cl-bubble\.user:is\(\.pending,\.uncertain\)\{[^}]*background:color-mix\([^}]*border-radius:var\(--agent-radius-3\)/,
  );
});

test('shows account Usage bars for Codex and Grok and keeps CTX after the footer model', () => {
  assert.match(source, /function renderHeaderUsage\(/);
  assert.match(source, /function usageToolForBackend\(/);
  assert.match(source, /apiFetch\(['"]\/usage\/['"] \+ tool/);
  assert.doesNotMatch(source, /headerUsageCard\(['"]CTX/);
  assert.match(html, /id=["']ws-sl-model["'][\s\S]*id=["']ws-sl-ctx["'][\s\S]*id=["']ws-sl-cwd["']/);
  assert.match(source, /setText\(herdrClaudeEls\.wsSlCtx, ctx\)/);
  assert.equal(model.usageToolForBackend('codex'), 'codex');
  assert.equal(model.usageToolForBackend('grok'), 'grok');
  assert.equal(model.usageToolForBackend('cursor'), '');
  assert.equal(model.statuslineContextLabel('grok', {
    context_used: 242_069,
    context_total: 500_000,
  }), 'CTX 242K / 500K');
  assert.equal(model.statuslineContextLabel('codex', { context_pct: 37.5 }), 'CTX 37.5%');
  assert.equal(model.statuslineContextLabel('kimi', { context_used: 12_345 }), 'CTX 12K');
  assert.equal(model.statuslineContextLabel('claude', { context_pct: 50 }), '');
  assert.match(source, /data\.ok !== true/);
  assert.match(source, /headerUsageAt = now/);
  assert.match(usageBackendSource, /await asyncio\.to_thread\(/);
  assert.match(usageBackendSource, /tool == ['"]grok['"]/);
  assert.match(grokUsageSource, /billing\?format=credits/);
  assert.doesNotMatch(grokUsageSource, /print\(/);
});

test('puts compact live Codex Usage beside CTX on phones instead of a header row', () => {
  assert.match(
    html,
    /id=["']ws-sl-ctx["'][\s\S]*id=["']ws-sl-usage-sep["'][\s\S]*id=["']ws-sl-usage["'][\s\S]*id=["']ws-sl-cwd["']/,
  );
  assert.equal(model.compactFooterUsageText('codex', [
    { label: '5h', pct: 12 },
    { label: 'Weekly', pct: 25 },
  ], false), '5小时 12% · 本周 25%');
  assert.equal(model.compactFooterUsageText('codex', [], true), 'Usage …');
  assert.equal(model.compactFooterUsageText('codex', [], false), '');
  assert.equal(model.compactFooterUsageText('grok', [
    { label: 'Current week', pct: 25 },
    { label: 'Grok Build', pct: 18 },
  ], false), '本周 25%');
  assert.equal(model.compactFooterUsageText('grok', [
    { label: 'Current week', pct: 25 },
    { label: 'Grok Build', pct: 18 },
  ], false, true), '25%');
  assert.equal(model.compactFooterUsageText('grok', [], true), 'Usage …');
  assert.equal(
    model.formatCtxLabel({ context_used: 348000, context_total: 500000 }, true),
    'CTX 348K/500K',
  );
  assert.equal(
    model.formatCtxLabel({ context_used: 348000, context_total: 500000 }),
    'CTX 348K / 500K',
  );
  const grokWindows = model.parseHeaderUsageWindows([
    'Grok Usage',
    '-----------',
    'Current week',
    '  12% used',
    '  Resets Aug 20, 03:11PM (Asia/Shanghai)',
  ].join('\n'));
  const grokPicked = model.pickHeaderUsageWindows('grok', grokWindows);
  assert.equal(grokPicked.length, 1);
  assert.equal(grokPicked[0].label, 'Current week');
  assert.equal(Number(grokPicked[0].pct), 12);
  assert.match(source, /setText\(herdrClaudeEls\.wsSlUsage, usage\)/);
  assert.match(
    css,
    /@media \(max-width:740px\)[\s\S]*?#claude-panel\.workspace-mode \.cl-header-usage\{\s*display:none !important;/,
  );
  assert.doesNotMatch(
    css,
    /@media \(max-width:740px\)[\s\S]*?\.cl-header-usage,[\s\S]*?display:grid !important;[\s\S]*?grid-row:2 !important/,
  );
});

test('fills the desktop workspace composer and shares the header-tab alignment inset', () => {
  assert.match(css, /--ws-content-inset:\s*10px/);
  assert.doesNotMatch(css, /--ws-content-inset:\s*(?:96|56)px/);
  assert.match(css, /workspace-mode:not\(\.picker-mode\):not\(\.split-mode\) > \.cl-composer\{[^}]*padding-left:var\(--ws-content-inset\)/);
  assert.match(css, /\.ws-identity\{[^}]*align-items:center;/);
  assert.match(css, /desktop-directory-layout\.workspace-mode[^}]*cl-composer-surface\{[^}]*width:100%[^}]*max-width:none/);
  assert.match(css, /workspace-mode:not\(\.picker-mode\):not\(\.split-mode\) \.cl-transcript\{[^}]*padding-left:var\(--ws-content-inset\)/);
  assert.match(css, /workspace-mode:not\(\.picker-mode\):not\(\.split-mode\) \.cl-state-bar\{[^}]*margin-left:var\(--ws-content-inset\)/);
  assert.match(css, /@media \(max-width:740px\)[\s\S]*cl-header-usage[\s\S]*display:none !important/);
  assert.match(css, /\.cl-msg-group\.role-system > \.cl-system-event\{[^}]*grid-column:1 \/ -1 !important/);
});

test('keeps Android and foldable layouts out of the desktop directory rail at browser zoom', () => {
  assert.equal(typeof model.allowsDesktopDirectoryLayout, 'function');
  assert.equal(model.allowsDesktopDirectoryLayout(true, []), true);
  assert.equal(model.allowsDesktopDirectoryLayout(true, ['mobile']), false);
  assert.equal(model.allowsDesktopDirectoryLayout(true, ['phone-wide']), false);
  assert.equal(model.allowsDesktopDirectoryLayout(true, ['fold-open']), false);
  assert.equal(model.allowsDesktopDirectoryLayout(false, []), false);
  assert.match(source, /isHerdrDesktopDirectoryLayout\(\)[\s\S]*?allowsDesktopDirectoryLayout/);
  assert.match(
    css,
    /Class-driven Android fallback[\s\S]*?@media \(min-width:821px\)[\s\S]*?\.app-header-icon svg\{[\s\S]*?stroke:currentColor[\s\S]*?\.app-nav-drawer\{[\s\S]*?width:min\(336px,88%\)[\s\S]*?body\.app-nav-open \.app-nav-drawer\{[\s\S]*?visibility:visible/,
    'wide Android/foldable class detection must include functional header icons and a non-zero drawer',
  );
  assert.match(
    coreSource,
    /function appMobileNavActive\(\)[\s\S]*?appMobileNavQuery\.matches[\s\S]*?appResponsiveChromeClassActive\(\)/,
    'wide class-driven mobile chrome must also activate the navigation click lifecycle',
  );
  assert.match(coreSource, /const mobile = appMobileNavActive\(\)/);
  assert.match(coreSource, /const vertical = appMobileNavActive\(\)/);
});

test('uses one compact mobile workspace chrome and keeps Usage beside footer CTX at wide CSS viewports', () => {
  assert.match(
    css,
    /Class-driven mobile workspace chrome[\s\S]*?html:is\(\.mobile,\.phone-narrow,\.phone-wide,\.fold-open\)[^\{]*\.cl-header-usage[\s\S]*?display:none !important;/,
  );
  assert.match(
    css,
    /Class-driven mobile workspace chrome[\s\S]*?\.ws-composer-footer :is\([\s\S]*?#ws-sl-usage-sep,[\s\S]*?#ws-sl-usage[\s\S]*?display:inline-flex !important;/,
  );
});

test('keeps the resting workspace composer one line taller on desktop and mobile', () => {
  assert.match(css, /--ws-composer-resting-height:\s*49px/);
  assert.match(css, /--ws-composer-mobile-resting-height:\s*67px/);
  assert.match(
    css,
    /workspace-mode:not\(\.picker-mode\):not\(\.split-mode\)[^\{]*\.cl-input-row textarea\{[^}]*min-height:var\(--ws-composer-resting-height,49px\)/,
  );
  assert.match(
    css,
    /:is\(\.mobile,\.phone-narrow,\.phone-wide,\.fold-open\)[^\{]*workspace-mode:not\(\.picker-mode\):not\(\.split-mode\)[^\{]*\.cl-input-row textarea\{[^}]*min-height:var\(--ws-composer-mobile-resting-height,67px\)/,
  );
});

test('treats the Spaces picker as no active Agent while retaining the remembered target', () => {
  assert.equal(typeof model.hasActiveAgentSelection, 'function');
  assert.equal(model.hasActiveAgentSelection({ id: 'pane-4' }, false), true);
  assert.equal(model.hasActiveAgentSelection({ id: 'pane-4' }, true), false);
  assert.equal(model.hasActiveAgentSelection(null, false), false);
  assert.match(source, /if \(!hasActiveAgentSelection\(claudeTarget, claudeForcePicker\)\)/);
  assert.match(coreSource, /classList\.contains\(['"]picker-mode['"]\)[\s\S]*?unselected/);
  assert.match(coreSource, /unselected:\s*['"]未选择['"]/);
  assert.match(coreSource, /['"]cl-split-workspace['"],\s*['"]claude-panel['"]/);
  assert.match(coreSource, /appChromeSyncTimer/);
  assert.match(coreSource, /function scheduleAppChromeSync\([\s\S]*?setTimeout\([\s\S]*?cancelAnimationFrame/);
  assert.match(source, /window\.dispatchEvent\(new CustomEvent\(['"]mini:agent-chrome-sync['"]/);
  assert.match(coreSource, /addEventListener\(['"]mini:agent-chrome-sync['"],\s*syncAppHeader\)/);
});

test('keeps app chrome accessibility sync idempotent under its MutationObserver', () => {
  const helperMatch = coreSource.match(
    /function setAppChromeAttribute\(element, name, value\) \{[\s\S]*?\n  \}/,
  );
  assert.ok(helperMatch);
  const setAttributeIfChanged = vm.runInNewContext('(' + helperMatch[0] + ')');
  const attributes = new Map();
  let writes = 0;
  const element = {
    getAttribute(name) {
      return attributes.has(name) ? attributes.get(name) : null;
    },
    setAttribute(name, value) {
      writes += 1;
      attributes.set(name, String(value));
    },
  };
  assert.equal(setAttributeIfChanged(element, 'role', 'tabpanel'), true);
  assert.equal(setAttributeIfChanged(element, 'role', 'tabpanel'), false);
  assert.equal(setAttributeIfChanged(element, 'aria-hidden', 'false'), true);
  assert.equal(setAttributeIfChanged(element, 'aria-hidden', 'false'), false);
  assert.equal(writes, 2);

  const syncBlock = coreSource.match(
    /function syncAppTabAccessibility\(\) \{[\s\S]*?\n  \}\n\n  function appSplitHeaderContext/,
  );
  assert.ok(syncBlock);
  assert.match(syncBlock[0], /setAppChromeAttribute\(panel, 'role', 'tabpanel'\)/);
  assert.match(syncBlock[0], /setAppChromeAttribute\(panel, 'aria-labelledby', tab\.id\)/);
  assert.match(syncBlock[0], /setAppChromeAttribute\(panel, 'aria-hidden'/);
  assert.doesNotMatch(syncBlock[0], /panel\.setAttribute\(/);
});

test('cache-busts every changed Agent shell asset together', () => {
  assert.match(html, /mini-viewport\.js\?v=20260903-pagescale-v12/);
  assert.match(html, /mini\.css\?v=20260814-android-footer1/);
  assert.match(html, /mini-core\.js\?v=20260903-pagescale-v12/);
  assert.match(html, /mini-agent\.js\?v=20260816-p7-empty1/);
  assert.match(html, /mini-more\.js\?v=20260903-pagescale-v12/);
  assert.match(html, /mini-terminal\.js\?v=20260813-host-switch3/);
});

test('keeps short mobile landscape usable instead of collapsing the transcript', () => {
  assert.match(css, /@media \(orientation:landscape\) and \(max-height:500px\)/);
  assert.match(css, /--ws-composer-mobile-resting-height:\s*44px/);
  assert.match(
    css,
    /orientation:landscape[\s\S]*?max-height:500px[\s\S]*?\.cl-header-usage[\s\S]*?display:none !important/,
  );
  assert.match(
    css,
    /orientation:landscape[\s\S]*?max-height:500px[\s\S]*?\.cl-prev-q-bar[\s\S]*?\.ws-statusline[\s\S]*?display:none !important/,
  );
});

test('compacts the stacked mobile Agent chrome without changing desktop density', () => {
  assert.match(
    css,
    /Mobile Agent top chrome density[\s\S]*?--mobile-compact-hit:calc\(var\(--mobile-touch-size,44px\) - 4px\);[\s\S]*?--app-header-h:var\(--mobile-compact-hit\);[\s\S]*?--ws-mobile-top-hit:var\(--mobile-compact-hit\);/,
  );
  assert.match(
    css,
    /:is\(\.mobile,\.phone-narrow,\.phone-wide\)[^\{]*#claude-panel\.workspace-mode \.cl-status-main\{[^}]*min-height:var\(--ws-mobile-top-hit,40px\) !important;[^}]*padding:0 8px !important;/,
  );
  assert.match(
    css,
    /:is\(\.mobile,\.phone-narrow,\.phone-wide\)[^\{]*#claude-panel\.workspace-mode > \.ws-tabs\{[^}]*height:var\(--ws-mobile-top-hit,40px\) !important;[^}]*min-height:var\(--ws-mobile-top-hit,40px\) !important;/,
  );
  assert.match(
    css,
    /:is\(\.mobile,\.phone-narrow,\.phone-wide\)[^\{]*#claude-panel\.workspace-mode \.cl-prev-q-bar\{[^}]*padding:2px 8px !important;/,
  );
  assert.match(
    css,
    /:is\(\.mobile,\.phone-narrow,\.phone-wide\)[^\{]*#claude-panel\.workspace-mode \.cl-prev-question\{[^}]*min-height:var\(--ws-mobile-top-hit,40px\) !important;[^}]*max-height:var\(--ws-mobile-top-hit,40px\) !important;/,
  );
  assert.match(css, /html\[data-agent-ui="v2"\]\{[\s\S]*?--app-header-h:60px;/);
  assert.match(css, /#claude-panel\.workspace-mode \.cl-status-main\{[^}]*min-height:44px;[^}]*padding:5px 10px;/);
  assert.match(css, /\.ws-tabs\{[^}]*height:38px;[^}]*padding:4px 10px 0;/);
  assert.match(css, /\.cl-prev-q-bar\{[^}]*padding:4px 10px 6px;/);
});

test('keeps the phone footer focused on fully readable model and CTX', () => {
  assert.match(
    css,
    /@media \(max-width:740px\)[\s\S]*?#ws-sl-location-sep[\s\S]*?#ws-sl-cwd[\s\S]*?#ws-sl-session-sep[\s\S]*?#ws-sl-session[\s\S]*?display:none !important/,
  );
  assert.match(
    css,
    /@media \(max-width:740px\)[\s\S]*?#ws-sl-model[\s\S]*?#ws-sl-ctx[\s\S]*?text-overflow:clip !important/,
  );
  assert.match(
    css,
    /@media \(max-width:740px\)[\s\S]*?#ws-sl-model[\s\S]*?#ws-sl-ctx[\s\S]*?#ws-sl-usage[\s\S]*?overflow:hidden !important/,
  );
  assert.match(
    css,
    /html:is\(\.mobile,\.phone-narrow,\.phone-wide,\.fold-open\)[\s\S]*?\.ws-composer-footer \.cl-composer-meta\{[\s\S]*?max-width:30% !important/,
  );
  assert.match(source, /root\.setAttribute\(['"]aria-label['"],\s*fullStatus/);
});

test('hides unavailable mobile Usage without hiding live account Usage', () => {
  assert.match(source, /root\.classList\.toggle\(['"]is-unavailable['"],\s*!items\.length\)/);
  assert.match(
    css,
    /\.cl-header-usage\.is-unavailable:not\(\.loading\)\{\s*display:none !important;/,
  );
});

test('shrinks mobile composer tools by about 20 percent and keeps state rings on the visual surface', () => {
  assert.match(css, /--ws-composer-tool-hit:\s*36px/);
  assert.match(css, /--ws-composer-tool-visual:\s*28px/);
  assert.match(css, /--ws-composer-tool-gap:\s*1\.5px/);
  assert.match(css, /--ws-composer-tool-icon:\s*14px/);
  const compactActions = [...css.matchAll(
    /#claude-panel\.workspace-mode:not\(\.picker-mode\):not\(\.split-mode\) \.cl-actions\.cl-actions-icons\{([^}]*)\}/g,
  )].map(match => match[1]).find(block => block.includes('--ws-composer-tool-gap')) || '';
  assert.match(compactActions, /gap:var\(--ws-composer-tool-gap\)/);
  assert.match(compactActions, /height:var\(--ws-composer-tool-hit\)/);
  assert.match(
    css,
    /\.cl-actions\.cl-actions-icons > :is\(label\.cl-ico-btn,button\.cl-ico-btn\)\{[^}]*width:var\(--ws-composer-tool-hit\) !important;[^}]*flex:0 0 var\(--ws-composer-tool-hit\) !important;/,
  );
  assert.match(
    css,
    /\.cl-actions\.cl-actions-icons > \.cl-ico-btn::before\{[^}]*width:var\(--ws-composer-tool-visual\)[^}]*height:var\(--ws-composer-tool-visual\)/,
  );
  assert.match(
    css,
    /\.cl-actions\.cl-actions-icons > \.cl-ico-btn:focus-visible\{[^}]*outline:none !important/,
  );
  assert.match(
    css,
    /\.cl-actions\.cl-actions-icons > \.cl-ico-btn:focus-visible::before\{[^}]*box-shadow:0 0 0 2px var\(--agent-sage-strong\)/,
  );
  assert.match(css, /\.queue-btn\.has-items::before/);
  assert.match(css, /\.expand-input-btn:is\(\.on,\[aria-pressed=["']true["']\]\)::before/);
  assert.match(css, /:is\(\.esc-btn,\.interrupt-btn\)\.confirm::before/);
  assert.match(
    css,
    /data-remote-codex-theme=["']kaku-light-day["'][\s\S]*?\.cl-actions\.cl-actions-icons > \.cl-ico-btn\{[^}]*background:transparent !important;[^}]*border-color:transparent !important;/,
  );
  assert.match(html, /id=["']cl-paste-btn["'][^>]*hidden/);
  assert.match(css, /#cl-paste-btn\[hidden\]\{display:none !important;\}/);
  const requiredWidth = (6 * 36) + (5 * 1.5) + (2 * 4);
  assert.equal(requiredWidth, 231.5);
  assert.ok([375, 390].every(viewport => requiredWidth <= viewport));
});

test('maps every Settings theme into the Agent palette without stale colors', () => {
  const agentThemeVariables = classicFunction(moreSource, 'agentThemeVariables');
  const mapped = agentThemeVariables({
    '--bg': '#010203',
    '--surface': '#111213',
    '--card': '#212223',
    '--border': '#313233',
    '--text': '#f1f2f3',
    '--sub': '#a1a2a3',
    '--green': '#00aa66',
    '--blue': '#2288ee',
    '--purple': '#8855cc',
    '--red': '#dd4455',
    '--yellow': '#eebb33',
  });
  assert.equal(mapped['--agent-canvas'], '#010203');
  assert.equal(mapped['--agent-surface'], '#111213');
  assert.equal(mapped['--agent-raised'], '#212223');
  assert.equal(mapped['--agent-text'], '#f1f2f3');
  assert.equal(mapped['--agent-sage'], '#00aa66');
  assert.equal(mapped['--agent-blue'], '#2288ee');
  assert.equal(mapped['--agent-purple'], '#8855cc');
  assert.equal(mapped['--agent-danger'], '#dd4455');
  assert.equal(mapped['--agent-amber'], '#eebb33');
  const kakuMapped = agentThemeVariables({
    '--bg': '#FFFCF0',
    '--surface': '#F2F0EB',
    '--card': '#FFFCF0',
    '--border': '#B8B7AD',
    '--text': '#100F0F',
    '--sub': '#575653',
    '--green': '#66800B',
    '--blue': '#205EA6',
    '--cyan': '#24837B',
    '--purple': '#A02F6F',
    '--red': '#AF3029',
    '--yellow': '#AD8301',
  }, 'kaku-light-day');
  assert.equal(kakuMapped['--agent-sage-strong'], '#5C7508');
  assert.equal(kakuMapped['--agent-cyan'], '#1F766F');
  assert.equal(kakuMapped['--agent-amber'], '#8F6A00');
  assert.equal(kakuMapped['--agent-code-accent'], '#1F766F');
  assert.match(moreSource, /Object\.entries\(agentThemeVariables\(preset\.css, resolved\)\)/);
  for (const theme of ['termius-green', 'popular-2025-tokyo-night', 'kaku-light-day', 'grok-dark-knight']) {
    const block = moreSource.slice(moreSource.indexOf(`'${theme}':`), moreSource.indexOf('termTheme:', moreSource.indexOf(`'${theme}':`)));
    assert.match(block, /'--purple':/);
  }
});

test('uses the native Kaku Light palette across the app, Agent UI, and xterm', () => {
  const kakuStart = moreSource.indexOf("'kaku-light-day':");
  const kakuEnd = moreSource.indexOf("'grok-dark-knight':", kakuStart);
  const kaku = moreSource.slice(kakuStart, kakuEnd);
  assert.match(kaku, /'--bg': '#FFFCF0'/);
  assert.match(kaku, /'--surface': '#F2F0EB'/);
  assert.match(kaku, /'--text': '#100F0F'/);
  assert.match(kaku, /'--cyan': '#24837B'/);
  assert.match(kaku, /background:'#FFFCF0', foreground:'#100F0F', cursor:'#343331'/);
  assert.match(kaku, /selectionBackground:'#E8E6DB'/);
  assert.match(kaku, /black:'#100F0F', red:'#AF3029', green:'#66800B', yellow:'#AD8301'/);
  assert.match(kaku, /blue:'#205EA6', magenta:'#A02F6F', cyan:'#24837B', white:'#575653'/);
  assert.doesNotMatch(kaku, /#575279|#907aa9|Rosé Pine Dawn/i);

  assert.match(
    moreSource,
    /'--agent-cyan': kakuText \? '#1F766F' : \(colors\['--cyan'\] \|\| colors\['--green'\]\)/,
  );

  assert.match(
    css,
    /data-remote-codex-theme="kaku-light-day"[^}]*\.rd-space\.is-selected \.rd-space-name\{\s*color:#CDD6F4;/,
  );
  assert.match(
    css,
    /data-remote-codex-theme="kaku-light-day"[^}]*\.rd-space\.is-selected \.rd-space-branch\{\s*color:#CBA6F7;/,
  );
  assert.doesNotMatch(
    css,
    /\.rd-space\.is-selected :is\(\.rd-space-name,\.rd-space-branch\)\{\s*color:inherit;/,
  );
  assert.match(
    moreSource,
    /'--agent-code-accent': kakuText \? '#1F766F' : \(colors\['--cyan'\] \|\| colors\['--green'\]\)/,
  );
  assert.match(moreSource, /window\.STYLE_PRESETS = STYLE_PRESETS/);
  assert.match(moreSource, /window\.FONT_PRESETS = FONT_PRESETS/);
  assert.match(moreSource, /DISPLAY_FONT_KEY = ['"]mini_display_font['"]/);
  assert.match(moreSource, /function applyDisplayFont\(/);
  assert.match(moreSource, /MiniMapleCN/);
  assert.match(moreSource, /MiniSarasaMono/);
  assert.match(moreSource, /preloadDisplayFontFamilies/);
  assert.doesNotMatch(moreSource, /fontsapi\.zeoseven\.com|cdn\.jsdelivr\.net\/npm\/@fontsource/);
  assert.match(moreSource, /requested === ['"]wenkai['"] \|\| requested === ['"]jetbrains['"]/);
  assert.match(css, /MiniMapleCN/);
  assert.match(css, /\/mini-assets\/fonts\/MapleMono-CN-Regular\.woff2/);
  assert.match(css, /\/mini-assets\/fonts\/SarasaMonoSC-Regular\.woff2/);
  assert.match(css, /html\[data-mini-font="maple"\]/);
  assert.match(html, /data-font=["']default["']/);
  assert.match(html, /data-font=["']maple["']/);
  assert.match(html, /data-font=["']sarasa["']/);
  assert.match(html, /font-live-preview/);
  assert.match(html, /font-live-sample/);
  assert.match(html, /font-live-fp/);
  assert.match(moreSource, /measurePreviewWidth/);
  assert.match(moreSource, /实际字体/);
  assert.match(css, /--mini-font-ui:/);
  assert.match(css, /--mini-font-mono:/);
  assert.match(css, /\.font-item\{/);
  assert.match(moreSource, /window\.displayStyleId = resolved/);
  assert.match(moreSource, /window\.getMiniDisplayStylePreset = \(\) =>/);
  assert.match(terminalSource, /window\.getMiniDisplayStylePreset\(\)/);
  assert.match(css, /--agent-canvas:#FFFCF0/);
  assert.match(css, /--agent-text:#100F0F/);
  assert.match(css, /--agent-cyan:#1F766F/);
  assert.match(css, /\.cl-file-ref,[\s\S]*?\.cl-link-text\{[\s\S]*?color:var\(--agent-cyan/);
  assert.match(html, /Kaku Light 暖白纸面，黑墨正文，青绿链接与克制蓝色交互/);
});

test('keeps enabled message copy actions visibly interactive across themes and mobile', () => {
  const normalCopy = css.match(
    /html\[data-agent-ui="v2"\] #claude-panel:not\(\.picker-mode\):not\(\.split-mode\) \.cl-copy-msg\{([^}]*)\}/,
  )?.[1] || '';
  const userCopy = css.match(
    /html\[data-agent-ui="v2"\] #claude-panel:not\(\.picker-mode\):not\(\.split-mode\) \.cl-msg-group\.role-user \.cl-copy-msg\{([^}]*)\}/,
  )?.[1] || '';
  const splitCopy = css.match(
    /html\[data-agent-ui="v2"\] #claude-panel\.split-mode \.cl-split-transcript \.cl-copy-msg\{([^}]*)\}/,
  )?.[1] || '';

  assert.match(normalCopy, /color:var\(--agent-muted\)/);
  assert.match(normalCopy, /opacity:1/);
  assert.match(userCopy, /color:var\(--agent-muted\)/);
  assert.match(splitCopy, /color:var\(--agent-muted\)/);
  assert.match(splitCopy, /opacity:1/);
  const lowOpacityOverrides = [
    ...css.matchAll(/([^{}]*data-agent-ui="v2"[^{}]*\.cl-copy-msg[^{}]*)\{([^}]*)\}/g),
  ]
    .filter(([, , declarations]) => /opacity:\.(?:4[0-9]|5[0-9])(?:\s*!important)?/.test(declarations))
    .map(([, selector]) => selector.trim());
  assert.deepEqual(
    lowOpacityOverrides,
    [],
    `enabled copy actions must not use disabled-looking opacity: ${lowOpacityOverrides.join(', ')}`,
  );
});

test('uses accessible mobile targets and avoids duplicated directory safe area', () => {
  assert.doesNotMatch(css, /html\.mobile #cl-picker\.rd-directory,[\s\S]*?--rd-touch-size:32px/);
  assert.match(css, /html\.mobile #cl-picker\.rd-directory,[\s\S]*?--rd-touch-size:44px/);
  assert.match(
    css,
    /:is\(\.mobile,\.phone-narrow,\.phone-wide,\.fold-open\)[\s\S]*?\.cl-activity-toggle[\s\S]*?min-height:44px !important/,
  );
  assert.match(
    css,
    /:is\(\.mobile,\.phone-narrow,\.phone-wide,\.fold-open\)[\s\S]*?\.cl-copy-msg[\s\S]*?height:44px !important/,
  );
  assert.match(css, /\.cl-prompt-body input\[type=text\][\s\S]*?min-height:44px/);
  assert.match(css, /\.cl-prompt-(?:cancel|ok)[\s\S]*?min-height:44px/);
  assert.match(
    css,
    /#cl-picker\.rd-directory\{[\s\S]*?padding-bottom:calc\(8px \+ var\(--sab,0px\)\) !important/,
  );
});

test('compacts phone composer information on both iOS and Android', () => {
  assert.match(
    css,
    /html:is\(\.mobile,\.phone-narrow,\.phone-wide\)[^\{]*\.ws-composer-footer\{[^}]*min-height:28px !important;[^}]*padding-bottom:1px !important;/,
  );
  assert.match(
    css,
    /html:is\(\.mobile,\.phone-narrow,\.phone-wide\)[^\{]*#ws-sl-model\[role="button"\]\{[^}]*min-height:24px !important;/,
  );
  assert.match(
    css,
    /html:is\(\.mobile,\.phone-narrow,\.phone-wide,\.fold-open\)[^\{]*\.ws-composer-footer,[\s\S]*?#ws-sl-model\[role="button"\]\{\s*min-height:var\(--rd-touch-size,44px\) !important;/,
  );
});

test('moves the normal mobile immersive action into More without losing its exit control', () => {
  assert.match(html, /data-ws-agent-proxy=["']cl-immersive-toggle["'][^>]*>沉浸阅读<\/button>/);
  assert.match(
    css,
    /#claude-panel\.workspace-mode:not\(\.immersive-mode\) \.cl-immersive-toggle\{\s*display:none !important/,
  );
});

test('stages oversized UTF-8 prompts and preserves actionable API validation errors', async () => {
  assert.equal(model.utf8ByteLength('abc'), 3);
  assert.equal(model.utf8ByteLength('中'), 3);
  assert.equal(model.promptPayloadNeedsStaging('a'.repeat(64 * 1024)), false);
  assert.equal(model.promptPayloadNeedsStaging('中'.repeat((64 * 1024 / 3) + 1)), true);

  const original = 'DEBUG line\n'.repeat(7000);
  let uploaded = null;
  const prepared = await model.preparePromptPayload(original, async (text, filename) => {
    uploaded = { text, filename };
    return {
      name: filename,
      rel_path: 'prompt-artifacts/' + filename,
      abs_path: '/Users/dev/Library/Application Support/remote-code/prompt-artifacts/' + filename,
    };
  });
  assert.equal(uploaded.text, original);
  assert.match(uploaded.filename, /^mini-prompt-\d{14}-[a-z0-9]+\.txt$/);
  assert.equal(prepared.staged, true);
  assert.equal(prepared.originalBytes, model.utf8ByteLength(original));
  assert.equal(prepared.cleanupPath, 'prompt-artifacts/' + uploaded.filename);
  assert.match(prepared.payload, /超出 64 KiB/);
  assert.match(prepared.payload, /prompt-artifacts\/mini-prompt-/);
  assert.ok(model.utf8ByteLength(prepared.payload) <= 64 * 1024);

  const short = await model.preparePromptPayload('hello', async () => {
    throw new Error('short prompt must not upload');
  });
  assert.deepEqual(plain(short), {
    payload: 'hello',
    staged: false,
    path: '',
    originalBytes: 5,
  });

  const removed = [];
  assert.equal(typeof model.discardStagedPromptPayload, 'function');
  assert.equal(await model.discardStagedPromptPayload(prepared, async path => {
    removed.push(path);
  }), true);
  assert.deepEqual(removed, [prepared.cleanupPath]);
  assert.equal(await model.discardStagedPromptPayload(short, async () => {
    throw new Error('short prompt must not be removed');
  }), false);
  assert.equal(await model.discardStagedPromptPayload({
    staged: true,
    cleanupPath: '../prompt-artifacts/mini-prompt-20260731000000-unsafe.txt',
  }, async () => {
    throw new Error('unsafe path must not be removed');
  }), false);
  assert.equal(await model.discardStagedPromptPayload(prepared, async () => {
    throw new Error('best-effort cleanup failure');
  }), false);

  const mismatched = await model.preparePromptPayload(original, async (_text, filename) => ({
    name: 'different.txt',
    rel_path: 'prompt-artifacts/' + filename,
    abs_path: '/Users/dev/Library/Application Support/remote-code/prompt-artifacts/' + filename,
  }));
  assert.equal(mismatched.cleanupPath, '');

  const detail = model.apiErrorDetail({
    detail: [{
      type: 'string_too_long',
      loc: ['body', 'text'],
      msg: 'String should have at most 65536 characters',
      input: original,
    }],
  });
  assert.equal(detail.code, 'string_too_long');
  assert.equal(detail.message, '发送内容超过服务允许的长度');
  assert.doesNotMatch(detail.message, /DEBUG line/);

  const sendSource = source.match(/async function sendPrompt\(\) \{[\s\S]*?\n  \}/);
  assert.ok(sendSource);
  assert.ok(
    sendSource[0].indexOf('await preparePromptPayload(')
      < sendSource[0].indexOf('clearComposerDraft(sentPaneId'),
    'oversized prompt staging must finish before the composer is cleared',
  );
  assert.match(
    sendSource[0],
    /if \(definitiveFailure\)[\s\S]*await discardStagedPromptPayload\(preparedPayload, removeStagedPromptFile\)/,
  );

  const submitQueueSource = source.match(/async function submitQueue\(mode\) \{[\s\S]*?\n  \}/);
  const simpleQueueSource = source.match(/async function enqueueComposerAsSimpleTask\(\) \{[\s\S]*?\n  \}/);
  assert.ok(submitQueueSource);
  assert.ok(simpleQueueSource);
  assert.match(
    submitQueueSource[0],
    /!queueRequestStarted \|\| isDefinitiveSendFailure\(e\)[\s\S]*discardStagedPromptPayloads/,
  );
  assert.match(
    simpleQueueSource[0],
    /!queueRequestStarted \|\| isDefinitiveSendFailure\(error\)[\s\S]*discardStagedPromptPayload/,
  );
});

test('toggles the full Agent immersive surface from both direct and mobile proxy clicks', () => {
  const dom = new JSDOM(`<!doctype html>
    <html>
      <body>
        <nav class="tabs"></nav>
        <main id="claude-panel" class="workspace-mode">
          <section class="cl-transcript"></section>
          <section class="cl-composer"></section>
          <button id="cl-immersive-toggle" aria-pressed="false" aria-label="进入沉浸式阅读">⛶</button>
        </main>
        <button id="immersive-proxy">沉浸阅读</button>
      </body>
    </html>`);
  const { document } = dom.window;
  const root = document.documentElement;
  const panel = document.getElementById('claude-panel');
  const toggle = document.getElementById('cl-immersive-toggle');
  const proxy = document.getElementById('immersive-proxy');
  let immersive = false;

  assert.equal(typeof model.applyImmersiveUiState, 'function');
  assert.equal(typeof model.bindImmersiveToggle, 'function');
  assert.equal(typeof model.bindImmersiveEscape, 'function');
  model.bindImmersiveToggle(toggle, () => immersive, next => {
    immersive = model.applyImmersiveUiState(panel, toggle, root, next);
  });
  model.bindImmersiveEscape(document, () => immersive, next => {
    immersive = model.applyImmersiveUiState(panel, toggle, root, next);
  });
  proxy.addEventListener('click', () => toggle.click());

  toggle.click();
  assert.equal(immersive, true);
  assert.equal(panel.classList.contains('immersive-mode'), true);
  assert.equal(root.classList.contains('agent-immersive-mode'), true);
  assert.equal(toggle.getAttribute('aria-pressed'), 'true');
  assert.equal(toggle.getAttribute('aria-label'), '退出沉浸式阅读');
  assert.equal(toggle.textContent, '×');

  toggle.click();
  assert.equal(immersive, false);
  assert.equal(panel.classList.contains('immersive-mode'), false);
  assert.equal(root.classList.contains('agent-immersive-mode'), false);
  assert.equal(toggle.getAttribute('aria-pressed'), 'false');
  assert.equal(toggle.getAttribute('aria-label'), '进入沉浸式阅读');
  assert.equal(toggle.textContent, '⛶');

  proxy.click();
  assert.equal(immersive, true);
  assert.equal(panel.classList.contains('immersive-mode'), true);
  assert.equal(root.classList.contains('agent-immersive-mode'), true);

  const escape = new dom.window.KeyboardEvent('keydown', {
    key: 'Escape',
    bubbles: true,
    cancelable: true,
  });
  document.dispatchEvent(escape);
  assert.equal(escape.defaultPrevented, true);
  assert.equal(immersive, false);
  assert.equal(panel.classList.contains('immersive-mode'), false);
  assert.equal(root.classList.contains('agent-immersive-mode'), false);

  panel.classList.add('picker-mode');
  immersive = model.applyImmersiveUiState(panel, toggle, root, true);
  assert.equal(immersive, false);
  assert.equal(panel.classList.contains('immersive-mode'), false);
  assert.equal(root.classList.contains('agent-immersive-mode'), false);

  assert.match(
    css,
    /agent-immersive-mode[\s\S]*?#claude-panel\.panel\.active\{[\s\S]*?top:0 !important;[\s\S]*?bottom:0 !important/,
  );
  assert.match(
    css,
    /agent-immersive-mode\[data-agent-ui="v2"\][^\{]*desktop-directory-layout\.immersive-mode\{[^}]*grid-template-columns:minmax\(0,1fr\) !important/,
  );
  assert.match(
    css,
    /desktop-directory-layout\.immersive-mode > #cl-body,[\s\S]*?desktop-directory-layout\.immersive-mode > \.cl-composer\{[^}]*grid-column:1 !important/,
  );
  assert.match(
    css,
    /agent-immersive-mode[\s\S]*?:is\(#app-header,#app-nav-drawer,#app-nav-scrim,\.tabs\)[\s\S]*?display:none !important/,
  );
  assert.doesNotMatch(
    css,
    /#claude-panel\.immersive-mode[\s\S]{0,260}\.cl-composer[\s\S]{0,80}display:none !important/,
  );
  assert.match(source, /if \(on && herdrImmersiveMode\) setHerdrImmersiveMode\(false\)/);
  assert.match(coreSource, /function closeAgentImmersiveMode\([\s\S]*?__setHerdrImmersiveMode\(false\)/);
  assert.match(coreSource, /function tryCloseTransientUI\(\) \{\s*if \(closeAgentImmersiveMode\(\)\) return true;/);
});

test('keeps the Phase 4 composer footer and completion contracts', () => {
  assert.match(html, /class=["']ws-composer-footer["']/);
  assert.match(html, /id=["']ws-sl-model["'][^>]+aria-controls=["']cl-hud["']/);
  for (const id of [
    'cl-hud',
    'cl-composer-meta',
    'cl-composer-ctx',
    'cl-composer-model',
    'cl-composer-shortcut',
    'cl-composer-queue-summary',
    'cl-cmd-popup',
  ]) {
    assert.match(html, new RegExp(`id=["']${id}["']`));
  }
  assert.match(source, /FILE_COMPLETION_TTL_MS = 30 \* 1000/);
  assert.match(source, /apiFetch\('\/ls\?path=' \+ encodeURIComponent\(key\)\)/);
  assert.match(source, /function activatePopupItem\(/);
  assert.match(
    source,
    /rememberSentPrompt\([\s\S]*?sentPaneId,[\s\S]*?preparedPayload\.staged \? optimisticDisplayText : displayText/,
  );
  assert.match(source, /promptHistoryByPane = new Map\(\)/);
  assert.match(source, /if \(active && start !== input\.value\.length\)/);
  assert.match(source, /if \(requestSeq !== fileCompletionRequestSeq\) return;/);
  assert.match(css, /\.cl-hud\.hud-expanded:not\(\[hidden\]\)/);
  assert.match(css, /html\.keyboard-open[^\n]+\.ws-composer-footer/);
});

test('shows Codex Fast only when the authoritative HUD tier enables it', () => {
  assert.equal(
    model.formatModelLabel({
      model_alias: 'gpt-5.6-sol ultra',
      fast_mode: true,
    }, 'codex'),
    'gpt-5.6-sol ultra fast',
  );
  assert.equal(
    model.formatModelLabel({
      model_alias: 'gpt-5.6-sol ultra',
      fast_mode: false,
    }, 'codex'),
    'gpt-5.6-sol ultra',
  );
  assert.equal(
    model.formatModelLabel({
      model_alias: 'Grok 4.5',
      fast_mode: true,
    }, 'grok'),
    'Grok 4.5',
    'Grok has no authoritative Fast tier and must not inherit Codex semantics',
  );
});

test('clamps Agent composer dragging and keyboard resizing to the expand preset', () => {
  assert.equal(typeof model.clampComposerResizeHeight, 'function');
  assert.equal(typeof model.composerDragResizeHeight, 'function');
  assert.equal(typeof model.composerKeyboardResizeHeight, 'function');
  assert.equal(model.clampComposerResizeHeight(120, 49, 280), 120);
  assert.equal(model.clampComposerResizeHeight(-10, 49, 280), 49);
  assert.equal(model.clampComposerResizeHeight(999, 49, 280), 280);
  assert.equal(model.composerDragResizeHeight(120, 500, 420, 49, 280), 200);
  assert.equal(model.composerDragResizeHeight(120, 500, 460, 49, 280, 0.5), 200);
  assert.equal(model.composerDragResizeHeight(120, 500, 800, 49, 280), 49);
  assert.equal(model.composerDragResizeHeight(120, 500, 0, 49, 280), 280);
  assert.equal(model.composerKeyboardResizeHeight(120, 'ArrowUp', 49, 280, 16), 136);
  assert.equal(model.composerKeyboardResizeHeight(120, 'ArrowDown', 49, 280, 16), 104);
  assert.equal(model.composerKeyboardResizeHeight(120, 'Home', 49, 280, 16), 49);
  assert.equal(model.composerKeyboardResizeHeight(120, 'End', 49, 280, 16), 280);
  assert.equal(model.composerKeyboardResizeHeight(279, 'ArrowUp', 49, 280, 16), 280);
  assert.equal(model.composerKeyboardResizeHeight(120, 'Enter', 49, 280, 16), null);
});

test('keeps composer drag resizing desktop-only and preserves the mobile expand button', () => {
  assert.match(
    html,
    /id=["']cl-composer-resizer["'][^>]*role=["']separator["'][^>]*aria-orientation=["']horizontal["']/,
  );
  assert.match(
    css,
    /\.cl-composer-resizer\{[^}]*cursor:row-resize;[^}]*touch-action:none;/,
  );
  assert.match(
    css,
    /html:is\(\.mobile,\.phone-narrow,\.phone-wide,\.fold-open\)[^}]*\.cl-composer-resizer\{[^}]*display:none !important;[^}]*pointer-events:none;/,
  );
  assert.match(
    css,
    /\.cl-composer\.input-resized[^\{]*\.cl-input-row textarea\{[^}]*--cl-input-resized-height/,
  );
  assert.match(
    css,
    /html:not\(\.keyboard-open\):is\(\.mobile,\.phone-narrow,\.phone-wide,\.fold-open\)[^\{]*\.cl-composer\.input-expanded[^\{]*textarea\{[^}]*min-height:min\(260px,44vh\) !important;[^}]*max-height:50vh !important;/,
  );
  assert.match(source, /function measureComposerResizeBounds\([\s\S]*?classList\.add\('input-expanded'\)/);
  assert.match(source, /function bindComposerResizer\([\s\S]*?setPointerCapture/);
  assert.equal(typeof model.allowsComposerManualResize, 'function');
  assert.equal(model.allowsComposerManualResize([]), true);
  assert.equal(model.allowsComposerManualResize(['desktop']), true);
  for (const mobileClass of ['mobile', 'phone-narrow', 'phone-wide', 'fold-open']) {
    assert.equal(model.allowsComposerManualResize([mobileClass]), false, mobileClass);
  }
  assert.match(
    source,
    /resizer\.addEventListener\('pointerdown',[\s\S]*?allowsComposerManualResize\([\s\S]*?document\.documentElement\.classList/,
  );
  assert.match(source, /function setComposerInputExpanded\([\s\S]*?input-expanded/);
  assert.match(source, /expandInput\.addEventListener\('click'[\s\S]*?setComposerInputExpanded/);
  assert.match(
    source,
    /composerRequestedResizeHeight[\s\S]*?applyComposerResizeHeight\(requestedHeight, bounds, \{ rememberRequested: false \}\)/,
  );
  assert.match(source, /panel:\s*document\.getElementById\('claude-panel'\)/);
  assert.match(source, /attributeFilter:\s*\['class', 'data-agent-ui'\]/);
  assert.match(source, /rootClassObserver\.observe\(document\.body/);
  assert.match(source, /rootClassObserver\.observe\(herdrClaudeEls\.panel/);
  assert.match(source, /syncGeometry\(\);\s*setTimeout\(syncGeometry, 0\);/);
});

test('native same-session undo invalidates even an empty transcript response', () => {
  assert.equal(model.nativeHistoryChanged('opencode:{}', 'opencode:{"messageID":"u1"}'), true);
  assert.equal(model.nativeHistoryChanged('opencode:{}', 'opencode:{}'), false);
  assert.equal(model.nativeHistoryChanged('', 'opencode:{}'), false);
  assert.equal(model.nativeHistoryChanged('kimi:none', 'kimi:undo:123:10:1'), true);
  assert.equal(model.nativeHistoryChanged('grok:none', 'grok:rewind:event-1'), true);
  assert.match(source, /const sessionChanged[\s\S]*nativeHistoryChanged\(transcriptHistoryRevision, responseHistoryRevision\)/);
});

test('recognizes live Grok radio approval and Kimi undo chooser', () => {
  const grok = model.terminalChoiceSnapshot('┃ Rewind conversation to task?\n┃ y   (●) Yes\n┃ a   (○) Yes, and do not ask again\n┃ n   (○) No\nShift+Tab:mode │ Ctrl+.:shortcuts');
  assert.equal(grok.genericActive, true);
  assert.equal(grok.options.length, 3);
  assert.equal(grok.options[grok.selectedIndex].label, 'Yes');
  const kimi = model.terminalChoiceSnapshot('Select messages to undo\n↑↓ navigate · Enter select · Esc cancel\n  first task\n  second task\n❯ third task\nNever Ask K3\ncontext: 3%');
  assert.equal(kimi.genericActive, true);
  assert.equal(kimi.options[kimi.selectedIndex].label, 'third task');
  assert.equal(model.terminalChoiceSnapshot('ordinary output\n> user draft').genericActive, false);
  const example = 'Here is a radio-button example:\n(●) Yes\n(○) No\nThis is only documentation.\n› Ask Codex to do anything';
  assert.equal(model.terminalChoiceSnapshot(example).genericActive, false);
});

test('transcript history keeps a bounded window in either direction', () => {
  const rows = Array.from({length: 1200}, (_, index) => ({id: String(index)}));
  const older = model.boundedTranscriptWindow(rows, true);
  const latest = model.boundedTranscriptWindow(rows, false);
  assert.equal(older.length, 800);
  assert.equal(latest.length, 800);
  assert.equal(older[0].id, '0');
  assert.equal(latest[0].id, '400');
  assert.equal(latest[799].id, '1199');
});


test('native draft actions preserve local text and scope recovered drafts to their pane', () => {
  const {window} = new JSDOM('<div id="cl-native-draft"><pre></pre></div>');
  const map = new Map(); let renders = 0;
  const context = { savedNativeDraftsByPane:new Map(), renderSavedNativeDrafts(){}, nativeDraftByPane: map, claudeTarget: {id:'p1'}, syncRewindComposerUi(){renders++;},
    NATIVE_COMPOSER_PROOF_BACKENDS: ['codex', 'grok', 'kimi', 'opencode'], composerBlockDismissedByPane: new Map([['p2', true]]) };
  vm.runInNewContext(classicFunction(source, 'isCorePane') + classicFunction(source, 'nativeComposerBlocked') + classicFunction(source, 'observeNativeComposer') + `
    observeNativeComposer('p2', {backend:'grok',status:'idle',content:{composer:{state:'draft',text:'native text'},revision:4,screen_token:'token'}});
  `, context);
  assert.equal(map.get('p2').text, 'native text');
  assert.equal(renders, 0);
  assert.equal(context.composerBlockDismissedByPane.has('p2'), false);
  vm.runInNewContext(`observeNativeComposer('p2', {backend:'grok',status:'idle',content:{composer:{state:'empty'}}});`, context);
  assert.equal(map.size, 0);
  window.close();
});

test('styled native menus retain highlight without interpreting terminal text as HTML', () => {
  const {window} = new JSDOM('<pre id="preview"></pre>');
  const preview = window.document.querySelector('pre');
  vm.runInNewContext(classicFunction(source, 'renderStyledChoicePreview') + '\nrenderStyledChoicePreview(input);', {
    document: window.document, herdrClaudeEls:{escPreviewText:preview},
    input:'\x1b[48;2;20;40;60m<img src=x onerror=alert(1)>\x1b[0m',
  });
  assert.equal(preview.querySelector('img'), null);
  assert.equal(preview.textContent, '<img src=x onerror=alert(1)>');
  assert.equal(preview.firstChild.firstChild.style.backgroundColor, 'rgb(20, 40, 60)');
  assert.equal(preview.firstChild.style.display, 'block');
  assert.equal(preview.style.whiteSpace, 'pre-wrap');
  window.close();
});

test('worktree failures explain repository boundaries and collisions', () => {
  const message = classicFunction(source, 'worktreeFailureMessage');
  assert.match(message(new Error('selected Workspace is not an owned repository checkout')), /具体项目/);
  assert.match(message(new Error('branch already exists')), /打开已有/);
  assert.match(message(new Error('outcome is unknown')), /核对/);
});

test('Grok native rewind with bullet highlight opens the live menu surface', () => {
 const screen = '┃ Rewind to which turn?\n┃ · first task\nShift+Tab:mode │ Ctrl+.:shortcuts';
 assert.equal(model.cliChoiceState(screen,'grok').active,true);
 assert.equal(model.terminalChoiceOptions(screen,'grok').options.length,0);
});

test('OpenCode models command opens a menu without creating an optimistic user turn', () => { assert.equal(model.isLocalControlCommand('opencode','/models',0),true); });


test('OpenCode model overlay excludes surrounding transcript columns', () => {
  const {window} = new JSDOM('<pre></pre>');
  const preview = window.document.querySelector('pre');
  const input = [
    ' '.repeat(12)+'Select model                  esc',
    '背后消息    '+'\x1b[48;2;20;40;60mGPT-6 Astra'+ ' '.repeat(22)+'\x1b[0mPRIVATE',
    ' '.repeat(12)+'Connect provider',
    'PRIVATE FOOTER',
  ].join('\n');
  vm.runInNewContext(classicFunction(source, 'renderStyledChoicePreview') + '\nrenderStyledChoicePreview(input);', {
    document:window.document,herdrClaudeEls:{escPreviewText:preview},input,
  });
  assert.match(preview.textContent,/GPT-6 Astra/);
  assert.doesNotMatch(preview.textContent,/背后|PRIVATE/);
  assert.equal(preview.children[1].firstChild.style.backgroundColor,'rgb(20, 40, 60)');
  window.close();
});


test('failed settled CLI reports blocked rather than completion or a choice menu', () => {
  assert.equal(model.activityStatusFromPayload({state:{ui_status:'blocked',busy:false,error:{code:'model_capacity'}}}),'blocked');
  assert.equal(classicFunction(source,'stateLabel')('blocked'),'已阻塞');
});


test('application header preserves failed state instead of treating every visible bar as work', () => {
  const {window}=new JSDOM('<div id="claude-panel"></div><div id="cl-state-bar" class="show error"></div>');
  const actual=vm.runInNewContext(classicFunction(coreSource,'appAgentStateFromDom') + '\nappAgentStateFromDom();', {
    document:window.document,appSplitHeaderContext:()=>null,getComputedStyle:window.getComputedStyle,
  });
  assert.equal(actual,'blocked');
  window.close();
});


test('cleared terminal notices never survive as current warnings in merged history', () => {
  const old=[{id:'old',role:'system',source:'pane_capture',ephemeral:true,text:'terminal blocked'}];
  assert.equal(classicFunction(source,'mergeTranscriptNewest')(old,[]).length,0);
});


test('saved native input restores as literal editable text and never replaces another draft or pane', () => {
  const {window} = new JSDOM('<textarea id="input"></textarea><div id="composer"></div>');
  const input = window.document.getElementById('input');
  const target = {id:'p1'};
  const drafts = new Map([['p1',[{id:'saved-1',text:'<img src=x onerror=alert(1)>'}]]]);
  const context = { document:window.document, Event:window.Event, claudeTarget:target,
    savedNativeDraftsByPane:drafts, herdrClaudeEls:{input,composer:window.document.getElementById('composer')}, toast(){} };
  vm.runInNewContext(classicFunction(source, 'renderSavedNativeDrafts') + "\nrenderSavedNativeDrafts('p1');", context);
  const box = window.document.getElementById('cl-saved-native-drafts');
  assert.equal(box.querySelector('img'), null);
  const button = box.querySelector('button');
  input.value = 'unsent web draft'; button.click(); assert.equal(input.value, 'unsent web draft');
  input.value = ''; target.id = 'p2'; button.click(); assert.equal(input.value, '');
  target.id = 'p1'; button.click(); assert.equal(input.value, '<img src=x onerror=alert(1)>');
  box.open = true;
  vm.runInNewContext("renderSavedNativeDrafts('p1');", context);
  assert.equal(box.querySelector('button'), button, 'polling must not replace a focused recovery button');
  assert.equal(box.open, true);
  window.close();
});


test('Grok inline suggested reply does not activate a Web selection menu', () => {
  const fixture = readFileSync(path.join(root, '../scripts/fixtures/native-composer/grok-suggestion.ansi'), 'utf8');
  assert.equal(model.cliChoiceState(fixture, 'grok').active, false);
  const typed = fixture.replace(/\x1b\[3m/g, '');
  assert.equal(model.cliChoiceState(typed, 'grok').active, false);
  const menu = 'Select model\n❯ Grok 4.6 (current) Frontier\n  Grok 4.5 Previous\n│ ❯ /model <model> [effort] │\nEnter:send │ Shift+Tab:mode │ Ctrl+.:shortcuts';
  assert.equal(model.cliChoiceState(menu, 'grok').active, true);
});


test('native draft panel is collapsed, safe and keeps disclosure open across refresh', () => {
  const {window} = new JSDOM('<div id="composer"></div>');
  const map = new Map([['p1', {text:'<img src=x>real draft'}]]);
  const context = {document:window.document, nativeDraftByPane:map,
    herdrClaudeEls:{composer:window.document.querySelector('#composer')}, actOnNativeDraft(){}, openInTerminalTab(){}};
  vm.runInNewContext(classicFunction(source, 'renderNativeDraft') + '\nrenderNativeDraft("p1");', context);
  const panel = window.document.querySelector('#cl-native-draft');
  assert.equal(panel.tagName, 'DETAILS');
  assert.equal(panel.open, false);
  assert.equal(panel.querySelectorAll('button').length, 4);
  assert.equal(panel.querySelector('img'), null);
  panel.open = true;
  vm.runInNewContext('renderNativeDraft("p1");', context);
  assert.equal(panel.open, true);
  map.clear();
  vm.runInNewContext('renderNativeDraft("p1");', context);
  assert.equal(panel.hidden, true);
  window.close();
});


test('partial inventory failure cannot erase selected or restored conversation', async () => {
  const snapshotFn = source.match(/  async function loadSnapshotOnce\(\) \{[\s\S]*?\n  \}\n\n  function cancelTranscriptRequestForPane/)[0].replace(/\n\n  function cancelTranscriptRequestForPane$/, '');
  for (const restored of [false, true]) {
    for (const sessions of [[], [{name:'remote-code',connected:false,available:false,error:'timeout',panes:[]}], [{name:'remote-code',connected:true,available:true,panes:null}]]) {
      const old = {id:'herdr:remote-code:w1:p1',runtime_session:'remote-code'};
      const context = {claudeTarget: restored ? null : old, claudeForcePicker:false,
        normalizePaneActivityState:x=>x, runtimeObservationSeq:0,
        rtFetch:async path=>path.startsWith('/herdr-sessions') ? {sessions} : {},
        herdrSessionInventory:['previous inventory'], activeDirectorySession:'remote-code',
        isHerdrInWorkspaceSession:()=>restored,
        readStoredHerdrTabTarget:()=>({present:true,target:{pane_id:old.id,runtime_session:'remote-code'}}),
        paneSession:p=>p.runtime_session, showBanner(){},
      };
      vm.runInNewContext(snapshotFn, context);
      await assert.rejects(context.loadSnapshotOnce(), /Network Error/);
      assert.equal(context.claudeTarget, restored ? null : old);
      assert.equal(context.claudeForcePicker, false);
      assert.deepEqual(context.herdrSessionInventory, ['previous inventory']);
    }
  }
});

test('Herdr 0.9 restore_error and launch_pending stay display-only in Agent rows', () => {
  assert.match(source, /function directoryRestoreError\(value, limit\)/);
  assert.match(source, /has-restore-error/);
  assert.match(source, /'恢复失败'/);
  assert.match(source, /pane\.launch_pending && !restoreError \? '启动中'/);
  assert.match(source, /p\.restore_error \|\| '', p\.launch_pending \? 1 : 0/);
  assert.match(css, /\.rd-agent-row\.has-restore-error \.rd-agent-sub\{color:var\(--red\)\}/);
  const body = source.slice(source.indexOf('function directoryRestoreError'), source.indexOf('function directoryTerminalTitle'));
  assert.doesNotMatch(body, /status|agent_status/);
});

test('unproven native composer gates the web composer even when no choice regex matches', () => {
  const pane = (backend, status, state) => ({backend, status, content: {composer: {state, text: ''}}});
  for (const backend of ['codex', 'grok', 'kimi', 'opencode']) {
    assert.equal(model.nativeComposerBlocked(pane(backend, 'unknown', 'unknown')), true, backend);
    assert.equal(model.nativeComposerBlocked(pane(backend, 'idle', 'empty')), false, backend);
    assert.equal(model.nativeComposerBlocked(pane(backend, 'idle', 'draft')), false, backend);
    assert.equal(model.nativeComposerBlocked(pane(backend, 'working', 'unknown')), false, backend);
  }
  // No proof available: Claude/Cursor keep regex-only behavior, and a read
  // without style data never blocks.
  assert.equal(model.nativeComposerBlocked(pane('claude', 'idle', 'unknown')), false);
  assert.equal(model.nativeComposerBlocked({backend: 'codex', status: 'unknown', content: {}}), false);
  const unrecognized = model.cliChoiceState('Some future Codex screen\nwith no known footer', 'codex');
  assert.equal(unrecognized.active, false);
  const gated = plain(model.withNativeComposerBlock(unrecognized, pane('codex', 'unknown', 'unknown')));
  assert.equal(gated.active, true);
  assert.equal(gated.composerBlocked, true);
  const ready = plain(model.withNativeComposerBlock(unrecognized, pane('codex', 'unknown', 'empty')));
  assert.equal(ready.active, false);
  const recognized = {active: true, shortcuts: []};
  assert.equal(model.withNativeComposerBlock(recognized, pane('codex', 'unknown', 'unknown')), recognized);
});

test('choice surface owns its banner, ignore control, and stays open after keys while composer is unproven', () => {
  assert.match(html, /id="cl-cli-ignore"[^>]*hidden/);
  assert.match(source, /banner\.dataset\.choiceBanner === '1'\) showBanner\(''\)/);
  assert.match(source, /choice = withNativeComposerBlock\(choice, pane\);\n\s+syncComposerBlockIgnore\(choice\);/);
  assert.match(source, /includeStyle \|\| mode === 'choice' \|\|/);
});

test('agy is first-class in backend commands, composer proof gate, usage HUD, and Switch Model / Trust pickers', () => {
  assert.equal(model.backendNewCommand('agy'), 'agy');
  assert.equal(model.usageToolForBackend('agy'), 'agy');
  const pane = (status, state) => ({backend: 'agy', status, content: {composer: {state, text: ''}}});
  assert.equal(model.nativeComposerBlocked(pane('unknown', 'unknown')), true);
  assert.equal(model.nativeComposerBlocked(pane('idle', 'empty')), false);
  assert.equal(model.nativeComposerBlocked(pane('idle', 'draft')), false);

  const modelMenu = [
    'Switch Model',
    '  Search:',
    '          ────────────────────',
    '> Gemini 4 Neon     (current)',
    '  Gemini 4 Carbon',
    '  Gemini 4 Hydrogen',
    '  Orchestrator',
    '  Claude Opus 5.5',
    '  Claude Sonnet 5.5',
    '  Effort  ◂  ●━━●━━◉──○  ▸',
    'Keyboard: ↑/↓ Navigate  ←/→ Effort  enter Select  esc Go Back',
  ].join('\n');
  const state = plain(model.cliChoiceState(modelMenu, 'agy'));
  assert.equal(state.active, true);
  assert.equal(state.reason, 'agy-model-choice');
  assert.ok(state.shortcuts.includes('Left') && state.shortcuts.includes('Right'));
  const parsed = plain(model.terminalChoiceOptions(modelMenu, 'agy'));
  assert.equal(parsed.options.length, 6);
  assert.equal(parsed.selectedIndex, 0);
  assert.match(parsed.options[0].label, /Gemini 4 Neon/);
  assert.equal(parsed.options[1].label, 'Gemini 4 Carbon');

  const trustMenu = [
    'Do you trust the contents of this project?',
    '> Yes, I trust this folder',
    '  No, exit',
  ].join('\n');
  const trustState = plain(model.cliChoiceState(trustMenu, 'agy'));
  assert.equal(trustState.active, true);
  assert.equal(trustState.reason, 'agy-trust');
  const trustOpts = plain(model.terminalChoiceOptions(trustMenu, 'agy'));
  assert.equal(trustOpts.options.length, 2);

  const agyUsageText = [
    'Agy Usage',
    'Gemini Models',
    '· Weekly Limit Remaining',
    '  1% used',
    '  Resets 2026-12-11T06:51:13Z',
    'Gemini Models',
    '· Five Hour Limit Remaining',
    '  3% used',
    '  Resets 2026-12-04T16:51:13Z',
  ].join('\n');
  const windows = model.parseHeaderUsageWindows(agyUsageText);
  const picked = model.pickHeaderUsageWindows('agy', windows);
  assert.equal(picked.length, 2);
  assert.equal(picked[0].pct, 3);
  assert.equal(picked[1].pct, 1);

  assert.equal(model.isTranscriptResetCommand('agy', '/clear', 0), true);
  assert.equal(model.isTranscriptResetCommand('agy', '/clear', 1), false);
  assert.equal(model.isLocalControlCommand('agy', '/model', 0), true);
  assert.equal(model.isLocalControlCommand('agy', '/resume', 0), true);
  assert.equal(model.isLocalControlCommand('agy', '/config', 0), true);
  assert.match(html, /data-cli-key="Left"[^>]*>强度 ←</);
  assert.match(html, /data-cli-key="Right"[^>]*>强度 →</);

  // Compact terminal where Switch Model header scrolled off leaving Search: + Effort footer
  const compactModelMenu = [
    '  Search:',
    '          ────────────────────',
    '',
    '> Gemini 4 Neon     (current)',
    '  Gemini 4 Carbon',
    '  Gemini 4 Hydrogen',
    '  Orchestrator',
    '  Claude Opus 5.5',
    '  Claude Sonnet 5.5',
    '',
    '  Effort  ◂      ●━━━━━━━━━━●━━━━━━━━━━◉──────────○      ▸',
    'Keyboard: ↑/↓ Navigate  ←/→ Effort  enter Select  esc Go Back',
  ].join('\n');
  const compactState = plain(model.cliChoiceState(compactModelMenu, 'agy'));
  assert.equal(compactState.active, true);
  assert.equal(compactState.reason, 'agy-model-choice');
  assert.ok(compactState.shortcuts.includes('Left') && compactState.shortcuts.includes('Right'));
  const compactParsed = plain(model.terminalChoiceOptions(compactModelMenu, 'agy'));
  assert.equal(compactParsed.options.length, 6);
  assert.match(compactParsed.options[0].label, /Gemini 4 Neon/);

  // Rewind local control + generic agy picker + markdown nested bold/code/hr/quote/sub-bullets
  assert.equal(model.isLocalControlCommand('agy', '/rewind', 0), true);
  const agyRewindMenu = [
    'Rewind Conversation',
    '> 1. First question',
    '  2. Second question',
    'Keyboard: ↑/↓ Navigate  enter Select  esc Cancel',
  ].join('\n');
  const rwParsed = plain(model.terminalChoiceOptions(agyRewindMenu, 'agy'));
  assert.equal(rwParsed.options.length, 2);
  assert.equal(rwParsed.selectedIndex, 0);

  const mdHtml = model.renderMessageText(
    '- **朋友们的设备（`ab`、`nu`、`zjy` 等）**：内容\n  - 子项说明\n---\n> 引用提示'
  );
  assert.match(mdHtml, /<strong>朋友们的设备（<code>ab<\/code>、<code>nu<\/code>、<code>zjy<\/code> 等）<\/strong>/);
  assert.match(mdHtml, /  ◦ 子项说明/);
  assert.match(mdHtml, /<hr class="cl-md-hr">/);
  assert.match(mdHtml, /<div class="cl-md-quote">引用提示<\/div>/);
  assert.match(source, /tool === 'agy' \? 'Agy Usage'/);
  assert.match(source, /agy:\s*avatarSrc\('agy', 'svg'\)/);

  // Image thumbnail extraction: accepts /files-api/ and Screenshot paths, deduplicates / vs %2F, rejects unsafe URLs
  const extractedImgs = plain(model.extractMessageImages({
    role: 'user',
    kind: 'text',
    text: '请看图 /Users/dev/workspace/Screenshot/demo_shot.png',
    images: [
      { url: '/files-api/term/runtime/agy-media/s1/a.jpg', name: 'a.jpg' },
      { url: '/files-api/download?path=Screenshot/demo_shot.png', name: 'demo_shot.png' },
      { url: 'javascript:alert(1)', name: 'bad' },
      { url: 'https://evil.example/x.png', name: 'ext' },
    ],
  }));
  assert.equal(extractedImgs.length, 2);
  assert.equal(extractedImgs[0].url, '/files-api/term/runtime/agy-media/s1/a.jpg');
  assert.equal(extractedImgs[1].url, '/files-api/download?path=Screenshot/demo_shot.png');

  // Completed multi-step turn collapses interleaved tool batches + short progress notes into one summary
  const multiStepTurns = model.buildConversationTurns([
    { id: 'u1', role: 'user', kind: 'text', text: '帮我查一下' },
    { id: 't1', role: 'assistant', kind: 'tool_use', text: 'read_file(a.py)', tool: 'read_file' },
    { id: 'p1', role: 'assistant', kind: 'text', text: '正在检查配置文件。' },
    { id: 't2', role: 'assistant', kind: 'tool_use', text: 'run_command(pytest)', tool: 'run_command' },
    { id: 'final', role: 'assistant', kind: 'text', text: '全部检查完成，结论如下：\n1. 一切正常。' },
  ]);
  const settledDesc = plain(model.describeConversationTurns(multiStepTurns, 'agy', false));
  assert.equal(settledDesc[0].phases.length, 2);
  assert.equal(settledDesc[0].phases[0].type, 'activity');
  assert.equal(settledDesc[0].phases[0].batch.length, 3);
  assert.equal(settledDesc[0].phases[1].type, 'prose');
  assert.match(settledDesc[0].phases[1].msg.text, /全部检查完成/);

  // Live agy working steps checklist summary + DOM/CSS contract
  const stepsSummary = plain(model.summarizeLiveSteps([
    { status: 'done', title: '定位问题' },
    { status: 'in_progress', title: '运行测试' },
    { status: 'pending', title: '上线验证' },
  ]));
  assert.equal(stepsSummary.done, 1);
  assert.equal(stepsSummary.total, 3);
  assert.equal(stepsSummary.active.title, '运行测试');
  assert.match(html, /id="cl-state-steps"/);
  assert.match(css, /\.cl-state-bar\.agy-mode\b/);
  assert.match(css, /\.cl-state-step\.is-in_progress \.cl-state-step-dot\{/);

  // Active Task Board partitioning, priority order, auto-hide, and UI/CSS contract
  const boardInput = [
    { workspace: { name: 'sample-board' }, pane: { id: 'p-idle', label: '1', status: 'idle', backend: 'agy' } },
    { workspace: { name: 'intel' }, pane: { id: 'p-recent', label: '1', status: 'idle', backend: 'codex' } },
    { workspace: { name: 'makooor' }, pane: { id: 'p-pin', label: '1', status: 'idle', backend: 'claude' } },
    { workspace: { name: 'demo-ops' }, pane: { id: 'p-unread', label: '1', status: 'idle', backend: 'agy' } },
    { workspace: { name: 'remote_code' }, pane: { id: 'p-work', label: '1', status: 'working', backend: 'agy' } },
    { workspace: { name: 'sniper' }, pane: { id: 'p-block', label: '1', status: 'blocked', backend: 'grok' } },
  ];
  const boardMeta = {
    'p-idle': { bucket: 'idle_hidden', unread: false, pinned: false, task_summary: '旧任务' },
    'p-recent': { bucket: 'recent', unread: false, pinned: false, last_activity_at: 1700000100, task_summary: '刚看过的任务' },
    'p-pin': { bucket: 'pinned', unread: false, pinned: true, last_activity_at: 1700000050, task_summary: '常驻监控' },
    'p-unread': { bucket: 'unread_done', unread: true, pinned: false, last_completed_at: 1700000200, task_summary: '排查流量分流' },
    'p-work': { bucket: 'working', unread: false, pinned: false, step_progress: '2/5 步', task_summary: '开发活跃任务看板' },
    'p-block': { bucket: 'needs_attention', unread: false, pinned: false, task_summary: '等待权限确认' },
  };
  const collapsedBoard = plain(model.partitionDirectoryBoardAgents(boardInput, boardMeta, false));
  assert.deepEqual(
    collapsedBoard.activeRows.map(r => r.pane.id),
    ['p-block', 'p-work', 'p-unread', 'p-pin', 'p-recent'],
  );
  assert.deepEqual(collapsedBoard.hiddenRows.map(r => r.pane.id), ['p-idle']);
  assert.equal(collapsedBoard.visibleRows.length, 5);
  assert.match(collapsedBoard.summaryText, /1 待确认.*1 工作中.*1 未看/);

  const expandedBoard = plain(model.partitionDirectoryBoardAgents(boardInput, boardMeta, true));
  assert.equal(expandedBoard.visibleRows.length, 6);
  assert.equal(expandedBoard.visibleRows[5].pane.id, 'p-idle');

  const boardRowFn = source.match(/function buildDirectoryBoardRow\(item\) \{[\s\S]*?\n  \}\n\n  function appendDirectoryAgentRows/);
  assert.ok(boardRowFn, 'buildDirectoryBoardRow must exist');
  assert.doesNotMatch(boardRowFn[0], /directoryAgentCoordinate\(/, 'board rows must omit noisy raw coordinate strings');
  assert.match(css, /\.rd-agent-task\{[\s\S]*-webkit-line-clamp:2/);
  assert.match(css, /\.rd-agent-row\.is-unread\b/);
  assert.match(css, /\.rd-agent-op-pin\.is-pinned\{/);

  // Live activity grouping (agy-terminal style) + [hidden] actually hides folded steps
  const groupedLive = plain(model.groupLiveActivityItems([
    { id: 't1', verb: 'thought', subject: '分析快照格式', running: false, failed: false, detail: 'a' },
    { id: 't2', verb: 'thought', subject: '确认修复点', running: false, failed: false, detail: 'b' },
    { id: 'r1', verb: 'read', subject: 'file-server/services/terminal.py', running: false, failed: false },
    { id: 'r2', verb: 'read', subject: 'terminal-web/mini-agent.js', running: false, failed: false },
    { id: 'c1', verb: 'run', subject: 'pytest', running: false, failed: false },
    { id: 'c2', verb: 'run', subject: 'npm test', running: true, failed: false },
  ]));
  assert.equal(groupedLive.length, 4);
  assert.equal(groupedLive[0].verbLabel, '思考');
  assert.match(groupedLive[0].subject, /2 段/);
  assert.equal(groupedLive[1].verbLabel, '查看');
  assert.match(groupedLive[1].subject, /2 个文件（terminal\.py, mini-agent\.js）/);
  assert.equal(groupedLive[2].verb, 'run');
  assert.equal(groupedLive[3].running, true);
  assert.match(css, /\.cl-activity-step\[hidden\]\{display:none !important\}/);
});
