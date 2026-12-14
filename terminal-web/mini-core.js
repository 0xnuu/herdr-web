  const API = '/files-api';

  // ====== 访问日志 ======
  const sid = localStorage.getItem('_sid') || (()=>{ const s=Date.now().toString(36)+Math.random().toString(36).slice(2,6); localStorage.setItem('_sid',s); return s; })();
  function detectRouteId(hostname) {
    if (!hostname) return 'other';
    if (hostname.includes('trycloudflare.com')) return 'cf';
    if (/^(192\.168|10\.|127\.|localhost)/.test(hostname)) return 'lan';
    return 'other';
  }
  const routeId = detectRouteId(location.hostname);
  const ROUTE_INFO = {
    lan:   {label: 'LAN Direct',        desc: 'Local network direct connection'},
    cf:    {label: 'Cloudflare Tunnel', desc: 'HTTPS tunnel via Cloudflare'},
    other: {label: 'Remote HTTPS',      desc: 'Connected via custom reverse proxy / tunnel'},
  };
  (function renderRoute() {
    const info = ROUTE_INFO[routeId] || ROUTE_INFO.other;
    const badge = document.getElementById('route-badge');
    const sub = document.getElementById('route-sub');
    const host = document.getElementById('route-host');
    if (badge) {
      badge.textContent = routeId.toUpperCase();
      const colorMap = {lan:'var(--green)', cf:'var(--blue)', other:'var(--sub)'};
      badge.style.color = colorMap[routeId] || 'var(--text)';
    }
    if (sub) sub.textContent = info.label + ' — ' + info.desc;
    if (host) host.textContent = location.hostname;
  })();

  // 渲染延迟日志卡片（被 pushRttSample 触发，也在切到 Settings Tab 时刷新一次）
  function renderRttLog() {
    const subEl = document.getElementById('rtt-log-sub');
    if (!subEl) return;
    if (rttHistory.length === 0) {
      subEl.textContent = '尚未开始采样';
      return;
    }
    const sorted = rttHistory.map(x => x.ms).slice().sort((a,b)=>a-b);
    const n = sorted.length;
    const median = sorted[Math.floor(n / 2)];
    const p90 = sorted[Math.min(n - 1, Math.floor(n * 0.9))];
    const min = sorted[0];
    const max = sorted[n - 1];
    const last = rttHistory[n - 1].ms;
    const spanSec = Math.round((rttHistory[n - 1].ts - rttHistory[0].ts) / 1000);
    const set = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
    set('rtt-median', median + ' ms');
    set('rtt-last',   last + ' ms');
    set('rtt-minmax', min + ' / ' + max + ' ms');
    set('rtt-p90',    p90 + ' ms');
    subEl.textContent = '最近 ' + spanSec + ' 秒，' + n + ' 个样本（每 3 秒一次）';
  }
  // NOTE: renderRttLog() 和 startRttPing() 的首次调用放到 IIFE 末尾（initTerminal
  // 附近）才执行，因为 rttHistory 等状态变量是 `let` 声明在后面，现在访问会触发 TDZ
  function logEvent(evt, data) {
    fetch(API+'/log',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({event:evt,sid,route:routeId,origin:location.origin,page:'mini',ts:new Date().toISOString(),...data})}).catch(()=>{});
  }
  window.logEvent = logEvent;
  logEvent('page_load',{referrer:document.referrer||null});

  const MiniPrefs = window.MiniPrefs = (() => {
    const THEME_KEY = 'mini_display_style';
    const FONT_KEY = window.MiniDevicePrefs ? window.MiniDevicePrefs.key('agent') : '_cl_fs';
    const BASE_FONT_PX = 14;
    const FONT_MIN = 11;
    const FONT_MAX = 24;

    function clamp(n, min, max) {
      n = Number(n);
      if (!Number.isFinite(n)) return min;
      return Math.max(min, Math.min(max, n));
    }
    function dispatchPrefs(detail) {
      window.dispatchEvent(new CustomEvent('mini:prefs', {detail}));
    }
    function persistSharedUiPrefs() {
      if (window.MiniUiPrefs && typeof window.MiniUiPrefs.persistAll === 'function') {
        window.MiniUiPrefs.persistAll();
      }
    }
    function resolveTheme(id, presets) {
      const available = presets || {};
      if (id === 'system') {
        const light = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches;
        return light ? 'kaku-light-day' : 'popular-2025-tokyo-night';
      }
      return available[id] ? id : 'termius-green';
    }
    return {
      themeKey: THEME_KEY,
      fontKey: FONT_KEY,
      getTheme(options) {
        const opts = options || {};
        return localStorage.getItem(THEME_KEY) || opts.defaultTheme || 'termius-green';
      },
      applyTheme(id, options) {
        const opts = options || {};
        const selected = id || 'termius-green';
        const presets = opts.presets || {};
        const resolved = resolveTheme(selected, presets);
        const preset = presets[resolved] || presets['termius-green'] || null;
        if (preset && preset.css) {
          Object.entries(preset.css).forEach(([k, v]) => {
            (opts.root || document.documentElement).style.setProperty(k, v);
          });
        }
        document.documentElement.dataset.remoteCodexTheme = selected;
        if (opts.persist) {
          localStorage.setItem(THEME_KEY, selected);
          persistSharedUiPrefs();
        }
        dispatchPrefs({theme: selected, resolvedTheme: resolved});
        return {theme: selected, resolvedTheme: resolved, preset};
      },
      getFontPx(options) {
        const opts = options || {};
        const stored = parseInt(localStorage.getItem(FONT_KEY) || '', 10);
        if (Number.isFinite(stored)) return clamp(stored, FONT_MIN, FONT_MAX);
        const scale = Number.isFinite(Number(opts.defaultFontScale)) ? Number(opts.defaultFontScale) : 1;
        return clamp(Math.round(BASE_FONT_PX * scale), FONT_MIN, FONT_MAX);
      },
      applyFontPx(px, options) {
        const opts = options || {};
        const next = clamp(Math.round(px), FONT_MIN, FONT_MAX);
        const root = opts.root || document.documentElement;
        root.style.setProperty('--cl-fs', next + 'px');
        root.style.setProperty('--rcx-font-size', next + 'px');
        if (opts.persist) {
          localStorage.setItem(FONT_KEY, String(next));
          persistSharedUiPrefs();
        }
        dispatchPrefs({fontPx: next});
        return next;
      },
      setFontPx(px) {
        return this.applyFontPx(px, {persist: true});
      },
    };
  })();

  function reconcileList(container, items, keyFn, renderItemFn, updateItemFn) {
    if (!container) return;
    const list = Array.isArray(items) ? items : [];
    const existing = new Map();
    Array.from(container.children).forEach((node) => {
      const key = node && node.dataset ? node.dataset.reconcileKey : '';
      if (key) existing.set(key, node);
    });
    const seen = new Set();
    let anchor = null;
    list.forEach((item, idx) => {
      const key = String(keyFn(item, idx));
      if (!key) return;
      let node = existing.get(key);
      if (!node) {
        node = renderItemFn(item, idx);
        if (!node) return;
        node.dataset.reconcileKey = key;
      } else if (updateItemFn) {
        updateItemFn(node, item, idx);
      }
      seen.add(key);
      const ref = anchor ? anchor.nextSibling : container.firstChild;
      if (node !== ref) container.insertBefore(node, ref);
      anchor = node;
    });
    Array.from(container.children).forEach((node) => {
      const key = node && node.dataset ? node.dataset.reconcileKey : '';
      if (key && !seen.has(key)) node.remove();
    });
  }
  // =============================================
  // TAB SWITCHING
  // =============================================
  let currentTab = 'claude';
  let miniInitialTabFromHash = '';
  let termInitialized = false;
  let claudeInitialized = false;
  let commandInitialized = false;
  const tabPanels = ['files', 'term', 'claude', 'command', 'more', 'settings'];
  const appNavDrawer = document.getElementById('app-nav-drawer');
  const appNavToggle = document.getElementById('app-nav-toggle');
  const appNavClose = document.getElementById('app-nav-close');
  const appNavScrim = document.getElementById('app-nav-scrim');
  const appHeaderTitle = document.getElementById('app-header-title');
  const appHeaderAgent = document.getElementById('app-header-agent');
  const appHeaderAgentMark = document.getElementById('app-header-agent-mark');
  const appHeaderModel = document.getElementById('app-header-model');
  const appHeaderState = document.getElementById('app-header-state');
  const appHeaderIdentity = document.getElementById('app-agent-switch');
  const appHeaderStop = document.getElementById('app-header-stop');
  const appNavCwd = document.getElementById('app-nav-cwd');
  const appMobileNavQuery = window.matchMedia
    ? window.matchMedia('(max-width: 820px), (hover: none) and (pointer: coarse) and (max-width: 1180px)')
    : null;
  const appProxyCloseActions = new Set(['cl-tmux-switch', 'cl-split-btn', 'cl-rename-tmux', 'cl-open-terminal']);
  let appChromeSyncFrame = 0;
  let appChromeSyncTimer = 0;
  let appPendingSurfaceFocus = '';

  function appResponsiveChromeClassActive() {
    const root = document.documentElement;
    return ['mobile', 'phone-narrow', 'phone-wide', 'fold-open']
      .some(name => root.classList.contains(name));
  }

  function appMobileNavActive() {
    return !appMobileNavQuery
      || appMobileNavQuery.matches
      || appResponsiveChromeClassActive();
  }

  function setAppChromeAttribute(element, name, value) {
    if (!element) return false;
    const next = String(value);
    if (element.getAttribute(name) === next) return false;
    element.setAttribute(name, next);
    return true;
  }

  function appVisibleFocusable(root) {
    if (!root) return [];
    return Array.from(root.querySelectorAll(
      'button:not([disabled]), [role="tab"][tabindex="0"], summary, a[href], input:not([disabled]), textarea:not([disabled])'
    )).filter(el => !el.hidden && el.getAttribute('aria-hidden') !== 'true' && el.offsetParent !== null);
  }

  function setAppNavOpen(open, options) {
    const mobile = appMobileNavActive();
    const next = !!open && mobile;
    document.body.classList.toggle('app-nav-open', next);
    if (appNavToggle) appNavToggle.setAttribute('aria-expanded', next ? 'true' : 'false');
    if (appNavDrawer) appNavDrawer.setAttribute('aria-hidden', mobile && !next ? 'true' : 'false');
    if (appNavScrim) {
      appNavScrim.tabIndex = next ? 0 : -1;
      appNavScrim.setAttribute('aria-hidden', next ? 'false' : 'true');
    }
    if (next) {
      requestAnimationFrame(() => {
        const active = appNavDrawer && appNavDrawer.querySelector('.tab.active:not([hidden])');
        if (active) active.focus({preventScroll: true});
      });
    } else if (options && options.restoreFocus && appNavToggle) {
      appNavToggle.focus({preventScroll: true});
    }
  }

  function syncAppTabAccessibility() {
    document.querySelectorAll('.tab[data-tab]').forEach(tab => {
      const name = tab.dataset.tab || '';
      const active = name === currentTab;
      tab.id = tab.id || ('mini-tab-' + name);
      const nextTabIndex = active ? 0 : -1;
      if (tab.tabIndex !== nextTabIndex) tab.tabIndex = nextTabIndex;
      setAppChromeAttribute(tab, 'aria-selected', active ? 'true' : 'false');
      setAppChromeAttribute(tab, 'aria-controls', name + '-panel');
      const panel = document.getElementById(name + '-panel');
      if (panel) {
        // claude-panel is observed by appChromeObserver. Re-applying identical
        // ARIA attributes would retrigger the observer and create a permanent
        // requestAnimationFrame loop, consuming a full renderer core even
        // while the user was only typing.
        setAppChromeAttribute(panel, 'role', 'tabpanel');
        setAppChromeAttribute(panel, 'aria-labelledby', tab.id);
        setAppChromeAttribute(panel, 'aria-hidden', active ? 'false' : 'true');
      }
    });
  }

  function appSplitHeaderContext() {
    const panel = document.getElementById('claude-panel');
    if (!panel || !panel.classList.contains('split-mode')) return null;
    if (typeof window.getClaudeSplitHeaderContext !== 'function') return {state: 'idle'};
    try {
      return window.getClaudeSplitHeaderContext() || {state: 'idle'};
    } catch (_) {
      return {state: 'idle'};
    }
  }

  function appHeaderModelFromHud(backend, hud, hudMeta) {
    if (!hud || !hudMeta || getComputedStyle(hud).display === 'none') return '';
    const explicitModel = String((hudMeta.dataset && hudMeta.dataset.model) || '').trim();
    if (explicitModel && explicitModel !== '未提供') return explicitModel;
    const parts = String(hudMeta.textContent || '').split('·').map(part => part.trim()).filter(Boolean);
    if (!parts.length) return '';
    if (backend === 'claude') {
      const alias = parts.length > 2 ? parts[parts.length - 1] : '';
      return alias && !/^out\b/i.test(alias) && !alias.includes('/') ? alias : '';
    }
    return parts[0];
  }

  function appAgentStateFromDom() {
    const agentPanel = document.getElementById('claude-panel');
    if (agentPanel && agentPanel.classList.contains('picker-mode')) return 'unselected';
    const splitContext = appSplitHeaderContext();
    if (splitContext && splitContext.state) return splitContext.state;
    const interrupt = document.getElementById('cl-interrupt');
    if (interrupt && interrupt.classList.contains('cancelling')) return 'cancelling';
    if (interrupt && interrupt.classList.contains('exhausted')) return 'exhausted';
    if (interrupt && interrupt.classList.contains('unconfirmed')) return 'unconfirmed';
    if (interrupt && interrupt.classList.contains('confirmed')) return 'interrupted';
    const banner = document.getElementById('cl-banner');
    if (banner && banner.classList.contains('err') && getComputedStyle(banner).display !== 'none') return 'error';
    const stateBar = document.getElementById('cl-state-bar');
    if (stateBar && stateBar.classList.contains('show')) {
      if (stateBar.classList.contains('error')) return 'blocked';
      return stateBar.classList.contains('tools') ? 'tool' : 'working';
    }
    const currentTmux = document.querySelector('.cl-tmux-win.current.ai-working, .cl-split-window.current.ai-working');
    if (currentTmux) return 'working';
    const pending = document.querySelector('#cl-transcript > .cl-msg-group:last-of-type .cl-time.pending:not(.interrupted)');
    if (pending) return 'pending';
    const interrupted = document.querySelector('#cl-transcript > .cl-msg-group:last-of-type .cl-time.interrupted');
    if (interrupted) return 'interrupted';
    const doneTmux = document.querySelector('.cl-tmux-win.current.ai-done, .cl-split-window.current.ai-done');
    return doneTmux ? 'done' : 'idle';
  }

  function syncAppProxyControls() {
    const splitContext = appSplitHeaderContext();
    document.querySelectorAll('[data-agent-proxy]').forEach(proxy => {
      const source = document.getElementById(proxy.dataset.agentProxy || '');
      if (!source || source === proxy) return;
      let disabled = !!source.disabled || source.getAttribute('aria-disabled') === 'true';
      if (proxy === appHeaderStop && splitContext) {
        disabled = !splitContext.stopAvailable || splitContext.state === 'cancelling';
      }
      proxy.disabled = disabled;
      proxy.setAttribute('aria-disabled', disabled ? 'true' : 'false');
      const pressed = source.getAttribute('aria-pressed');
      if (pressed !== null) proxy.setAttribute('aria-pressed', pressed);
      const proxyConfirm = proxy === appHeaderStop && splitContext
        ? !!splitContext.interruptArmed
        : source.classList.contains('confirm');
      proxy.classList.toggle('confirm', proxyConfirm);
      proxy.classList.toggle('cancelling', source.classList.contains('cancelling') || !!(proxy === appHeaderStop && splitContext && splitContext.controlStatus === 'cancelling'));
      proxy.classList.toggle('unconfirmed', source.classList.contains('unconfirmed') || !!(proxy === appHeaderStop && splitContext && splitContext.controlStatus === 'unconfirmed'));
      proxy.classList.toggle('exhausted', source.classList.contains('exhausted') || !!(proxy === appHeaderStop && splitContext && splitContext.controlStatus === 'exhausted'));
      proxy.classList.toggle('on', source.classList.contains('on'));
      const label = proxy.querySelector('span');
      if (label) {
        if (!label.dataset.defaultLabel) label.dataset.defaultLabel = label.textContent.trim();
        label.textContent = proxyConfirm && proxy.dataset.confirmLabel
          ? proxy.dataset.confirmLabel
          : label.dataset.defaultLabel;
      }
    });
  }

  function syncAppHeader() {
    appChromeSyncFrame = 0;
    if (appChromeSyncTimer) {
      clearTimeout(appChromeSyncTimer);
      appChromeSyncTimer = 0;
    }
    syncAppTabAccessibility();
    syncAppProxyControls();
    const activeTab = document.querySelector('.tab[data-tab="' + currentTab + '"] .tab-label');
    if (currentTab !== 'claude') {
      if (appHeaderTitle) appHeaderTitle.textContent = activeTab ? activeTab.textContent.trim() : 'Remote Code';
      if (appHeaderAgent) appHeaderAgent.textContent = 'Remote Code';
      if (appHeaderModel) appHeaderModel.textContent = '';
      if (appHeaderState) appHeaderState.textContent = '· ' + (activeTab ? activeTab.textContent.trim() : '页面');
      if (appHeaderIdentity) appHeaderIdentity.disabled = true;
      document.documentElement.dataset.agentState = 'idle';
      return;
    }

    const agentPanel = document.getElementById('claude-panel');
    if (agentPanel && agentPanel.classList.contains('picker-mode')) {
      const pickerTitle = agentPanel.classList.contains('session-landing-mode') ? '选择会话' : '选择 Agent';
      if (appHeaderTitle) {
        appHeaderTitle.textContent = pickerTitle;
        appHeaderTitle.title = pickerTitle;
      }
      if (appHeaderAgent) appHeaderAgent.textContent = 'Agent';
      if (appHeaderAgentMark) appHeaderAgentMark.dataset.backend = 'unknown';
      if (appHeaderModel) appHeaderModel.textContent = '';
      if (appHeaderState) appHeaderState.textContent = '· 未选择';
      if (appHeaderIdentity) appHeaderIdentity.disabled = false;
      if (appHeaderStop) appHeaderStop.hidden = true;
      if (appNavCwd) {
        appNavCwd.textContent = '—';
        appNavCwd.title = '—';
      }
      document.documentElement.dataset.agentState = 'unselected';
      return;
    }

    const targetLine = document.getElementById('cl-target-line');
    const backendBadge = document.getElementById('cl-backend-badge');
    const targetBadge = document.getElementById('cl-target-badge');
    const hud = document.getElementById('cl-hud');
    const hudMeta = document.getElementById('cl-hud-meta');
    const cwd = document.getElementById('cl-cwd');
    const splitContext = appSplitHeaderContext();
    const fullTarget = splitContext && splitContext.title
      ? splitContext.title
      : (targetLine ? targetLine.textContent.trim() : '');
    const workspaceName = document.getElementById('ws-name');
    const compactWorkspace = !splitContext && agentPanel?.classList.contains('workspace-mode')
      && document.documentElement.matches(':is(.mobile,.phone-narrow,.phone-wide)');
    const windowTitle = compactWorkspace && workspaceName?.textContent.trim()
      ? workspaceName.textContent.trim()
      : splitContext && splitContext.title
      ? splitContext.title
      : (fullTarget.split(/\s+·\s+/)[0] || '未连接');
    const rawFallbackAgent = targetBadge ? targetBadge.textContent.split('·')[0].trim() : '';
    const fallbackAgent = rawFallbackAgent === '--' ? '' : rawFallbackAgent;
    const agent = splitContext && splitContext.agent
      ? splitContext.agent
      : ((backendBadge && backendBadge.textContent.trim() && backendBadge.textContent.trim() !== '--')
        ? backendBadge.textContent.trim()
        : (fallbackAgent || 'Agent'));
    const stateLabels = {
      idle: '空闲', working: '工作中', tool: '工具调用', done: '已完成', error: '错误',
      unselected: '未选择', blocked: '已阻塞',
      pending: '等待确认', cancelling: '停止中', unconfirmed: '中断未确认',
      exhausted: '重试已用尽', interrupted: '已中断'
    };
    const backend = splitContext && splitContext.backend
      ? splitContext.backend
      : (agent.toLowerCase().includes('grok') ? 'grok'
        : (agent.toLowerCase().includes('claude') ? 'claude' : (agent.toLowerCase().includes('codex') ? 'codex' : 'unknown')));
    let model = splitContext && splitContext.model
      ? splitContext.model
      : appHeaderModelFromHud(backend, hud, hudMeta);
    if (!model || model === '--' || model.toLowerCase() === agent.toLowerCase()) model = '';
    const state = splitContext && splitContext.state ? splitContext.state : appAgentStateFromDom();

    if (appHeaderTitle) {
      appHeaderTitle.textContent = windowTitle;
      appHeaderTitle.title = fullTarget;
    }
    if (appHeaderAgent) appHeaderAgent.textContent = agent;
    if (appHeaderAgentMark) appHeaderAgentMark.dataset.backend = backend;
    if (appHeaderModel) appHeaderModel.textContent = model ? ('· ' + model) : '';
    if (appHeaderState) appHeaderState.textContent = '· ' + (stateLabels[state] || stateLabels.idle);
    if (appHeaderIdentity) appHeaderIdentity.disabled = false;
    if (appHeaderStop) {
      const sourceStop = document.getElementById('cl-interrupt');
      const stopConfirm = splitContext
        ? !!splitContext.interruptArmed
        : appHeaderStop.classList.contains('confirm');
      appHeaderStop.hidden = splitContext
        ? !splitContext.stopAvailable
        : (!!(sourceStop && sourceStop.hidden) || !['working', 'tool', 'cancelling', 'unconfirmed'].includes(state));
      appHeaderStop.classList.toggle('confirm', stopConfirm);
      appHeaderStop.title = stopConfirm
        ? '再次点击确认停止输出'
        : (state === 'cancelling' ? '正在等待 CLI 确认中断'
          : (state === 'unconfirmed'
            ? ((sourceStop && sourceStop.title) || '中断未确认，再点两次可受控重试')
            : (state === 'exhausted' ? '受控停止重试已用尽，请到原始终端确认' : '停止输出')));
      appHeaderStop.setAttribute('aria-label', appHeaderStop.title);
    }
    if (appNavCwd) {
      appNavCwd.textContent = splitContext && splitContext.cwd
        ? splitContext.cwd
        : (cwd && cwd.textContent.trim() ? cwd.textContent.trim() : '—');
      appNavCwd.title = appNavCwd.textContent;
    }
    document.documentElement.dataset.agentState = state;
  }

  function scheduleAppChromeSync() {
    if (appChromeSyncFrame || appChromeSyncTimer) return;
    appChromeSyncFrame = requestAnimationFrame(syncAppHeader);
    appChromeSyncTimer = setTimeout(() => {
      const frame = appChromeSyncFrame;
      appChromeSyncFrame = 0;
      appChromeSyncTimer = 0;
      if (frame) cancelAnimationFrame(frame);
      syncAppHeader();
    }, 80);
  }

  window.addEventListener('mini:agent-chrome-sync', syncAppHeader);

  document.querySelectorAll('[data-agent-proxy]').forEach(proxy => {
    proxy.addEventListener('click', event => {
      const source = document.getElementById(proxy.dataset.agentProxy || '');
      if (!source || source === proxy || proxy.disabled) return;
      event.preventDefault();
      if (source.id === 'cl-tmux-switch') appPendingSurfaceFocus = 'picker';
      const splitContext = appSplitHeaderContext();
      if (proxy === appHeaderStop && splitContext && typeof window.confirmOrInterruptClaudeSplitHeader === 'function') {
        window.confirmOrInterruptClaudeSplitHeader();
      } else {
        source.click();
      }
      if (appProxyCloseActions.has(source.id)) {
        setAppNavOpen(false);
        requestAnimationFrame(() => {
          const focusSelector = source.id === 'cl-tmux-switch'
            ? '#cl-picker button:not([disabled]), #cl-picker [tabindex="0"]'
            : (source.id === 'cl-split-btn'
              ? '#cl-split-exit'
              : (source.id === 'cl-rename-tmux' ? '.cl-tmux-win.current' : ''));
          const target = focusSelector ? document.querySelector(focusSelector) : null;
          if (target && target.offsetParent !== null) target.focus({preventScroll: true});
          else if (appNavToggle) appNavToggle.focus({preventScroll: true});
        });
      }
      scheduleAppChromeSync();
    });
  });

  document.addEventListener('mini:agent-surface-ready', event => {
    const detail = event && event.detail || {};
    if (!appPendingSurfaceFocus || detail.surface !== appPendingSurfaceFocus) return;
    appPendingSurfaceFocus = '';
    const active = document.activeElement;
    const canMoveFocus = active === document.body || active === appNavToggle ||
      !!(appNavDrawer && active && appNavDrawer.contains(active));
    if (!detail.ready || !canMoveFocus) return;
    requestAnimationFrame(() => {
      const target = document.querySelector('#cl-picker button:not([disabled]), #cl-picker [tabindex="0"]');
      if (target && target.offsetParent !== null) target.focus({preventScroll: true});
    });
  });

  document.querySelectorAll('.tab[data-tab]').forEach(tab => {
    tab.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        tab.click();
        return;
      }
      const vertical = appMobileNavActive();
      const previousKey = vertical ? 'ArrowUp' : 'ArrowLeft';
      const nextKey = vertical ? 'ArrowDown' : 'ArrowRight';
      if (![previousKey, nextKey, 'Home', 'End'].includes(event.key)) return;
      const tabs = Array.from(document.querySelectorAll('.tab[data-tab]:not([hidden])'));
      const index = Math.max(0, tabs.indexOf(tab));
      const nextIndex = event.key === 'Home' ? 0
        : (event.key === 'End' ? tabs.length - 1
          : (event.key === previousKey ? (index - 1 + tabs.length) % tabs.length : (index + 1) % tabs.length));
      event.preventDefault();
      tabs[nextIndex].focus();
    });
    tab.addEventListener('click', () => {
      setAppNavOpen(false, {restoreFocus: true});
      scheduleAppChromeSync();
    });
  });

  if (appNavToggle) appNavToggle.addEventListener('click', () => setAppNavOpen(true));
  if (appNavClose) appNavClose.addEventListener('click', () => setAppNavOpen(false, {restoreFocus: true}));
  if (appNavScrim) appNavScrim.addEventListener('click', () => setAppNavOpen(false, {restoreFocus: true}));
  document.addEventListener('keydown', event => {
    if (!document.body.classList.contains('app-nav-open')) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      setAppNavOpen(false, {restoreFocus: true});
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = appVisibleFocusable(appNavDrawer);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  if (appMobileNavQuery) {
    const syncAppNavViewport = () => setAppNavOpen(false);
    if (typeof appMobileNavQuery.addEventListener === 'function') appMobileNavQuery.addEventListener('change', syncAppNavViewport);
    else if (typeof appMobileNavQuery.addListener === 'function') appMobileNavQuery.addListener(syncAppNavViewport);
  }

  const appChromeObserver = new MutationObserver(scheduleAppChromeSync);
  [
    'cl-target-line', 'cl-target-badge', 'cl-backend-badge', 'cl-cwd', 'cl-hud-meta',
    'cl-state-bar', 'cl-state-label', 'cl-banner', 'cl-transcript', 'cl-bottom-tmux-view',
    'cl-interrupt', 'cl-open-terminal', 'cl-restart-codex', 'cl-rename-tmux', 'cl-kill-tmux',
    'cl-tools-toggle', 'cl-split-workspace', 'claude-panel'
  ].forEach(id => {
    const el = document.getElementById(id);
    if (el) appChromeObserver.observe(el, {attributes: true, childList: true, subtree: true, characterData: true});
  });
  setAppNavOpen(false);
  syncAppHeader();

  function syncTerminalChrome() {
    const showTerminalChrome = currentTab === 'term';
    const rightBar = document.getElementById('right-bar');
    const tbToggle = document.getElementById('tb-toggle');
    document.body.classList.remove('tab-files', 'tab-term', 'tab-claude', 'tab-command', 'tab-more', 'tab-settings');
    document.body.classList.add('tab-' + currentTab);
    if (rightBar) rightBar.classList.toggle('show', showTerminalChrome);
    if (tbToggle) tbToggle.classList.toggle('show', showTerminalChrome);
    if (typeof window.syncHerdrMobileHint === 'function') window.syncHerdrMobileHint();
    scheduleAppChromeSync();
  }

  // ── Tab switch + mobile back guard ─────────────────────────────
  // Portal→/mini 是整页跳转，系统返回/左滑默认会直接回到 Portal。
  // 在 Mini 内用 history state 拦截：先关浮层 → 再回上一个 Tab → 根页需连按两次才回 Portal。
  const MINI_HISTORY_KEY = 'mini';
  let miniHistoryReady = false;
  let miniExitArmedUntil = 0;
  let miniHistorySuppress = false;

  function miniHistoryUrl(tab) {
    const base = location.pathname + location.search;
    const t = tab || currentTab || 'claude';
    return base + '#tab=' + encodeURIComponent(t);
  }

  function miniHistoryState(tab) {
    return { [MINI_HISTORY_KEY]: 1, tab: tab || currentTab || 'claude' };
  }

  function miniBackToast(msg) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('error');
    el.classList.add('show');
    clearTimeout(miniBackToast._t);
    miniBackToast._t = setTimeout(() => el.classList.remove('show'), 2200);
  }

  function closeAgentImmersiveMode() {
    const root = document.documentElement;
    if (!root.classList.contains('agent-immersive-mode')) return false;
    if (typeof window.__setHerdrImmersiveMode === 'function') {
      window.__setHerdrImmersiveMode(false);
      return true;
    }
    const panel = document.getElementById('claude-panel');
    const toggle = document.getElementById('cl-immersive-toggle');
    if (panel) panel.classList.remove('immersive-mode');
    root.classList.remove('agent-immersive-mode');
    if (toggle) {
      toggle.setAttribute('aria-pressed', 'false');
      toggle.setAttribute('aria-label', '进入沉浸式阅读');
      toggle.title = '沉浸式阅读';
      toggle.textContent = '⛶';
    }
    return true;
  }

  function tryCloseTransientUI() {
    if (closeAgentImmersiveMode()) return true;
    if (document.body.classList.contains('app-nav-open')) {
      setAppNavOpen(false, { restoreFocus: true });
      return true;
    }
    const modalIds = [
      'cl-create-modal',
      'cl-rename-modal',
      'cl-confirm-modal',
      'cl-prompt-modal',
      'cl-queue-prompt-panel',
      'cmd-directory-picker',
      'reconnect-overlay',
    ];
    for (let i = 0; i < modalIds.length; i++) {
      const el = document.getElementById(modalIds[i]);
      if (!el) continue;
      const open = el.classList.contains('show') || el.getAttribute('aria-hidden') === 'false';
      if (!open) continue;
      const closer = el.querySelector(
        '[id$="-close"], .cl-create-x, .cl-rename-x, .cl-confirm-x, .cl-prompt-x, .cmd-picker-close'
      );
      if (closer) {
        closer.click();
      } else {
        el.classList.remove('show');
        if (el.hasAttribute('aria-hidden')) el.setAttribute('aria-hidden', 'true');
      }
      return true;
    }
    // 通用：任意带 show 的 modal/dialog 浮层
    const generic = document.querySelector(
      '.cl-create-modal.show, .cl-rename-modal.show, .cl-confirm-modal.show, .cl-prompt-modal.show, .cmd-picker.show'
    );
    if (generic) {
      const closer = generic.querySelector('[id$="-close"], button[aria-label*="关闭"]');
      if (closer) closer.click();
      else {
        generic.classList.remove('show');
        generic.setAttribute('aria-hidden', 'true');
      }
      return true;
    }
    return false;
  }

  function switchToTab(name, options) {
    const opts = options || {};
    if (!name || tabPanels.indexOf(name) < 0) return false;
    if (name !== 'claude') closeAgentImmersiveMode();
    const same = name === currentTab;
    if (same) {
      syncTerminalChrome();
      if (name === 'claude' && claudeInitialized) {
        const splitMode = document.getElementById('claude-panel') &&
          document.getElementById('claude-panel').classList.contains('split-mode');
        if (splitMode && typeof refreshClaudeSplitPanels === 'function') {
          refreshClaudeSplitPanels(true);
        } else {
          refreshClaude({ preserveDirectorySession: true });
          refreshClaudePickerUsage(true).catch(() => {});
        }
      }
      if (name === 'command' && commandInitialized) {
        refreshCommandState(true);
      }
      if (opts.pushHistory && miniHistoryReady) {
        try {
          history.replaceState(miniHistoryState(name), '', miniHistoryUrl(name));
        } catch (_) {}
      }
      return true;
    }

    currentTab = name;
    if (!opts.fromHistory) logEvent('tab_switch', { tab: name });
    document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === name));
    tabPanels.forEach(p => {
      const panel = document.getElementById(p + '-panel');
      if (panel) panel.classList.toggle('active', p === name);
    });
    syncTerminalChrome();
    syncAppTabAccessibility();
    if (name !== 'claude') {
      if (typeof stopClaudePolling === 'function') stopClaudePolling();
      if (typeof stopClaudeTmuxSync === 'function') stopClaudeTmuxSync();
      if (typeof stopClaudeAgentEvents === 'function') stopClaudeAgentEvents();
      if (typeof stopClaudeSplitPolling === 'function') stopClaudeSplitPolling();
      if (typeof stopClaudePickerUsageTimer === 'function') stopClaudePickerUsageTimer();
    }
    if (name !== 'term') {
      if (typeof window.releaseMiniTerminalControl === 'function') {
        window.releaseMiniTerminalControl();
      }
      try { if (term && term.textarea) term.textarea.blur(); } catch (_) {}
      try { document.activeElement && document.activeElement.blur && document.activeElement.blur(); } catch (_) {}
    }
    if (name === 'term') {
      try {
        if (!termInitialized) {
          initTerminal();
          termInitialized = true;
        } else if (typeof ensureTerminalConnected === 'function') {
          ensureTerminalConnected();
        } else {
          try { if (fitAddon) fitAddon.fit(); } catch (_) {}
          if (typeof wsResize === 'function') wsResize();
          if (typeof focusTerminal === 'function') focusTerminal();
        }
      } catch (err) {
        console.error('[mini-term] init/connect failed', err);
        try {
          const toast = document.getElementById('toast');
          if (toast) {
            toast.textContent = '终端初始化失败: ' + (err && err.message ? err.message : err);
            toast.classList.add('show', 'error');
          }
        } catch (_) {}
      }
    } else if (name === 'more') {
      // More panel uses on-demand actions (e.g. worktree scan).
    } else if (name === 'settings') {
      renderRttLog();
    } else if (name === 'command') {
      if (!commandInitialized) { initCommandCenter(); commandInitialized = true; }
      else {
        startCommandPolling();
        refreshCommandState(false);
      }
    } else if (name === 'claude') {
      if (!claudeInitialized) { initClaude(); claudeInitialized = true; }
      else {
        const splitMode = document.getElementById('claude-panel') &&
          document.getElementById('claude-panel').classList.contains('split-mode');
        if (splitMode && typeof startClaudeSplitPolling === 'function') {
          startClaudeSplitPolling();
          refreshClaudeSplitPanels(true);
        } else {
          startClaudeTmuxSync();
          if (typeof startClaudeEvents === 'function') startClaudeEvents();
          refreshClaude({ preserveDirectorySession: true });
          refreshClaudePickerUsage(true).catch(() => {});
        }
      }
    }

    if (opts.pushHistory && miniHistoryReady && !miniHistorySuppress) {
      try {
        history.pushState(miniHistoryState(name), '', miniHistoryUrl(name));
      } catch (_) {}
    } else if (opts.fromHistory && miniHistoryReady) {
      try {
        history.replaceState(miniHistoryState(name), '', miniHistoryUrl(name));
      } catch (_) {}
    }
    return true;
  }

  function installMiniBackGuard() {
    if (miniHistoryReady) return;
    miniHistoryReady = true;
    // 用当前 URL 打上 mini state；再 push 一层哨兵，避免第一次返回直接跳出到 Portal
    try {
      history.replaceState(miniHistoryState(currentTab), '', miniHistoryUrl(currentTab));
      history.pushState(miniHistoryState(currentTab), '', miniHistoryUrl(currentTab));
    } catch (_) {}

    function reassertMiniHistory() {
      try { history.pushState(miniHistoryState(currentTab), '', miniHistoryUrl(currentTab)); } catch (_) {}
    }

    function armOrExitToPortal() {
      const now = Date.now();
      if (now < miniExitArmedUntil) {
        miniHistorySuppress = true;
        try {
          location.href = '/portal';
        } catch (_) {
          miniHistorySuppress = false;
          reassertMiniHistory();
        }
        return;
      }
      miniExitArmedUntil = now + 2000;
      reassertMiniHistory();
      miniBackToast('再滑一次返回 Portal');
    }

    window.addEventListener('popstate', (e) => {
      if (miniHistorySuppress) return;
      // 1) 先消费浮层/导航抽屉
      if (tryCloseTransientUI()) {
        reassertMiniHistory();
        return;
      }
      // 2) 浏览器历史里带有不同 mini tab → 切回该 Tab
      const st = e.state;
      if (st && st[MINI_HISTORY_KEY] && st.tab && tabPanels.indexOf(st.tab) >= 0) {
        if (st.tab !== currentTab) {
          miniHistorySuppress = true;
          try { switchToTab(st.tab, { fromHistory: true }); }
          finally { miniHistorySuppress = false; }
          // 切回后补一层哨兵，避免下一次返回立刻出站
          reassertMiniHistory();
          return;
        }
        // 同 Tab：已到 Mini 历史根，视为“想离开”
        armOrExitToPortal();
        return;
      }
      // 3) 非 mini state（通常是 Portal 历史项）→ 同样双确认
      armOrExitToPortal();
    });
  }

  document.querySelectorAll('.tab').forEach(tab => {
    tab.addEventListener('click', () => {
      const name = tab.dataset.tab;
      switchToTab(name, { pushHistory: true });
      // 手机侧栏点 Tab 后收起
      if (document.body.classList.contains('app-nav-open')) {
        setAppNavOpen(false, { restoreFocus: true });
      }
    });
  });

  // 启动时若 URL 带 #tab=xxx 则落到对应 Tab
  (function applyInitialTabFromHash() {
    const m = String(location.hash || '').match(/(?:^|[&#])tab=([a-zA-Z0-9_-]+)/);
    if (m && m[1] && tabPanels.indexOf(m[1]) >= 0) {
      miniInitialTabFromHash = m[1];
    }
  })();
  window.switchMiniTab = switchToTab;

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (typeof window.releaseMiniTerminalControl === 'function') {
        window.releaseMiniTerminalControl();
      }
      return;
    }
    if (
      currentTab === 'term'
      && termInitialized
      && typeof window.ensureTerminalConnected === 'function'
    ) {
      window.ensureTerminalConnected();
    }
  });

  window.addEventListener('pageshow', (e) => {
    if (!e.persisted) return;
    // bfcache 恢复时重新钉住 history，避免再次左滑直接出站
    try {
      history.replaceState(miniHistoryState(currentTab), '', miniHistoryUrl(currentTab));
      history.pushState(miniHistoryState(currentTab), '', miniHistoryUrl(currentTab));
    } catch (_) {}
    if (currentTab === 'claude' && claudeInitialized) {
      startClaudeTmuxSync();
      if (typeof startClaudeEvents === 'function') startClaudeEvents();
      refreshClaude({ preserveDirectorySession: true });
      refreshClaudePickerUsage(true).catch(() => {});
    }
  });
