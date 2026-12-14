  // =============================================
  // Terminal panel — dual transport
  //   system  → ttyd host shell（Herdr 外，无 HERDR_ENV）
  //   agent   → Herdr pane bridge（当前选中 Agent 原始 pane）
  //   session → Herdr PTY bridge（完整 named Session TUI）
  // H = 选择 Session；X = 返回 system
  // =============================================
  // `term` / `fitAddon` / `ws` / `connecting` 等在 mini-terminal-state.js
  term = null;
  fitAddon = null;
  ws = null;
  connecting = false;

  var TTYD_BASE = '/ttyd';
  var herdrTermWs = null;
  var herdrTermMode = 'observe';
  var herdrTermConnectedPaneId = '';
  var herdrTermConnectedPane = null;
  var herdrTermConnectedSession = '';
  var herdrTermTargetMode = 'system'; // system | agent | session
  var herdrTermManualClose = false;
  var herdrTermInitializedLocal = false;
  var herdrTermResizeTimer = 0;
  var herdrTermEnsuring = false;
  var herdrTermAutoRetry = 0;
  var herdrTermAutoRetryTimer = 0;
  var herdrTermToolbarResizeObserver = null;
  var ttydEncoder = new TextEncoder();
  var ttydDecoder = new TextDecoder();
  var ttydConnectGeneration = 0;
  var herdrFrameDecoder = new TextDecoder('utf-8', { fatal: false });
  var ttydTransport = 'none'; // none | ttyd | herdr
  var HERDR_MOBILE_HINT_KEY = 'mini_herdr_terminal_hint_dismissed_until_v1';
  var HERDR_MOBILE_HINT_MS = 72 * 60 * 60 * 1000;
  var HERDR_MOBILE_HINT_TEXT = 'herdr 是桌面 TUI，手机建议回 Agent 页操作 →';
  var HERDR_SESSION_INVENTORY_URL = '/files-api/term/runtime/herdr-sessions?include_snapshot=1';
  var herdrTermStatusText = 'Ctrl — next key sends Ctrl+key';
  var herdrMobileHintVisible = false;
  var herdrMobileHintDismissedUntil = 0;
  var herdrSessionPickerPreviousFocus = null;
  var herdrSessionPickerBusy = false;
  var herdrNavigatorPreviousFocus = null;
  var herdrNavigatorBusy = false;
  var terminalPasteController = null;

  function terminalRequestedPane() {
    return window.__herdrTerminalRequestedPane || window.__herdrSelectedPane || null;
  }

  function rememberCoreTerminal(paneId) {
    try {
      if (/^core:core:t[0-9a-z]+$/.test(String(paneId || ''))) sessionStorage.setItem('mini_core_terminal_v1', paneId);
      else sessionStorage.removeItem('mini_core_terminal_v1');
    } catch (_) {}
  }

  function restoreCoreTerminal() {
    try {
      var id = sessionStorage.getItem('mini_core_terminal_v1');
      if (/^core:core:t[0-9a-z]+$/.test(String(id || '')) && !terminalRequestedPane()) {
        window.__herdrTerminalRequestedPane = { id: id, runtime: 'core' };
        window.__herdrTerminalPreferAgent = true;
        herdrTermTargetMode = 'agent';
      }
    } catch (_) {}
  }

  // ---- Local device clipboard (browser device, never host pbcopy) ----
  var lastOsc52At = 0;
  function copyTermToDeviceClipboard(text) {
    text = String(text || '');
    if (!text) return Promise.resolve(false);
    if (typeof copyTextSmart === 'function') {
      return Promise.resolve(copyTextSmart(text)).then(function (ok) { return !!ok; }).catch(function () { return false; });
    }
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(function () { return true; }).catch(function () {
        return fallbackCopy(text);
      });
    }
    return Promise.resolve(fallbackCopy(text));
  }
  function fallbackCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
      document.body.appendChild(ta);
      ta.focus({ preventScroll: true });
      ta.select();
      ta.setSelectionRange(0, ta.value.length);
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return !!ok;
    } catch (e) { return false; }
  }
  function termSelectionText() {
    if (!term || !term.getSelection) return '';
    return String(term.getSelection() || '').replace(/\u00a0/g, ' ');
  }
  function decodeOsc52Payload(b64) {
    try {
      var raw = atob(b64);
      var bytes = new Uint8Array(raw.length);
      for (var i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
      return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    } catch (e) { return ''; }
  }
  function consumeOsc52ForLocalClip(data) {
    if (!data || data.indexOf('\x1b]52;') === -1) return data;
    return data.replace(/\x1b\]52;[^;]*;([A-Za-z0-9+/=]*)(?:\x07|\x1b\\)/g, function (_m, b64) {
      if (b64 && b64 !== '?') {
        var text = decodeOsc52Payload(b64);
        if (text) {
          var now = Date.now();
          if (now - lastOsc52At > 80) {
            lastOsc52At = now;
            copyTermToDeviceClipboard(text).then(function (ok) {
              if (ok) termToast('已复制到本机 ' + text.length + ' 字');
            });
          }
        }
      }
      return '';
    });
  }
  function getVisibleTerminalText() {
    try {
      if (!term || !term.buffer || !term.buffer.active) return '';
      var buf = term.buffer.active;
      var start = typeof buf.viewportY === 'number' ? buf.viewportY : 0;
      var rows = term.rows || 24;
      var lines = [];
      for (var i = start; i < start + rows; i++) {
        var line = buf.getLine(i);
        if (line) lines.push(line.translateToString(true));
      }
      return lines.join('\n').trimEnd();
    } catch (e) { return ''; }
  }
  function copySelectionOrViewport() {
    var text = termSelectionText();
    if (!text || !text.trim()) text = getVisibleTerminalText();
    if (!text || !text.trim()) {
      termToast('没有可复制内容', true);
      return Promise.resolve(false);
    }
    return copyTermToDeviceClipboard(text).then(function (ok) {
      termToast(ok ? ('已复制到本机 ' + text.length + ' 字') : '复制失败', !ok);
      return ok;
    });
  }


  function termToast(msg, isError) {
    var el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.toggle('error', !!isError);
    el.classList.add('show');
    clearTimeout(termToast._t);
    termToast._t = setTimeout(function () { el.classList.remove('show'); }, 3200);
  }

  function termLog(msg, color) {
    try {
      if (term) term.writeln('\x1b[' + (color || '90') + 'm' + msg + '\x1b[0m');
    } catch (_) {}
  }

  function isHerdrPaneId(id) {
    if (typeof id !== 'string') return false;
    // Herdr inventory is multi-session. Match the session-name contract used
    // by the session manager, then keep the native pane segment printable and
    // bounded before it reaches the authenticated bridge endpoint.
    return /^core:core:t[0-9a-z]+$/.test(id)
      || /^herdr:[A-Za-z0-9][A-Za-z0-9._-]{0,62}:[\x21-\x7e]{1,256}$/.test(id);
  }

  function isHerdrSessionName(name) {
    return name === 'default' || /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(String(name || ''));
  }

  function terminalBridgePath(paneId, opts) {
    opts = opts || {};
    var q = new URLSearchParams({
      cols: String(opts.cols || 100),
      rows: String(opts.rows || 30),
    });
    if (opts.takeover) q.set('takeover', 'true');
    return '/files-api/term/runtime/terminal/' + encodeURIComponent(paneId) + '?' + q.toString();
  }

  function terminalSessionBridgePath(sessionName, opts) {
    opts = opts || {};
    var q = new URLSearchParams({
      cols: String(opts.cols || 100),
      rows: String(opts.rows || 30),
    });
    return '/files-api/term/runtime/terminal/session/' + encodeURIComponent(sessionName) + '?' + q.toString();
  }

  function decodeBase64Bytes(encoded) {
    var binary = atob(String(encoded || ''));
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  function setTermStatus(text) {
    herdrTermStatusText = String(text || '');
    var hint = document.getElementById('hint');
    var label = document.getElementById('hint-text');
    if (hint) hint.dataset.termStatus = herdrTermStatusText;
    if (label && (!hint || !hint.classList.contains('herdr-mobile'))) {
      label.textContent = herdrTermStatusText;
    }
  }

  function paneSuggestsHerdrMobileHint(pane) {
    if (!pane || typeof pane !== 'object') return false;
    var backend = String(pane.backend || pane.detected_backend || '').trim().toLowerCase();
    if (['claude', 'codex', 'grok'].indexOf(backend) >= 0) return true;
    var commands = [
      pane.command,
      pane.pane_current_command,
      pane.foreground_command,
      pane.current_command,
    ];
    for (var i = 0; i < commands.length; i++) {
      var first = String(commands[i] || '').trim().split(/\s+/)[0] || '';
      var basename = first.split('/').pop().toLowerCase();
      if (/^(?:herdr|claude(?:-s)?|codex(?:-s)?|grok)$/.test(basename)) return true;
    }
    return false;
  }

  function shouldShowHerdrMobileHint(context) {
    if (!context || typeof context !== 'object') return false;
    return context.mobile === true
      && context.terminalActive === true
      && (context.targetMode === 'agent' || context.targetMode === 'session')
      && context.transport === 'herdr'
      && context.agentPane === true
      && context.suppressed !== true;
  }

  function isHerdrMobileHintSuppressed(raw, now) {
    var until = Number(raw);
    var current = Number(now);
    if (!Number.isFinite(current)) current = Date.now();
    return Number.isFinite(until) && until > current;
  }

  function readHerdrMobileHintSuppression(now) {
    var current = Number(now);
    if (!Number.isFinite(current)) current = Date.now();
    if (herdrMobileHintDismissedUntil > current) return true;
    try {
      return isHerdrMobileHintSuppressed(localStorage.getItem(HERDR_MOBILE_HINT_KEY), current);
    } catch (_) {
      return false;
    }
  }

  function syncHerdrMobileHint() {
    var hint = document.getElementById('hint');
    var label = document.getElementById('hint-text');
    var close = document.getElementById('hint-close');
    if (!hint || !label || !close) return false;
    var datasetScale = Number(document.documentElement.dataset.pageScale);
    var cssScale = Number(getComputedStyle(document.documentElement).getPropertyValue('--page-scale'));
    var scale = Math.max(.7, Math.min(1.4, datasetScale || cssScale || 1));
    document.documentElement.style.setProperty('--mobile-touch-size', (44 / scale).toFixed(3) + 'px');
    var mobile = document.documentElement.classList.contains('mobile');
    var terminalActive = document.body.classList.contains('tab-term');
    var pane = herdrTermConnectedPane || terminalRequestedPane();
    var visible = shouldShowHerdrMobileHint({
      mobile: mobile,
      terminalActive: terminalActive,
      targetMode: herdrTermTargetMode,
      transport: ttydTransport,
      agentPane: herdrTermTargetMode === 'session' || paneSuggestsHerdrMobileHint(pane),
      suppressed: readHerdrMobileHintSuppression(Date.now()),
    });

    hint.classList.toggle('herdr-mobile', visible);
    hint.classList.toggle('on', visible);
    hint.setAttribute('aria-hidden', visible ? 'false' : 'true');
    close.hidden = !visible;
    label.textContent = visible ? HERDR_MOBILE_HINT_TEXT : herdrTermStatusText;

    if (visible !== herdrMobileHintVisible) {
      herdrMobileHintVisible = visible;
      if (term && fitAddon) {
        requestAnimationFrame(function () {
          var panel = document.getElementById('term-panel');
          if (!document.body.classList.contains('tab-term')
            || !panel
            || !panel.classList.contains('active')
            || getComputedStyle(panel).display === 'none') return;
          wsResize();
        });
      }
    }
    return visible;
  }

  function dismissHerdrMobileHint() {
    herdrMobileHintDismissedUntil = Date.now() + HERDR_MOBILE_HINT_MS;
    try {
      localStorage.setItem(HERDR_MOBILE_HINT_KEY, String(herdrMobileHintDismissedUntil));
    } catch (_) {}
    syncHerdrMobileHint();
  }

  function bindHerdrMobileHint() {
    var hint = document.getElementById('hint');
    var link = document.getElementById('hint-link');
    var close = document.getElementById('hint-close');
    if (!hint || !link || !close || hint.dataset.herdrMobileBound === '1') return;
    hint.dataset.herdrMobileBound = '1';
    link.addEventListener('click', function () {
      var agentTab = document.querySelector('.tab[data-tab="claude"]');
      if (agentTab) agentTab.click();
      syncHerdrMobileHint();
    });
    close.addEventListener('click', dismissHerdrMobileHint);
    var termTab = document.querySelector('.tab[data-tab="term"]');
    if (termTab) {
      termTab.addEventListener('click', function () {
        setTimeout(syncHerdrMobileHint, 0);
      });
    }
    window.addEventListener('resize', syncHerdrMobileHint, { passive: true });
    syncHerdrMobileHint();
  }

  function showReconnectOverlay() {
    var ov = document.getElementById('reconnect-overlay');
    if (ov) ov.classList.add('show');
  }

  function hideReconnectOverlay() {
    var ov = document.getElementById('reconnect-overlay');
    if (ov) ov.classList.remove('show');
  }

  function setToolbarEnabled(enabled) {
    document.querySelectorAll('#tb [data-terminal-input="1"]').forEach(function (btn) {
      btn.disabled = !enabled;
    });
    document.querySelectorAll('#home-btn, #exit-btn').forEach(function (btn) { btn.disabled = false; });
  }

  // HTTP RTT display used by mini-terminal-state.js startRttPing().
  function updateRttDisplay(ms) {
    if (!Number.isFinite(ms) || ms < 0) return;
    ms = Math.min(9999, Math.max(0, Math.round(ms)));
    var el = document.getElementById('rtt-display');
    if (!el) return;
    el.textContent = ms + 'ms';
    el.classList.remove('good', 'ok', 'slow');
    el.classList.add(ms < 100 ? 'good' : ms < 300 ? 'ok' : 'slow');
  }

  function terminalTransportConnected() {
    if (ttydTransport === 'ttyd' && ws && (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN)) return true;
    if (ttydTransport === 'herdr' && herdrTermWs && (herdrTermWs.readyState === WebSocket.CONNECTING || herdrTermWs.readyState === WebSocket.OPEN)) return true;
    return false;
  }

  function terminalPasteContext() {
    var pane = herdrTermConnectedPane || terminalRequestedPane();
    var selectedPaneId = String((pane && (pane.id || pane.pane_id)) || '');
    var backend = String((pane && (pane.backend || pane.detected_backend)) || 'unknown').toLowerCase();
    if (ttydTransport === 'herdr') {
      if (herdrTermTargetMode === 'session') {
        return {
          backend: 'unknown',
          transport: 'herdr',
          paneId: '',
          targetKey: 'herdr-session:' + String(herdrTermConnectedSession || ''),
          paneMatches: false,
          canInput: herdrTermMode === 'control'
            && !!herdrTermWs
            && herdrTermWs.readyState === WebSocket.OPEN,
        };
      }
      var connectedPaneId = String(herdrTermConnectedPaneId || '');
      return {
        backend: backend,
        transport: 'herdr',
        paneId: connectedPaneId,
        targetKey: 'herdr:' + connectedPaneId,
        paneMatches: !!connectedPaneId && selectedPaneId === connectedPaneId,
        canInput: herdrTermMode === 'control'
          && !!herdrTermWs
          && herdrTermWs.readyState === WebSocket.OPEN,
      };
    }
    return {
      backend: 'system',
      transport: 'ttyd',
      paneId: '',
      targetKey: 'ttyd:system',
      paneMatches: false,
      canInput: ttydTransport === 'ttyd' && !!ws && ws.readyState === WebSocket.OPEN,
    };
  }

  function terminalPasteFetchJson(url, options) {
    options = options || {};
    options.credentials = 'same-origin';
    options.cache = 'no-store';
    return fetch(url, options).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (body) {
        if (!response.ok) {
          var detail = body && body.detail;
          throw new Error(typeof detail === 'string' ? detail : ('Network Error: HTTP ' + response.status));
        }
        return body;
      });
    });
  }

  function uploadTerminalPasteImage(file, mode) {
    var form = new FormData();
    form.append('file', file, file.name || 'clipboard-image');
    form.append('mode', mode);
    return terminalPasteFetchJson('/files-api/term/image-paste', {
      method: 'POST',
      body: form,
    });
  }

  function clearTerminalPasteImage(pasteId) {
    return terminalPasteFetchJson('/files-api/term/image-paste/clear', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paste_id: pasteId }),
    });
  }

  function bindTerminalImagePaste() {
    if (!term || !term.textarea || !window.TerminalPaste || terminalPasteController) return;
    terminalPasteController = window.TerminalPaste.createController({
      getContext: terminalPasteContext,
      upload: uploadTerminalPasteImage,
      clear: clearTerminalPasteImage,
      pastePath: function (absPath, snapshot) {
        var current = terminalPasteContext();
        if (!current.canInput || !window.TerminalPaste.sameTarget(snapshot, current)) return false;
        term.paste(absPath);
        return true;
      },
      sendNative: function (text, snapshot) {
        var current = terminalPasteContext();
        if (!current.canInput
          || current.backend !== 'grok'
          || current.paneMatches !== true
          || !window.TerminalPaste.sameTarget(snapshot, current)) return false;
        return termSend({ type: 'terminal.input', text: text });
      },
      readMarkers: function () { return window.TerminalPaste.markerCountsFromTerm(term); },
      status: function (message, isError) { termToast(message, isError); },
    });
    window.TerminalPaste.bindPasteCapture(term.textarea, terminalPasteController, function (event) {
      return event.target === term.textarea && document.activeElement === term.textarea;
    });
  }

  function ensureTerminalConnected(prefer) {
    prefer = prefer || herdrTermTargetMode || 'system';
    if (prefer === 'session') {
      if (terminalTransportConnected()
        && ttydTransport === 'herdr'
        && herdrTermTargetMode === 'session'
        && herdrTermConnectedSession) {
        buildSimpleToolbar(true);
        try { if (fitAddon) fitAddon.fit(); } catch (_) {}
        focusTerminal();
        return;
      }
      if (herdrTermConnectedSession) {
        connectHerdrSessionTui(herdrTermConnectedSession, { keepBuffer: true });
        return;
      }
      setTermStatus('Session 目标丢失');
      termToast('Session 目标丢失，请重新选择', true);
      openHerdrSessionPicker();
      return;
    }
    if (prefer === 'agent' && terminalTransportConnected() && ttydTransport === 'herdr') {
      var selected = terminalRequestedPane();
      var selectedId = String((selected && selected.id) || '');
      if (!selectedId || selectedId === String(herdrTermConnectedPaneId || '')) {
        buildSimpleToolbar(true);
        try { if (fitAddon) fitAddon.fit(); } catch (_) {}
        focusTerminal();
        return;
      }
    }
    if (prefer === 'system' && terminalTransportConnected() && ttydTransport === 'ttyd') {
      try { if (fitAddon) fitAddon.fit(); } catch (_) {}
      setToolbarEnabled(true);
      focusTerminal();
      return;
    }
    herdrTermEnsuring = false;
    connecting = false;
    resolveTermTarget(prefer);
  }


  function focusTerminal() {
    try { if (term) term.focus(); } catch (_) {}
  }

  // ── disconnect helpers ──────────────────────────────────────────
  function disconnectHerdr(options) {
    var opts = options || {};
    herdrTermManualClose = true;
    clearTerminalInputProgress();
    clearTimeout(herdrTermAutoRetryTimer);
    herdrTermAutoRetryTimer = 0;
    var old = herdrTermWs;
    herdrTermWs = null;
    if (!opts.preserveTarget) {
      herdrTermConnectedPaneId = '';
      herdrTermConnectedPane = null;
      herdrTermConnectedSession = '';
    }
    herdrFrameDecoder = new TextDecoder('utf-8', { fatal: false });
    if (!old) return;
    try {
      if (old.readyState === WebSocket.OPEN) {
        old.send(JSON.stringify({ type: 'terminal.release' }));
      }
    } catch (_) {}
    try {
      if (old.readyState < WebSocket.CLOSING) old.close(1000, 'switch');
    } catch (_) {}
  }

  function releaseMiniTerminalControl() {
    if (ttydTransport !== 'herdr') return;
    disconnectHerdr({ preserveTarget: true });
    ttydTransport = 'none';
    syncHerdrMobileHint();
  }

  function disconnectTtyd() {
    ttydConnectGeneration += 1;
    connecting = false;
    var old = ws;
    ws = null;
    if (!old) return;
    try {
      if (old.readyState < WebSocket.CLOSING) old.close(1000, 'switch');
    } catch (_) {}
  }

  function disconnectAll() {
    disconnectHerdr();
    disconnectTtyd();
    ttydTransport = 'none';
    syncHerdrMobileHint();
  }

  // ── ttyd host shell (system mode) ───────────────────────────────
  function ttydSendRaw(data) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    var enc = ttydEncoder.encode(data);
    var buf = new Uint8Array(enc.length + 1);
    buf[0] = 48; // '0'
    buf.set(enc, 1);
    ws.send(buf);
    return true;
  }

  function ttydResize() {
    if (!ws || ws.readyState !== WebSocket.OPEN || !term) return;
    ws.send(ttydEncoder.encode('1' + JSON.stringify({ columns: term.cols, rows: term.rows })));
  }

  function connectTtydHostShell() {
    if (!term) {
      try { termToast('终端未初始化', true); } catch (_) {}
      return;
    }
    if (connecting) {
      var since = connectTtydHostShell._since || 0;
      if (since && (Date.now() - since) < 8000) return;
      // Stuck connecting lock — force clean retry.
      connecting = false;
      try { disconnectTtyd(); } catch (_) {}
    }
    if (ws && (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN)) {
      buildSimpleToolbar(true);
      try { fitAddon.fit(); } catch (_) {}
      hideReconnectOverlay();
      setToolbarEnabled(true);
      setTermStatus('系统终端 · 真机 shell');
      return;
    }
    disconnectHerdr();
    disconnectTtyd();
    herdrTermManualClose = false;
    ttydTransport = 'ttyd';
    herdrTermTargetMode = 'system';
    rememberCoreTerminal('');
    herdrTermMode = 'control';
    var connectionGeneration = ttydConnectGeneration;
    buildSimpleToolbar(true);
    syncHerdrMobileHint();
    connecting = true;
    connectTtydHostShell._since = Date.now();
    setToolbarEnabled(false);
    setTermStatus('正在连接真机 shell…');
    try { fitAddon.fit(); } catch (_) {}
    try { term.reset(); } catch (_) {}
    try { termLog('[connecting host shell…]', '33'); } catch (_) {}

    // 尽力清掉历史 prefer-tmux 标记（入口脚本已默认 plain zsh；此处双保险）
    fetch('/files-api/term/prefer-tmux', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enable: false }),
    }).catch(function () {});

    fetch(TTYD_BASE + '/token', {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    })
      .then(function (r) {
        if (!r.ok) throw new Error('ttyd token HTTP ' + r.status);
        return r.json();
      })
      .then(function (data) {
        if (connectionGeneration !== ttydConnectGeneration || ttydTransport !== 'ttyd') return;
        if (!data || !data.token) throw new Error('ttyd token missing');
        var proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
        var url = proto + '//' + location.host + TTYD_BASE + '/ws';
        ws = new WebSocket(url, ['tty']);
        ws.binaryType = 'arraybuffer';
        var active = ws;
        ws.onopen = function () {
          if (active !== ws) return;
          connecting = false;
          connectTtydHostShell._since = 0;
          setToolbarEnabled(true);
          setTermStatus('系统终端 · 真机 plain zsh');
          hideReconnectOverlay();
          herdrTermAutoRetry = 0;
          try { termLog('[connected · host shell]', '32'); } catch (_) {}
          ws.send(ttydEncoder.encode(JSON.stringify({
            AuthToken: data.token,
            columns: term.cols,
            rows: term.rows,
          })));
          setTimeout(function () {
            try { fitAddon.fit(); } catch (_) {}
            ttydResize();
            focusTerminal();
          }, 120);
        };
        ws.onmessage = function (evt) {
          if (active !== ws) return;
          var raw;
          if (evt.data instanceof ArrayBuffer) raw = new Uint8Array(evt.data);
          else if (typeof evt.data === 'string') raw = ttydEncoder.encode(evt.data);
          else return;
          if (raw.length < 1) return;
          var cmd = String.fromCharCode(raw[0]);
          if (cmd === '0') {
            try { term.write(consumeOsc52ForLocalClip(ttydDecoder.decode(raw.slice(1), { stream: true }))); } catch (_) {}
          } else if (cmd === '1') {
            try {
              document.title = ttydDecoder.decode(raw.slice(1), { stream: true }) || 'Mini';
            } catch (_) {}
          }
        };
        ws.onclose = function (evt) {
          if (evt.target !== active || active !== ws) return;
          connecting = false;
          if (ws === active) ws = null;
          setToolbarEnabled(false);
          setTermStatus(evt.code === 1000 ? '已断开' : '连接已断开');
          if (ttydTransport === 'ttyd' && herdrTermTargetMode === 'system') {
            scheduleAutoReconnect('ttyd-close:' + evt.code);
          }
        };
        ws.onerror = function () {
          if (active !== ws) return;
          connecting = false;
          setToolbarEnabled(false);
          setTermStatus('Network Error');
          termLog('[Network Error: ttyd unavailable]', '31');
        };
      })
      .catch(function (err) {
        if (connectionGeneration !== ttydConnectGeneration || ttydTransport !== 'ttyd') return;
        connecting = false;
        setToolbarEnabled(false);
        setTermStatus('Network Error');
        termLog('[' + (err.message || 'Network Error') + ']', '31');
        termToast(err.message || 'Network Error', true);
        showReconnectOverlay();
      });
  }

  // ── herdr agent pane (agent mode) ───────────────────────────────
  var terminalInputAck = false;
  var terminalInputSeq = 0;
  var terminalPendingInput = new Map();
  var terminalInputTimer = 0;
  function showTerminalInputProgress() {
    clearTimeout(terminalInputTimer);
    var hint = document.getElementById('term-input-feedback');
    if (!hint) return;
    var first = terminalPendingInput.values().next().value;
    var delayed = first !== undefined && Date.now() - first >= 500;
    hint.hidden = !delayed;
    hint.textContent = delayed ? '输入传输确认中，请勿重复输入（' + terminalPendingInput.size + ' 笔）' : '';
    if (terminalPendingInput.size) terminalInputTimer = setTimeout(showTerminalInputProgress, 500);
  }
  function clearTerminalInputProgress() {
    terminalInputAck = false;terminalPendingInput.clear();showTerminalInputProgress();
  }
  function termSend(payload) {
    if (!herdrTermWs || herdrTermWs.readyState !== WebSocket.OPEN) return false;
    if (payload.type === 'terminal.input' && terminalInputAck) {
      payload = Object.assign({}, payload, { input_id: ++terminalInputSeq });
      terminalPendingInput.set(payload.input_id, Date.now());
      // Bound diagnostic state only; never buffer or replay keystrokes here.
      if (terminalPendingInput.size > 1024) terminalPendingInput.delete(terminalPendingInput.keys().next().value);
      showTerminalInputProgress();
    }
    try { herdrTermWs.send(JSON.stringify(payload)); }
    catch (_) { clearTerminalInputProgress();termToast('连接不可用，输入未发送', true);return false; }
    return true;
  }

  function updateTermMode(next) {
    herdrTermMode = next === 'control' ? 'control' : 'observe';
    var writable = herdrTermMode === 'control';
    if (term) term.options.cursorBlink = writable;
    var scope = herdrTermTargetMode === 'session'
      ? ('Session ' + String(herdrTermConnectedSession || ''))
      : 'Agent 终端';
    setTermStatus(scope + (writable ? ' · 控制中' : ' · 只读'));
    setToolbarEnabled(writable);
    if (!writable) termLog('[只读观察：可在 terminal-v2 显式 takeover]', '33');
  }

  function bindHerdrBridgeSocket(active, expected) {
    active.addEventListener('open', function () {
      if (active !== herdrTermWs) return;
      setTermStatus('正在授权…');
    });
    active.addEventListener('message', function (event) {
      if (active !== herdrTermWs) return;
      var payload;
      try { payload = JSON.parse(event.data); }
      catch (_) { termLog('[invalid frame]', '31'); return; }
      if (payload.type === 'terminal.input_ack') {
        terminalPendingInput.delete(payload.input_id);showTerminalInputProgress();return;
      }
      if (payload.type === 'terminal.ready') {
        clearTerminalInputProgress();terminalInputAck = payload.input_ack === true;
        if (expected.kind === 'session'
          && (payload.target !== 'session' || String(payload.session_name || '') !== expected.sessionName)) {
          setTermStatus('Session 目标不匹配');
          termLog('[Session target mismatch]', '31');
          herdrTermManualClose = true;
          try { active.close(1008, 'target mismatch'); } catch (_) {}
          showReconnectOverlay();
          return;
        }
        if (expected.kind === 'agent'
          && payload.pane_id
          && String(payload.pane_id) !== expected.paneId) {
          setTermStatus('Agent 目标不匹配');
          termLog('[Agent target mismatch]', '31');
          herdrTermManualClose = true;
          try { active.close(1008, 'target mismatch'); } catch (_) {}
          showReconnectOverlay();
          return;
        }
        clearTimeout(herdrTermAutoRetryTimer);
        herdrTermAutoRetryTimer = 0;
        herdrTermAutoRetry = 0;
        updateTermMode(payload.mode);
        hideReconnectOverlay();
        try { fitAddon.fit(); } catch (_) {}
        try { term.focus(); } catch (_) {}
        try {
          var targetLabel = expected.kind === 'session'
            ? ('session ' + expected.sessionName)
            : 'agent';
          termLog('[connected · ' + targetLabel + ' ' + (payload.mode || '') + ']', '32');
        } catch (_) {}
        termSend({ type: 'terminal.resize', cols: term.cols, rows: term.rows });
        return;
      }
      if (payload.type === 'terminal.dimensions') {
      if (herdrTermMode === 'observe' && Number.isInteger(payload.width) && Number.isInteger(payload.height)
          && payload.width > 0 && payload.height > 0 && payload.width <= 500 && payload.height <= 300) {
        term.resize(payload.width, payload.height);
      }
      return;
    }
    if (payload.type === 'terminal.frame') {
      if (herdrTermMode === 'observe' && payload.full && Number.isInteger(payload.width) && Number.isInteger(payload.height)
          && payload.width > 0 && payload.height > 0 && payload.width <= 500 && payload.height <= 300) term.resize(payload.width, payload.height);
        try {
          var bytes = decodeBase64Bytes(payload.bytes);
          var text = herdrFrameDecoder.decode(bytes, { stream: true });
          term.write(consumeOsc52ForLocalClip(text));
        } catch (_) { termLog('[frame decode error]', '31'); }
        return;
      }
      if (payload.type === 'terminal.closed') {
        setTermStatus(expected.kind === 'session' ? 'Session 已分离' : '已关闭');
        termLog('[' + (payload.reason || 'closed') + ']', '31');
        if (expected.kind === 'session') {
          herdrTermManualClose = true;
          setToolbarEnabled(false);
          showReconnectOverlay();
          return;
        }
        scheduleAutoReconnect('closed');
        return;
      }
      if (payload.type === 'terminal.error') {
        setTermStatus('不可用');
        termLog('[' + (payload.message || 'terminal error') + ']', '31');
        scheduleAutoReconnect('error');
      }
    });
    active.addEventListener('close', function (event) {
      if (event.target !== active || active !== herdrTermWs) return;
      if (herdrTermManualClose) {
        if (herdrTermWs === active) { herdrTermWs = null;clearTerminalInputProgress(); }
        herdrTermManualClose = false;
        return;
      }
      if (herdrTermWs === active) herdrTermWs = null;
      setTermStatus(event.code === 4401 ? '需要登录' : '连接已断开');
      if (ttydTransport === 'herdr') scheduleAutoReconnect('close:' + event.code);
    });
    active.addEventListener('error', function () {
      if (active !== herdrTermWs) return;
      setTermStatus('Network Error');
      termLog('[Network Error: terminal bridge unavailable]', '31');
    });
  }

  function connectTerm(paneId, opts) {
    opts = opts || {};
    var requestedTargetMode = 'agent';
    var selectedPane = terminalRequestedPane();
    var requestedPane = opts.pane
      || (herdrTermConnectedPane && String(herdrTermConnectedPane.id || '') === String(paneId) ? herdrTermConnectedPane : null)
      || (selectedPane && String(selectedPane.id || '') === String(paneId) ? selectedPane : null);
    if (!isHerdrPaneId(paneId)) {
      setTermStatus('无效 Herdr pane');
      termLog('[invalid herdr pane id]', '31');
      showReconnectOverlay();
      return;
    }
    if (!term) return;
    if (herdrTermWs && herdrTermConnectedPaneId === paneId && herdrTermWs.readyState === WebSocket.OPEN && !opts.takeover) {
      herdrTermTargetMode = requestedTargetMode;
      herdrTermConnectedPane = requestedPane;
      herdrTermConnectedSession = '';
      buildSimpleToolbar(true);
      setToolbarEnabled(herdrTermMode === 'control');
      try { fitAddon.fit(); } catch (_) {}
      hideReconnectOverlay();
      return;
    }
    disconnectTtyd();
    if (herdrTermWs) disconnectHerdr();
    herdrTermManualClose = false;
    ttydTransport = 'herdr';
    herdrTermTargetMode = requestedTargetMode;
    herdrTermConnectedSession = '';
    herdrFrameDecoder = new TextDecoder('utf-8', { fatal: false });
    syncHerdrMobileHint();
    hideReconnectOverlay();
    try { fitAddon.fit(); } catch (_) {}
    if (!opts.keepBuffer) {
      try { term.reset(); } catch (_) {}
    }
    herdrTermConnectedPaneId = paneId;
    herdrTermConnectedPane = requestedPane;
    rememberCoreTerminal(paneId);
    buildSimpleToolbar(true);
    setToolbarEnabled(false);
    setTermStatus(opts.takeover ? '正在接管…' : '正在连接 Agent…');
    var scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
    var path = terminalBridgePath(paneId, {
      cols: term.cols || 100,
      rows: term.rows || 30,
      takeover: !!opts.takeover,
    });
    herdrTermWs = new WebSocket(scheme + '//' + location.host + path);
    var active = herdrTermWs;
    bindHerdrBridgeSocket(active, { kind: 'agent', paneId: String(paneId) });
  }

  function connectHerdrSessionTui(sessionName, opts) {
    opts = opts || {};
    sessionName = String(sessionName || '').trim();
    if (!isHerdrSessionName(sessionName)) {
      setTermStatus('无效 Herdr Session');
      termToast('无效 Herdr Session', true);
      showReconnectOverlay();
      return;
    }
    if (!term) return;
    if (herdrTermWs
      && herdrTermTargetMode === 'session'
      && herdrTermConnectedSession === sessionName
      && herdrTermWs.readyState === WebSocket.OPEN) {
      buildSimpleToolbar(true);
      setToolbarEnabled(herdrTermMode === 'control');
      try { fitAddon.fit(); } catch (_) {}
      hideReconnectOverlay();
      focusTerminal();
      return;
    }
    disconnectTtyd();
    if (herdrTermWs) disconnectHerdr();
    herdrTermManualClose = false;
    ttydTransport = 'herdr';
    herdrTermTargetMode = 'session';
    rememberCoreTerminal('');
    herdrTermConnectedSession = sessionName;
    herdrTermConnectedPaneId = '';
    herdrTermConnectedPane = null;
    herdrTermMode = 'control';
    herdrFrameDecoder = new TextDecoder('utf-8', { fatal: false });
    syncHerdrMobileHint();
    hideReconnectOverlay();
    if (!opts.keepBuffer) {
      try { term.reset(); } catch (_) {}
    }
    buildSimpleToolbar(true);
    setToolbarEnabled(false);
    setTermStatus('正在进入 Session ' + sessionName + '…');
    try { fitAddon.fit(); } catch (_) {}
    var path = terminalSessionBridgePath(sessionName, {
      cols: term.cols || 100,
      rows: term.rows || 30,
    });
    var scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
    herdrTermWs = new WebSocket(scheme + '//' + location.host + path);
    var active = herdrTermWs;
    bindHerdrBridgeSocket(active, { kind: 'session', sessionName: sessionName });
  }

  function scheduleAutoReconnect(reason) {
    if (herdrTermManualClose) return;
    if (herdrTermAutoRetryTimer) return;
    if (herdrTermAutoRetry >= 3) {
      showReconnectOverlay();
      return;
    }
    herdrTermAutoRetry += 1;
    setTermStatus('重连中 (' + herdrTermAutoRetry + '/3)…');
    herdrTermAutoRetryTimer = setTimeout(function () {
      herdrTermAutoRetryTimer = 0;
      if (herdrTermTargetMode === 'system') {
        connectTtydHostShell();
      } else if (herdrTermTargetMode === 'session' && herdrTermConnectedSession) {
        connectHerdrSessionTui(herdrTermConnectedSession, { keepBuffer: true });
      } else if (herdrTermTargetMode === 'session') {
        setTermStatus('Session 目标丢失');
        termToast('Session 目标丢失，请重新选择', true);
        showReconnectOverlay();
      } else if (herdrTermConnectedPaneId) {
        connectTerm(herdrTermConnectedPaneId, {
          takeover: false,
          keepBuffer: true,
          pane: herdrTermConnectedPane,
        });
      } else {
        resolveTermTarget(herdrTermTargetMode);
      }
    }, 600 * herdrTermAutoRetry);
  }

  async function resolveTermTarget(preferMode) {
    if (herdrTermEnsuring) {
      herdrTermEnsuring = false;
    }
    herdrTermEnsuring = true;
    try {
      var mode = preferMode || herdrTermTargetMode || 'system';
      if (mode === 'session') {
        if (!herdrTermConnectedSession) {
          setTermStatus('Session 目标丢失');
          termToast('Session 目标丢失，请重新选择', true);
          openHerdrSessionPicker();
          return;
        }
        hideReconnectOverlay();
        connectHerdrSessionTui(herdrTermConnectedSession, { keepBuffer: true });
        return;
      }
      if (mode === 'agent') {
        var pane = terminalRequestedPane();
        if (!pane || !pane.id) {
          termToast('请先在 Agent 选中会话', true);
          mode = 'system';
        } else {
          herdrTermTargetMode = 'agent';
          hideReconnectOverlay();
          connectTerm(pane.id, { takeover: false, pane: pane });
          return;
        }
      }
      // system → host shell outside Herdr
      herdrTermTargetMode = 'system';
      connectTtydHostShell();
    } catch (e) {
      setTermStatus('Network Error');
      termLog('[' + (e.message || 'Network Error') + ']', '31');
      termToast(e.message || 'Network Error', true);
    } finally {
      herdrTermEnsuring = false;
    }
  }

  function terminalPaneBackend(pane) {
    var raw = String((pane && (pane.backend || pane.detected_backend)) || '').trim().toLowerCase();
    var command = String((pane && (
      pane.command || pane.pane_current_command || pane.foreground_command || pane.current_command
    )) || '').trim().toLowerCase();
    var combined = raw + ' ' + command;
    if (/(^|[\s/_-])codex(?:[\s/_-]|$)/.test(combined)) return 'codex';
    if (/(^|[\s/_-])claude(?:[\s/_-]|$)/.test(combined)) return 'claude';
    if (/(^|[\s/_-])grok(?:[\s/_-]|$)/.test(combined)) return 'grok';
    if (!raw || /^(unknown|none|null|terminal|shell|zsh|bash|sh|fish)$/.test(raw)) return 'terminal';
    return raw;
  }

  function isHerdrAgentPane(pane) {
    return !!(pane && isHerdrPaneId(String(pane.id || '')) && terminalPaneBackend(pane) !== 'terminal');
  }

  function herdrPaneLabel(pane) {
    var label = String((pane && pane.label) || '').trim();
    if (label && label.toLowerCase() !== 'unknown' && !/^\d{1,2}$/.test(label)) return label;
    var backend = terminalPaneBackend(pane);
    return backend === 'terminal' ? 'Agent' : backend.charAt(0).toUpperCase() + backend.slice(1);
  }

  function herdrPaneState(pane) {
    var raw = String((pane && (pane.status || pane.state || pane.activity_state)) || '').trim().toLowerCase();
    if (/working|busy|running|active/.test(raw)) return { key: 'working', label: '工作中' };
    if (/waiting|input|prompt/.test(raw)) return { key: 'waiting', label: '等待输入' };
    if (/done|idle|ready/.test(raw)) return { key: 'ready', label: '可进入' };
    if (/error|dead|stopped|unavailable/.test(raw)) return { key: 'error', label: '不可用' };
    return { key: 'ready', label: '可进入' };
  }

  function closeHerdrSessionPicker() {
    var picker = document.getElementById('tmux-picker');
    if (!picker) return;
    picker.classList.remove('open', 'busy');
    picker.setAttribute('aria-hidden', 'true');
    picker.setAttribute('aria-busy', 'false');
    picker.querySelectorAll('button').forEach(function (item) { item.disabled = false; });
    herdrSessionPickerBusy = false;
    var previous = herdrSessionPickerPreviousFocus;
    herdrSessionPickerPreviousFocus = null;
    if (previous && typeof previous.focus === 'function') {
      try { previous.focus({ preventScroll: true }); } catch (_) { try { previous.focus(); } catch (_) {} }
    }
  }

  async function selectHerdrSession(session, button) {
    var sessionName = String((session && session.name) || '').trim();
    if (herdrSessionPickerBusy
      || !session
      || !session.running
      || !session.available
      || !isHerdrSessionName(sessionName)) return;
    if (session.runtime === 'core') {
      closeHerdrSessionPicker();
      herdrTermConnectedSession = sessionName;
      herdrTermTargetMode = 'agent';
      await openHerdrNavigator();
      return;
    }
    var picker = document.getElementById('tmux-picker');
    var buttonStatus = button && button.querySelector('.terminal-session-option-status');
    var previousStatus = buttonStatus ? buttonStatus.textContent : '';
    var temporarilyDisabled = [];
    function restoreTemporaryButtons() {
      temporarilyDisabled.forEach(function (item) { item.disabled = false; });
      temporarilyDisabled = [];
    }
    herdrSessionPickerBusy = true;
    if (picker) {
      picker.classList.add('busy');
      picker.setAttribute('aria-busy', 'true');
      picker.querySelectorAll('button:not([disabled])').forEach(function (item) {
        item.disabled = true;
        temporarilyDisabled.push(item);
      });
    }
    if (buttonStatus) buttonStatus.textContent = '进入中…';
    try {
      herdrTermEnsuring = false;
      connecting = false;
      herdrTermTargetMode = 'session';
      clearTimeout(herdrTermAutoRetryTimer);
      herdrTermAutoRetryTimer = 0;
      herdrTermAutoRetry = 0;
      restoreTemporaryButtons();
      closeHerdrSessionPicker();
      buildSimpleToolbar(true);
      termToast('正在进入 Session ' + sessionName + '…');
      connectHerdrSessionTui(sessionName);
    } catch (e) {
      termToast(e.message || 'Network Error', true);
      herdrSessionPickerBusy = false;
      if (buttonStatus) buttonStatus.textContent = previousStatus;
      restoreTemporaryButtons();
      if (picker) {
        picker.classList.remove('busy');
        picker.setAttribute('aria-busy', 'false');
      }
    }
  }

  function renderHerdrSessionPicker(data) {
    var list = document.getElementById('tmux-picker-list');
    if (!list) return;
    list.innerHTML = '';
    var sessions = data && Array.isArray(data.sessions) ? data.sessions : [];
    var runningSessions = sessions.filter(function (session) { return !!(session && session.running && session.available); });
    var currentSession = herdrTermTargetMode === 'session' ? herdrTermConnectedSession : '';

    runningSessions.forEach(function (session) {
      var sessionName = String((session && session.name) || '').trim() || '未命名 Session';
      var isCurrent = !!currentSession && currentSession === sessionName;
      var row = document.createElement('button');
      row.type = 'button';
      row.className = 'terminal-session-option';
      row.dataset.runtimeSession = sessionName;
      row.dataset.state = 'ready';
      row.disabled = false;
      if (isCurrent) {
        row.classList.add('current');
        row.setAttribute('aria-current', 'true');
      }
      var main = document.createElement('span');
      main.className = 'terminal-session-option-main';
      var title = document.createElement('span');
      title.className = 'terminal-session-option-title';
      title.textContent = sessionName;
      var meta = document.createElement('span');
      meta.className = 'terminal-session-option-meta';
      var workspaceCount = Number(session.project_workspace_count || session.workspace_count || 0);
      var paneCount = Array.isArray(session.panes) ? session.panes.length : 0;
      meta.textContent = workspaceCount + ' Workspace · ' + paneCount + ' Pane';
      main.appendChild(title);
      main.appendChild(meta);
      var status = document.createElement('span');
      status.className = 'terminal-session-option-status';
      status.textContent = isCurrent ? '当前' : (session.primary ? 'WEB' : '可进入');
      row.appendChild(main);
      row.appendChild(status);
      row.setAttribute('aria-label', 'Session ' + sessionName + '，' + status.textContent);
      row.addEventListener('click', function () { selectHerdrSession(session, row); });
      list.appendChild(row);
    });

    if (!runningSessions.length) {
      var empty = document.createElement('div');
      empty.className = 'terminal-session-empty';
      empty.textContent = '没有运行中的 Herdr Session';
      list.appendChild(empty);
    }
  }

  async function openHerdrSessionPicker() {
    var picker = document.getElementById('tmux-picker');
    var list = document.getElementById('tmux-picker-list');
    if (!picker || !list) return;
    herdrSessionPickerPreviousFocus = document.activeElement;
    herdrSessionPickerBusy = false;
    var cancel = document.getElementById('tmux-picker-cancel');
    if (cancel) cancel.disabled = false;
    picker.classList.add('open');
    picker.setAttribute('aria-hidden', 'false');
    picker.setAttribute('aria-busy', 'true');
    if (window.__herdrHostSwitch && typeof window.__herdrHostSwitch.renderHostSwitch === 'function') {
      window.__herdrHostSwitch.renderHostSwitch(document.getElementById('tmux-host-switch'), { tab: 'term' });
    }
    list.innerHTML = '<div class="terminal-session-empty">正在读取 Session…</div>';
    var requestId = (openHerdrSessionPicker._requestId || 0) + 1;
    openHerdrSessionPicker._requestId = requestId;
    try {
      var response = await fetch(HERDR_SESSION_INVENTORY_URL, {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) throw new Error('Session 列表 HTTP ' + response.status);
      var data = await response.json();
      if (requestId !== openHerdrSessionPicker._requestId || picker.getAttribute('aria-hidden') === 'true') return;
      renderHerdrSessionPicker(data);
      picker.setAttribute('aria-busy', 'false');
      var first = list.querySelector('.terminal-session-option:not([disabled]), #tmux-picker-cancel');
      if (first) first.focus({ preventScroll: true });
    } catch (e) {
      if (requestId !== openHerdrSessionPicker._requestId || picker.getAttribute('aria-hidden') === 'true') return;
      picker.setAttribute('aria-busy', 'false');
      list.innerHTML = '';
      var error = document.createElement('div');
      error.className = 'terminal-session-empty error';
      error.textContent = e.message || 'Network Error';
      var retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'terminal-session-retry';
      retry.textContent = '重试';
      retry.addEventListener('click', openHerdrSessionPicker);
      list.appendChild(error);
      list.appendChild(retry);
      retry.focus({ preventScroll: true });
    }
  }

  function bindHerdrSessionPicker() {
    var picker = document.getElementById('tmux-picker');
    var cancel = document.getElementById('tmux-picker-cancel');
    if (!picker || !cancel || picker.dataset.bound === '1') return;
    picker.dataset.bound = '1';
    cancel.addEventListener('click', closeHerdrSessionPicker);
    picker.addEventListener('click', function (event) {
      if (event.target === picker && !herdrSessionPickerBusy) closeHerdrSessionPicker();
    });
    document.addEventListener('keydown', function (event) {
      if (picker.getAttribute('aria-hidden') === 'true') return;
      if (event.key === 'Escape' && !herdrSessionPickerBusy) {
        event.preventDefault();
        event.stopPropagation();
        closeHerdrSessionPicker();
        return;
      }
      if (event.key !== 'Tab') return;
      var focusable = Array.prototype.slice.call(
        picker.querySelectorAll('button:not([disabled])')
      );
      if (!focusable.length) return;
      var first = focusable[0];
      var last = focusable[focusable.length - 1];
      if (!picker.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }, true);
    document.addEventListener('focusin', function (event) {
      if (picker.getAttribute('aria-hidden') === 'true' || picker.contains(event.target)) return;
      var fallback = picker.querySelector('.terminal-session-option:not([disabled]), .terminal-session-retry:not([disabled]), #tmux-picker-cancel:not([disabled])');
      if (fallback) fallback.focus({ preventScroll: true });
    }, true);
  }

  function closeHerdrNavigator() {
    var picker = document.getElementById('herdr-nav-picker');
    if (!picker) return;
    picker.classList.remove('open', 'busy');
    picker.setAttribute('aria-hidden', 'true');
    picker.setAttribute('aria-busy', 'false');
    picker.querySelectorAll('button').forEach(function (item) { item.disabled = false; });
    herdrNavigatorBusy = false;
    var previous = herdrNavigatorPreviousFocus;
    herdrNavigatorPreviousFocus = null;
    if (previous && typeof previous.focus === 'function') {
      try { previous.focus({ preventScroll: true }); } catch (_) { try { previous.focus(); } catch (_) {} }
    }
  }

  function herdrNavigatorLabel(pane) {
    var label = String((pane && pane.label) || '').trim();
    if (label) return label;
    var backend = terminalPaneBackend(pane);
    return backend === 'terminal' ? 'Terminal' : backend;
  }

  async function focusHerdrSurface(sessionName, workspaceId, tabId, button) {
    if (herdrNavigatorBusy || !isHerdrSessionName(sessionName)) return;
    if (!workspaceId || workspaceId.length > 128 || !tabId || tabId.length > 128) return;
    var picker = document.getElementById('herdr-nav-picker');
    herdrNavigatorBusy = true;
    if (picker) {
      picker.classList.add('busy');
      picker.setAttribute('aria-busy', 'true');
      picker.querySelectorAll('button').forEach(function (item) { item.disabled = true; });
    }
    var status = button && button.querySelector('.terminal-session-option-status');
    if (status) status.textContent = '切换中…';
    try {
      var response = await fetch('/files-api/term/runtime/focus', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          runtime: 'herdr',
          runtime_session: sessionName,
          workspace_id: workspaceId,
          tab_id: tabId,
        }),
      });
      var body = await response.json().catch(function () { return {}; });
      if (!response.ok) {
        var detail = body && body.detail;
        throw new Error(typeof detail === 'string' ? detail : ('Network Error: HTTP ' + response.status));
      }
      closeHerdrNavigator();
      termToast('已切换到 ' + herdrNavigatorLabel({ label: button && button.dataset.tabLabel }));
      // `herdr session attach` owns a client-local TUI focus. The native
      // tab.focus request updates the Session, but keeping the old PTY alive
      // lets its next redraw restore the previously selected tab. Reattach the
      // same named Session so the browser follows the newly focused tab.
      if (herdrTermTargetMode === 'session' && herdrTermConnectedSession === sessionName) {
        releaseMiniTerminalControl();
        window.setTimeout(function () {
          if (herdrTermTargetMode === 'session' && herdrTermConnectedSession === sessionName) {
            ensureTerminalConnected('session');
          }
        }, 120);
      } else {
        window.setTimeout(wsResize, 80);
      }
    } catch (error) {
      herdrNavigatorBusy = false;
      if (picker) {
        picker.classList.remove('busy');
        picker.setAttribute('aria-busy', 'false');
        picker.querySelectorAll('button').forEach(function (item) { item.disabled = false; });
      }
      if (status) status.textContent = '重试';
      termToast(error.message || 'Network Error', true);
    }
  }

  function renderHerdrNavigator(session) {
    var list = document.getElementById('herdr-nav-list');
    if (!list) return;
    list.innerHTML = '';
    var sessionName = String((session && session.name) || '').trim();
    var workspaces = session && Array.isArray(session.workspaces) ? session.workspaces : [];
    var panes = session && Array.isArray(session.panes) ? session.panes : [];
    var focusedNativePaneId = String((session && session.focused_native_pane_id) || '');
    workspaces.forEach(function (workspace) {
      var workspaceId = String((workspace && workspace.id) || '').trim();
      if (!workspaceId) return;
      var group = document.createElement('section');
      group.className = 'terminal-session-group';
      var head = document.createElement('div');
      head.className = 'terminal-session-group-head';
      var name = document.createElement('span');
      name.className = 'terminal-session-name';
      name.textContent = String(workspace.label || workspaceId);
      var workspacePanes = panes.filter(function (pane) {
        return String((pane && pane.workspace_id) || '') === workspaceId;
      });
      var count = document.createElement('span');
      count.className = 'terminal-session-count';
      count.textContent = workspacePanes.length + ' tab';
      head.appendChild(name);
      head.appendChild(count);
      group.appendChild(head);
      var seenTabs = new Set();
      workspacePanes.forEach(function (pane) {
        var tabId = String((pane && pane.tab_id) || '').trim();
        if (!tabId || seenTabs.has(tabId)) return;
        seenTabs.add(tabId);
        var current = !!focusedNativePaneId
          && focusedNativePaneId === String(pane.native_pane_id || '');
        var row = document.createElement('button');
        row.type = 'button';
        row.className = 'terminal-herdr-nav-option' + (current ? ' current' : '');
        row.dataset.runtimeSession = sessionName;
        row.dataset.workspaceId = workspaceId;
        row.dataset.tabId = tabId;
        row.dataset.tabLabel = herdrNavigatorLabel(pane);
        if (current) row.setAttribute('aria-current', 'true');
        var main = document.createElement('span');
        main.className = 'terminal-session-option-main';
        var title = document.createElement('span');
        title.className = 'terminal-session-option-title';
        title.textContent = herdrNavigatorLabel(pane);
        var meta = document.createElement('span');
        meta.className = 'terminal-session-option-meta';
        var backend = terminalPaneBackend(pane);
        meta.textContent = backend + ' · ' + tabId;
        var state = document.createElement('span');
        state.className = 'terminal-session-option-status';
        state.textContent = current ? '当前' : (herdrPaneState(pane).label || '进入');
        main.appendChild(title);
        main.appendChild(meta);
        row.appendChild(main);
        row.appendChild(state);
        row.addEventListener('click', function () {
          if (session.runtime === 'core') {
            closeHerdrNavigator();
            connectTerm(pane.id, { pane: pane });
            return;
          }
          focusHerdrSurface(sessionName, workspaceId, tabId, row);
        });
        group.appendChild(row);
      });
      list.appendChild(group);
    });
    if (!list.querySelector('.terminal-herdr-nav-option')) {
      var empty = document.createElement('div');
      empty.className = 'terminal-session-empty';
      empty.textContent = '当前 Session 没有可切换的 tab';
      list.appendChild(empty);
    }
  }

  async function openHerdrNavigator() {
    var navigatorSession = herdrTermConnectedPane && herdrTermConnectedPane.runtime === 'core'
      ? 'core' : herdrTermConnectedSession;
    if ((!navigatorSession || herdrTermTargetMode !== 'session') && navigatorSession !== 'core') {
      termToast('请先用 H 进入一个 Herdr Session', true);
      return;
    }
    var picker = document.getElementById('herdr-nav-picker');
    var list = document.getElementById('herdr-nav-list');
    if (!picker || !list) return;
    var cancel = document.getElementById('herdr-nav-cancel');
    if (cancel) cancel.disabled = false;
    herdrNavigatorPreviousFocus = document.activeElement;
    herdrNavigatorBusy = false;
    picker.classList.add('open');
    picker.setAttribute('aria-hidden', 'false');
    picker.setAttribute('aria-busy', 'true');
    list.innerHTML = '<div class="terminal-session-empty">正在读取 Workspace / tab…</div>';
    try {
      var response = await fetch(HERDR_SESSION_INVENTORY_URL, {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) throw new Error('Network Error: HTTP ' + response.status);
      var data = await response.json();
      var sessions = data && Array.isArray(data.sessions) ? data.sessions : [];
      var session = sessions.find(function (item) {
        return String((item && item.name) || '') === navigatorSession;
      });
      if (!session || !session.running || !session.available) {
        throw new Error('Network Error: 当前 Herdr Session 不可用');
      }
      renderHerdrNavigator(session);
      picker.setAttribute('aria-busy', 'false');
      var current = list.querySelector('.terminal-herdr-nav-option.current')
        || list.querySelector('.terminal-herdr-nav-option');
      if (current) current.focus({ preventScroll: true });
    } catch (error) {
      picker.setAttribute('aria-busy', 'false');
      list.innerHTML = '';
      var failure = document.createElement('div');
      failure.className = 'terminal-session-empty error';
      failure.textContent = error.message || 'Network Error';
      list.appendChild(failure);
    }
  }

  function bindHerdrNavigator() {
    var picker = document.getElementById('herdr-nav-picker');
    var cancel = document.getElementById('herdr-nav-cancel');
    if (!picker || !cancel || picker.dataset.bound === '1') return;
    picker.dataset.bound = '1';
    cancel.addEventListener('click', closeHerdrNavigator);
    picker.addEventListener('click', function (event) {
      if (event.target === picker && !herdrNavigatorBusy) closeHerdrNavigator();
    });
    document.addEventListener('keydown', function (event) {
      if (picker.getAttribute('aria-hidden') === 'true') return;
      if (event.key === 'Escape' && !herdrNavigatorBusy) {
        event.preventDefault();
        event.stopPropagation();
        closeHerdrNavigator();
      }
    }, true);
  }

  function wsResize() {
    if (!term || !fitAddon) return;
    try { fitAddon.fit(); } catch (_) {}
    if (ttydTransport === 'ttyd') {
      ttydResize();
    } else if (ttydTransport === 'herdr' && herdrTermMode === 'control') {
      termSend({ type: 'terminal.resize', cols: term.cols, rows: term.rows });
    }
  }

  function terminalToolbarProfile() {
    if (ttydTransport === 'ttyd') return 'system';
    if (herdrTermTargetMode !== 'agent' && herdrTermTargetMode !== 'session') return 'system';
    var pane = herdrTermConnectedPane || null;
    if (!pane || String(pane.id || '') !== String(herdrTermConnectedPaneId || '')) return 'agent';
    var backend = terminalPaneBackend(pane);
    return backend === 'terminal' ? 'system' : backend;
  }

  function restoreTerminalFocusAfterToolbar() {
    var coarsePointer = document.documentElement.classList.contains('mobile') || (
      window.matchMedia && window.matchMedia('(hover: none) and (pointer: coarse)').matches
    );
    if (!coarsePointer || document.documentElement.classList.contains('keyboard-open')) {
      focusTerminal();
    }
  }

  // Map a touch to a 0-based terminal cell from the *visual* screen rect. On
  // phones the page sits inside a CSS-scaled #scale-root, and xterm's own
  // mouse service divides by unscaled cell sizes, so its coordinates drift
  // left/up by the page scale (taps missed Herdr buttons and the composer).
  function terminalTouchCell(touch) {
    var screen = term && term._core && term._core.screenElement;
    if (!screen || !term.cols || !term.rows) return null;
    var rect = screen.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    var cellW = rect.width / term.cols;
    var cellH = rect.height / term.rows;
    var col = Math.max(0, Math.min(term.cols - 1, Math.floor((touch.clientX - rect.left) / cellW)));
    var row = Math.max(0, Math.min(term.rows - 1, Math.floor((touch.clientY - rect.top) / cellH)));
    return { col: col, row: row, x: Math.round(col * cellW), y: Math.round(row * cellH), cellH: cellH };
  }

  function terminalMouseTracking() {
    return !!(term && term.modes && term.modes.mouseTrackingMode !== 'none'
      && term._core && term._core.coreMouseService);
  }

  function triggerTerminalMouse(cell, button, action) {
    term._core.coreMouseService.triggerMouseEvent({
      col: cell.col, row: cell.row, x: cell.x, y: cell.y,
      button: button, action: action, ctrl: false, alt: false, shift: false,
    });
  }

  // One entry per cell; the empty second half of a wide glyph is '\u0000'.
  function terminalRowCells(absRow) {
    var buf = term && term.buffer && term.buffer.active;
    var line = buf && buf.getLine(absRow);
    var out = [];
    if (!line) return out;
    for (var c = 0; c < term.cols; c++) {
      var cell = line.getCell(c);
      if (!cell) { out.push(' '); continue; }
      if (cell.getWidth() === 0) { out.push('\u0000'); continue; }
      out.push(cell.getChars() || ' ');
    }
    return out;
  }

  function terminalAbsRow(row) {
    var buf = term && term.buffer && term.buffer.active;
    return (buf && typeof buf.viewportY === 'number' ? buf.viewportY : 0) + row;
  }

  function terminalCharClass(ch) {
    if (ch === '\u0000') return -1;
    if (!ch || /^\s$/.test(ch)) return 0;
    if (/^[A-Za-z0-9_@.\/:#%~+=\-]$/.test(ch)) return 1;
    if (ch.charCodeAt(0) >= 0x2e80) return 2;
    return 3;
  }

  // Word under a cell: the run of the same character class (identifier/path,
  // CJK, other). Blank cells fall back to the whole text of the line.
  function terminalWordBounds(absRow, col) {
    var cells = terminalRowCells(absRow);
    if (!cells.length) return null;
    var cls = cells.map(terminalCharClass);
    for (var i = 0; i < cls.length; i++) if (cls[i] === -1) cls[i] = i > 0 ? cls[i - 1] : 0;
    col = Math.max(0, Math.min(cls.length - 1, col));
    if (cls[col] === 0) return terminalLineBounds(absRow);
    var start = col;
    var end = col;
    while (start > 0 && cls[start - 1] === cls[col]) start--;
    while (end < cls.length - 1 && cls[end + 1] === cls[col]) end++;
    return { start: start, end: end };
  }

  function terminalLineBounds(absRow) {
    var cells = terminalRowCells(absRow);
    var start = -1;
    var end = -1;
    for (var i = 0; i < cells.length; i++) {
      if (terminalCharClass(cells[i]) > 0) {
        if (start < 0) start = i;
        end = i;
      }
    }
    return start < 0 ? { start: 0, end: 0 } : { start: start, end: end };
  }

  var termSelectionRange = null;

  function applyTerminalSelection(a, b) {
    var start = a;
    var end = b;
    if (b.row < a.row || (b.row === a.row && b.col < a.col)) { start = b; end = a; }
    var length = (end.row - start.row) * term.cols + (end.col - start.col) + 1;
    term.select(start.col, start.row, Math.max(1, length));
    termSelectionRange = { start: start, end: end };
  }

  function extendTerminalSelection(anchor, point) {
    var beforeStart = point.row < anchor.start.row
      || (point.row === anchor.start.row && point.col < anchor.start.col);
    var afterEnd = point.row > anchor.end.row
      || (point.row === anchor.end.row && point.col > anchor.end.col);
    if (beforeStart) applyTerminalSelection(point, anchor.end);
    else if (afterEnd) applyTerminalSelection(anchor.start, point);
    else applyTerminalSelection(anchor.start, anchor.end);
  }

  function hideTerminalSelectionBar() {
    var bar = document.getElementById('term-selection-bar');
    if (bar) bar.hidden = true;
  }

  function clearTerminalSelection() {
    termSelectionRange = null;
    hideTerminalSelectionBar();
    try { if (term && term.hasSelection && term.hasSelection()) term.clearSelection(); } catch (_) {}
  }

  // The bar lives inside the scaled panel, so convert visual px to logical px.
  function showTerminalSelectionBar(clientX) {
    var bar = document.getElementById('term-selection-bar');
    var panel = document.getElementById('term-panel');
    var screen = term && term._core && term._core.screenElement;
    if (!bar || !panel || !screen || !termSelectionRange) return;
    var panelRect = panel.getBoundingClientRect();
    var screenRect = screen.getBoundingClientRect();
    var scale = panel.offsetWidth ? panelRect.width / panel.offsetWidth : 1;
    var cellH = screenRect.height / term.rows;
    var vy = terminalAbsRow(0);
    bar.hidden = false;
    var barW = bar.offsetWidth;
    var barH = bar.offsetHeight;
    var topVisual = screenRect.top + (termSelectionRange.start.row - vy) * cellH;
    var bottomVisual = screenRect.top + (termSelectionRange.end.row - vy + 1) * cellH;
    var top = (topVisual - panelRect.top) / scale - barH - 8;
    if (top < 4) top = (bottomVisual - panelRect.top) / scale + 8;
    var left = (clientX - panelRect.left) / scale - barW / 2;
    left = Math.max(4, Math.min(panel.offsetWidth - barW - 4, left));
    bar.style.top = Math.max(4, top) + 'px';
    bar.style.left = left + 'px';
  }

  function isHerdrSwitchTap(cell) {
    if (herdrTermTargetMode !== 'session' || cell.row > 2 || cell.col < term.cols / 2) return false;
    var text = terminalRowCells(terminalAbsRow(cell.row)).join('');
    var index = text.lastIndexOf('switch');
    return index >= 0 && cell.col >= index - 1 && cell.col <= index + 6;
  }

  var TERMINAL_LONG_PRESS_MS = 420;
  var TERMINAL_LONG_PRESS_SLOP = 10;

  function bindHerdrTouchMouseBridge() {
    if (!term || !term.element || term.element.dataset.herdrTouchMouseBound === '1') return;
    term.element.dataset.herdrTouchMouseBound = '1';
    var gesture = null;
    function cancelPress(g) {
      if (g && g.timer) { clearTimeout(g.timer); g.timer = 0; }
    }
    function beginSelection(g) {
      var cell = terminalTouchCell({ clientX: g.cx, clientY: g.cy });
      if (!cell) return;
      var absRow = terminalAbsRow(cell.row);
      var bounds = terminalWordBounds(absRow, cell.col) || { start: cell.col, end: cell.col };
      g.selecting = true;
      suppressMouseUntil = Date.now() + 2000;
      g.anchor = { start: { col: bounds.start, row: absRow }, end: { col: bounds.end, row: absRow } };
      applyTerminalSelection(g.anchor.start, g.anchor.end);
      try { if (navigator.vibrate) navigator.vibrate(12); } catch (_) {}
    }
    // Long-press must never reach the textarea: focusing it opens the phone
    // keyboard and cancels the selection the user is trying to copy.
    term.element.addEventListener('contextmenu', function (event) { event.preventDefault(); });
    // Browsers may still replay compat mouse events after a long press; xterm
    // reads them as a click or as a motion report (user input), which clears
    // the selection and focuses the input.
    var suppressMouseUntil = 0;
    ['mousedown', 'mouseup', 'mousemove', 'click', 'dblclick'].forEach(function (type) {
      term.element.addEventListener(type, function (event) {
        if (Date.now() < suppressMouseUntil) {
          event.stopImmediatePropagation();
          event.preventDefault();
        }
      }, true);
    });
    if (term.textarea) {
      term.textarea.addEventListener('focus', function () {
        if (Date.now() < suppressMouseUntil) { try { term.textarea.blur(); } catch (_) {} }
      });
    }
    // Chrome swallows touchend after a long press and replays pointerup plus
    // mouse events instead, so the selection must also finish from pointerup.
    function finishSelection(g) {
      if (!g || !g.selecting || g.finished) return;
      g.finished = true;
      suppressMouseUntil = Date.now() + 900;
      showTerminalSelectionBar(g.cx);
    }
    term.element.addEventListener('pointerup', function () {
      if (gesture && gesture.selecting) finishSelection(gesture);
    }, true);
    term.element.addEventListener('touchstart', function (event) {
      cancelPress(gesture);
      if (!event.touches || event.touches.length !== 1) {
        gesture = null;
        return;
      }
      var touch = event.touches[0];
      var g = gesture = {
        id: touch.identifier,
        x: touch.clientX,
        y: touch.clientY,
        cx: touch.clientX,
        cy: touch.clientY,
        lastY: touch.clientY,
        scrolled: false,
        selecting: false,
        tracking: terminalMouseTracking(),
        hadSelection: !!termSelectionRange,
        startedAt: Date.now(),
        timer: 0,
      };
      g.timer = setTimeout(function () {
        g.timer = 0;
        if (gesture === g && !g.scrolled) beginSelection(g);
      }, TERMINAL_LONG_PRESS_MS);
    }, { passive: true });
    // Vertical swipes become wheel reports: Herdr runs on the alternate screen
    // with mouse tracking, so xterm has no local scrollback to move.
    term.element.addEventListener('touchmove', function (event) {
      var g = gesture;
      if (!g) return;
      var touch = Array.prototype.find.call(event.touches || [], function (item) {
        return item.identifier === g.id;
      });
      if (!touch) return;
      g.cx = touch.clientX;
      g.cy = touch.clientY;
      if (g.selecting) {
        event.preventDefault();
        if (g.finished) return;
        suppressMouseUntil = Date.now() + 2000;
        var pointCell = terminalTouchCell(touch);
        if (pointCell) {
          extendTerminalSelection(g.anchor, { col: pointCell.col, row: terminalAbsRow(pointCell.row) });
        }
        return;
      }
      if (g.timer && Math.hypot(touch.clientX - g.x, touch.clientY - g.y) > TERMINAL_LONG_PRESS_SLOP) {
        cancelPress(g);
      }
      if (!g.tracking || !terminalMouseTracking()) return;
      var cell = terminalTouchCell(touch);
      if (!cell) return;
      if (!g.scrolled && Math.abs(touch.clientY - g.y) < 10) return;
      g.scrolled = true;
      event.preventDefault();
      var step = Math.max(8, cell.cellH);
      var delta = touch.clientY - g.lastY;
      while (Math.abs(delta) >= step) {
        // Finger down reveals earlier output (wheel up = action 0).
        triggerTerminalMouse(cell, 4, delta > 0 ? 0 : 1);
        g.lastY += delta > 0 ? step : -step;
        delta = touch.clientY - g.lastY;
      }
    }, { passive: false });
    term.element.addEventListener('touchend', function (event) {
      var g = gesture;
      gesture = null;
      if (!g) return;
      cancelPress(g);
      if (g.selecting) {
        event.preventDefault();
        finishSelection(g);
        return;
      }
      if (g.scrolled) return;
      var touch = Array.prototype.find.call(event.changedTouches || [], function (item) {
        return item.identifier === g.id;
      });
      if (!touch) return;
      var distance = Math.hypot(touch.clientX - g.x, touch.clientY - g.y);
      if (distance > 12 || Date.now() - g.startedAt > 700) return;
      // A tap while text is selected only dismisses the selection.
      if (g.hadSelection) {
        clearTerminalSelection();
        if (g.tracking) event.preventDefault();
        return;
      }
      if (!g.tracking || !terminalMouseTracking()) return;
      var cell = terminalTouchCell(touch);
      if (!cell) return;
      event.preventDefault();
      // The desktop TUI's tiny `switch` button becomes the large native list.
      if (isHerdrSwitchTap(cell)) {
        openHerdrNavigator();
        return;
      }
      triggerTerminalMouse(cell, 0, 1);
      triggerTerminalMouse(cell, 0, 0);
      // preventDefault suppresses the native focus; a tap on the cursor's
      // line (the focused Agent composer) still opens the phone keyboard.
      var cursorRow = term.buffer && term.buffer.active ? term.buffer.active.cursorY : -1;
      if (cursorRow >= 0 && Math.abs(cell.row - cursorRow) <= 2) focusTerminal();
    }, { passive: false });
    term.element.addEventListener('touchcancel', function () {
      cancelPress(gesture);
      gesture = null;
    }, { passive: true });
    if (term.onSelectionChange) {
      term.onSelectionChange(function () {
        if (!term.hasSelection()) { termSelectionRange = null; hideTerminalSelectionBar(); }
      });
    }
  }

  function bindTerminalSelectionBar() {
    var bar = document.getElementById('term-selection-bar');
    if (!bar || bar.dataset.bound === '1') return;
    bar.dataset.bound = '1';
    // Keep the terminal selection alive while the bar is pressed.
    bar.addEventListener('mousedown', function (event) { event.preventDefault(); });
    document.getElementById('term-selection-copy').addEventListener('click', function () {
      var text = termSelectionText();
      if (!text || !text.trim()) { termToast('没有选中内容', true); return; }
      copyTermToDeviceClipboard(text).then(function (ok) {
        termToast(ok ? ('已复制到本机 ' + text.length + ' 字') : '复制失败', !ok);
        if (ok) clearTerminalSelection();
      });
    });
    document.getElementById('term-selection-line').addEventListener('click', function () {
      if (!termSelectionRange) return;
      var first = terminalLineBounds(termSelectionRange.start.row);
      var last = terminalLineBounds(termSelectionRange.end.row);
      applyTerminalSelection(
        { col: first.start, row: termSelectionRange.start.row },
        { col: last.end, row: termSelectionRange.end.row }
      );
      var screen = term._core.screenElement.getBoundingClientRect();
      showTerminalSelectionBar(screen.left + screen.width / 2);
    });
    document.getElementById('term-selection-clear').addEventListener('click', clearTerminalSelection);
  }

  // ── 终端页简单队列（复用 /files-api/term/queue，按 pane 排队）──────────
  var TERM_QUEUE_URL = '/files-api/term/queue';
  var TERM_QUEUE_POLL_MS = 3000;
  var termQueue = {
    open: false, target: null, queue: null, busy: false, loadSeq: 0, openSeq: 0,
    pollTimer: 0, resetTimer: 0, previousFocus: null,
  };
  var TERM_QUEUE_STATUS = {
    idle: '等待启动', running: '执行中', paused: '已暂停', summarizing: '总结中',
    finished: '已结束', summary_failed: '总结失败', infrastructure_blocked: '基础设施阻塞',
  };
  var TERM_QUEUE_ITEM_STATUS = {
    waiting: '等待中', sending: '正在发送', running: '执行中', completed: '已完成',
    failed: '失败', skipped: '已跳过', needs_review: '需要检查',
  };

  function termQueueEl(id) { return document.getElementById(id); }

  async function termQueueRequest(path, options) {
    var init = Object.assign({
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    }, options || {});
    var response = await fetch(TERM_QUEUE_URL + path, init);
    var body = await response.json().catch(function () { return {}; });
    if (!response.ok) {
      var detail = body && body.detail;
      throw new Error(typeof detail === 'string' ? detail : ('Network Error: HTTP ' + response.status));
    }
    return body;
  }

  // Queue is pane-scoped. Agent mode has one pane; in a Session the target is
  // the pane Herdr currently has focused (what the TUI is showing).
  async function resolveTermQueueTarget() {
    if (herdrTermTargetMode === 'agent' && herdrTermConnectedPaneId) {
      var connected = herdrTermConnectedPane || {};
      return {
        id: String(herdrTermConnectedPaneId),
        label: herdrNavigatorLabel(connected),
        backend: terminalPaneBackend(connected),
      };
    }
    if (herdrTermTargetMode === 'session' && herdrTermConnectedSession) {
      var response = await fetch(HERDR_SESSION_INVENTORY_URL, {
        credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' },
      });
      if (!response.ok) throw new Error('Network Error: HTTP ' + response.status);
      var data = await response.json();
      var sessions = data && Array.isArray(data.sessions) ? data.sessions : [];
      var session = sessions.find(function (item) {
        return String((item && item.name) || '') === herdrTermConnectedSession;
      });
      if (!session || !session.running || !session.available) {
        throw new Error('Network Error: 当前 Herdr Session 不可用');
      }
      var focusedId = String(session.focused_pane_id || '');
      var panes = Array.isArray(session.panes) ? session.panes : [];
      var pane = panes.find(function (item) { return String((item && item.id) || '') === focusedId; });
      if (!pane) throw new Error('当前 Session 没有选中的 pane，请先在终端里选中一个 Agent');
      var workspace = (session.workspaces || []).find(function (item) {
        return String((item && item.id) || '') === String(pane.workspace_id || '');
      });
      var label = herdrNavigatorLabel(pane);
      return {
        id: focusedId,
        label: (workspace && workspace.label ? workspace.label + ' · ' : '') + label,
        backend: terminalPaneBackend(pane),
      };
    }
    throw new Error('请先用 H 进入一个 Herdr Session，再使用队列');
  }

  function termQueueSetStatus(text, isError) {
    var el = termQueueEl('term-queue-status');
    if (!el) return;
    el.textContent = text || '';
    el.classList.toggle('error', !!isError);
  }

  function renderTermQueue() {
    var list = termQueueEl('term-queue-list');
    var target = termQueueEl('term-queue-target');
    var add = termQueueEl('term-queue-add');
    var toggle = termQueueEl('term-queue-toggle');
    var reset = termQueueEl('term-queue-reset');
    if (!list) return;
    var tq = termQueue;
    if (target) {
      target.textContent = tq.target
        ? ('目标：' + tq.target.label
          + (tq.target.label.slice(-tq.target.backend.length) === tq.target.backend ? '' : ' · ' + tq.target.backend))
        : '正在确定目标 pane…';
    }
    var queue = tq.queue;
    var items = queue && Array.isArray(queue.items) ? queue.items : [];
    list.textContent = '';
    if (!items.length) {
      var empty = document.createElement('div');
      empty.className = 'term-queue-empty';
      empty.textContent = '队列为空。写下任务后点“加入队列”，目标 Agent 空闲时会自动发送。';
      list.appendChild(empty);
    }
    items.forEach(function (item, index) {
      var row = document.createElement('div');
      row.className = 'term-queue-item';
      row.dataset.status = String(item.status || '');
      var main = document.createElement('div');
      main.className = 'term-queue-item-main';
      var text = document.createElement('div');
      text.className = 'term-queue-item-text';
      text.textContent = String(item.raw_text || '');
      var meta = document.createElement('div');
      meta.className = 'term-queue-item-meta';
      meta.textContent = '#' + (index + 1) + ' · ' + (TERM_QUEUE_ITEM_STATUS[item.status] || item.status || '')
        + (item.last_error ? (' · ' + String(item.last_error).slice(0, 80)) : '');
      main.appendChild(text);
      main.appendChild(meta);
      row.appendChild(main);
      if (String(item.status || '') === 'waiting') {
        var del = document.createElement('button');
        del.type = 'button';
        del.className = 'term-queue-btn danger';
        del.textContent = '删除';
        del.setAttribute('aria-label', '删除第 ' + (index + 1) + ' 条排队任务');
        del.addEventListener('click', function () { deleteTermQueueItem(item); });
        row.appendChild(del);
      }
      list.appendChild(row);
    });
    var statusText = '尚无队列';
    if (queue) {
      var counts = queue.counts || {};
      statusText = (queue.waiting_for_current_turn ? '等待当前任务完成' : (TERM_QUEUE_STATUS[queue.status] || queue.status || ''))
        + ' · 等待 ' + (counts.waiting || 0) + ' · 完成 ' + (counts.completed || 0);
    }
    if (queue && queue.status === 'infrastructure_blocked') {
      var reasons = { session_file_replaced: '会话文件身份发生变化，正在核对历史记录', session_changed: '会话已切换，需要核对原任务', source_truncated: '历史记录被截断，需要核对原任务', manual_submission_unconfirmed: '上一条输入尚未确认', pane_unavailable: '终端暂时不可用' };
      statusText += '\n' + (reasons[queue.dispatch_reason] || queue.dispatch_reason || '等待终端恢复') + '；可以继续保存待办任务。';
    }
    renderTermQueueBadge(queue);
    renderTermMedia('queue');
    var composer = termQueueEl('term-queue-input');if (composer) composer.disabled = tq.busy;
    if (!tq.lastError) termQueueSetStatus(statusText, false);
    var status = queue ? String(queue.status || '') : '';
    var hasWaiting = items.some(function (item) { return item.status === 'waiting'; });
    if (add) add.disabled = tq.busy || !tq.target || termMediaState('queue').busy;
    if (toggle) {
      toggle.textContent = status === 'paused' ? '继续' : '暂停';
      toggle.disabled = tq.busy || !queue || !['paused', 'running', 'idle'].includes(status);
    }
    if (reset) {
      reset.disabled = tq.busy || !queue || (!hasWaiting && !['running', 'idle', 'paused', 'finished'].includes(status));
    }
  }

  async function loadTermQueue(silent) {
    var tq = termQueue;
    if (!tq.target) return;
    var seq = ++tq.loadSeq;
    try {
      var body = await termQueueRequest('?pane_id=' + encodeURIComponent(tq.target.id));
      if (seq !== tq.loadSeq || !tq.open) return;
      tq.queue = body && body.queue ? body.queue : null;
      tq.lastError = '';
      renderTermQueue();
    } catch (error) {
      if (seq !== tq.loadSeq || !tq.open) return;
      if (!silent || !tq.queue) {
        tq.lastError = error.message || 'Network Error';
        termQueueSetStatus(tq.lastError, true);
      }
    }
  }

  function scheduleTermQueuePoll() {
    clearTimeout(termQueue.pollTimer);
    if (!termQueue.open) return;
    termQueue.pollTimer = setTimeout(function () {
      if (!termQueue.open) return;
      loadTermQueue(true).then(scheduleTermQueuePoll, scheduleTermQueuePoll);
    }, TERM_QUEUE_POLL_MS);
  }

  async function openTermQueue() {
    if (/^core:/.test(String(herdrTermConnectedPaneId || ''))) {
      termToast('Core 任务请手动发送', true);
      return;
    }
    var panel = termQueueEl('term-queue-panel');
    if (!panel) return;
    var tq = termQueue;
    if (tq.busy) return;
    var opening = ++tq.openSeq;
    tq.previousFocus = document.activeElement;
    tq.open = true;
    tq.target = null;
    tq.queue = null;
    tq.lastError = '';
    panel.classList.add('open');
    panel.setAttribute('aria-hidden', 'false');
    renderTermQueue();
    termQueueSetStatus('正在读取目标 pane…', false);
    try {
      var target = await resolveTermQueueTarget();
      if (!tq.open || opening !== tq.openSeq) return;
      tq.target = target;
      termQueueEl('term-queue-input').value = termMediaState('queue').text;
      renderTermMedia('queue');
      renderTermQueue();
      await loadTermQueue(false);
      scheduleTermQueuePoll();
      var input = termQueueEl('term-queue-input');
      if (input && !document.documentElement.classList.contains('mobile')) input.focus({ preventScroll: true });
      else if (termQueueEl('term-queue-close')) termQueueEl('term-queue-close').focus({ preventScroll: true });
    } catch (error) {
      if (!tq.open) return;
      tq.lastError = error.message || 'Network Error';
      termQueueSetStatus(tq.lastError, true);
      renderTermQueue();
    }
  }

  function closeTermQueue() {
    var panel = termQueueEl('term-queue-panel');
    var tq = termQueue;
    if (tq.target) termMediaState('queue').text = termQueueEl('term-queue-input').value;
    tq.open = false;
    tq.openSeq += 1;
    clearTimeout(tq.pollTimer);
    clearTimeout(tq.resetTimer);
    var reset = termQueueEl('term-queue-reset');
    if (reset) { reset.classList.remove('armed'); reset.textContent = '清空等待项'; }
    if (panel) {
      panel.classList.remove('open');
      panel.setAttribute('aria-hidden', 'true');
    }
    var previous = tq.previousFocus;
    tq.previousFocus = null;
    if (previous && typeof previous.focus === 'function') {
      try { previous.focus({ preventScroll: true }); } catch (_) {}
    }
  }

  async function termQueueMutate(work, failure) {
    var tq = termQueue;
    if (tq.busy) return false;
    tq.busy = true;
    renderTermQueue();
    try {
      await work();
      tq.lastError = '';
      await loadTermQueue(false);
      return true;
    } catch (error) {
      tq.lastError = (failure || '操作失败') + '：' + (error.message || 'Network Error');
      termQueueSetStatus(tq.lastError, true);
      return false;
    } finally {
      tq.busy = false;
      renderTermQueue();
    }
  }

  async function addTermQueueTask() {
    var input = termQueueEl('term-queue-input');
    var tq = termQueue;
    var text = input ? String(input.value || '').replace(/\s+$/g, '') : '';
    if (!tq.target) return;
    var media = termMediaState('queue');
    if (media.busy) return;
    if (!text.trim() && !media.images.length) { termToast('请先输入任务内容或添加图片', true); return; }
    var payload = text + (media.images.length ? '\n请查看图片：\n' + media.images.map(function (item) { return item.path; }).join('\n') : '');
    var ok = await termQueueMutate(function () {
      return termQueueRequest('', {
        method: 'POST',
        body: JSON.stringify({ pane_id: tq.target.id, items: [payload], start: true, mode: 'simple' }),
      });
    }, '加入队列失败');
    if (ok) {
      input.value = '';media.text = '';
      media.images.forEach(function (item) { URL.revokeObjectURL(item.preview); });media.images = [];renderTermMedia('queue');
      termToast('已加入队列');
    }
  }

  function toggleTermQueue() {
    var queue = termQueue.queue;
    if (!queue || !queue.id) return;
    var action = queue.status === 'paused' ? 'resume' : 'pause';
    termQueueMutate(function () {
      return termQueueRequest('/' + encodeURIComponent(queue.id) + '/' + action, { method: 'POST', body: '{}' });
    }, action === 'resume' ? '继续失败' : '暂停失败');
  }

  function deleteTermQueueItem(item) {
    var queue = termQueue.queue;
    if (!queue || !queue.id || !item || !item.id) return;
    termQueueMutate(function () {
      return termQueueRequest(
        '/' + encodeURIComponent(queue.id) + '/items/' + encodeURIComponent(item.id),
        { method: 'DELETE' }
      );
    }, '删除失败');
  }

  // Two-step confirmation on the button itself (no native confirm dialog).
  function resetTermQueue() {
    var button = termQueueEl('term-queue-reset');
    var tq = termQueue;
    if (!button || !tq.target) return;
    if (!button.classList.contains('armed')) {
      button.classList.add('armed');
      button.textContent = '再点一次确认清空';
      clearTimeout(tq.resetTimer);
      tq.resetTimer = setTimeout(function () {
        button.classList.remove('armed');
        button.textContent = '清空等待项';
      }, 4000);
      return;
    }
    clearTimeout(tq.resetTimer);
    button.classList.remove('armed');
    button.textContent = '清空等待项';
    termQueueMutate(function () {
      return termQueueRequest('/reset', { method: 'POST', body: JSON.stringify({ pane_id: tq.target.id }) });
    }, '清空失败');
  }

  function bindTermQueue() {
    var button = termQueueEl('term-queue-btn');
    var panel = termQueueEl('term-queue-panel');
    if (!button || !panel || panel.dataset.bound === '1') return;
    panel.dataset.bound = '1';
    bindTermMedia();
    pollTermQueueBadge();
    button.addEventListener('click', function (event) {
      event.preventDefault();
      event.stopPropagation();
      openTermQueue();
    });
    termQueueEl('term-queue-close').addEventListener('click', closeTermQueue);
    termQueueEl('term-queue-add').addEventListener('click', addTermQueueTask);
    termQueueEl('term-queue-toggle').addEventListener('click', toggleTermQueue);
    termQueueEl('term-queue-reset').addEventListener('click', resetTermQueue);
    panel.addEventListener('click', function (event) { if (event.target === panel) closeTermQueue(); });
    panel.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') { event.preventDefault(); closeTermQueue(); return; }
      if (event.key === 'Tab') {
        var focusable = Array.prototype.filter.call(
          panel.querySelectorAll('button, textarea'),
          function (el) { return !el.disabled && el.offsetParent !== null; }
        );
        if (!focusable.length) return;
        var first = focusable[0];
        var last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    });
  }

  // Draft images use private durable artifacts, never the screenshot cleanup directory.
  var termMediaDrafts = new Map();
  var termMediaTarget = null;
  var termMediaPreviousFocus = null;
  function termMediaDraft(kind, target) {
    var key = kind + ':' + (target ? target.id : '');
    if (!termMediaDrafts.has(key)) termMediaDrafts.set(key, { images: [], busy: false, text: '' });
    return termMediaDrafts.get(key);
  }
  function termMediaState(kind) {
    return termMediaDraft(kind, kind === 'queue' ? termQueue.target : termMediaTarget);
  }
  function renderTermMedia(kind) {
    var state = termMediaState(kind);
    var root = document.getElementById('term-' + kind + '-images');
    if (!root) return;
    root.textContent = '';
    state.images.forEach(function (item) {
      var card = document.createElement('div');card.className = 'term-image-card';
      var img = document.createElement('img');img.src = item.preview;img.alt = item.name;
      var remove = document.createElement('button');remove.type = 'button';remove.textContent = '移除';
      remove.setAttribute('aria-label', '移除图片 ' + item.name);remove.disabled = state.busy || (kind === 'queue' && termQueue.busy);
      remove.addEventListener('click', async function () {
        if (state.busy || (kind === 'queue' && termQueue.busy)) return;
        state.busy = true;renderTermMedia(kind);
        try {
          await terminalPasteFetchJson('/files-api/prompt-artifacts/images/' + encodeURIComponent(item.serverName), { method: 'DELETE' });
          state.images.splice(state.images.indexOf(item), 1);URL.revokeObjectURL(item.preview);
        } catch (error) { termToast('移除失败：' + error.message, true); }
        finally { state.busy = false;renderTermMedia(kind);if (kind === 'queue') renderTermQueue(); }
      });
      card.appendChild(img);card.appendChild(remove);root.appendChild(card);
    });
    var pick = document.getElementById('term-' + kind + '-image-pick');
    if (pick) pick.disabled = state.busy || state.images.length >= 6 || (kind === 'queue' && termQueue.busy);
    var insert = document.getElementById('term-image-insert');
    if (kind === 'terminal' && insert) insert.disabled = state.busy || !state.images.length;
  }
  async function addTermImages(kind, files) {
    var target = kind === 'queue' ? termQueue.target : termMediaTarget;
    if (!target) return;
    var state = termMediaDraft(kind, target);
    if (state.busy || (kind === 'queue' && termQueue.busy)) return;
    var picked = Array.from(files || []);
    if (picked.length + state.images.length > 6) { termToast('每条任务最多添加 6 张图片', true);return; }
    state.busy = true;renderTermMedia(kind);if (kind === 'queue') renderTermQueue();
    try {
      for (var file of picked) {
        if (!file.type.startsWith('image/')) throw new Error('请选择图片文件');
        if (file.size > 10 * 1024 * 1024) throw new Error('每张图片不能超过 10 MiB');
        var form = new FormData();form.append('file', file, file.name);
        var uploaded = await terminalPasteFetchJson('/files-api/prompt-artifacts/images', { method: 'POST', body: form });
        state.images.push({ name: file.name, serverName: uploaded.name, path: uploaded.abs_path, preview: URL.createObjectURL(file) });
      }
    } catch (error) { termToast('上传图片失败：' + error.message, true); }
    finally { state.busy = false;renderTermMedia(kind);if (kind === 'queue') renderTermQueue(); }
  }
  async function openTermImages() {
    try {
      var target = await resolveTermQueueTarget();
      if (terminalPaneBackend({ backend: target.backend }) === 'terminal') throw new Error('请先选择一个 Agent');
      termMediaTarget = target;termMediaPreviousFocus = document.activeElement;
      document.getElementById('term-image-target').textContent = '目标：' + target.label;
      var panel = document.getElementById('term-image-panel');panel.classList.add('open');panel.setAttribute('aria-hidden', 'false');
      renderTermMedia('terminal');document.getElementById('term-image-close').focus({ preventScroll: true });
    } catch (error) { termToast(error.message, true); }
  }
  function closeTermImages() {
    var panel = document.getElementById('term-image-panel');panel.classList.remove('open');panel.setAttribute('aria-hidden', 'true');
    if (termMediaPreviousFocus) termMediaPreviousFocus.focus({ preventScroll: true });
  }
  async function insertTermImages() {
    var target = termMediaTarget, state = termMediaState('terminal');
    if (!target || state.busy || !state.images.length) return;
    state.busy = true;renderTermMedia('terminal');
    try {
      var fresh = await resolveTermQueueTarget();
      if (fresh.id !== target.id || fresh.backend !== target.backend) throw new Error('终端目标已切换，请返回原 Agent 再插入');
      if (ttydTransport !== 'herdr' || herdrTermMode !== 'control' || !herdrTermWs || herdrTermWs.readyState !== WebSocket.OPEN) throw new Error('当前终端不可输入');
      // Insert only; no Enter, no global clipboard writes, no automatic submission.
      term.paste('请查看图片： ' + state.images.map(function (item) { return item.path; }).join(' '));
      state.images.forEach(function (item) { URL.revokeObjectURL(item.preview); });state.images = [];
      closeTermImages();termToast('图片路径已插入，请补充任务后发送');
    } catch (error) { termToast(error.message, true); }
    finally { state.busy = false;renderTermMedia('terminal'); }
  }
  function bindTermMedia() {
    ['queue', 'terminal'].forEach(function (kind) {
      var pick = document.getElementById('term-' + kind + '-image-pick');
      var input = document.getElementById('term-' + kind + '-image-input');
      pick.addEventListener('click', function () { input.click(); });
      input.addEventListener('change', function () { var files = Array.from(input.files || []);input.value = '';addTermImages(kind, files); });
    });
    document.getElementById('term-image-btn').addEventListener('click', openTermImages);
    document.getElementById('term-image-close').addEventListener('click', closeTermImages);
    document.getElementById('term-image-insert').addEventListener('click', insertTermImages);
    var panel = document.getElementById('term-image-panel');
    panel.addEventListener('click', function (event) { if (event.target === panel) closeTermImages(); });
    panel.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') { event.preventDefault();closeTermImages(); }
      if (event.key === 'Tab') {
        var buttons = Array.from(panel.querySelectorAll('button')).filter(function (el) { return !el.disabled && el.offsetParent !== null; });
        var first = buttons[0], last = buttons[buttons.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault();last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault();first.focus(); }
      }
    });
  }
  function renderTermQueueBadge(queue) {
    var items = queue && Array.isArray(queue.items) ? queue.items : [];
    var count = items.filter(function (item) { return ['waiting','sending','running'].includes(item.status); }).length;
    ['term-queue-btn', 'tb-toggle'].forEach(function (id) {
      var el = document.getElementById(id);if (!el) return;
      if (count) el.setAttribute('data-queue-count', count > 99 ? '99+' : String(count));
      else el.removeAttribute('data-queue-count');
      el.classList.toggle('queue-blocked', !!count && queue.status === 'infrastructure_blocked');
    });
    var button = document.getElementById('term-queue-btn');
    if (button) {
      var corePane = /^core:/.test(String(herdrTermConnectedPaneId || ''));
      button.disabled = corePane;
      button.title = corePane ? 'Core 任务请手动发送' : '任务队列：空闲时自动逐条发送给当前 Agent';
      button.setAttribute('aria-label', corePane ? 'Core 任务请手动发送' : '打开任务队列' + (count ? '，' + count + ' 项待处理' : ''));
    }
  }
  var termQueueBadgeTimer = 0;
  async function pollTermQueueBadge() {
    clearTimeout(termQueueBadgeTimer);
    try {
      if (document.visibilityState !== 'hidden' && document.body.classList.contains('tab-term')) {
        if (termQueue.open) renderTermQueueBadge(termQueue.queue);
        else if (herdrTermTargetMode === 'system' || /^core:/.test(String(herdrTermConnectedPaneId || ''))) renderTermQueueBadge(null);
        else {
          var context = herdrTermTargetMode + ':' + herdrTermConnectedSession + ':' + herdrTermConnectedPaneId;
          var target = await resolveTermQueueTarget();
          var result = await termQueueRequest('?pane_id=' + encodeURIComponent(target.id));
          if (!termQueue.open && context === herdrTermTargetMode + ':' + herdrTermConnectedSession + ':' + herdrTermConnectedPaneId) renderTermQueueBadge(result.queue);
        }
      }
    } catch (_) { /* Preserve the last known pending count on a transient read failure. */ }
    termQueueBadgeTimer = setTimeout(pollTermQueueBadge, 5000);
  }

  function sendTerminalShortcut(text) {
    var sent = false;
    if (ttydTransport === 'ttyd') {
      sent = ttydSendRaw(text);
    } else if (ttydTransport === 'herdr' && herdrTermMode === 'control') {
      sent = termSend({ type: 'terminal.input', text: text });
    } else if (ttydTransport === 'herdr') {
      termToast('当前 ' + (herdrTermTargetMode === 'session' ? 'Session' : 'Agent') + ' 终端为只读', true);
    } else {
      termToast('终端尚未连接', true);
    }
    restoreTerminalFocusAfterToolbar();
    return sent;
  }

  function appendToolbarKey(row, item) {
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'tb-btn' + (item.className ? ' ' + item.className : '') + (item.danger ? ' danger' : '');
    button.textContent = item.t;
    button.title = item.title || item.t;
    button.dataset.terminalInput = '1';
    button.setAttribute('aria-label', item.title || item.t);
    button.addEventListener('click', function () { sendTerminalShortcut(item.k); });
    row.appendChild(button);
    return button;
  }

  function syncToolbarToggle(toggle, tb) {
    if (!toggle || !tb) return;
    var collapsed = tb.classList.contains('collapsed');
    toggle.textContent = collapsed ? '▲' : '▼';
    toggle.title = collapsed ? '展开更多快捷键' : '收起更多快捷键';
    toggle.setAttribute('aria-label', toggle.title);
    toggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  }

  function buildSimpleToolbar(force) {
    var tb = document.getElementById('tb');
    if (!tb) return;
    var rightBar = document.getElementById('right-bar');
    var toggle = document.getElementById('tb-toggle');
    var profile = terminalToolbarProfile();
    if (!force && tb.dataset.herdrBuilt === '1' && tb.dataset.profile === profile) return;
    if (tb.dataset.collapseReady !== '1') {
      tb.dataset.collapseReady = '1';
      try {
        tb.classList.toggle('collapsed', localStorage.getItem('mini_terminal_toolbar_collapsed_v1') === '1');
      } catch (_) {}
    }
    var collapsed = tb.classList.contains('collapsed');
    if (rightBar && tb.contains(rightBar)) rightBar.remove();
    if (toggle && tb.contains(toggle)) toggle.remove();
    tb.dataset.herdrBuilt = '1';
    tb.dataset.profile = profile;
    tb.setAttribute('aria-label', profile === 'system' ? '系统终端快捷键' : profile + ' Agent 快捷键');
    tb.innerHTML = '';

    var primary = document.createElement('div');
    primary.className = 'tb-row tb-row-primary';
    primary.setAttribute('role', 'group');
    primary.setAttribute('aria-label', '常用快捷键');
    [
      { t: 'Esc', k: '\x1b', title: 'Escape' },
      { t: 'Tab', k: '\t', title: 'Tab 补全或切换焦点' },
      { t: 'Ctrl-C', k: '\x03', title: '中断当前操作', className: 'interrupt-btn' },
      { t: 'Enter', k: '\r', title: 'Enter 确认', className: 'enter-btn' },
    ].forEach(function (item) { appendToolbarKey(primary, item); });
    var copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'tb-btn copy-btn';
    copyBtn.textContent = '复制';
    copyBtn.title = '复制选中内容到本机剪贴板';
    copyBtn.setAttribute('aria-label', copyBtn.title);
    copyBtn.addEventListener('click', function () {
      copySelectionOrViewport().then(restoreTerminalFocusAfterToolbar, restoreTerminalFocusAfterToolbar);
    });
    appendToolbarKey(primary, { t: '⌫', k: '\x7f', title: '退格：删除光标前一个字符' });

    var secondary = document.createElement('div');
    secondary.className = 'tb-row tb-row-secondary';
    secondary.setAttribute('role', 'group');
    secondary.setAttribute('aria-label', profile === 'system' ? '系统 Shell 快捷键' : 'Agent 通用导航快捷键');
    var agentKeys = [
      { t: 'Shift-Tab', k: '\x1b[Z', title: 'Shift-Tab 切换 Agent 模式' },
      { t: '←', k: '\x1b[D', title: '左方向键' },
      { t: '↑', k: '\x1b[A', title: '上方向键' },
      { t: '↓', k: '\x1b[B', title: '下方向键' },
      { t: '→', k: '\x1b[C', title: '右方向键' },
      { t: 'Ctrl-L', k: '\x0c', title: '重绘终端', className: 'tb-extra' },
      { t: 'Ctrl-D', k: '\x04', title: '发送 EOF，可能退出 Agent', danger: true, className: 'tb-extra' },
    ];
    var shellKeys = [
      { t: '↑', k: '\x1b[A', title: '上一条命令' },
      { t: '↓', k: '\x1b[B', title: '下一条命令' },
      { t: '←', k: '\x1b[D', title: '光标左移' },
      { t: '→', k: '\x1b[C', title: '光标右移' },
      { t: 'Ctrl-A', k: '\x01', title: '跳到行首' },
      { t: 'Ctrl-E', k: '\x05', title: '跳到行尾' },
      { t: 'Ctrl-R', k: '\x12', title: '搜索命令历史' },
      { t: 'Ctrl-L', k: '\x0c', title: '清屏并重绘' },
      { t: 'Ctrl-D', k: '\x04', title: '发送 EOF，可能退出 Shell', danger: true },
      { t: 'Ctrl-Z', k: '\x1a', title: '挂起前台进程', danger: true },
    ];
    (profile === 'system' ? shellKeys : agentKeys).forEach(function (item) {
      appendToolbarKey(secondary, item);
    });
    var toolbarTools = document.createElement('div');
    toolbarTools.className = 'tb-tools';
    tb.appendChild(primary);
    tb.appendChild(toolbarTools);
    toolbarTools.appendChild(secondary);
    if (rightBar) {
      var oldCopy = rightBar.querySelector('.copy-btn');if (oldCopy) oldCopy.remove();
      rightBar.appendChild(copyBtn);
      toolbarTools.appendChild(rightBar);
    }
    if (toggle) toolbarTools.appendChild(toggle);
    tb.classList.toggle('collapsed', collapsed);

    if (toggle && toggle.dataset.toolbarBound !== '1') {
      toggle.dataset.toolbarBound = '1';
      toggle.setAttribute('aria-controls', 'tb');
      toggle.addEventListener('click', function () {
        tb.classList.toggle('collapsed');
        try {
          localStorage.setItem('mini_terminal_toolbar_collapsed_v1', tb.classList.contains('collapsed') ? '1' : '0');
        } catch (_) {}
        syncToolbarToggle(toggle, tb);
        requestAnimationFrame(wsResize);
      });
    }
    syncToolbarToggle(toggle, tb);
  }

  // Some soft keyboards emit keydown (229/Unidentified) followed by a
  // composed insertText. xterm can suppress letters, numbers and punctuation too.
  // Observe actual emission, not key names, so hardware keys and IME keep
  // their native path and an already-delivered space is never sent twice.
  function bindTerminalKeyboardInput(terminal) {
    var textarea = terminal.textarea;
    if (!textarea || textarea.dataset.spaceInputBound === '1') return;
    textarea.dataset.spaceInputBound = '1';
    // xterm registers capture listeners on the textarea before this adapter.
    // Observe from its parent so native onData runs inside the correct phase.
    var inputScope = textarea.parentElement || textarea;
    var composing = false;
    var compositionFinishing = false;
    var keyEmitted = false;
    var inputEmitted = false;
    var phase = '';
    var nativeSequence = 0;
    var injectingSpace = false;
    terminal.onData(function () {
      if (!injectingSpace) nativeSequence += 1;
      if (phase === 'key') keyEmitted = true;
      if (phase === 'input') inputEmitted = true;
    });
    ['keydown', 'keypress'].forEach(function (name) {
      inputScope.addEventListener(name, function (event) {
        if (event.target !== textarea) return;
        if (name === 'keydown') keyEmitted = false;
        phase = 'key';
      }, true);
      textarea.addEventListener(name, function () { phase = ''; });
    });
    textarea.addEventListener('keyup', function () { keyEmitted = false; phase = ''; });
    textarea.addEventListener('blur', function () {
      composing = false; keyEmitted = false; phase = ''; nativeSequence += 1;
    });
    textarea.addEventListener('compositionstart', function () { composing = true; compositionFinishing = false; });
    textarea.addEventListener('compositionend', function () {
      composing = false;
      compositionFinishing = true;
      // xterm's compositionend handler has already queued the final text.
      // Do not also take its following non-composing insertText ourselves.
      setTimeout(function () { compositionFinishing = false; }, 0);
    });
    textarea.addEventListener('beforeinput', function (event) {
      // Handle committed soft-keyboard text before xterm's textarea diff timer.
      // Canceling the DOM edit prevents a later keyCode-229 diff from replaying it.
      // IME composition, paste, replacements and shortcuts keep the native path.
      if (event.cancelable && !composing && !compositionFinishing && !event.isComposing
        && ['deleteContentBackward', 'deleteContentForward'].includes(event.inputType)) {
        event.preventDefault();
        if (!keyEmitted) terminal.input(event.inputType === 'deleteContentBackward' ? '\x7f' : '\x1b[3~', true);
        return;
      }
      if (!event.cancelable || composing || compositionFinishing || event.isComposing
        || event.inputType !== 'insertText' || typeof event.data !== 'string'
        || !event.data || /[\x00-\x1f\x7f]/.test(event.data)) return;
      event.preventDefault();
      if (!keyEmitted) terminal.input(event.data, true);
    });
    inputScope.addEventListener('input', function (event) {
      if (event.target !== textarea) return;
      inputEmitted = false;
      phase = 'input';
    }, true);
    textarea.addEventListener('input', function (event) {
      var missingText = !inputEmitted && !keyEmitted && !composing && !compositionFinishing
        && !event.isComposing && event.inputType === 'insertText'
        && typeof event.data === 'string' && event.data.length > 0
        && !/[\x00-\x1f\x7f]/.test(event.data);
      phase = '';
      keyEmitted = false;
      if (!missingText) return;
      var sequence = nativeSequence;
      var space = event.data;
      // keyCode 229 can make xterm deliver textarea changes asynchronously.
      // Give that native path first refusal before supplying missing data.
      setTimeout(function () {
        if (sequence !== nativeSequence || composing) return;
        injectingSpace = true;
        try { terminal.input(space, true); }
        finally { injectingSpace = false; }
      }, 0);
    });
  }

  function initTerminal() {
    if (window.refreshTerminalQuotas) window.refreshTerminalQuotas();
    if (!herdrTermInitializedLocal) restoreCoreTerminal();
    if (herdrTermInitializedLocal) {
      syncHerdrMobileHint();
      if (window.__herdrTerminalPreferAgent) {
        window.__herdrTerminalPreferAgent = false;
        ensureTerminalConnected('agent');
      } else {
        ensureTerminalConnected(herdrTermTargetMode || 'system');
      }
      return;
    }
    herdrTermInitializedLocal = true;
    syncHerdrMobileHint();

    var style = typeof window.getMiniDisplayStylePreset === 'function'
      ? window.getMiniDisplayStylePreset()
      : ((window.STYLE_PRESETS && window.STYLE_PRESETS[window.displayStyleId || 'termius-green']) || null);
    term = new Terminal({
      fontSize: Math.max(8, Math.min(24, Number(window.MiniDevicePrefs && window.MiniDevicePrefs.get('terminal')) || 14)),
      fontFamily: (style && style.termFontFamily) || 'Menlo, Monaco, monospace',
      theme: (style && style.termTheme) || {
        background: '#1e1e2e',
        foreground: '#cdd6f4',
        cursor: '#a6e3a1',
        selectionBackground: '#45475a',
      },
      cursorBlink: true,
      scrollback: 5000,
    });
    fitAddon = new FitAddon.FitAddon();
    term.loadAddon(fitAddon);
    term.open(document.getElementById('terminal'));
    bindHerdrTouchMouseBridge();
    if (term.textarea) {
      term.textarea.setAttribute('autocapitalize', 'off');
      term.textarea.setAttribute('autocomplete', 'off');
      term.textarea.setAttribute('autocorrect', 'off');
      term.textarea.setAttribute('spellcheck', 'false');
    }
    bindTerminalKeyboardInput(term);
    bindTerminalImagePaste();
    // Local selection → device clipboard
    if (!term._localClipBound) {
      term._localClipBound = true;
      document.addEventListener('copy', function (e) {
        var sel = termSelectionText();
        if (!sel) return;
        try {
          if (e.clipboardData) {
            e.clipboardData.setData('text/plain', sel);
            e.preventDefault();
          }
        } catch (_) {}
        copyTermToDeviceClipboard(sel);
      });
      if (term.attachCustomKeyEventHandler) {
        term.attachCustomKeyEventHandler(function (e) {
          if (e.type !== 'keydown') return true;
          var key = String(e.key || '').toLowerCase();
          if ((e.metaKey || e.ctrlKey) && !e.altKey && key === 'c') {
            var sel = termSelectionText();
            if (sel && sel.trim()) {
              e.preventDefault();
              copyTermToDeviceClipboard(sel).then(function (ok) {
                termToast(ok ? '已复制到本机' : '复制失败', !ok);
              });
              return false;
            }
          }
          return true;
        });
      }
    }
    requestAnimationFrame(function () {
      try { fitAddon.fit(); } catch (_) {}
      setTimeout(function () { try { fitAddon.fit(); } catch (_) {} }, 50);
      // Panel may still be laying out; connect after paint.
      setTimeout(function () {
        try { fitAddon.fit(); } catch (_) {}
        if (!terminalTransportConnected()) {
          ensureTerminalConnected(herdrTermTargetMode || 'system');
        }
      }, 120);
    });

    term.onData(function (text) {
      if (ttydTransport === 'ttyd') {
        ttydSendRaw(text);
      } else if (ttydTransport === 'herdr' && herdrTermMode === 'control') {
        termSend({ type: 'terminal.input', text: text });
      }
    });
    term.onResize(function (size) {
      if (ttydTransport === 'ttyd') {
        ttydResize();
      } else if (ttydTransport === 'herdr' && herdrTermMode === 'control') {
        termSend({ type: 'terminal.resize', cols: size.cols, rows: size.rows });
      }
    });

    bindHerdrSessionPicker();
    bindHerdrNavigator();
    buildSimpleToolbar();
    setToolbarEnabled(true);

    var home = document.getElementById('home-btn');
    if (home && !home.dataset.hxBound) {
      home.dataset.hxBound = '1';
      home.disabled = false;
      home.title = 'H：选择 Session';
      home.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        herdrTermEnsuring = false;
        connecting = false;
        openHerdrSessionPicker();
      });
    }
    bindTerminalSelectionBar();
    bindTermQueue();
    var navButton = document.getElementById('herdr-nav-btn');
    if (navButton && !navButton.dataset.herdrNavBound) {
      navButton.dataset.herdrNavBound = '1';
      navButton.disabled = false;
      navButton.addEventListener('click', function (event) {
        event.preventDefault();
        event.stopPropagation();
        openHerdrNavigator();
      });
    }
    var exitBtn = document.getElementById('exit-btn');
    if (exitBtn && !exitBtn.dataset.hxBound) {
      exitBtn.dataset.hxBound = '1';
      exitBtn.disabled = false;
      exitBtn.title = 'X：退出 Session，返回系统终端';
      exitBtn.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        herdrTermEnsuring = false;
        connecting = false;
        if (herdrTermTargetMode === 'system') {
          if (terminalTransportConnected() && ttydTransport === 'ttyd') {
            termToast('当前已在系统终端');
            focusTerminal();
            return;
          }
          termToast('正在连接系统终端…');
          resolveTermTarget('system');
          return;
        }
        try { disconnectAll(); } catch (_) {}
        buildSimpleToolbar(true);
        termToast('退出 Session，返回系统终端…');
        resolveTermTarget('system');
      });
    }
    var rcBtn = document.getElementById('rc-btn');
    if (rcBtn) {
      rcBtn.addEventListener('click', function () {
        hideReconnectOverlay();
        herdrTermAutoRetry = 0;
        resolveTermTarget(herdrTermTargetMode);
      });
    }

    function scheduleTerminalResize() {
      clearTimeout(herdrTermResizeTimer);
      herdrTermResizeTimer = setTimeout(wsResize, 80);
    }
    window.addEventListener('resize', scheduleTerminalResize, { passive: true });
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', scheduleTerminalResize, { passive: true });
      window.visualViewport.addEventListener('scroll', scheduleTerminalResize, { passive: true });
    }
    if (typeof ResizeObserver === 'function') {
      var toolbar = document.getElementById('tb');
      if (toolbar) {
        herdrTermToolbarResizeObserver = new ResizeObserver(scheduleTerminalResize);
        herdrTermToolbarResizeObserver.observe(toolbar);
      }
    }

    var kb = document.getElementById('kb-btn');
    if (kb && term.textarea) {
      kb.addEventListener('click', function () {
        var on = term.textarea.getAttribute('inputmode') !== 'text';
        term.textarea.setAttribute('inputmode', on ? 'text' : 'none');
        if (on) term.focus();
        else term.textarea.blur();
      });
    }

    if (window.__herdrTerminalPreferAgent) {
      window.__herdrTerminalPreferAgent = false;
      resolveTermTarget('agent');
    } else {
      resolveTermTarget('system');
    }
  }

  window.initTerminal = initTerminal;
  window.wsResize = wsResize;
  window.focusTerminal = focusTerminal;
  window.syncHerdrMobileHint = syncHerdrMobileHint;
  window.ensureTerminalConnected = ensureTerminalConnected;
  window.releaseMiniTerminalControl = releaseMiniTerminalControl;
  window.updateRttDisplay = updateRttDisplay;
  bindHerdrMobileHint();
