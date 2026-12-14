(function () {
  const root = document.documentElement;
  const ua = navigator.userAgent || '';
  const isiOS = /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isAndroidUa = /Android/i.test(ua);
  const coarsePointer = (navigator.maxTouchPoints || 0) > 0 ||
    (window.matchMedia && window.matchMedia('(hover: none) and (pointer: coarse)').matches);

  function detectMobileShell() {
    // Chrome "Desktop site" is per-origin and often STRIPS "Android" from UA.
    // Still treat a touch phone as mobile so Mini/MacBook hosts share one path.
    if (isiOS || isAndroidUa || coarsePointer) return true;
    const narrowMq = window.matchMedia && window.matchMedia('(max-width: 820px)').matches;
    const vw = (window.visualViewport && window.visualViewport.width)
      || window.innerWidth
      || document.documentElement.clientWidth
      || 0;
    const phoneUa = /Mobile|Mobi|MicroMessenger|Windows Phone/i.test(ua);
    return !!(phoneUa || (narrowMq && vw > 0 && vw <= 1000));
  }

  let isMobile = detectMobileShell();
  const isAndroidPhone = !isiOS && (isAndroidUa || (isMobile && coarsePointer));
  const standalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
    window.navigator.standalone === true;
  if (isiOS) root.classList.add('ios');
  if (isAndroidPhone) root.classList.add('android');
  if (isMobile) root.classList.add('mobile');
  if (standalone) root.classList.add('standalone');
  if (isiOS && standalone) root.classList.add('ios-standalone');

  function phoneCssWidth() {
    const sw = Number(window.screen && window.screen.width) || 0;
    const sh = Number(window.screen && window.screen.height) || 0;
    const short = Math.min(sw, sh) || sw;
    if (short >= 280 && short <= 540) return Math.round(short);
    return 0;
  }

  // Chrome "Desktop site" is per-origin and ignores width=device-width.
  // Pin an explicit CSS width before mini.css so @media matches the other host.
  function forcePhoneLayoutViewport() {
    if (!isMobile) return false;
    const w = phoneCssWidth();
    if (!w) return false;
    const desired = 'width=' + w
      + ',initial-scale=1,minimum-scale=1,maximum-scale=1,user-scalable=no'
      + ',viewport-fit=cover,interactive-widget=resizes-content';
    const head = document.head || document.documentElement;
    const existing = document.querySelectorAll('meta[name="viewport"]');
    let meta = existing[0];
    for (let i = 1; i < existing.length; i += 1) existing[i].remove();
    if (!meta) {
      meta = document.createElement('meta');
      meta.setAttribute('name', 'viewport');
      meta.setAttribute('content', desired);
      head.insertBefore(meta, head.firstChild || null);
      return true;
    }
    if (meta.getAttribute('content') !== desired) {
      meta.setAttribute('content', desired);
      const clone = meta.cloneNode(true);
      if (meta.parentNode) meta.parentNode.replaceChild(clone, meta);
    }
    return true;
  }
  forcePhoneLayoutViewport();

  // Sizes belong to this browser/device, never to host handoff cookies.
  // Keep the platform stable when a desktop window is resized to phone width.
  window.MiniDevicePrefs = (() => {
    const platform = isiOS ? 'ios' : (isAndroidPhone ? 'android' : 'desktop');
    const names = {page: 'mini_page_zoom_v11', terminal: 'term_zoom', agent: '_cl_fs'};
    const key = name => 'mini_device_size_v1:' + platform + ':' + name;
    try {
      if (!localStorage.getItem('mini_device_size_migrated_v1')) {
        Object.entries(names).forEach(([name, legacy]) => {
          const value = localStorage.getItem(legacy);
          if (value != null && value !== '' && localStorage.getItem(key(name)) == null) {
            localStorage.setItem(key(name), value);
          }
        });
        localStorage.setItem('mini_device_size_migrated_v1', platform);
      }
    } catch (_) {}
    return {
      platform, key,
      get(name) { try { return localStorage.getItem(key(name)); } catch (_) { return null; } },
      set(name, value) { try { localStorage.setItem(key(name), String(value)); } catch (_) {} },
    };
  })();

  // ---------------------------------------------------------------------------
  // Real pageScale via viewport-shell + scale-root (NOT uiDensity-only tokens).
  // - Mobile: scale-root transform:scale(pageScale) with logical size = shell/pageScale
  // - Never html.style.zoom; never body transform
  // - Safe-area stays on shell (real px), not multiplied by pageScale
  // - Platform defaults: iPhone 0.80 / Android 1.80
  // ---------------------------------------------------------------------------
  // Bump key on every platform-default change so old stock localStorage cannot stick.
  const MINI_PAGE_ZOOM_KEY = window.MiniDevicePrefs.key('page');
  const MINI_PAGE_ZOOM_MIN = 0.7;
  const MINI_PAGE_ZOOM_MAX = 2.0;
  const MINI_PAGE_ZOOM_STEP = 0.05;
  const MINI_PAGE_ZOOM_DESKTOP_DEFAULT = 1;
  const MINI_PAGE_ZOOM_IOS_DEFAULT = 0.8;
  const MINI_PAGE_ZOOM_ANDROID_DEFAULT = 1.8;
  const MINI_PAGE_ZOOM_MOBILE_DEFAULT = 1;
  const DESIGN_WIDTH_CSS_PX = 390;
  const MOBILE_MIN_LOGICAL_WIDTH = 220;
  const CL_FS_BASE = 14.5;
  const UI_TOUCH_BASE = 40;

  window.MiniUiPrefs = (function () {
    const COOKIE = 'portal_ui_prefs';
    const SHARED_COOKIE = 'mini_ui_prefs_v11';
    const THEME_KEY = 'mini_display_style';
    const FONT_KEY = 'mini_display_font';
    const BOTTOM_TMUX_KEY = 'mini_show_bottom_tmux';

    function readCookie(name) {
      const parts = ('; ' + String(document.cookie || '')).split('; ' + name + '=');
      if (parts.length < 2) return '';
      return parts.pop().split(';').shift() || '';
    }

    function deleteCookie(name, domain) {
      const secure = location.protocol === 'https:' ? '; Secure' : '';
      const domainPart = domain ? '; Domain=' + domain : '';
      document.cookie = name + '=; Max-Age=0; path=/' + domainPart + secure;
    }

    function sharedCookieDomain() {
      const host = String(location.hostname || '');
      return '';
      return '';
    }

    function encodePrefs(prefs) {
      try {
        const json = JSON.stringify(prefs || {});
        return btoa(json).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
      } catch (_) {
        return '';
      }
    }

    function writeSharedCookie(prefs) {
      const body = encodePrefs(prefs);
      if (!body) return;
      const domain = sharedCookieDomain();
      const domainPart = domain ? '; Domain=' + domain : '';
      const secure = location.protocol === 'https:' ? '; Secure' : '';
      document.cookie = SHARED_COOKIE + '=' + body
        + '; Max-Age=31536000; Path=/; SameSite=Lax'
        + domainPart + secure;
    }

    function applyPrefsToStorage(prefs) {
      if (!prefs || typeof prefs !== 'object') return false;
      try {
        if (prefs.theme) localStorage.setItem(THEME_KEY, String(prefs.theme));
        if (prefs.font) localStorage.setItem(FONT_KEY, String(prefs.font));
        if (typeof prefs.bottomTmux === 'boolean') {
          localStorage.setItem(BOTTOM_TMUX_KEY, prefs.bottomTmux ? '1' : '0');
        }
        return true;
      } catch (_) {
        return false;
      }
    }

    function decodePrefs(raw) {
      const value = String(raw || '').replace(/-/g, '+').replace(/_/g, '/');
      const padded = value + '==='.slice((value.length + 3) % 4);
      try {
        return JSON.parse(atob(padded));
      } catch (_) {
        return null;
      }
    }

    function collect() {
      const prefs = {};
      try {
        const theme = localStorage.getItem(THEME_KEY);
        if (theme) prefs.theme = theme;
        const font = localStorage.getItem(FONT_KEY);
        if (font) prefs.font = font;
        const bottom = localStorage.getItem(BOTTOM_TMUX_KEY);
        if (bottom === '1' || bottom === '0') prefs.bottomTmux = bottom === '1';
      } catch (_) {}
      return prefs;
    }

    function readPrefsCookie(name) {
      const raw = readCookie(name);
      if (!raw) return null;
      let decoded = raw;
      try { decoded = decodeURIComponent(raw); } catch (_) {}
      const prefs = decodePrefs(decoded);
      return prefs && typeof prefs === 'object' ? prefs : null;
    }

    function hydrateFromCookie() {
      const handoff = readPrefsCookie(COOKIE);
      if (handoff) {
        deleteCookie(COOKIE);
        applyPrefsToStorage(handoff);
        writeSharedCookie(collect());
        return true;
      }
      const shared = readPrefsCookie(SHARED_COOKIE);
      if (shared) return applyPrefsToStorage(shared);
      return false;
    }

    function hydrateFromSharedCookie() {
      const shared = readPrefsCookie(SHARED_COOKIE);
      if (!shared) return false;
      const before = JSON.stringify(collect());
      applyPrefsToStorage(shared);
      return JSON.stringify(collect()) !== before;
    }

    function persistAll() {
      writeSharedCookie(collect());
    }

    function persistSharedFromStorage() {
      persistAll();
    }

    return {
      cookieName: COOKIE,
      sharedCookieName: SHARED_COOKIE,
      collect: collect,
      hydrateFromCookie: hydrateFromCookie,
      hydrateFromSharedCookie: hydrateFromSharedCookie,
      persistAll: persistAll,
      persistSharedFromStorage: persistSharedFromStorage,
    };
  })();
  window.MiniUiPrefs.hydrateFromCookie();
  window.MiniUiPrefs.persistAll();

  let lastPageScale = 1;
  let lastProbe = null;

  function clampPageScale(v) {
    let n = Number(v);
    if (!Number.isFinite(n)) n = defaultMiniPageZoom();
    n = Math.max(MINI_PAGE_ZOOM_MIN, Math.min(MINI_PAGE_ZOOM_MAX, n));
    return Math.round(n * 100) / 100;
  }

  function defaultMiniPageZoom() {
    if (!isMobile) return MINI_PAGE_ZOOM_DESKTOP_DEFAULT;
    if (isiOS) return MINI_PAGE_ZOOM_IOS_DEFAULT;
    if (isAndroidPhone) return MINI_PAGE_ZOOM_ANDROID_DEFAULT;
    return MINI_PAGE_ZOOM_MOBILE_DEFAULT;
  }

  function readStoredMiniPageZoom() {
    try {
      let raw = localStorage.getItem(MINI_PAGE_ZOOM_KEY);
      if (raw == null || raw === '') {
        raw = String(defaultMiniPageZoom());
        try { localStorage.setItem(MINI_PAGE_ZOOM_KEY, String(clampPageScale(raw))); } catch (_) {}
      }
      return clampPageScale(raw);
    } catch (_) {
      return defaultMiniPageZoom();
    }
  }

  function supportsCssZoom() {
    try {
      if (typeof CSS !== 'undefined' && CSS.supports && CSS.supports('zoom', '1.1')) return true;
    } catch (_) {}
    return typeof root.style.zoom === 'string';
  }

  function renderMiniPageZoomLabel() {
    const el = document.getElementById('setting-page-zoom-value');
    if (el) {
      const requested = readStoredMiniPageZoom();
      const applied = lastPageScale;
      el.textContent = Math.round(applied * 100) + '%'
        + (Math.abs(applied - requested) >= 0.001 ? '（自适应）' : '');
    }
  }

  /** Pure layout math (mirrors page-scale-geometry.mjs). */
  function computeScaleRootLayout(shellWidth, shellHeight, pageScale) {
    const raw = Number(pageScale);
    const s = Number.isFinite(raw) && raw > 0 ? raw : 1;
    const w = Math.max(0, Number(shellWidth) || 0);
    const h = Math.max(0, Number(shellHeight) || 0);
    return {
      pageScale: s,
      logicalWidth: s > 0 ? w / s : w,
      logicalHeight: s > 0 ? h / s : h,
      visualWidth: w,
      visualHeight: h,
      transform: 'scale(' + s + ')',
      transformMatrix: 'matrix(' + s + ', 0, 0, ' + s + ', 0, 0)',
    };
  }

  function resolveEffectiveMobileScale(shellWidth, requestedScale) {
    const requested = clampPageScale(requestedScale);
    const width = Math.max(0, Number(shellWidth) || 0);
    if (requested <= 1 || width <= 0) return requested;
    // Media queries use the physical viewport, while transform scale shrinks
    // the logical layout. Preserve a 220px logical floor for nested controls.
    const widthLimited = Math.floor((width / MOBILE_MIN_LOGICAL_WIDTH) * 100) / 100;
    return clampPageScale(Math.min(requested, Math.max(MINI_PAGE_ZOOM_MIN, widthLimited)));
  }

  function resolvePinchScale(scale) {
    const n = Number(scale);
    if (!Number.isFinite(n) || n <= 0) return 1;
    return n;
  }

  function isPhoneCssWidth(width) {
    const n = Math.max(0, Number(width) || 0);
    return n >= 280 && n <= 540;
  }

  function resolvePhoneLayoutWidth(visualWidth, pinchScale, screenWidth) {
    const pinch = resolvePinchScale(pinchScale);
    const visual = Math.max(0, Number(visualWidth) || 0);
    const layout = visual * pinch;
    const screen = Math.max(0, Number(screenWidth) || 0);
    if (isPhoneCssWidth(screen) && layout > screen * 1.15) return screen;
    return layout || screen;
  }

  function resolveLayoutCssWidth(visualWidth, pinchScale, innerWidth) {
    const pinch = resolvePinchScale(pinchScale);
    const visual = Math.max(0, Number(visualWidth) || 0);
    const inner = Math.max(0, Number(innerWidth) || 0);
    return (visual * pinch) || inner;
  }

  function resolveFitCompensation(layoutCssWidth, canonicalWidth) {
    const layout = Math.max(0, Number(layoutCssWidth) || 0);
    const canonical = Math.max(0, Number(canonicalWidth) || 0);
    if (canonical <= 0 || layout <= canonical * 1.15) return 1;
    return layout / canonical;
  }

  function resolveTransformScale(requestedScale, pinchScale, fitCompensation) {
    const requested = clampPageScale(requestedScale);
    const pinch = resolvePinchScale(pinchScale);
    const fit = Number(fitCompensation);
    const f = Number.isFinite(fit) && fit > 0 ? fit : 1;
    return requested * f / pinch;
  }

  function measureSafeInsets() {
    try {
      const d = document.createElement('div');
      d.setAttribute('aria-hidden', 'true');
      d.style.cssText = 'position:fixed;left:0;top:0;visibility:hidden;pointer-events:none;'
        + 'padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) '
        + 'env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)';
      document.documentElement.appendChild(d);
      const cs = getComputedStyle(d);
      const insets = {
        top: parseFloat(cs.paddingTop) || 0,
        right: parseFloat(cs.paddingRight) || 0,
        bottom: parseFloat(cs.paddingBottom) || 0,
        left: parseFloat(cs.paddingLeft) || 0,
      };
      d.remove();
      return insets;
    } catch (_) {
      return { top: 0, right: 0, bottom: 0, left: 0 };
    }
  }

  function getShellEl() {
    return document.getElementById('viewport-shell');
  }

  function getScaleRootEl() {
    return document.getElementById('scale-root');
  }

  /**
   * uiDensity is intentionally NOT used as pageScale.
   * Tokens stay mild (density=1); whole-page size comes from pageScale only.
   */
  function applyUiTokens(pageScale) {
    root.style.setProperty('--mini-page-zoom', String(pageScale));
    root.style.setProperty('--page-scale', String(pageScale));
    root.style.setProperty('--ui-density', '1');
    root.style.setProperty('--ui-scale', '1');
    // Mild reading size independent of pageScale (pageScale already enlarges everything).
    root.style.setProperty('--cl-fs', CL_FS_BASE + 'px');
    root.style.setProperty('--ui-font-body', CL_FS_BASE + 'px');
    root.style.setProperty('--ui-font-meta', '10.5px');
    root.style.setProperty('--ui-meta-fs', '10.5px');
    root.style.setProperty('--ui-icon-size', '18px');
    root.style.setProperty('--ui-touch', UI_TOUCH_BASE + 'px');
    root.style.setProperty('--ui-touch-h', UI_TOUCH_BASE + 'px');
    root.style.setProperty('--ui-touch-gap', '4px');
    root.style.setProperty('--ui-space-xs', '4px');
    root.style.setProperty('--ui-space-sm', '8px');
    root.style.setProperty('--ui-row-pad-y', '8px');
  }

  function publishPageScale(appliedScale, requestedScale) {
    const applied = clampPageScale(appliedScale);
    const requested = clampPageScale(requestedScale);
    lastPageScale = applied;
    applyUiTokens(applied);
    root.style.setProperty('--page-scale', String(applied));
    root.dataset.pageScale = String(applied);
    root.dataset.pageZoom = String(applied);
    root.dataset.pageScaleRequested = String(requested);
    root.dataset.pageScaleLimited = Math.abs(applied - requested) >= 0.001 ? 'true' : 'false';
    root.dataset.uiDensity = '1';
    root.dataset.pageZoomPlatform = isiOS ? 'ios' : (isAndroidPhone ? 'android' : (isMobile ? 'mobile' : 'desktop'));
  }

  function applyPageScaleGeometry(pageScale) {
    const shell = getShellEl();
    const scaleRoot = getScaleRootEl();
    const requestedScale = clampPageScale(pageScale);
    let s = requestedScale;
    publishPageScale(s, requestedScale);
    root.classList.remove('mini-page-zoom-transform');
    try { root.style.zoom = ''; } catch (_) {}

    if (!isMobile || !shell || !scaleRoot) {
      // Desktop / missing shell: no page transform path
      if (!isMobile && supportsCssZoom()) {
        const enabled = Math.abs(s - 1) >= 0.001;
        try { root.style.zoom = enabled ? String(s) : ''; } catch (_) {}
        root.classList.toggle('mini-page-zoom-enabled', enabled);
      } else {
        root.classList.remove('mini-page-zoom-enabled');
      }
      if (scaleRoot) {
        scaleRoot.style.width = '';
        scaleRoot.style.height = '';
        scaleRoot.style.transform = '';
        scaleRoot.style.top = '';
        scaleRoot.style.left = '';
      }
      root.style.setProperty('--shell-inset-top', '0px');
      root.style.setProperty('--shell-inset-right', '0px');
      root.style.setProperty('--shell-inset-bottom', '0px');
      root.style.setProperty('--shell-inset-left', '0px');
      root.style.setProperty('--scale-root-w', '');
      root.style.setProperty('--scale-root-h', '');
      lastProbe = {
        pageScale: s,
        requestedPageScale: requestedScale,
        scaleLimited: false,
        mode: 'desktop-or-unready',
        isMobile: false,
      };
      return s;
    }

    // Mobile: real pageScale on scale-root only
    try { root.style.zoom = ''; } catch (_) {}
    root.classList.toggle('mini-page-zoom-enabled', Math.abs(s - 1) >= 0.001);

    const vv = window.visualViewport;
    const pinch = resolvePinchScale(vv && vv.scale);
    const visualW = (vv && vv.width) || window.innerWidth || root.clientWidth || 0;
    const visualH = (vv && vv.height) || window.innerHeight || root.clientHeight || 0;
    const layoutCssW = resolveLayoutCssWidth(visualW, pinch, window.innerWidth);
    const layoutCssH = resolveLayoutCssWidth(visualH, pinch, window.innerHeight);
    const canonicalW = resolvePhoneLayoutWidth(visualW, pinch, window.screen && window.screen.width);
    const fit = resolveFitCompensation(layoutCssW, canonicalW);
    const insets = measureSafeInsets();

    // Paint in the live layout viewport so overview-scaled desktop-site tabs
    // still fill the screen; compensate transform so physical size matches
    // a mobile-site tab at the same stored pageZoom.
    const shellWidth = Math.max(0, layoutCssW - insets.left - insets.right);
    const shellHeight = Math.max(0, layoutCssH - insets.top - insets.bottom);
    const canonicalShell = Math.max(1, canonicalW - insets.left - insets.right);
    const visualTarget = resolveEffectiveMobileScale(canonicalShell, requestedScale);
    publishPageScale(visualTarget, requestedScale);
    s = resolveTransformScale(visualTarget, pinch, fit);
    root.classList.toggle('mini-page-zoom-enabled', Math.abs(visualTarget - 1) >= 0.001);
    const layout = computeScaleRootLayout(shellWidth, shellHeight, s);

    root.style.setProperty('--shell-inset-top', insets.top + 'px');
    root.style.setProperty('--shell-inset-right', insets.right + 'px');
    root.style.setProperty('--shell-inset-bottom', insets.bottom + 'px');
    root.style.setProperty('--shell-inset-left', insets.left + 'px');
    root.style.setProperty('--scale-root-w', layout.logicalWidth + 'px');
    root.style.setProperty('--scale-root-h', layout.logicalHeight + 'px');

    scaleRoot.style.top = insets.top + 'px';
    scaleRoot.style.left = insets.left + 'px';
    scaleRoot.style.width = layout.logicalWidth + 'px';
    scaleRoot.style.height = layout.logicalHeight + 'px';
    scaleRoot.style.transform = layout.transform;
    scaleRoot.style.transformOrigin = 'top left';

    // Build probe with live rects when available
    let shellRect = null;
    let logicalRect = null;
    let visualRect = null;
    let computedTransform = '';
    try {
      shellRect = shell.getBoundingClientRect();
      logicalRect = {
        width: layout.logicalWidth,
        height: layout.logicalHeight,
        top: insets.top,
        left: insets.left,
      };
      visualRect = scaleRoot.getBoundingClientRect();
      computedTransform = getComputedStyle(scaleRoot).transform || layout.transformMatrix;
    } catch (_) {}

    lastProbe = {
      pageScale: visualTarget,
      transformScale: s,
      pinchScale: pinch,
      fitCompensation: fit,
      requestedPageScale: requestedScale,
      scaleLimited: Math.abs(visualTarget - requestedScale) >= 0.001,
      mode: 'mobile-scale-root',
      isMobile: true,
      viewport: {
        width: visualW,
        height: visualH,
        layoutWidth: layoutCssW,
        layoutHeight: layoutCssH,
        canonicalWidth: canonicalW,
      },
      insets: insets,
      shell: {
        width: shellWidth,
        height: shellHeight,
        rect: shellRect && {
          left: shellRect.left, top: shellRect.top,
          width: shellRect.width, height: shellRect.height,
        },
      },
      scaleRoot: {
        logical: {
          width: layout.logicalWidth,
          height: layout.logicalHeight,
        },
        visual: visualRect && {
          left: visualRect.left, top: visualRect.top,
          width: visualRect.width, height: visualRect.height,
        },
        transform: layout.transform,
        transformMatrix: layout.transformMatrix,
        computedTransform: computedTransform,
      },
      overflowX: (document.documentElement.scrollWidth || 0) - (document.documentElement.clientWidth || 0),
      bodyTransform: (document.body && getComputedStyle(document.body).transform) || 'none',
      htmlZoom: root.style.zoom || '',
    };

    return visualTarget;
  }

  function applyMiniPageZoom(scaleOpt) {
    const requestedScale = clampPageScale(scaleOpt != null ? scaleOpt : readStoredMiniPageZoom());
    const appliedScale = applyPageScaleGeometry(requestedScale);
    renderMiniPageZoomLabel();
    try {
      window.dispatchEvent(new CustomEvent('mini-page-zoom', {
        detail: {
          scale: appliedScale,
          pageScale: appliedScale,
          requestedScale: requestedScale,
          transformScale: lastProbe && lastProbe.transformScale,
          density: 1,
          platform: root.dataset.pageZoomPlatform,
        },
      }));
    } catch (_) {}
    return appliedScale;
  }

  function setMiniPageZoom(value) {
    const next = clampPageScale(value);
    try { localStorage.setItem(MINI_PAGE_ZOOM_KEY, String(next)); } catch (_) {}
    if (window.MiniUiPrefs && typeof window.MiniUiPrefs.persistAll === 'function') {
      window.MiniUiPrefs.persistAll();
    }
    return applyMiniPageZoom(next);
  }

  function probeMiniPageScale() {
    // Refresh geometry then return last probe snapshot
    applyMiniPageZoom();
    if (lastProbe) lastProbe.pickerIntegrity = probePickerIntegrity();
    return lastProbe;
  }

  function probePickerIntegrity() {
    const picker = document.querySelector('#claude-panel.picker-mode .cl-pane-list.herdr-picker');
    if (!picker) return null;
    const selectors = [
      '.herdr-session-row',
      '.herdr-ws-select-item',
      '.herdr-agent-list',
      '.herdr-agent-list-compact',
      '.herdr-agent-row',
    ].join(',');
    const overflows = [];
    for (const el of picker.querySelectorAll(selectors)) {
      const parent = el.parentElement;
      if (!parent) continue;
      const rect = el.getBoundingClientRect();
      const parentRect = parent.getBoundingClientRect();
      if (rect.left < parentRect.left - 1 || rect.right > parentRect.right + 1) {
        overflows.push({
          className: String(el.className || ''),
          left: rect.left,
          right: rect.right,
          parentLeft: parentRect.left,
          parentRight: parentRect.right,
        });
      }
    }
    return {
      overflowCount: overflows.length,
      overflows: overflows.slice(0, 10),
      scrollTop: picker.scrollTop,
      scrollHeight: picker.scrollHeight,
      clientHeight: picker.clientHeight,
      maxScrollTop: Math.max(0, picker.scrollHeight - picker.clientHeight),
    };
  }

  // Expose for Settings + diagnostics
  window.setMiniPageZoom = setMiniPageZoom;
  window.applyMiniPageZoom = applyMiniPageZoom;
  window.renderMiniPageZoomLabel = renderMiniPageZoomLabel;
  window.defaultMiniPageZoom = defaultMiniPageZoom;
  window.MINI_PAGE_ZOOM_STEP = MINI_PAGE_ZOOM_STEP;
  window.__miniPageScaleProbe = probeMiniPageScale;
  window.__miniPickerIntegrityProbe = probePickerIntegrity;
  window.__computeScaleRootLayout = computeScaleRootLayout;
  window.__resolveEffectiveMobileScale = resolveEffectiveMobileScale;
  window.__resolvePhoneLayoutWidth = resolvePhoneLayoutWidth;
  window.__resolveFitCompensation = resolveFitCompensation;
  window.__resolveTransformScale = resolveTransformScale;
  window.__forcePhoneLayoutViewport = forcePhoneLayoutViewport;
  Object.defineProperty(window, 'miniPageZoom', {
    get: function () { return readStoredMiniPageZoom(); },
    configurable: true,
  });
  Object.defineProperty(window, 'miniPageScale', {
    get: function () { return lastPageScale; },
    configurable: true,
  });

  function lockPageScroll() {
    if (!isMobile) return;
    requestAnimationFrame(() => {
      const se = document.scrollingElement || document.documentElement;
      if (se && se.scrollTop) se.scrollTop = 0;
      if (se && se.scrollLeft) se.scrollLeft = 0;
      if (document.body && document.body.scrollTop) document.body.scrollTop = 0;
      if (document.body && document.body.scrollLeft) document.body.scrollLeft = 0;
      if (window.scrollX || window.scrollY) window.scrollTo(0, 0);
      try {
        const panel = document.getElementById('claude-panel');
        if (panel && panel.scrollTop) panel.scrollTop = Math.min(panel.scrollTop, 0);
      } catch (_) {}
    });
  }
  window.__miniLockPageScroll = lockPageScroll;

  document.addEventListener('focusin', (e) => {
    const t = e && e.target;
    if (!t || !t.id) return;
    if (t.id === 'cl-input' || (t.classList && t.classList.contains('cl-queue-draft'))) {
      lockPageScroll();
    }
  }, true);
  document.addEventListener('focusout', () => {
    setTimeout(lockPageScroll, 60);
  }, true);

  function syncViewportHeight() {
    isMobile = detectMobileShell();
    root.classList.toggle('mobile', isMobile);
    const liveCoarse = (navigator.maxTouchPoints || 0) > 0 ||
      (window.matchMedia && window.matchMedia('(hover: none) and (pointer: coarse)').matches);
    if (!isiOS && isMobile && liveCoarse) root.classList.add('android');
    forcePhoneLayoutViewport();

    const h = (window.visualViewport && window.visualViewport.height) || window.innerHeight;
    const mobileViewport = isMobile || liveCoarse;
    const rawW = (window.visualViewport && window.visualViewport.width) || window.innerWidth || document.documentElement.clientWidth;
    const widthCandidates = [rawW, window.innerWidth, document.documentElement.clientWidth]
      .map(Number)
      .filter(value => Number.isFinite(value) && value > 0 && value < 2000);
    const wMin = widthCandidates.length ? Math.min.apply(null, widthCandidates) : (rawW || 0);
    const wMax = widthCandidates.length ? Math.max.apply(null, widthCandidates) : (rawW || 0);

    if (h) root.style.setProperty('--app-vh', h + 'px');
    if (wMax) root.style.setProperty('--app-vw', wMax + 'px');

    // Keyboard inset from VisualViewport only — never body transform
    const vv = window.visualViewport;
    const keyboardInset = vv
      ? Math.max(0, Math.round(window.innerHeight - vv.height - (vv.offsetTop || 0)))
      : 0;
    root.style.setProperty('--vv-offset-top', '0px');
    root.style.setProperty('--vv-offset-left', '0px');
    root.style.setProperty('--keyboard-inset', keyboardInset + 'px');
    root.classList.toggle('keyboard-open', keyboardInset > 80);

    const vvScale = resolvePinchScale(vv && vv.scale);
    const visualW = (vv && vv.width) || rawW;
    const canonicalClassW = resolvePhoneLayoutWidth(
      visualW,
      vvScale,
      window.screen && window.screen.width,
    );
    const wClass = (isMobile && canonicalClassW) ? canonicalClassW : (wMin || wMax);
    root.classList.toggle('phone-narrow', mobileViewport && wClass > 0 && wClass <= 460);
    root.classList.toggle('phone-wide', mobileViewport && wClass > 460 && wClass < 741);
    root.classList.toggle('fold-open', mobileViewport && wClass >= 741 && wClass <= 1180);
    root.classList.toggle('desktop-site-phone', isMobile && resolveFitCompensation(
      resolveLayoutCssWidth(visualW, vvScale, window.innerWidth),
      canonicalClassW,
    ) > 1.15);

    applyMiniPageZoom();
    lockPageScroll();
  }

  function rehydrateSharedPrefs() {
    if (document.visibilityState && document.visibilityState !== 'visible') return;
    if (!window.MiniUiPrefs || typeof window.MiniUiPrefs.hydrateFromSharedCookie !== 'function') return;
    const changed = window.MiniUiPrefs.hydrateFromSharedCookie();
    if (!changed) {
      applyMiniPageZoom();
      return;
    }
    applyMiniPageZoom();
    try {
      window.dispatchEvent(new CustomEvent('mini:prefs', {
        detail: Object.assign({source: 'sync'}, window.MiniUiPrefs.collect()),
      }));
    } catch (_) {}
  }

  // Initial apply (shell may not exist yet if script is in <head>)
  applyMiniPageZoom();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      syncViewportHeight();
    }, { once: true });
  } else {
    syncViewportHeight();
  }
  window.addEventListener('resize', syncViewportHeight, { passive: true });
  window.addEventListener('orientationchange', () => setTimeout(syncViewportHeight, 250), { passive: true });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncViewportHeight, { passive: true });
    window.visualViewport.addEventListener('scroll', syncViewportHeight, { passive: true });
  }
  document.addEventListener('visibilitychange', rehydrateSharedPrefs);
  window.addEventListener('pageshow', rehydrateSharedPrefs);
  window.addEventListener('focus', rehydrateSharedPrefs);
})();
