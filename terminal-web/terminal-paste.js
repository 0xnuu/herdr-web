(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.TerminalPaste = api;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  var MAX_IMAGES = 5;
  var DEFAULT_CONFIRM_TIMEOUT_MS = 3000;
  var DEFAULT_POLL_MS = 100;

  function arrayFrom(value) {
    if (!value) return [];
    try { return Array.prototype.slice.call(value); }
    catch (_) {
      var result = [];
      for (var i = 0; i < Number(value.length || 0); i += 1) result.push(value[i]);
      return result;
    }
  }

  function isImageType(value) {
    return /^image\//i.test(String(value || ''));
  }

  function clipboardText(data) {
    if (!data || typeof data.getData !== 'function') return '';
    try { return String(data.getData('text/plain') || data.getData('text') || ''); }
    catch (_) { return ''; }
  }

  /** Respect DataTransferItem order: the first usable text or image wins. */
  function chooseClipboardPayload(data) {
    if (!data) return { kind: 'none', text: '', files: [] };
    var items = arrayFrom(data.items);
    var firstKind = '';
    var images = [];

    for (var i = 0; i < items.length; i += 1) {
      var item = items[i];
      if (!item) continue;
      var kind = String(item.kind || '').toLowerCase();
      var type = String(item.type || '').toLowerCase();
      if (!firstKind && kind === 'string' && (type === 'text' || type.indexOf('text/') === 0)) {
        firstKind = 'text';
        break;
      }
      if (kind === 'file' && isImageType(type)) {
        if (!firstKind) firstKind = 'image';
        if (firstKind === 'image' && images.length < MAX_IMAGES && typeof item.getAsFile === 'function') {
          var file = item.getAsFile();
          if (file) images.push(file);
        }
      }
    }

    if (firstKind === 'text') {
      return { kind: 'text', text: clipboardText(data), files: [] };
    }
    if (firstKind === 'image' && images.length) {
      return { kind: 'image', text: '', files: images.slice(0, MAX_IMAGES) };
    }

    // Safari may expose clipboard files without DataTransferItem entries.
    var fallbackFiles = arrayFrom(data.files).filter(function (file) {
      return file && isImageType(file.type);
    }).slice(0, MAX_IMAGES);
    if (fallbackFiles.length) return { kind: 'image', text: '', files: fallbackFiles };

    var text = clipboardText(data);
    if (text) return { kind: 'text', text: text, files: [] };
    return { kind: 'none', text: '', files: [] };
  }

  function normalizeBackend(value) {
    var backend = String(value || '').trim().toLowerCase();
    if (backend === 'shell' || backend === 'zsh' || backend === 'terminal') return 'system';
    return backend || 'unknown';
  }

  function resolveBackendPlan(context) {
    context = context || {};
    var backend = normalizeBackend(context.backend);
    if (backend === 'grok' && context.paneMatches === true) {
      return { mode: 'native', injection: 'native' };
    }
    return { mode: 'path', injection: 'path' };
  }

  function countMatches(text, pattern) {
    var matches = String(text || '').match(pattern);
    return matches ? matches.length : 0;
  }

  function markerCountsFromText(text) {
    return {
      images: countMatches(text, /\[Image #\d+\]/g),
      failures: countMatches(text, /Failed to paste image/g),
    };
  }

  function terminalBufferText(term) {
    try {
      var buffer = term && term.buffer && term.buffer.active;
      if (!buffer || typeof buffer.getLine !== 'function') return '';
      var length = Number(buffer.length || 0);
      if (!length) length = Number(buffer.baseY || 0) + Number(term.rows || 0);
      var lines = [];
      for (var i = 0; i < length; i += 1) {
        var line = buffer.getLine(i);
        if (line) lines.push(line.translateToString(true));
      }
      return lines.join('\n');
    } catch (_) {
      return '';
    }
  }

  function markerCountsFromTerm(term) {
    return markerCountsFromText(terminalBufferText(term));
  }

  function sameTarget(before, after) {
    before = before || {};
    after = after || {};
    return String(before.transport || '') === String(after.transport || '')
      && String(before.paneId || '') === String(after.paneId || '')
      && String(before.targetKey || '') === String(after.targetKey || '');
  }

  function defaultSleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function createController(options) {
    options = options || {};
    var upload = options.upload;
    var clear = options.clear || function () { return Promise.resolve({ ok: true, cleared: false }); };
    var getContext = options.getContext || function () { return {}; };
    var pastePath = options.pastePath || function () { return false; };
    var sendNative = options.sendNative || function () { return false; };
    var readMarkers = options.readMarkers || function () { return { images: 0, failures: 0 }; };
    var status = options.status || function () {};
    var sleep = options.sleep || defaultSleep;
    var confirmTimeoutMs = options.confirmTimeoutMs == null
      ? DEFAULT_CONFIRM_TIMEOUT_MS
      : Math.max(0, Number(options.confirmTimeoutMs) || 0);
    var pollMs = Math.max(25, Number(options.pollMs) || DEFAULT_POLL_MS);
    var busy = false;

    if (typeof upload !== 'function') throw new TypeError('upload adapter required');

    async function waitForConfirmation(baseline) {
      var attempts = Math.max(1, Math.ceil(confirmTimeoutMs / pollMs));
      for (var i = 0; i < attempts; i += 1) {
        var current = readMarkers() || {};
        if (Number(current.images || 0) > Number(baseline.images || 0)) return 'success';
        if (Number(current.failures || 0) > Number(baseline.failures || 0)) return 'failure';
        if (i + 1 < attempts) await sleep(pollMs);
      }
      return 'timeout';
    }

    async function clearPrepared(result) {
      if (!result || !result.clipboard_prepared || !result.paste_id) return false;
      try {
        await clear(result.paste_id);
        return true;
      } catch (_) {
        // The service-side five-second fallback remains armed.
        return false;
      }
    }

    async function processImage(file, index, total) {
      var initial = getContext() || {};
      if (initial.canInput === false) throw new Error('当前终端不可输入');
      var plan = resolveBackendPlan(initial);
      var baseline = readMarkers() || { images: 0, failures: 0 };
      status('正在上传图片 ' + (index + 1) + '/' + total + '…', false);
      var result = await upload(file, plan.mode);
      var clipboardCleared = false;
      try {
        if (!result || result.ok !== true || !result.abs_path) throw new Error('图片上传失败');
        var current = getContext() || {};
        if (!sameTarget(initial, current)) throw new Error('终端目标已变化，图片未发送');

        var injected = false;
        if (plan.injection === 'native') {
          if (!result.clipboard_prepared) throw new Error('远端图片剪贴板未准备好');
          status('正在发送图片 ' + (index + 1) + '/' + total + ' 到 Grok…', false);
          injected = sendNative('\x16', initial) === true;
        } else {
          status('正在粘贴图片路径 ' + (index + 1) + '/' + total + '…', false);
          // xterm's paste API preserves bracketed paste and IME behavior.
          injected = pastePath(result.abs_path, initial) === true;
        }
        if (!injected) throw new Error('当前终端未接受图片输入');

        var outcome = await waitForConfirmation(baseline);
        if (outcome === 'success') {
          status('图片 ' + (index + 1) + '/' + total + ' 已确认', false);
        } else if (outcome === 'failure') {
          clipboardCleared = await clearPrepared(result);
          if (plan.injection === 'native' && sameTarget(initial, getContext() || {})) {
            pastePath(result.abs_path, initial);
            status('Grok 图片粘贴失败，已降级为路径', true);
          } else {
            status('图片粘贴失败', true);
          }
        } else {
          status('图片 ' + (index + 1) + '/' + total + ' 已发送但未确认', true);
        }
        return { ok: outcome !== 'failure', outcome: outcome, paste_id: result.paste_id };
      } finally {
        if (result && result.clipboard_prepared && !clipboardCleared) {
          await clearPrepared(result);
        }
      }
    }

    async function handlePasteEvent(event) {
      var data = event && (event.clipboardData || (typeof window !== 'undefined' && window.clipboardData));
      var payload = chooseClipboardPayload(data);
      if (payload.kind !== 'image') return { ok: true, handled: false, kind: payload.kind };

      // Stop xterm/browser from also emitting the raw Cmd/Ctrl-V.
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
      if (event && typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();

      if (busy) {
        status('上一批图片仍在处理中，请稍候', true);
        return { ok: false, handled: true, busy: true };
      }

      busy = true;
      var results = [];
      try {
        for (var i = 0; i < payload.files.length; i += 1) {
          results.push(await processImage(payload.files[i], i, payload.files.length));
        }
        return { ok: results.every(function (item) { return item.ok; }), handled: true, results: results };
      } catch (error) {
        status(error && error.message ? error.message : '图片粘贴失败', true);
        return { ok: false, handled: true, error: error };
      } finally {
        busy = false;
      }
    }

    return {
      handlePasteEvent: handlePasteEvent,
      isBusy: function () { return busy; },
    };
  }

  function bindPasteCapture(textarea, controller, isFocused) {
    if (!textarea || !controller || typeof controller.handlePasteEvent !== 'function') return function () {};
    var listener = function (event) {
      var focused = typeof isFocused === 'function'
        ? isFocused(event)
        : (event.target === textarea && (!textarea.ownerDocument || textarea.ownerDocument.activeElement === textarea));
      if (!focused) return;
      controller.handlePasteEvent(event);
    };
    textarea.addEventListener('paste', listener, true);
    return function () { textarea.removeEventListener('paste', listener, true); };
  }

  return {
    MAX_IMAGES: MAX_IMAGES,
    bindPasteCapture: bindPasteCapture,
    chooseClipboardPayload: chooseClipboardPayload,
    createController: createController,
    markerCountsFromTerm: markerCountsFromTerm,
    markerCountsFromText: markerCountsFromText,
    resolveBackendPlan: resolveBackendPlan,
    sameTarget: sameTarget,
  };
}));
