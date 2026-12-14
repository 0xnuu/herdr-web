import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

const source = readFileSync(new URL('../terminal-paste.js', import.meta.url), 'utf8');
vm.runInThisContext(source, { filename: 'terminal-paste.js' });
const { TerminalPaste } = globalThis;
delete globalThis.TerminalPaste;

function textItem(value = 'hello') {
  return {
    kind: 'string',
    type: 'text/plain',
    value,
    getAsFile() { return null; },
  };
}

function imageItem(name = 'clip.png', type = 'image/png') {
  const file = { name, type, size: 128 };
  return {
    kind: 'file',
    type,
    getAsFile() { return file; },
  };
}

function clipboard(items) {
  return {
    items,
    files: items.map((item) => item.getAsFile()).filter(Boolean),
    getData(type) {
      if (type !== 'text/plain' && type !== 'text') return '';
      const item = items.find((candidate) => candidate.kind === 'string');
      return item ? item.value : '';
    },
  };
}

function pasteEvent(items) {
  return {
    clipboardData: clipboard(items),
    defaultPrevented: false,
    immediateStopped: false,
    preventDefault() { this.defaultPrevented = true; },
    stopImmediatePropagation() { this.immediateStopped = true; },
  };
}

test('text-only clipboard stays on the existing xterm paste path', () => {
  assert.deepEqual(TerminalPaste.chooseClipboardPayload(clipboard([textItem('中文\nline 2')])), {
    kind: 'text',
    text: '中文\nline 2',
    files: [],
  });
});

test('image-only clipboard selects the image', () => {
  const result = TerminalPaste.chooseClipboardPayload(clipboard([imageItem()]));
  assert.equal(result.kind, 'image');
  assert.deepEqual(result.files.map((file) => file.name), ['clip.png']);
});

test('image-first mixed clipboard prioritizes images in DataTransferItem order', () => {
  const result = TerminalPaste.chooseClipboardPayload(clipboard([imageItem('first.png'), textItem('fallback')]));
  assert.equal(result.kind, 'image');
  assert.deepEqual(result.files.map((file) => file.name), ['first.png']);
});

test('text-first mixed clipboard preserves text and Typeless compatibility', () => {
  const result = TerminalPaste.chooseClipboardPayload(clipboard([textItem('typed'), imageItem('later.png')]));
  assert.deepEqual(result, { kind: 'text', text: 'typed', files: [] });
});

test('at most five images are selected and their order is stable', () => {
  const items = Array.from({ length: 7 }, (_, index) => imageItem(`${index}.png`));
  const result = TerminalPaste.chooseClipboardPayload(clipboard(items));
  assert.deepEqual(result.files.map((file) => file.name), ['0.png', '1.png', '2.png', '3.png', '4.png']);
});

test('backend routing uses Codex path, Grok native, and never sends native for unknown/system', () => {
  assert.deepEqual(TerminalPaste.resolveBackendPlan({ backend: 'codex', paneMatches: true }), {
    mode: 'path',
    injection: 'path',
  });
  assert.deepEqual(TerminalPaste.resolveBackendPlan({ backend: 'grok', paneMatches: true }), {
    mode: 'native',
    injection: 'native',
  });
  for (const backend of ['claude', 'unknown', 'system', 'plain-zsh']) {
    assert.deepEqual(TerminalPaste.resolveBackendPlan({ backend, paneMatches: true }), {
      mode: 'path',
      injection: 'path',
    });
  }
  assert.deepEqual(TerminalPaste.resolveBackendPlan({ backend: 'grok', paneMatches: false }), {
    mode: 'path',
    injection: 'path',
  });
});

test('Codex image paste uploads in path mode and uses term.paste adapter', async () => {
  const event = pasteEvent([imageItem()]);
  const uploads = [];
  const paths = [];
  let markerRead = 0;
  const controller = TerminalPaste.createController({
    getContext: () => ({ backend: 'codex', paneMatches: true, canInput: true }),
    upload: async (_file, mode) => {
      uploads.push(mode);
      return { ok: true, abs_path: '/Users/dev/workspace/Screenshot/a.png', paste_id: 'p1', clipboard_prepared: false };
    },
    pastePath: (path) => { paths.push(path); return true; },
    sendNative: () => { throw new Error('Codex must not send native paste'); },
    readMarkers: () => (markerRead++ ? { images: 1, failures: 0 } : { images: 0, failures: 0 }),
    sleep: async () => {},
  });

  await controller.handlePasteEvent(event);
  assert.equal(event.defaultPrevented, true);
  assert.equal(event.immediateStopped, true);
  assert.deepEqual(uploads, ['path']);
  assert.deepEqual(paths, ['/Users/dev/workspace/Screenshot/a.png']);
});

test('Grok image paste prepares native clipboard, sends one Ctrl-V, then clears', async () => {
  const event = pasteEvent([imageItem()]);
  const sent = [];
  const cleared = [];
  let markerRead = 0;
  const controller = TerminalPaste.createController({
    getContext: () => ({ backend: 'grok', paneMatches: true, canInput: true }),
    upload: async (_file, mode) => ({
      ok: true,
      mode,
      abs_path: '/Users/dev/workspace/Screenshot/g.png',
      paste_id: 'g1',
      clipboard_prepared: true,
    }),
    pastePath: () => { throw new Error('successful Grok native paste must not duplicate path injection'); },
    sendNative: (text) => { sent.push(text); return true; },
    clear: async (pasteId) => { cleared.push(pasteId); },
    readMarkers: () => (markerRead++ ? { images: 1, failures: 0 } : { images: 0, failures: 0 }),
    sleep: async () => {},
  });

  await controller.handlePasteEvent(event);
  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(sent, ['\x16']);
  assert.deepEqual(cleared, ['g1']);
});

test('unknown/system clipboard paste never sends Ctrl-V', async () => {
  for (const backend of ['unknown', 'system']) {
    const event = pasteEvent([imageItem(`${backend}.png`)]);
    let nativeCount = 0;
    let pathCount = 0;
    let markerRead = 0;
    const controller = TerminalPaste.createController({
      getContext: () => ({ backend, paneMatches: true, canInput: true }),
      upload: async () => ({ ok: true, abs_path: '/tmp/image.png', paste_id: 'x', clipboard_prepared: false }),
      pastePath: () => { pathCount += 1; return true; },
      sendNative: () => { nativeCount += 1; return true; },
      readMarkers: () => (markerRead++ ? { images: 1, failures: 0 } : { images: 0, failures: 0 }),
      sleep: async () => {},
    });
    await controller.handlePasteEvent(event);
    assert.equal(nativeCount, 0, backend);
    assert.equal(pathCount, 1, backend);
  }
});

test('single-flight rejects overlap but releases after an exception', async () => {
  let releaseUpload;
  const firstUpload = new Promise((resolve) => { releaseUpload = resolve; });
  let uploads = 0;
  const statuses = [];
  const controller = TerminalPaste.createController({
    getContext: () => ({ backend: 'codex', paneMatches: true, canInput: true }),
    upload: async () => {
      uploads += 1;
      if (uploads === 1) return firstUpload;
      throw new Error('expected upload failure');
    },
    pastePath: () => true,
    readMarkers: () => ({ images: 0, failures: 0 }),
    status: (message) => statuses.push(message),
    sleep: async () => {},
    confirmTimeoutMs: 0,
  });

  const first = controller.handlePasteEvent(pasteEvent([imageItem('one.png')]));
  const overlap = await controller.handlePasteEvent(pasteEvent([imageItem('two.png')]));
  assert.equal(overlap.busy, true);
  releaseUpload({ ok: true, abs_path: '/tmp/one.png', paste_id: 'one', clipboard_prepared: false });
  await first;
  const failed = await controller.handlePasteEvent(pasteEvent([imageItem('three.png')]));
  assert.equal(failed.ok, false);
  assert.equal(controller.isBusy(), false);
  assert.ok(statuses.some((message) => message.includes('处理中')));
});
