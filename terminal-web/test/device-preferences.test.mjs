import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {JSDOM} from 'jsdom';

const source = readFileSync(new URL('../mini-viewport.js', import.meta.url), 'utf8');
function boot(platform, values = new Map(), cookie = '') {
  const dom = new JSDOM('<html><head></head><body></body></html>', {
    url: 'https://host.example.com', runScripts: 'outside-only',
  });
  const w = dom.window;
  Object.defineProperty(w.navigator, 'userAgent', {value: platform === 'ios' ? 'iPhone' : platform === 'android' ? 'Android Mobile' : 'Macintosh'});
  Object.defineProperty(w.navigator, 'maxTouchPoints', {value: platform === 'desktop' ? 0 : 5});
  Object.defineProperty(w, 'localStorage', {value: {
    getItem: k => values.has(k) ? values.get(k) : null,
    setItem: (k, v) => values.set(k, String(v)),
  }});
  w.matchMedia = () => ({matches: false});
  if (cookie) w.document.cookie = cookie;
  // Exercise the production preference code without starting layout observers.
  w.eval(source.split('  window.MiniUiPrefs.hydrateFromCookie();')[0]
    + '\nfunction clampPageScale(v) { return Math.max(.7, Math.min(2, Number(v))); }\n})();');
  return {w, close: () => dom.window.close()};
}

test('iOS, Android and desktop keep independent page, terminal and Agent sizes', () => {
  const values = new Map();
  for (const [platform, size] of [['ios', 12], ['android', 18], ['desktop', 14]]) {
    const {w, close} = boot(platform, values);
    for (const key of ['page', 'terminal', 'agent']) w.MiniDevicePrefs.set(key, size);
    close();
  }
  for (const [platform, size] of [['ios', 12], ['android', 18], ['desktop', 14]]) {
    const {w, close} = boot(platform, values);
    for (const key of ['page', 'terminal', 'agent']) assert.equal(w.MiniDevicePrefs.get(key), String(size));
    close();
  }
});

test('shared and handoff cookies cannot overwrite local sizes or export them', () => {
  const values = new Map();
  const encoded = Buffer.from(JSON.stringify({theme: 'termius-green', pageZoom: 2, termZoom: 24, clFs: 24})).toString('base64url');
  for (const cookie of ['portal_ui_prefs', 'mini_ui_prefs_v11']) {
    const {w, close} = boot('ios', values, cookie + '=' + encoded);
    w.MiniDevicePrefs.set('page', .85);
    w.MiniDevicePrefs.set('terminal', 12);
    w.MiniDevicePrefs.set('agent', 13);
    w.MiniUiPrefs.hydrateFromCookie();
    assert.equal(w.MiniDevicePrefs.get('page'), '.85'.replace(/^\./, '0.'));
    assert.equal(w.MiniDevicePrefs.get('terminal'), '12');
    assert.equal(w.MiniDevicePrefs.get('agent'), '13');
    assert.deepEqual(Object.keys(w.MiniUiPrefs.collect()), ['theme']);
    close();
  }
});

test('legacy local sizes migrate once without contaminating a second platform', () => {
  const values = new Map([['mini_page_zoom_v11', '0.95'], ['term_zoom', '16'], ['_cl_fs', '15']]);
  const first = boot('ios', values);
  assert.equal(first.w.MiniDevicePrefs.get('page'), '0.95');
  assert.equal(first.w.MiniDevicePrefs.get('terminal'), '16');
  first.close();
  const second = boot('android', values);
  assert.equal(second.w.MiniDevicePrefs.get('page'), null);
  assert.equal(second.w.MiniDevicePrefs.get('terminal'), null);
  second.close();
});

test('an empty preference store never exports a zero page scale', () => {
  const {w, close} = boot('desktop');
  assert.equal('pageZoom' in w.MiniUiPrefs.collect(), false);
  close();
});
