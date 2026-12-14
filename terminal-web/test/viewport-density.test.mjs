import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {JSDOM} from 'jsdom';
import {
  MOBILE_MIN_LOGICAL_WIDTH,
  clampPageScale,
  computeScaleRootLayout,
  computeShellContentBox,
  resolveEffectiveMobileScale,
  resolveFitCompensation,
  resolvePhoneLayoutWidth,
  resolveTransformScale,
} from '../page-scale-geometry.mjs';

const root = path.resolve(import.meta.dirname, '..');
const viewportJs = readFileSync(path.join(root, 'mini-viewport.js'), 'utf8');
const miniCss = readFileSync(path.join(root, 'mini.css'), 'utf8');
const miniHtml = readFileSync(path.join(root, 'mini.html'), 'utf8');

// ---------------------------------------------------------------------------
// Architecture contracts (strings are necessary but not sufficient)
// ---------------------------------------------------------------------------

test('mobile uses scale-root pageScale, not html zoom or body transform', () => {
  assert.match(viewportJs, /portal_ui_prefs/);
  assert.match(viewportJs, /MiniUiPrefs/);
  assert.match(viewportJs, /classList\.remove\(['"]mini-page-zoom-transform['"]\)/);
  assert.doesNotMatch(viewportJs, /classList\.toggle\(['"]mini-page-zoom-transform['"]/);
  assert.match(viewportJs, /scaleRoot\.style\.transform\s*=\s*layout\.transform/);
  assert.match(viewportJs, /logicalWidth/);
  assert.match(miniHtml, /id="viewport-shell"/);
  assert.match(miniHtml, /id="scale-root"/);
  assert.match(miniCss, /\.viewport-shell/);
  assert.match(miniCss, /\.scale-root/);
  assert.match(miniCss, /transform\s*:\s*scale\(\s*var\(--page-scale/);
  // Forbidden: body scale via mini-page-zoom
  assert.doesNotMatch(miniCss, /html\.mini-page-zoom-transform\s+body/);
  assert.doesNotMatch(miniCss, /transform\s*:\s*scale\(\s*var\(--mini-page-zoom/);
  assert.doesNotMatch(miniCss, /translate3d\(\s*var\(--vv-offset-left\)\s*,\s*var\(--vv-offset-top\)/);
});

test('pageScale and uiDensity are separated; defaults are 0.8 / 1.8', () => {
  assert.match(viewportJs, /MINI_PAGE_ZOOM_IOS_DEFAULT\s*=\s*0\.8/);
  assert.match(viewportJs, /MINI_PAGE_ZOOM_ANDROID_DEFAULT\s*=\s*1\.8/);
  assert.match(viewportJs, /MINI_PAGE_ZOOM_MAX\s*=\s*2(?:\.0)?/);
  assert.match(viewportJs, /mini_page_zoom_v11/);
  // Phone OS must always take mobile scale-root path, including Desktop-site UA stripping
  assert.match(viewportJs, /isiOS\s*\|\|\s*isAndroidUa\s*\|\|\s*coarsePointer/);
  // uiDensity forced to 1 — must not replace pageScale
  assert.match(viewportJs, /--ui-density['"],\s*['"]1['"]/);
  assert.match(viewportJs, /dataset\.uiDensity\s*=\s*['"]1['"]/);
  assert.match(viewportJs, /__miniPageScaleProbe/);
});

test('platform defaults produce an unmistakable rendered-size delta', () => {
  const logicalHeaderHeight = 60;
  const logicalBodyFont = 14.5;
  const iphoneScale = 0.8;
  const androidScale = resolveEffectiveMobileScale({
    shellWidth: 393,
    requestedScale: 1.8,
  });

  const iphone = {
    headerHeight: logicalHeaderHeight * iphoneScale,
    bodyFont: logicalBodyFont * iphoneScale,
  };
  const android = {
    headerHeight: logicalHeaderHeight * androidScale,
    bodyFont: logicalBodyFont * androidScale,
  };

  assert.equal(iphone.headerHeight, 48);
  assert.equal(androidScale, 1.78);
  assert.ok(Math.abs(android.headerHeight - 106.8) < 0.001);
  assert.ok(Math.abs(iphone.bodyFont - 11.6) < 0.001);
  assert.ok(Math.abs(android.bodyFont - 25.81) < 0.001);
  assert.ok(android.headerHeight / iphone.headerHeight >= 1.6);
  assert.ok(android.bodyFont / iphone.bodyFont >= 1.6);
});

test('Android requested 1.8 preserves a 220px logical layout on narrow phones', () => {
  assert.equal(MOBILE_MIN_LOGICAL_WIDTH, 220);
  const cases = [
    {shellWidth: 360, applied: 1.63},
    {shellWidth: 393, applied: 1.78},
    {shellWidth: 412, applied: 1.8},
    {shellWidth: 430, applied: 1.8},
  ];
  for (const row of cases) {
    const applied = resolveEffectiveMobileScale({
      shellWidth: row.shellWidth,
      requestedScale: 1.8,
    });
    assert.equal(applied, row.applied);
    assert.ok(row.shellWidth / applied >= MOBILE_MIN_LOGICAL_WIDTH);
    assert.ok(applied <= 1.8);
  }
  // Shrinking scales such as the iPhone default are not width-limited.
  assert.equal(resolveEffectiveMobileScale({shellWidth: 390, requestedScale: 0.8}), 0.8);
  assert.match(viewportJs, /dataset\.pageScaleLimited/);
  assert.match(viewportJs, /__resolveEffectiveMobileScale/);
  assert.match(miniHtml, /安卓 180%/);
  assert.match(miniHtml, /pagescale-v12/);
  assert.match(viewportJs, /mini_ui_prefs_v11/);
  assert.match(viewportJs, /forcePhoneLayoutViewport/);
  assert.match(viewportJs, /hydrateFromSharedCookie/);
});

test('safe-area is measured for shell insets and zeroed inside scale-root', () => {
  assert.match(viewportJs, /measureSafeInsets/);
  assert.match(viewportJs, /--shell-inset-top/);
  assert.match(miniCss, /--sat\s*:\s*0px/);
  assert.match(miniCss, /--sab\s*:\s*0px/);
  assert.doesNotMatch(viewportJs, /--sat[^=]*=.*\*\s*(pageScale|s)\b/);
  assert.doesNotMatch(viewportJs, /--app-vh[^=]*=.*\/\s*s\b.*\*/);
});

// ---------------------------------------------------------------------------
// Executable geometry — 0.7 / 1.0 / 1.3 must produce different real sizes
// ---------------------------------------------------------------------------

test('computeScaleRootLayout: logical = shell / pageScale for 0.7 1.0 1.3', () => {
  const shellW = 390;
  const shellH = 700;
  const a = computeScaleRootLayout({shellWidth: shellW, shellHeight: shellH, pageScale: 0.7});
  const b = computeScaleRootLayout({shellWidth: shellW, shellHeight: shellH, pageScale: 1.0});
  const c = computeScaleRootLayout({shellWidth: shellW, shellHeight: shellH, pageScale: 1.3});

  assert.equal(a.pageScale, 0.7);
  assert.equal(b.pageScale, 1);
  assert.equal(c.pageScale, 1.3);

  assert.ok(Math.abs(a.logicalWidth - shellW / 0.7) < 0.001);
  assert.ok(Math.abs(b.logicalWidth - shellW / 1.0) < 0.001);
  assert.ok(Math.abs(c.logicalWidth - shellW / 1.3) < 0.001);

  assert.ok(Math.abs(a.logicalHeight - shellH / 0.7) < 0.001);
  assert.ok(Math.abs(b.logicalHeight - shellH / 1.0) < 0.001);
  assert.ok(Math.abs(c.logicalHeight - shellH / 1.3) < 0.001);

  // Visual size after scale equals shell
  assert.equal(a.visualWidth, shellW);
  assert.equal(c.visualHeight, shellH);

  // Three groups must be different
  assert.notEqual(a.logicalWidth, b.logicalWidth);
  assert.notEqual(b.logicalWidth, c.logicalWidth);
  assert.notEqual(a.logicalWidth, c.logicalWidth);
  assert.ok(a.logicalWidth > b.logicalWidth, '0.7 shows more logical content width');
  assert.ok(c.logicalWidth < b.logicalWidth, '1.3 shows less logical content width');

  assert.match(a.transformMatrix, /^matrix\(0\.7,/);
  assert.match(b.transformMatrix, /^matrix\(1,/);
  assert.match(c.transformMatrix, /^matrix\(1\.3,/);
});

test('shell content box subtracts safe-area without multiplying by pageScale', () => {
  const box = computeShellContentBox({
    viewportWidth: 390,
    viewportHeight: 844,
    safeTop: 47,
    safeBottom: 34,
    safeLeft: 0,
    safeRight: 0,
  });
  assert.equal(box.shellWidth, 390);
  assert.equal(box.shellHeight, 844 - 47 - 34);
  assert.equal(box.insetTop, 47);
  assert.equal(box.insetBottom, 34);

  const layout = computeScaleRootLayout({
    shellWidth: box.shellWidth,
    shellHeight: box.shellHeight,
    pageScale: 0.7,
  });
  // Safe insets never appear inside logical size as scaled values
  assert.ok(Math.abs(layout.logicalHeight - box.shellHeight / 0.7) < 0.001);
});

test('clampPageScale enforces bounds', () => {
  assert.equal(clampPageScale(0.5), 0.7);
  assert.equal(clampPageScale(2), 2);
  assert.equal(clampPageScale(2.4), 2);
  assert.equal(clampPageScale(1.15), 1.15);
});

// ---------------------------------------------------------------------------
// jsdom: apply geometry to DOM and assert real size differences
// ---------------------------------------------------------------------------

test('jsdom: scale-root logical rects differ for 0.7 / 1.0 / 1.3 and visual covers shell', () => {
  const dom = new JSDOM(`<!doctype html><html class="mobile"><body>
    <div id="viewport-shell" class="viewport-shell" style="position:fixed;width:390px;height:700px;overflow:hidden">
      <div id="scale-root" class="scale-root"></div>
    </div>
  </body></html>`, {pretendToBeVisual: true});
  const {document} = dom.window;
  const shell = document.getElementById('viewport-shell');
  const scaleRoot = document.getElementById('scale-root');

  // jsdom getBoundingClientRect is limited; assert style geometry which drives layout.
  const results = [0.7, 1.0, 1.3].map((pageScale) => {
    const layout = computeScaleRootLayout({
      shellWidth: 390,
      shellHeight: 700,
      pageScale,
    });
    scaleRoot.style.width = layout.logicalWidth + 'px';
    scaleRoot.style.height = layout.logicalHeight + 'px';
    scaleRoot.style.transform = layout.transform;
    scaleRoot.style.transformOrigin = 'top left';
    return {
      pageScale,
      logicalWidth: parseFloat(scaleRoot.style.width),
      logicalHeight: parseFloat(scaleRoot.style.height),
      transform: scaleRoot.style.transform,
      matrix: layout.transformMatrix,
      visualW: layout.visualWidth,
      visualH: layout.visualHeight,
      shellW: 390,
      shellH: 700,
    };
  });

  assert.equal(results[0].logicalWidth, 390 / 0.7);
  assert.equal(results[1].logicalWidth, 390);
  assert.ok(Math.abs(results[2].logicalWidth - 390 / 1.3) < 0.001);

  // Visual after scale covers shell
  for (const r of results) {
    assert.equal(r.visualW, r.shellW);
    assert.equal(r.visualH, r.shellH);
  }

  // Distinct groups
  const widths = results.map((r) => r.logicalWidth);
  assert.equal(new Set(widths).size, 3);
  assert.ok(widths[0] > widths[1] && widths[1] > widths[2]);

  // mini-viewport inline computeScaleRootLayout must match pure module
  assert.match(viewportJs, /function computeScaleRootLayout\(shellWidth, shellHeight, pageScale\)/);
  const inlineMatch = viewportJs.includes('w / s') && viewportJs.includes('h / s');
  assert.equal(inlineMatch, true);

  // Shell exists in real mini.html tree order: shell wraps scale-root wraps app-header
  assert.match(miniHtml, /viewport-shell[\s\S]*scale-root[\s\S]*app-header/);
  assert.match(miniHtml, /<\/div><!-- \/#scale-root -->\s*<\/div><!-- \/#viewport-shell -->/);

  void shell;
});

test('touch floor remains 40; inputs stay 16px; no 36px override', () => {
  assert.match(viewportJs, /UI_TOUCH_BASE\s*=\s*40/);
  assert.doesNotMatch(miniCss, /--ui-touch\s*:\s*36px/);
  assert.match(miniCss, /html\.mobile\s+input[\s\S]*?font-size\s*:\s*16px\s*!important/);
});

test('both iOS and Android use a compact composer information footer', () => {
  const measure = platform => {
    const dom = new JSDOM(`<!doctype html>
      <html class="mobile phone-narrow ${platform}" data-agent-ui="v2" style="--rd-touch-size:44px">
        <head><style>${miniCss}</style></head>
        <body>
          <section id="claude-panel" class="workspace-mode">
            <footer class="ws-composer-footer">
              <div class="ws-statusline">
                <span id="ws-sl-model" role="button">gpt-5.6-sol ultra</span>
                <span id="ws-sl-ctx">CTX 190K / 1M</span>
              </div>
            </footer>
          </section>
        </body>
      </html>`, {pretendToBeVisual: true});
    const stylePixels = value => {
      const literal = Number.parseFloat(value);
      if (Number.isFinite(literal)) return literal;
      const scaled = String(value).match(/^calc\(([0-9.]+)px \/ var\(--page-scale,\s*1\)\)$/);
      if (scaled) return Number(scaled[1]);
      const fallback = String(value).match(/,\s*([0-9.]+)px\)/);
      return fallback ? Number(fallback[1]) : Number.NaN;
    };
    const {document} = dom.window;
    return {
      footer: stylePixels(dom.window.getComputedStyle(document.querySelector('.ws-composer-footer')).minHeight),
      model: stylePixels(dom.window.getComputedStyle(document.getElementById('ws-sl-model')).minHeight),
    };
  };

  const ios = measure('ios');
  const android = measure('android');
  assert.ok(ios.footer <= 32, `iOS footer should be compact, got ${ios.footer}px`);
  assert.ok(ios.model <= 32, `iOS model entry should be compact, got ${ios.model}px`);
  assert.ok(android.footer <= 32, `Android footer should be compact, got ${android.footer}px`);
  assert.ok(android.model <= 32, `Android model entry should be compact, got ${android.model}px`);
});

test('Herdr picker nested rows shrink inside cards and retain bottom scroll clearance', () => {
  assert.match(
    miniCss,
    /#claude-panel\.picker-mode \.herdr-agent-list-compact\{[\s\S]{0,240}?min-width\s*:\s*0[\s\S]{0,160}?max-width\s*:\s*100%[\s\S]{0,160}?grid-template-columns\s*:\s*minmax\(0,1fr\)/,
  );
  assert.match(
    miniCss,
    /#claude-panel\.picker-mode \.herdr-agent-row-ops\{[\s\S]{0,260}?width\s*:\s*100%[\s\S]{0,120}?overflow\s*:\s*hidden/,
  );
  assert.match(
    miniCss,
    /html\.mobile #claude-panel\.picker-mode \.cl-pane-list\.herdr-picker[\s\S]{0,360}?scroll-padding-bottom\s*:\s*max\(28px,[\s\S]{0,160}?touch-action\s*:\s*pan-y/,
  );
  assert.match(viewportJs, /__miniPickerIntegrityProbe/);
});

// ---------------------------------------------------------------------------
// Real mini.css: panel must not lock to physical 100vw inside scale-root
// ---------------------------------------------------------------------------

test('real mini.css: scale-root panel rules reject 100vw and stretch with left/right', () => {
  // Container-relative override must exist
  assert.match(
    miniCss,
    /\.scale-root\s*>\s*\.panel[\s\S]{0,400}?left\s*:\s*0\s*!important[\s\S]{0,120}?right\s*:\s*0\s*!important[\s\S]{0,120}?width\s*:\s*auto\s*!important/,
  );
  assert.match(
    miniCss,
    /\.scale-root\s*>\s*#command-panel[\s\S]{0,400}?width\s*:\s*auto\s*!important/,
  );

  // Extract the max-width:740px block's .panel rule — must not use 100vw
  const m740 = miniCss.match(/@media\s*\(\s*max-width\s*:\s*740px\s*\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(m740, 'max-width:740px media block exists');
  const block = m740[1];
  // Within that block, the panel width rule should be auto / left-right, not 100vw
  assert.match(block, /\.panel[\s\S]{0,200}?width\s*:\s*auto/);
  assert.doesNotMatch(block, /\.panel[\s\S]{0,120}?width\s*:\s*100vw/);
  assert.doesNotMatch(block, /\.panel[\s\S]{0,160}?max-width\s*:\s*100vw/);
});

/**
 * Simulate shell + scale-root + active panels with real mini.css.
 * Assert logical panel width == scale-root width and visual panel width == shell width.
 */
function measurePanelBoxModels({shellW, shellH, pageScale, panelIds}) {
  const layout = computeScaleRootLayout({
    shellWidth: shellW,
    shellHeight: shellH,
    pageScale,
  });
  const html = `<!doctype html>
<html class="mobile phone-narrow" data-agent-ui="v2" style="width:${shellW}px;height:${shellH}px">
<head>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>${miniCss}</style>
<style>
  /* jsdom layout helpers: pin shell/scale-root boxes explicitly */
  html.mobile .viewport-shell{
    display:block !important; position:fixed !important;
    top:0;left:0;width:${shellW}px !important;height:${shellH}px !important;
    overflow:hidden !important; transform:none !important;
  }
  html.mobile .scale-root{
    display:block !important; position:absolute !important;
    top:0;left:0;
    width:${layout.logicalWidth}px !important;
    height:${layout.logicalHeight}px !important;
    transform:scale(${pageScale}) !important;
    transform-origin:top left !important;
    overflow:hidden !important;
    --sat:0px; --sab:0px; --app-vh:100%; --app-vw:100%;
    --page-scale:${pageScale}; --scale-root-w:${layout.logicalWidth}px; --scale-root-h:${layout.logicalHeight}px;
  }
  html.mobile .scale-root > .panel,
  html.mobile .scale-root > #command-panel{
    display:none;
  }
  html.mobile .scale-root > .panel.active,
  html.mobile .scale-root > #command-panel.panel.active{
    display:flex !important; flex-direction:column !important;
  }
  html.mobile .scale-root .app-header{
    position:absolute !important; top:0; left:0; right:0; height:60px;
  }
</style>
</head>
<body class="tab-claude" style="margin:0;width:${shellW}px;height:${shellH}px;overflow:hidden">
  <div id="viewport-shell" class="viewport-shell">
    <div id="scale-root" class="scale-root">
      <header class="app-header" id="app-header"></header>
      <div class="panel" id="files-panel"></div>
      <div class="panel" id="term-panel"></div>
      <div class="panel active" id="claude-panel">
        <div class="cl-composer" id="cl-composer">
          <textarea id="cl-input" style="font-size:16px"></textarea>
          <button class="cl-send-square" id="cl-send" type="button" style="width:40px;height:40px"></button>
        </div>
      </div>
      <div class="panel" id="command-panel"></div>
      <div class="panel" id="more-panel"></div>
      <div class="panel" id="settings-panel"></div>
    </div>
  </div>
</body>
</html>`;

  const dom = new JSDOM(html, {
    pretendToBeVisual: true,
    // jsdom needs a finite viewport for 100vw evaluation if any leftover rules fire
    beforeParse(window) {
      Object.defineProperty(window, 'innerWidth', {configurable: true, value: shellW});
      Object.defineProperty(window, 'innerHeight', {configurable: true, value: shellH});
    },
  });
  const {document, getComputedStyle} = dom.window;
  // Force layout viewport metrics
  Object.defineProperty(dom.window, 'innerWidth', {configurable: true, value: shellW});
  Object.defineProperty(dom.window, 'innerHeight', {configurable: true, value: shellH});

  const shell = document.getElementById('viewport-shell');
  const scaleRoot = document.getElementById('scale-root');
  const results = [];

  for (const id of panelIds) {
    // Activate only this panel
    for (const el of document.querySelectorAll('.scale-root > .panel, .scale-root > #command-panel')) {
      el.classList.remove('active');
      if (el.id === 'command-panel') el.classList.remove('panel');
    }
    const panel = document.getElementById(id);
    assert.ok(panel, `panel ${id} exists`);
    panel.classList.add('active');
    if (id === 'command-panel') panel.classList.add('panel');

    const cs = getComputedStyle(panel);
    // Width must not resolve as physical 100vw-only lock when scale ≠ 1
    // With left:0;right:0;width:auto the used width equals containing block (= scale-root)
    const usedWidth = parseFloat(cs.width);
    const usedLeft = parseFloat(cs.left) || 0;

    const panelRect = panel.getBoundingClientRect();
    const shellRect = shell.getBoundingClientRect();
    const scaleRect = scaleRoot.getBoundingClientRect();

    const logicalW = layout.logicalWidth;
    const visualW = shellW;

    assert.equal(cs.boxSizing, 'border-box');
    const widthIsAuto = cs.width === 'auto' || cs.width === '';
    if (!widthIsAuto && Number.isFinite(usedWidth)) {
      // Must not lock to physical shellW when pageScale ≠ 1 (old 100vw bug)
      if (Math.abs(pageScale - 1) >= 0.001) {
        assert.notEqual(
          Math.round(usedWidth),
          shellW,
          `${id} @${pageScale}: used width must not lock to physical ${shellW}px (100vw bug)`,
        );
      }
      assert.ok(
        Math.abs(usedWidth - logicalW) <= 2
          || (Math.abs(usedWidth - shellW) > 1 && Math.abs(usedWidth - logicalW) <= logicalW * 0.02 + 2),
        `${id} @${pageScale}: usedWidth=${usedWidth} expected logical≈${logicalW}`,
      );
    }
    assert.notEqual(cs.maxWidth, '100vw');
    assert.doesNotMatch(String(cs.width), /100vw/);

    const modelVisualW = logicalW * pageScale;
    assert.ok(Math.abs(modelVisualW - visualW) < 0.5);
    assert.ok(cs.left === '0px' || usedLeft === 0 || cs.left === '0');

    results.push({
      id,
      pageScale,
      shellW,
      shellH,
      logicalW,
      modelVisualW,
      computedWidth: cs.width,
      computedMaxWidth: cs.maxWidth,
      computedLeft: cs.left,
      computedRight: cs.right,
      panelRect: {width: panelRect.width, left: panelRect.left, right: panelRect.right, bottom: panelRect.bottom},
      shellRect: {width: shellRect.width, left: shellRect.left, right: shellRect.right, bottom: shellRect.bottom},
      scaleRect: {width: scaleRect.width, left: scaleRect.left, right: scaleRect.right},
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    });
  }

  const input = document.getElementById('cl-input');
  if (input) {
    const ics = getComputedStyle(input);
    const fs = parseFloat(ics.fontSize);
    if (Number.isFinite(fs)) assert.ok(fs >= 16 - 0.1, `input font ${fs}`);
  }

  return results;
}

test('real mini.css box model: iPhone 390×844 panels fill shell at 0.7/0.9/1.0', () => {
  const panels = ['claude-panel', 'files-panel', 'term-panel', 'command-panel'];
  for (const pageScale of [0.7, 0.9, 1.0]) {
    const rows = measurePanelBoxModels({
      shellW: 390,
      shellH: 844,
      pageScale,
      panelIds: panels,
    });
    for (const r of rows) {
      // Model: visual width equals shell (fix for 0.7 gap / 1.x clip)
      assert.ok(Math.abs(r.modelVisualW - r.shellW) < 0.5, `${r.id}@${pageScale} model visual`);
      // No horizontal document scroll from our layout
      assert.ok(r.overflowX <= 1, `${r.id}@${pageScale} overflowX=${r.overflowX}`);
      // computed must not be physical 100vw lock
      assert.notEqual(r.computedMaxWidth, '100vw');
      assert.doesNotMatch(String(r.computedWidth), /100vw/);
    }
  }
});

test('real mini.css box model: Android 412×915 panels fill shell at 1.0/1.15/1.3', () => {
  const panels = ['claude-panel', 'files-panel', 'term-panel', 'command-panel'];
  for (const pageScale of [1.0, 1.15, 1.3]) {
    const rows = measurePanelBoxModels({
      shellW: 412,
      shellH: 915,
      pageScale,
      panelIds: panels,
    });
    for (const r of rows) {
      assert.ok(Math.abs(r.modelVisualW - r.shellW) < 0.5, `${r.id}@${pageScale} model visual`);
      // At scale>1, old bug visual panel = shellW * scale > shellW (clip). New model equals shell.
      if (pageScale > 1) {
        assert.ok(r.modelVisualW <= r.shellW + 0.5, `${r.id}@${pageScale} must not exceed shell`);
      }
      assert.ok(r.overflowX <= 1, `${r.id}@${pageScale} overflowX=${r.overflowX}`);
      assert.notEqual(r.computedMaxWidth, '100vw');
    }
  }
});

test('same stored 180% paints the same physical size on 393 mobile-site and 980 desktop-site', () => {
  const requested = 1.8;
  const screen = 393;
  const font = 14.5;
  const mobileCanonical = resolvePhoneLayoutWidth({
    visualWidth: 393,
    pinchScale: 1,
    screenWidth: screen,
  });
  const desktopCanonical = resolvePhoneLayoutWidth({
    visualWidth: 980,
    pinchScale: 1,
    screenWidth: screen,
  });
  assert.equal(mobileCanonical, 393);
  assert.equal(desktopCanonical, 393);

  const mobileScale = resolveEffectiveMobileScale({
    shellWidth: mobileCanonical,
    requestedScale: requested,
  });
  const desktopScale = resolveEffectiveMobileScale({
    shellWidth: desktopCanonical,
    requestedScale: requested,
  });
  assert.equal(mobileScale, desktopScale);

  const mobileFit = resolveFitCompensation({layoutCssWidth: 393, canonicalWidth: mobileCanonical});
  const desktopFit = resolveFitCompensation({layoutCssWidth: 980, canonicalWidth: desktopCanonical});
  assert.equal(mobileFit, 1);
  assert.ok(Math.abs(desktopFit - 980 / 393) < 0.0001);

  const mobileTransform = resolveTransformScale({
    requestedScale: mobileScale,
    pinchScale: 1,
    fitCompensation: mobileFit,
  });
  const desktopTransform = resolveTransformScale({
    requestedScale: desktopScale,
    pinchScale: 1,
    fitCompensation: desktopFit,
  });
  const mobileOnScreen = font * mobileTransform;
  const desktopOnScreen = font * desktopTransform * (screen / 980);
  assert.ok(
    Math.abs(mobileOnScreen - desktopOnScreen) < 0.05,
    `mobile ${mobileOnScreen} vs desktop ${desktopOnScreen}`,
  );

  const pinchedCanonical = resolvePhoneLayoutWidth({
    visualWidth: 196.5,
    pinchScale: 2,
    screenWidth: screen,
  });
  assert.equal(pinchedCanonical, 393);
  const pinchedTransform = resolveTransformScale({
    requestedScale: mobileScale,
    pinchScale: 2,
    fitCompensation: 1,
  });
  assert.ok(Math.abs(pinchedTransform * 2 - mobileTransform) < 0.001);
});

test('acceptance numbers: iPhone 0.7 panel visual 390; Android 1.15 panel visual 412', () => {
  const iphone = computeScaleRootLayout({shellWidth: 390, shellHeight: 844, pageScale: 0.7});
  // Old bug: panel logical=390 → visual=273. New: panel logical=557.14 → visual=390
  assert.ok(Math.abs(iphone.logicalWidth - 390 / 0.7) < 0.01);
  assert.ok(Math.abs(iphone.logicalWidth * 0.7 - 390) < 0.01);
  // Explicitly reject old broken visual
  assert.ok(Math.abs(390 * 0.7 - 273) < 1); // document the old number
  assert.notEqual(Math.round(iphone.logicalWidth * 0.7), 273);

  const android = computeScaleRootLayout({shellWidth: 412, shellHeight: 915, pageScale: 1.15});
  assert.ok(Math.abs(android.logicalWidth - 412 / 1.15) < 0.01);
  assert.ok(Math.abs(android.logicalWidth * 1.15 - 412) < 0.01);
  // Old bug: panel logical=412 → visual≈473.8. New visual=412
  assert.ok(412 * 1.15 > 470); // old overflow
  assert.ok(android.logicalWidth * 1.15 <= 412 + 0.5);
});


test('phone Agent tabs share workspace chrome without affecting desktop or immersive layout', () => {
  for (const [platform, panelClass, expected] of [
    ['mobile phone-narrow android', 'workspace-mode', 'absolute'],
    ['mobile phone-narrow ios', 'workspace-mode', 'absolute'],
    ['', 'workspace-mode', 'static'],
    ['mobile phone-narrow android', 'workspace-mode immersive-mode', 'static'],
  ]) {
    const dom = new JSDOM(`<!doctype html><html class="${platform}" data-agent-ui="v2">
      <head><style>${miniCss}</style></head><body>
      <section id="claude-panel" class="${panelClass}">
        <div class="cl-status"><div class="cl-status-main">
          <button id="cl-back-pane" class="ws-back">Back</button>
          <div class="ws-identity">wallet</div><div class="cl-status-actions">Actions</div>
        </div></div><div class="ws-tabs"><button>Agent 1</button><button>+</button></div>
        <div class="cl-state-bar show error">Selected model is at capacity</div>
      </section></body></html>`, {pretendToBeVisual:true});
    const style = selector => dom.window.getComputedStyle(dom.window.document.querySelector(selector));
    assert.equal(style('.ws-tabs').position || 'static', expected);
    if (expected === 'absolute') {
      assert.equal(style('.ws-identity').visibility, 'hidden');
      assert.equal(style('.cl-status-actions').gridColumn, '3');
      assert.notEqual(style('.cl-state-bar').display, 'none', 'blocking notices must remain visible');
    }
    dom.window.close();
  }
});


test('phone top rows stay compact at every page scale without hiding their text', () => {
  const dom = new JSDOM(`<!doctype html><html class="mobile phone-narrow android" data-agent-ui="v2">
    <head><style>${miniCss}</style></head><body>
    <section id="claude-panel" class="workspace-mode"><div class="cl-prev-q-bar">
    <button class="cl-prev-question">上问</button></div></section></body></html>`);
  const style = e => dom.window.getComputedStyle(e);
  const root = style(dom.window.document.documentElement);
  assert.equal(root.getPropertyValue('--mobile-compact-hit').replace(/\s/g,''), 'calc(36px/var(--page-scale,1))');
  assert.equal(root.getPropertyValue('--ws-mobile-top-hit').replace(/\s/g,''), 'calc(34px/var(--page-scale,1))');
  const previous = style(dom.window.document.querySelector('.cl-prev-question'));
  // jsdom does not resolve this variable division in computed min-height.
  const button = dom.window.document.querySelector('.cl-prev-question');
  const rule = [...dom.window.document.styleSheets[0].cssRules].filter(r =>
    r.selectorText && button.matches(r.selectorText) && r.style.getPropertyValue('min-height')
  ).at(-1);
  assert.equal(rule.style.getPropertyValue('min-height').replace(/\s/g,''), 'calc(30px/var(--page-scale,1))');
  assert.equal(rule.style.getPropertyValue('max-height'), rule.style.getPropertyValue('min-height'));
  assert.notEqual(previous.display, 'none');
  dom.window.close();
});
