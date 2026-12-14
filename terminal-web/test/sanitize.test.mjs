import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://example.test/' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
const { sanitizeHtml, setHtml } = await import('../src/core/sanitize.js');

test('sanitizer removes executable HTML and dangerous URLs', () => {
  const fixtures = [
    '<img src=x onerror=alert(1)>',
    '<a href="javascript:alert(1)">bad</a>',
    '<svg><script>alert(1)</script></svg>',
    '<math><mtext><img src=x onerror=alert(1)></mtext></math>',
    '<div style="background:url(javascript:alert(1))">bad</div>',
    '<a href="&#x6a;avascript:alert(1)">encoded</a>',
  ];
  for (const fixture of fixtures) {
    const clean = sanitizeHtml(fixture, 'transcript');
    assert.doesNotMatch(clean, /onerror|javascript:|<script|<svg|<math|style=/i);
  }
});

test('sanitizer keeps safe markdown links and setHtml is the sole sink', () => {
  const root = document.getElementById('root');
  const clean = setHtml(root, '<p>Hello <strong>world</strong> <a href="https://example.com">link</a></p>', 'markdown');
  assert.match(clean, /<strong>world<\/strong>/);
  assert.match(root.innerHTML, /https:\/\/example\.com/);
});
