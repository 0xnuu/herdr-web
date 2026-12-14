import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';

const root = path.resolve(import.meta.dirname, '..');
const source = readFileSync(path.join(root, 'mini-agent.js'), 'utf8');
const windowStub = {};
const context = {
  window: windowStub,
  document: {
    getElementById() { return null; },
  },
  console,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
};
windowStub.window = windowStub;
vm.runInNewContext(source, context, { filename: 'mini-agent.js' });
const model = windowStub.__herdrCardModel;

function fakeClock() {
  let now = 0;
  let sequence = 0;
  const timers = new Map();
  return {
    setTimeout(callback, delay) {
      const id = ++sequence;
      timers.set(id, { callback, at: now + Number(delay || 0) });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    tick(ms) {
      now += Number(ms || 0);
      let ready = true;
      while (ready) {
        ready = false;
        for (const [id, timer] of [...timers]) {
          if (timer.at > now) continue;
          timers.delete(id);
          timer.callback();
          ready = true;
        }
      }
    },
  };
}

test('keyed transcript reconciliation preserves history and only replaces the changed tail phase', () => {
  assert.equal(typeof model.reconcileKeyedDomChildren, 'function');
  const dom = new JSDOM('<main><div class="cl-history-top-bar"></div></main>');
  const document = dom.window.document;
  const transcript = document.querySelector('main');
  const turns = [
    {
      key: 'turn-old',
      signature: 'old-v1',
      phases: [{ key: 'old-user', signature: 'u1' }, { key: 'old-answer', signature: 'a1' }],
    },
    {
      key: 'turn-live',
      signature: 'live-v1',
      phases: [{ key: 'live-user', signature: 'u2' }, { key: 'live-answer', signature: 'a2' }],
    },
  ];

  const renderPhase = descriptor => {
    const node = document.createElement('div');
    node.className = descriptor.key.includes('user') ? 'role-user' : 'role-assistant';
    node.textContent = descriptor.signature;
    return node;
  };
  const patchTurn = (article, descriptor) => {
    model.reconcileKeyedDomChildren(article, descriptor.phases, renderPhase);
    return article;
  };
  const renderTurn = descriptor => {
    const article = document.createElement('article');
    article.className = 'cl-turn';
    patchTurn(article, descriptor);
    return article;
  };

  model.reconcileKeyedDomChildren(transcript, turns, renderTurn, {
    patchNode: patchTurn,
    startAfter: transcript.firstElementChild,
  });
  const oldTurn = transcript.querySelector('[data-transcript-key="turn-old"]');
  const liveTurn = transcript.querySelector('[data-transcript-key="turn-live"]');
  const oldUser = oldTurn.querySelector('[data-transcript-key="old-user"]');
  const liveUser = liveTurn.querySelector('[data-transcript-key="live-user"]');
  const liveAnswer = liveTurn.querySelector('[data-transcript-key="live-answer"]');

  const updated = structuredClone(turns);
  updated[1].signature = 'live-v2';
  updated[1].phases[1].signature = 'a2-streamed';
  const stats = model.reconcileKeyedDomChildren(transcript, updated, renderTurn, {
    patchNode: patchTurn,
    startAfter: transcript.firstElementChild,
  });

  assert.strictEqual(transcript.querySelector('[data-transcript-key="turn-old"]'), oldTurn);
  assert.strictEqual(transcript.querySelector('[data-transcript-key="turn-live"]'), liveTurn);
  assert.strictEqual(oldTurn.querySelector('[data-transcript-key="old-user"]'), oldUser);
  assert.strictEqual(liveTurn.querySelector('[data-transcript-key="live-user"]'), liveUser);
  assert.notStrictEqual(liveTurn.querySelector('[data-transcript-key="live-answer"]'), liveAnswer);
  assert.equal(stats.replaced, 0);
  assert.equal(transcript.firstElementChild.className, 'cl-history-top-bar');
});

test('production transcript descriptors keep historical DOM identity and update only streaming prose', () => {
  const dom = new JSDOM('<main><div class="cl-history-top-bar"></div></main>');
  const priorDocument = context.document;
  context.document = dom.window.document;
  try {
    const transcript = dom.window.document.querySelector('main');
    const topBar = transcript.firstElementChild;
    const initialMessages = [
      { id: 'u-old', role: 'user', kind: 'text', text: '历史问题' },
      { id: 'a-old', role: 'assistant', kind: 'text', text: '历史回答' },
      { id: 'u-live', role: 'user', kind: 'text', text: '当前问题' },
      { id: 'a-live', role: 'assistant', kind: 'text', text: '流式回答第一段' },
    ];
    const describe = messages => model.describeConversationTurns(
      model.buildConversationTurns(messages),
      'codex',
      true,
    );
    model.reconcileTranscriptTurns(transcript, describe(initialMessages), topBar);

    const oldTurn = transcript.querySelectorAll('.cl-turn')[0];
    const oldUser = oldTurn.querySelector('.role-user');
    const oldAssistant = oldTurn.querySelector('.role-assistant');
    const liveTurn = transcript.querySelectorAll('.cl-turn')[1];
    const liveUser = liveTurn.querySelector('.role-user');
    const liveAssistant = liveTurn.querySelector('.role-assistant');
    assert.equal(liveUser.dataset.msgKey, model.msgKey(initialMessages[2]));
    assert.notEqual(liveUser.dataset.msgKey, liveUser.dataset.transcriptKey);

    const streamed = structuredClone(initialMessages);
    streamed[3].text = '流式回答第一段，继续输出第二段';
    model.reconcileTranscriptTurns(transcript, describe(streamed), topBar);

    assert.strictEqual(transcript.querySelectorAll('.cl-turn')[0], oldTurn);
    assert.strictEqual(oldTurn.querySelector('.role-user'), oldUser);
    assert.strictEqual(oldTurn.querySelector('.role-assistant'), oldAssistant);
    assert.strictEqual(transcript.querySelectorAll('.cl-turn')[1], liveTurn);
    assert.strictEqual(liveTurn.querySelector('.role-user'), liveUser);
    assert.notStrictEqual(liveTurn.querySelector('.role-assistant'), liveAssistant);
    assert.match(liveTurn.querySelector('.role-assistant').textContent, /继续输出第二段/);
  } finally {
    context.document = priorDocument;
  }
});

test('bounded orphan activity tail keeps its Turn node while the backend window slides', () => {
  const dom = new JSDOM('<main><div class="cl-history-top-bar"></div></main>');
  const priorDocument = context.document;
  context.document = dom.window.document;
  try {
    const transcript = dom.window.document.querySelector('main');
    const topBar = transcript.firstElementChild;
    const toolPair = (id, text) => [
      { id, tool_call_id: id, role: 'assistant', kind: 'tool_use', tool: 'exec', text },
      { id: id + '-result', tool_call_id: id, role: 'tool', kind: 'tool_result', text: 'done ' + text },
    ];
    const before = [...toolPair('call-a', 'a'), ...toolPair('call-b', 'b')];
    const after = [...toolPair('call-b', 'b'), ...toolPair('call-c', 'c')];
    const describe = messages => model.describeConversationTurns(
      model.buildConversationTurns(messages),
      'codex',
      true,
    );
    const beforeDescriptors = describe(before);
    const afterDescriptors = describe(after);
    assert.equal(beforeDescriptors[0].key, 'turn|lead-orphan|0');
    assert.equal(afterDescriptors[0].key, beforeDescriptors[0].key);

    model.reconcileTranscriptTurns(transcript, beforeDescriptors, topBar);
    const orphanTurn = transcript.querySelector('.cl-turn');
    model.reconcileTranscriptTurns(transcript, afterDescriptors, topBar);
    assert.strictEqual(transcript.querySelector('.cl-turn'), orphanTurn);
  } finally {
    context.document = priorDocument;
  }
});

test('Claude tool results render as structured activity instead of user prose', () => {
  const dom = new JSDOM('<main><div class="cl-history-top-bar"></div></main>');
  const priorDocument = context.document;
  context.document = dom.window.document;
  try {
    const transcript = dom.window.document.querySelector('main');
    const topBar = transcript.firstElementChild;
    const messages = [
      { id: 'claude-user:0', role: 'user', kind: 'text', text: '检查登录表单' },
      { id: 'claude-asst:0', role: 'assistant', kind: 'text', text: '我先读取相关文件。' },
      {
        id: 'toolu_1',
        tool_call_id: 'toolu_1',
        role: 'assistant',
        kind: 'tool_use',
        tool: 'Read',
        text: '{"file_path":"/Users/dev/workspace/repos/demo/LoginForm.tsx"}',
      },
      {
        id: 'claude-result:0',
        tool_call_id: 'toolu_1',
        role: 'tool',
        kind: 'tool_result',
        text: 'export function LoginForm() { return null }',
      },
    ];

    model.reconcileTranscriptTurns(
      transcript,
      model.describeConversationTurns(model.buildConversationTurns(messages), 'claude', true),
      topBar,
    );

    assert.equal(transcript.querySelectorAll('.cl-msg-group.role-user').length, 1);
    assert.equal(transcript.querySelector('.cl-activity-verb').textContent, 'Read');
    assert.equal(transcript.querySelector('.cl-activity-subject').textContent, 'LoginForm.tsx');
    assert.match(
      transcript.querySelector('.cl-activity-preview-text').textContent,
      /export function LoginForm/,
    );
    assert.doesNotMatch(transcript.querySelector('.cl-bubble.user').textContent, /export function/);
  } finally {
    context.document = priorDocument;
  }
});

test('synthetic Grok tail ids do not invalidate stable turn keys', () => {
  const before = [
    { id: 'grok-u-11', role: 'user', kind: 'text', text: '问题', ts: '2026-07-25T10:00:00Z' },
    { id: 'grok-a-12', role: 'assistant', kind: 'text', text: '回答', ts: '2026-07-25T10:00:01Z' },
  ];
  const afterTailSlide = [
    { id: 'grok-u-10', role: 'user', kind: 'text', text: '问题', ts: '2026-07-25T10:00:00Z' },
    { id: 'grok-a-11', role: 'assistant', kind: 'text', text: '回答', ts: '2026-07-25T10:00:01Z' },
  ];
  const beforeDescriptor = model.describeConversationTurns(
    model.buildConversationTurns(before),
    'grok',
    false,
  )[0];
  const afterDescriptor = model.describeConversationTurns(
    model.buildConversationTurns(afterTailSlide),
    'grok',
    false,
  )[0];
  assert.equal(beforeDescriptor.key, afterDescriptor.key);
  assert.equal(beforeDescriptor.signature, afterDescriptor.signature);
  assert.equal(model.stableTranscriptExplicitId(before[0]), '');
  assert.equal(
    model.stableTranscriptExplicitId({ id: 'grok-x-9', uuid: 'real-row-uuid' }),
    'real-row-uuid',
  );
  assert.equal(model.stableTranscriptExplicitId({ id: 'grok-x-9' }), '');
  const unknownBefore = model.describeConversationTurns(
    model.buildConversationTurns([
      { id: 'grok-x-399', role: 'assistant', kind: 'text', text: '未知记录', ts: '2026-07-25T10:00:02Z' },
    ]),
    'grok',
    false,
  )[0];
  const unknownAfter = model.describeConversationTurns(
    model.buildConversationTurns([
      { id: 'grok-x-398', role: 'assistant', kind: 'text', text: '未知记录', ts: '2026-07-25T10:00:02Z' },
    ]),
    'grok',
    false,
  )[0];
  assert.equal(unknownBefore.key, unknownAfter.key);
  assert.equal(unknownBefore.signature, unknownAfter.signature);
});

test('render signature detects activity metadata changes with unchanged text', () => {
  const base = {
    id: 'tool-1',
    role: 'tool',
    kind: 'tool_result',
    text: 'same output',
    duration_seconds: 1,
    is_error: false,
  };
  const changed = { ...base, duration_seconds: 2, is_error: true };
  assert.notEqual(
    model.transcriptMessageRenderSignature(base),
    model.transcriptMessageRenderSignature(changed),
  );
});

test('visible scroll anchor ignores rows below the viewport and accepts activity rows', () => {
  const nodes = [
    {
      dataset: { transcriptKey: 'below' },
      getBoundingClientRect: () => ({ top: 800, bottom: 900 }),
    },
    {
      dataset: { transcriptKey: 'activity-visible' },
      getBoundingClientRect: () => ({ top: 160, bottom: 360 }),
    },
  ];
  const anchor = model.findVisibleTranscriptAnchor(nodes, { top: 100, bottom: 500 });
  assert.equal(anchor.key, 'activity-visible');
  assert.equal(anchor.top, 160);
});

test('busy-to-idle activity refresh removes the running style without replacing history', () => {
  const dom = new JSDOM('<main><div class="cl-history-top-bar"></div></main>');
  const priorDocument = context.document;
  context.document = dom.window.document;
  try {
    const transcript = dom.window.document.querySelector('main');
    const topBar = transcript.firstElementChild;
    const messages = [
      { id: 'u-activity', role: 'user', kind: 'text', text: '执行任务' },
      {
        id: 'thinking-1',
        role: 'assistant',
        kind: 'thinking',
        text: '正在分析',
        duration_seconds: 1,
      },
    ];
    const turns = model.buildConversationTurns(messages);
    model.reconcileTranscriptTurns(
      transcript,
      model.describeConversationTurns(turns, 'codex', true),
      topBar,
    );
    const turn = transcript.querySelector('.cl-turn');
    const user = turn.querySelector('.role-user');
    assert.ok(turn.querySelector('.cl-activity-step.is-running'));

    model.reconcileTranscriptTurns(
      transcript,
      model.describeConversationTurns(turns, 'codex', false),
      topBar,
    );
    assert.strictEqual(transcript.querySelector('.cl-turn'), turn);
    assert.strictEqual(turn.querySelector('.role-user'), user);
    assert.equal(turn.querySelector('.cl-activity-step.is-running'), null);
  } finally {
    context.document = priorDocument;
  }
});

test('transcript renderer uses keyed incremental turns instead of clearing the root', () => {
  const block = source.match(
    /function renderTranscript\(messages, opts\) \{[\s\S]*?\n  \}\n\n  \/\/ ── Grok-style previous-question strip/,
  );
  assert.ok(block, 'renderTranscript source must be present');
  assert.match(block[0], /reconcileTranscriptTurns\(/);
  assert.doesNotMatch(block[0], /root\.innerHTML\s*=\s*['"]{2}/);
  assert.match(source, /function patchConversationTurnNode\(/);
  assert.match(source, /reconcileKeyedDomChildren\(flow/);
  const terminalOptimisticBlock = source.match(
    /if \(terminalLocal\) \{[\s\S]*?\n    \} else \{\n      renderTranscript/,
  );
  assert.ok(terminalOptimisticBlock);
  assert.match(
    terminalOptimisticBlock[0],
    /root\.appendChild\(group\);[\s\S]{0,220}root\.scrollTop = root\.scrollHeight;/,
  );
});

test('draft persistence debounce coalesces 40 inputs into one storage write', () => {
  assert.equal(typeof model.createDebouncedFlush, 'function');
  const clock = fakeClock();
  let writes = 0;
  let memory = '';
  let persisted = '';
  const writer = model.createDebouncedFlush({
    delay: 250,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    flush() {
      writes += 1;
      persisted = memory;
    },
  });
  for (let index = 0; index < 40; index += 1) {
    memory += '中';
    writer.schedule();
  }
  assert.equal(writes, 0);
  clock.tick(249);
  assert.equal(writes, 0);
  clock.tick(1);
  assert.equal(writes, 1);
  assert.equal(persisted, '中'.repeat(40));
});

test('blur, pagehide, pane switch and send paths flush drafts immediately', () => {
  const clock = fakeClock();
  let writes = 0;
  const writer = model.createDebouncedFlush({
    delay: 250,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    flush() { writes += 1; },
  });
  writer.schedule();
  assert.equal(writer.flush(), true);
  assert.equal(writes, 1);
  clock.tick(500);
  assert.equal(writes, 1);

  const selectBlock = source.match(
    /async function selectHerdrPane\(pane, opts\) \{[\s\S]*?\n  \}\n\n  async function refreshClaude/,
  );
  const sendBlock = source.match(
    /async function sendPrompt\(\) \{[\s\S]*?\n  \}\n\n  function resetInterruptConfirm/,
  );
  assert.ok(selectBlock, 'selectHerdrPane source must be present');
  assert.ok(sendBlock, 'sendPrompt source must be present');
  assert.match(
    selectBlock[0],
    /capturePaneDraft\(previousPaneId\);[\s\S]{0,120}flushPaneDrafts\(\);/,
  );
  assert.match(
    sendBlock[0],
    /const sentDraft = capturePaneDraft\(sentPaneId\)[\s\S]{0,120}flushPaneDrafts\(\);/,
  );
  assert.match(
    source,
    /addEventListener\(['"]blur['"][\s\S]{0,160}touchCurrentPaneDraft\(\{ inputOnly: true \}\);[\s\S]{0,80}flushPaneDrafts\(\);/,
  );
  assert.match(
    source,
    /addEventListener\(['"]pagehide['"][\s\S]{0,240}capturePaneDraft\(paneId\);[\s\S]{0,80}flushPaneDrafts\(\);/,
  );
});

test('48 panes with long composer and queue drafts do no synchronous storage work on input', () => {
  const clock = fakeClock();
  const panes = new Map();
  for (let index = 0; index < 50; index += 1) {
    panes.set('pane-' + index, {
      text: '长草稿'.repeat(2000),
      queueDrafts: [{ id: 'q-' + index, text: '队列'.repeat(1000), images: [] }],
      updatedAt: index + 1,
    });
  }
  let serializations = 0;
  const writer = model.createDebouncedFlush({
    delay: 250,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    flush() {
      serializations += 1;
      JSON.stringify(Object.fromEntries(panes));
    },
  });
  panes.get('pane-49').text += '新字符'.repeat(30);
  for (let index = 0; index < 30; index += 1) writer.schedule();
  assert.equal(serializations, 0);
  const payload = model.persistedPaneDraftPayload(panes.entries(), 48);
  assert.equal(Object.keys(payload).length, 48);
  assert.ok(payload['pane-49']);
  assert.equal(payload['pane-0'], undefined);
  writer.flush();
  assert.equal(serializations, 1);
  clock.tick(500);
  assert.equal(serializations, 1);

  const mainInputBlock = source.match(
    /herdrClaudeEls\.input\.addEventListener\(['"]input['"][\s\S]*?\n      \}\);/,
  );
  const queueInputBlock = source.match(
    /ta\.addEventListener\(['"]input['"][\s\S]*?\n      \}\);/,
  );
  const queueTextareaBlock = source.match(
    /const ta = document\.createElement\(['"]textarea['"]\);[\s\S]*?body\.appendChild\(ta\);/,
  );
  assert.ok(mainInputBlock);
  assert.ok(queueInputBlock);
  assert.ok(queueTextareaBlock);
  assert.match(mainInputBlock[0], /touchCurrentPaneDraft\(\{ inputOnly: true \}\)/);
  assert.doesNotMatch(mainInputBlock[0], /persistPaneDrafts|sessionStorage|JSON\.stringify/);
  assert.match(queueInputBlock[0], /touchCurrentPaneQueueDraftText\(draftId, ta\.value\)/);
  assert.doesNotMatch(queueInputBlock[0], /savePaneDraftState|paneDraftContentSignature|JSON\.stringify/);
  assert.match(
    queueTextareaBlock[0],
    /bindImeCompositionState\(ta,[\s\S]*?touchCurrentPaneQueueDraftText\(draftId, ta\.value\)/,
  );
  assert.match(
    queueTextareaBlock[0],
    /ta\.addEventListener\(['"]blur['"][\s\S]{0,180}flushPaneDrafts\(\);/,
  );

  const patched = model.patchPaneQueueDraftText(
    panes.get('pane-49'),
    'q-49',
    '新的队列文本',
    999,
  );
  assert.equal(patched.changed, true);
  assert.equal(patched.draft.queueDrafts[0].text, '新的队列文本');
  assert.equal(patched.draft.updatedAt, 999);
});

test('IME DOM composition keeps the final Chinese draft and never treats Enter as send', async () => {
  const dom = new JSDOM('<textarea></textarea>');
  const input = dom.window.document.querySelector('textarea');
  const clock = fakeClock();
  let memory = '';
  let persisted = '';
  let sends = 0;
  const writer = model.createDebouncedFlush({
    delay: 250,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    flush() { persisted = memory; },
  });
  const ime = { active: false, endedAt: 0 };
  let compositionEndCapture = '';
  model.bindImeCompositionState(input, ime, () => {
    compositionEndCapture = input.value;
    memory = input.value;
    writer.schedule();
  });
  input.dispatchEvent(new dom.window.CompositionEvent('compositionstart', { bubbles: true }));
  assert.equal(ime.active, true);
  for (const value of ['输', '输入', '输入中文']) {
    input.value = value;
    input.dispatchEvent(new dom.window.InputEvent('input', {
      bubbles: true,
      inputType: 'insertCompositionText',
      data: value.at(-1),
      isComposing: true,
    }));
    memory = value;
    writer.schedule();
  }
  if (!model.shouldDeferComposerKeydown({ key: 'Enter', isComposing: true }, ime, 1000)) {
    sends += 1;
  }
  input.dispatchEvent(new dom.window.CompositionEvent('compositionend', {
    bubbles: true,
    data: '输入中文完成',
  }));
  input.value = '输入中文完成';
  input.dispatchEvent(new dom.window.InputEvent('input', {
    bubbles: true,
    inputType: 'insertText',
    data: '完成',
  }));
  await new Promise(resolve => setTimeout(resolve, 5));
  if (!model.shouldDeferComposerKeydown({ key: 'Enter' }, ime, ime.endedAt + 50)) sends += 1;
  writer.flush();
  assert.equal(sends, 0);
  assert.equal(compositionEndCapture, '输入中文完成');
  assert.equal(persisted, '输入中文完成');
  clock.tick(500);
  assert.equal(persisted, '输入中文完成');

  const bindBlock = source.match(
    /bindImeCompositionState\(herdrClaudeEls\.input, composerImeState,[\s\S]*?\n      \}\);/,
  );
  assert.ok(bindBlock);
  assert.match(bindBlock[0], /touchCurrentPaneDraft\(\{ inputOnly: true \}\)/);
});

test('character-level indicator interaction is leading-plus-trailing and flushable', () => {
  const clock = fakeClock();
  const calls = [];
  const throttle = model.createKeyedTrailingThrottle({
    interval: 1000,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    invoke(key, value, occurredAt) {
      calls.push([key, value, occurredAt]);
    },
  });
  clock.tick(1000);
  throttle.schedule('pane-1', '首字', 1000);
  for (let at = 1050; at <= 1500; at += 50) {
    clock.tick(50);
    throttle.schedule('pane-1', '字符-' + at, at);
  }
  assert.deepEqual(calls, [['pane-1', '首字', 1000]]);
  assert.equal(throttle.pendingCount(), 1);
  clock.tick(499);
  assert.equal(calls.length, 1);
  clock.tick(1);
  assert.deepEqual(calls[1], ['pane-1', '字符-1500', 1500]);

  clock.tick(100);
  throttle.schedule('pane-1', '离开前', 2100);
  assert.equal(throttle.pendingCount(), 1);
  assert.equal(throttle.flushAll(), true);
  assert.deepEqual(calls[2], ['pane-1', '离开前', 2100]);
  assert.equal(throttle.pendingCount(), 0);
  assert.match(
    source,
    /visibilitychange[\s\S]{0,420}flushPendingPaneInteractions\(\);[\s\S]{0,80}flushIndicatorLedger\(\);/,
  );
  assert.match(
    source,
    /pagehide[\s\S]{0,420}flushPendingPaneInteractions\(\);[\s\S]{0,80}flushIndicatorLedger\(\);/,
  );
});
