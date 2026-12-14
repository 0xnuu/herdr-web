import { createHash } from 'node:crypto';
import { copyFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { build, transform } from 'esbuild';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(ROOT, 'dist');

function entryFromMetafile(metafile, sourceSuffix) {
  const match = Object.entries(metafile.outputs).find(([, info]) =>
    info.entryPoint && info.entryPoint.replaceAll('\\', '/').endsWith(sourceSuffix),
  );
  if (!match) throw new Error(`missing output for ${sourceSuffix}`);
  return `/${match[0].replace(/^dist\//, '')}`;
}

await rm(DIST, { recursive: true, force: true });
await mkdir(DIST, { recursive: true });

// Classic Mini is multi-file and served from terminal-web root (not ESM-bundled).
// Only terminal-v2 bridge remains an esbuild entry.
const result = await build({
  absWorkingDir: ROOT,
  entryPoints: {
    'terminal-bridge': 'src/runtime/terminal-bridge.js',
  },
  outdir: 'dist',
  entryNames: 'mini-assets/[name]-[hash]',
  chunkNames: 'mini-assets/chunk-[hash]',
  bundle: true,
  splitting: false,
  format: 'esm',
  platform: 'browser',
  target: ['safari16', 'chrome110'],
  treeShaking: true,
  minify: true,
  metafile: true,
  sourcemap: false,
  legalComments: 'none',
  logLevel: 'info',
});

const terminalBridgeEntry = entryFromMetafile(result.metafile, 'src/runtime/terminal-bridge.js');
const providerLogoSources = {
  'provider-claude.svg': 'source-claude-official.svg',
  'provider-codex.svg': 'source-codex-official.svg',
  'provider-cursor.svg': 'source-cursor-official.svg',
  'provider-grok.svg': 'source-grok-official.svg',
  'provider-gemini.svg': 'source-gemini-official.svg',
  'provider-terminal.svg': 'source-terminal-symbol.svg',
};
for (const [outputName, sourceName] of Object.entries(providerLogoSources)) {
  await copyFile(
    path.join(ROOT, 'portal-assets', 'avatars', sourceName),
    path.join(DIST, 'mini-assets', outputName),
  );
}
await copyFile(
  path.join(ROOT, 'terminal-paste.js'),
  path.join(DIST, 'mini-assets', 'terminal-paste.js'),
);

// Local display fonts (self-hosted for CSP font-src 'self'; mobile-friendly swap).
const fontSrcDir = path.join(ROOT, 'mini-assets', 'fonts');
const fontDistDir = path.join(DIST, 'mini-assets', 'fonts');
try {
  await cp(fontSrcDir, fontDistDir, { recursive: true });
} catch (err) {
  if (err && err.code !== 'ENOENT') throw err;
}
const terminalTemplate = await readFile(path.join(ROOT, 'terminal-v2.template.html'), 'utf8');
if (!terminalTemplate.includes('{{TERMINAL_BRIDGE_ENTRY}}')) {
  throw new Error('terminal-v2 template entry placeholder missing');
}
await writeFile(
  path.join(DIST, 'terminal-v2.html'),
  terminalTemplate.replace('{{TERMINAL_BRIDGE_ENTRY}}', terminalBridgeEntry),
);

// Preserve classic script ordering and globals while shipping immutable,
// individually minified assets. Source files remain readable for development.
let classicHtml = await readFile(path.join(ROOT, 'mini.html'), 'utf8');
const classicOutputs = {};
const assetReferences = [...classicHtml.matchAll(/(?:src|href)="(\/(?:mini-[a-z-]+\.js|mini\.css|vendor\/dompurify\/purify\.min\.js))(?:\?[^" ]*)?"/g)];
for (const match of assetReferences) {
  const sourcePath = match[1] === '/vendor/dompurify/purify.min.js'
    ? 'node_modules/dompurify/dist/purify.min.js' : match[1].slice(1);
  const source = await readFile(path.join(ROOT, sourcePath), 'utf8');
  const extension = path.extname(sourcePath);
  const transformed = await transform(source, {
    loader: extension === '.css' ? 'css' : 'js', minify: true,
    target: ['safari16', 'chrome110'], legalComments: 'none',
  });
  const bytes = Buffer.from(transformed.code);
  const hash = createHash('sha256').update(bytes).digest('hex');
  const filename = path.basename(sourcePath, extension) + '-' + hash.slice(0, 16) + extension;
  const url = '/mini-assets/' + filename;
  await writeFile(path.join(DIST, 'mini-assets', filename), bytes);
  classicOutputs[url] = { bytes: bytes.byteLength, sha256: hash };
  classicHtml = classicHtml.replace(match[0], match[0].replace(/"[^"]+"/, '"' + url + '"'));
}
await writeFile(path.join(DIST, 'mini.html'), classicHtml);
await copyFile(path.join(ROOT, 'mini.css'), path.join(DIST, 'mini.css'));
// Other pages still use the stable vendor URL; deploy the same patched build.
await mkdir(path.join(DIST, 'vendor/dompurify'), { recursive: true });
await copyFile(path.join(ROOT, 'node_modules/dompurify/dist/purify.min.js'), path.join(DIST, 'vendor/dompurify/purify.min.js'));

const outputs = { ...classicOutputs };
for (const [file, info] of Object.entries(result.metafile.outputs).sort(([a], [b]) => a.localeCompare(b))) {
  const bytes = await readFile(path.join(ROOT, file));
  outputs[`/${file.replace(/^dist\//, '')}`] = {
    bytes: info.bytes,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}
const terminalPasteBytes = await readFile(path.join(DIST, 'mini-assets', 'terminal-paste.js'));
outputs['/mini-assets/terminal-paste.js'] = {
  bytes: terminalPasteBytes.byteLength,
  sha256: createHash('sha256').update(terminalPasteBytes).digest('hex'),
};
for (const outputName of Object.keys(providerLogoSources)) {
  const bytes = await readFile(path.join(DIST, 'mini-assets', outputName));
  outputs[`/mini-assets/${outputName}`] = {
    bytes: bytes.byteLength,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}
const classicFiles = ['mini.html', 'mini.css', 'mini-agent.js', 'mini-terminal.js', 'mini-core.js'];
for (const name of classicFiles) {
  const bytes = await readFile(path.join(ROOT, name));
  outputs[`/classic/${name}`] = {
    bytes: bytes.byteLength,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

const manifest = {
  version: 3,
  runtime: 'herdr',
  ui: 'classic-herdr',
  entries: {
    mini: '/mini.html',
    'terminal-bridge': terminalBridgeEntry,
  },
  classic_scripts: [
    'mini-core.js',
    'mini-files.js',
    'mini-command.js',
    'mini-file-viewers.js',
    'mini-terminal-state.js',
    'mini-agent.js',
    'mini-more.js',
    'mini-terminal.js',
    'mini-boot.js',
  ],
  outputs,
};
await writeFile(path.join(DIST, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
