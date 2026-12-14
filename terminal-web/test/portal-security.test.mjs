import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../portal-login.html', import.meta.url), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
function loginContext(origin = 'https://portal.audit.invalid') {
  const element = { addEventListener() {}, focus() {}, select() {} };
  const context = vm.createContext({
    document: { getElementById() { return element; } },
    location: { origin, search: '' }, URL, URLSearchParams,
  });
  context.window = context;
  vm.runInContext(script, context);
  return context;
}

test('login retains valid local navigation and query strings', () => {
  const { safeNextPath } = loginContext();
  for (const path of ['/mini', '/portal', '/ttyd/', '/foo', '/files-api/ping', '/mini?u=1', '/mini?pane=abc#terminal', '/files?name=hello%20world']) {
    assert.equal(safeNextPath(path), path);
  }
});

test('login rejects external, protocol-relative and ambiguous destinations', () => {
  const { safeNextPath } = loginContext();
  for (const path of ['//attacker.invalid', '///attacker.invalid', '/.%2e//attacker.invalid/path', '/a/..//attacker.invalid/path', '/\\attacker.invalid', '\\attacker.invalid', 'https://attacker.invalid', 'javascript:alert(1)', '/\n/attacker.invalid', '/\t/attacker.invalid', '/\r/attacker.invalid', '', null]) {
    assert.equal(safeNextPath(path), '/portal', JSON.stringify(path));
  }
});

test('login preserves the local origin including the LAN port', () => {
  const { safeNextPath } = loginContext('http://localhost:3000');
  assert.equal(safeNextPath('/mini?pane=abc'), '/mini?pane=abc');
  assert.equal(safeNextPath('//localhost:3001/mini'), '/portal');
});
