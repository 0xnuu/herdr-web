import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..');

function buildManifest() {
  const result = spawnSync(process.execPath, ['build.mjs'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return readFile(path.join(ROOT, 'dist/manifest.json'), 'utf8');
}

test('two builds produce identical content hashes and valid classic-herdr manifest', async () => {
  const first = await buildManifest();
  const second = await buildManifest();
  assert.equal(createHash('sha256').update(first).digest('hex'), createHash('sha256').update(second).digest('hex'));
  const manifest = JSON.parse(second);
  assert.equal(manifest.runtime, 'herdr');
  assert.equal(manifest.ui, 'classic-herdr');
  assert.equal(manifest.entries.mini, '/mini.html');
  assert.match(manifest.entries['terminal-bridge'], /^\/mini-assets\/terminal-bridge-[A-Z0-9]+\.js$/);
  assert.ok(Array.isArray(manifest.classic_scripts));
  assert.ok(manifest.classic_scripts.includes('mini-agent.js'));
  assert.ok(manifest.classic_scripts.includes('mini-terminal.js'));
  for (const provider of ['claude', 'codex', 'grok', 'terminal']) {
    const asset = manifest.outputs[`/mini-assets/provider-${provider}.svg`];
    assert.ok(asset, `provider ${provider} mark must be published`);
    assert.ok(asset.bytes > 0);
    assert.match(asset.sha256, /^[a-f0-9]{64}$/);
  }
});
