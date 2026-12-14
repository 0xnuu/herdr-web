import assert from 'node:assert/strict';
import {readFileSync, readdirSync, statSync, existsSync} from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '..');
const buildSource = readFileSync(path.join(root, 'build.mjs'), 'utf8');
const classicAgent = readFileSync(path.join(root, 'mini-agent.js'), 'utf8');
const classicTerminal = readFileSync(path.join(root, 'mini-terminal.js'), 'utf8');
const classicHtml = readFileSync(path.join(root, 'mini.html'), 'utf8');

function javascriptFiles(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory).flatMap(name => {
    const target = path.join(directory, name);
    return statSync(target).isDirectory() ? javascriptFiles(target) : (target.endsWith('.js') ? [target] : []);
  });
}

const sourceFiles = javascriptFiles(path.join(root, 'src'));
const appSource = sourceFiles.map(file => readFileSync(file, 'utf8')).join('\n');
const classicSurface = classicAgent + '\n' + classicTerminal + '\n' + classicHtml;

test('build no longer concatenates legacy mini modules into a virtual bundle', () => {
  for (const forbidden of ['MINI_INPUTS', 'legacy-mini-app', 'remote-code-legacy-module', 'legacyInputs']) {
    assert.doesNotMatch(buildSource, new RegExp(forbidden));
  }
});

test('classic Mini agent talks only to Herdr Runtime', () => {
  for (const pattern of [/\/term\/tmux/, /\/term\/claude/, /\/term\/codex/, /\/term\/grok/, /\/ttyd/]) {
    assert.doesNotMatch(classicAgent, pattern);
  }
  for (const pattern of [/\/term\/tmux/, /\/term\/claude/, /\/term\/codex/, /\/term\/grok/]) {
    assert.doesNotMatch(classicSurface, pattern);
  }
  assert.match(classicAgent, /\/term\/runtime/);
  assert.match(classicTerminal, /TTYD_BASE\s*=\s*['"]\/ttyd['"]/);
  assert.match(classicTerminal, /term\/runtime\/terminal/);
  assert.match(classicHtml, /mini-agent\.js/);
  assert.match(classicHtml, /mini-terminal\.js/);
});

test('terminal-v2 ESM bridge remains Herdr-only', () => {
  for (const pattern of [/\/term\/tmux/, /\/ttyd/, /Legacy tmux/i]) {
    assert.doesNotMatch(appSource, pattern);
  }
});

test('ESM bridge modules stay bounded', () => {
  const oversized = sourceFiles
    .map(file => ({file: path.relative(root, file), lines: readFileSync(file, 'utf8').split('\n').length}))
    .filter(item => item.lines > 1500);
  assert.deepEqual(oversized, []);
});
