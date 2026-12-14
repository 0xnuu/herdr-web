import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as acorn from '../terminal-web/node_modules/acorn/dist/acorn.mjs';
import * as walk from '../terminal-web/node_modules/acorn-walk/dist/walk.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB = path.join(ROOT, 'terminal-web');
const manifest = JSON.parse(await readFile(path.join(WEB, 'dist/manifest.json'), 'utf8'));

async function javascriptFiles(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await javascriptFiles(target));
    else if (entry.name.endsWith('.js')) files.push(target);
  }
  return files;
}

function sinks(source, sourceType = 'module') {
  const found = [];
  const ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType });
  walk.simple(ast, {
    AssignmentExpression(node) {
      const left = node.left;
      if (!left || left.type !== 'MemberExpression') return;
      const property = left.computed && left.property.type === 'Literal' ? left.property.value : left.property.name;
      if (node.operator === '=' && property === 'innerHTML') found.push(node.start);
    },
  });
  return found;
}

const failures = [];
let approvedSinks = 0;
for (const file of await javascriptFiles(path.join(WEB, 'src'))) {
  const relative = path.relative(ROOT, file);
  const count = sinks(await readFile(file, 'utf8')).length;
  if (relative === 'terminal-web/src/core/sanitize.js') approvedSinks += count;
  else if (count) failures.push(`${relative}: ${count} direct innerHTML sink(s)`);
}

// Classic Herdr-adapted agent intentionally uses textContent for messages.
// Agent control stays Herdr-only. Terminal system mode may use the separately
// authenticated host-shell ttyd transport, while Agent terminal remains Herdr.
const classicAgent = await readFile(path.join(WEB, 'mini-agent.js'), 'utf8');
const classicTerminal = await readFile(path.join(WEB, 'mini-terminal.js'), 'utf8');
if (/\/ttyd|\/term\/claude|\/term\/tmux|\/term\/codex|\/term\/grok/.test(classicAgent)) {
  failures.push('mini-agent.js: contains retired runtime endpoint');
}
if (/\/term\/claude|\/term\/tmux|\/term\/codex|\/term\/grok/.test(classicTerminal)) {
  failures.push('mini-terminal.js: contains retired Agent runtime endpoint');
}
if (!/TTYD_BASE\s*=\s*['"]\/ttyd['"]/.test(classicTerminal)
  || !/term\/runtime\/terminal/.test(classicTerminal)) {
  failures.push('mini-terminal.js: host shell / Herdr Agent transport boundary missing');
}

if (approvedSinks !== 1) failures.push(`expected exactly one sanitizer-owned sink, found ${approvedSinks}`);
if (manifest.runtime !== 'herdr') failures.push('manifest runtime must be herdr');
if (manifest.ui !== 'classic-herdr') failures.push('manifest ui must be classic-herdr');
if (!manifest.entries?.mini || !manifest.entries?.['terminal-bridge']) {
  failures.push('manifest must contain mini and terminal-bridge entries');
}

if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log('innerHTML audit PASS: sanitizer sink ok, Agent Herdr-only, Terminal dual transport bounded, manifest classic-herdr');
