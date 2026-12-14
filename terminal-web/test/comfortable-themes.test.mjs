import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source = readFileSync(new URL('../mini-more.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../mini.html', import.meta.url), 'utf8');
const presets = vm.runInNewContext('(' + source.split('const STYLE_PRESETS = ')[1].split(';\n  window.STYLE_PRESETS')[0] + ')');
function luminance(hex) {
  const rgb = hex.slice(1).match(/../g).map(x => parseInt(x,16)/255).map(x => x <= .04045 ? x/12.92 : ((x+.055)/1.055)**2.4);
  return rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722;
}
for (const id of ['sage-day','comfort-night']) test(id + ' has readable UI, full ANSI palette and a selectable option', () => {
  const p = presets[id]; assert.ok(p);
  assert.ok(html.includes('data-style="'+id+'"'));
  for (const bg of ['--bg','--surface','--card']) for (const fg of ['--text','--sub','--green','--blue','--cyan','--red','--yellow']) {
    const a = luminance(p.css[bg]), b = luminance(p.css[fg]);
    assert.ok((Math.max(a,b)+.05)/(Math.min(a,b)+.05) >= 4.5, id+' '+bg+' '+fg);
  }
  assert.equal(p.termTheme.background,p.css['--bg']);
  assert.equal(p.termTheme.foreground,p.css['--text']);
  for (const name of ['black','red','green','yellow','blue','magenta','cyan','white']) {
    assert.match(p.termTheme[name], /^#[0-9a-f]{6}$/i);
    assert.match(p.termTheme['bright'+name[0].toUpperCase()+name.slice(1)], /^#[0-9a-f]{6}$/i);
  }
});

test('shared preferences accept both comfortable themes', () => {
  const auth = readFileSync(new URL('../../file-server/services/auth.py', import.meta.url), 'utf8');
  const allowed = auth.split('UI_PREF_THEMES = frozenset({')[1].split('})')[0];
  for (const id of ['sage-day','comfort-night']) assert.ok(allowed.includes(JSON.stringify(id)));
});
