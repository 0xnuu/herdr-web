import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { JSDOM } from 'jsdom';


const root = path.resolve(import.meta.dirname, '..');
const html = readFileSync(path.join(root, 'mini.html'), 'utf8');
const uploadSource = readFileSync(path.join(root, 'mini-file-viewers.js'), 'utf8');

function uploadDom(fetchImpl) {
  const dom = new JSDOM(`<!doctype html><html><body>
    <button id="md-back"></button><button id="md-download"></button>
    <div id="md-title"></div><div id="md-body"></div><div id="md-viewer"></div>
    <button id="html-back"></button><button id="html-download"></button>
    <div id="html-title"></div><iframe id="html-frame"></iframe><div id="html-viewer"></div>
    <img id="img-preview"><div id="img-viewer"></div>
    <label id="btn-upload" for="upload-input">+ 上传文件</label>
    <input id="upload-input" type="file" multiple>
    <button id="btn-back"></button><button id="btn-mkdir"></button>
    <button id="btn-refresh"></button><button id="btn-edit"></button>
    <button id="btn-sort"></button><div id="file-list"></div>
  </body></html>`, {
    runScripts: 'outside-only',
    url: 'https://remote.example.com/mini#tab=files',
  });
  const { window } = dom;
  const events = [];
  const toasts = [];
  const alerts = [];
  const loads = [];
  window.API = '/files-api';
  window.currentPath = 'Documents';
  window.editMode = false;
  window.selectedFiles = new Set();
  window.fileList = window.document.getElementById('file-list');
  window.logEvent = (name, data) => events.push({ name, data });
  window.showToast = message => toasts.push(message);
  window.loadDir = value => loads.push(value);
  window.fetch = fetchImpl;
  window.alert = message => alerts.push(String(message));
  window.confirm = () => true;
  window.prompt = () => null;
  window.DOMPurify = { sanitize: value => value };
  window.URL.createObjectURL = () => 'blob:test';
  window.URL.revokeObjectURL = () => {};
  window.eval(uploadSource);
  loads.length = 0;
  return { dom, window, events, toasts, alerts, loads };
}

function selectFiles(window, files) {
  const input = window.document.getElementById('upload-input');
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: files,
  });
  input.dispatchEvent(new window.Event('change'));
  return input;
}

async function waitFor(predicate, message) {
  const deadline = Date.now() + 1000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(message || 'condition timed out');
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

test('Files upload uses the native unrestricted file picker for documents', () => {
  const dom = new JSDOM(html);
  const trigger = dom.window.document.getElementById('btn-upload');
  const input = dom.window.document.getElementById('upload-input');

  assert.equal(trigger.tagName, 'LABEL');
  assert.equal(trigger.getAttribute('for'), 'upload-input');
  assert.match(trigger.textContent, /上传文件/);
  assert.match(trigger.getAttribute('aria-label') || '', /文档/);
  assert.equal(input.type, 'file');
  assert.equal(input.multiple, true);
  assert.notEqual(input.getAttribute('accept'), 'image/*');
  assert.match(html, /mini-file-viewers\.js\?v=20260802-mobile-composer1/);
});

test('a DOCX upload preserves the file and blocks duplicate selection while pending', async () => {
  let resolveUpload;
  const requests = [];
  const fixture = uploadDom((url, options) => {
    requests.push({ url, options });
    return new Promise(resolve => { resolveUpload = resolve; });
  });
  const docx = new fixture.window.File(
    [new Uint8Array([0x50, 0x4b, 0x03, 0x04])],
    '季度报告.docx',
    { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  );

  const input = selectFiles(fixture.window, [docx]);
  const trigger = fixture.window.document.getElementById('btn-upload');
  await waitFor(() => requests.length === 1, 'upload request did not start');

  assert.equal(requests[0].url, '/files-api/upload');
  assert.equal(requests[0].options.method, 'POST');
  assert.equal(requests[0].options.body.get('path'), 'Documents');
  assert.equal(requests[0].options.body.get('file').name, '季度报告.docx');
  assert.equal(input.disabled, true);
  assert.equal(trigger.getAttribute('aria-disabled'), 'true');
  assert.match(trigger.textContent, /上传中/);

  resolveUpload({
    ok: true,
    status: 200,
    json: async () => ({ ok: true, name: '季度报告.docx' }),
  });
  await waitFor(() => fixture.loads.length === 1, 'successful upload did not refresh');

  assert.deepEqual(fixture.loads, ['Documents']);
  assert.match(fixture.toasts.at(-1), /已上传.*季度报告\.docx/);
  assert.equal(input.disabled, false);
  assert.equal(trigger.getAttribute('aria-disabled'), 'false');
  assert.equal(trigger.textContent.trim(), '+ 上传文件');
});

test('a partial document batch refreshes successful files and reports one clear failure', async () => {
  const requests = [];
  const fixture = uploadDom(async (url, options) => {
    const file = options.body.get('file');
    requests.push({ url, name: file.name });
    if (file.name.endsWith('.docx')) {
      return {
        ok: false,
        status: 413,
        json: async () => ({ detail: 'file too large (max 50MB)' }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, name: file.name }) };
  });
  const pdf = new fixture.window.File(['pdf'], '说明书.pdf', { type: 'application/pdf' });
  const docx = new fixture.window.File(['docx'], '大型附件.docx', {
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });

  selectFiles(fixture.window, [pdf, docx]);
  await waitFor(() => fixture.alerts.length === 1, 'partial upload failure was not reported');

  assert.deepEqual(requests.map(item => item.name), ['说明书.pdf', '大型附件.docx']);
  assert.deepEqual(fixture.loads, ['Documents']);
  assert.match(fixture.toasts.at(-1), /成功 1 个.*失败 1 个/);
  assert.match(fixture.alerts[0], /大型附件\.docx/);
  assert.match(fixture.alerts[0], /小于 50 MB/);
});
