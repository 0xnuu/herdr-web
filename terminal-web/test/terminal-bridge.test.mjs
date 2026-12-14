import assert from 'node:assert/strict';
import test from 'node:test';

import {
  decodeBase64Bytes,
  isProductionHerdrPaneId,
  terminalBridgePath,
  terminalInputPayload,
} from '../src/runtime/terminal-bridge-protocol.js';


test('terminal bridge accepts only production prefixed Herdr panes', () => {
  assert.equal(isProductionHerdrPaneId('herdr:remote-code:w1:p1'), true);
  assert.equal(isProductionHerdrPaneId('herdr:remote-code-canary:w1:p1'), false);
  assert.equal(isProductionHerdrPaneId('tmux:default:%1'), false);
  assert.equal(isProductionHerdrPaneId('core:core:t3'), true);
  assert.equal(isProductionHerdrPaneId('core:core:remote/t3'), false);
  assert.equal(isProductionHerdrPaneId('core:other:t3'), false);
});

test('terminal bridge URL keeps takeover explicit', () => {
  const ordinary = terminalBridgePath('herdr:remote-code:w1:p1', {cols: 90, rows: 28});
  const takeover = terminalBridgePath('herdr:remote-code:w1:p1', {cols: 90, rows: 28, takeover: true});
  assert.match(ordinary, /cols=90&rows=28$/);
  assert.doesNotMatch(ordinary, /takeover/);
  assert.match(takeover, /takeover=true$/);
});

test('terminal frame base64 remains raw terminal bytes', () => {
  const bytes = decodeBase64Bytes('G1szMW1oZWxsbw==', value => Buffer.from(value, 'base64').toString('binary'));
  assert.deepEqual([...bytes], [...Buffer.from('\x1b[31mhello')]);
});

test('terminal input enforces UTF-8 byte limit before WebSocket send', () => {
  assert.deepEqual(terminalInputPayload('中文', 6), {type: 'terminal.input', text: '中文'});
  assert.throws(() => terminalInputPayload('中文', 5), /exceeds limit/);
});
