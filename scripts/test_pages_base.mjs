/**
 * scripts/pages_base.mjs keeps the built site inside the /<repo>/ base path
 * GitHub Pages serves this fork from. Without it, every root-relative link
 * upstream writes (favicons, /phase/…, /learn/…) 404s on the published site.
 *
 * Run: node --test scripts/test_pages_base.mjs
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { JS_PATCHES, RUNTIME_FILE, defaultBase, injectRuntime, normalizeBase, patchJs, rewriteHtml, runtimeSource } from './pages_base.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(ROOT, 'scripts', 'pages_base.mjs');
const BASE = '/ai-engineering-from-scratch/';

test('root-relative href, src and srcset gain the base path', () => {
  const html = '<link rel="icon" href="/favicon.svg"><a href="/learn/a/b?x=1#h">x</a>'
    + '<img src="/logo.png" srcset="/a.png 1x, /b.png 2x"><form action="/search"></form>';
  assert.equal(rewriteHtml(html, BASE),
    '<link rel="icon" href="/ai-engineering-from-scratch/favicon.svg">'
    + '<a href="/ai-engineering-from-scratch/learn/a/b?x=1#h">x</a>'
    + '<img src="/ai-engineering-from-scratch/logo.png" srcset="/ai-engineering-from-scratch/a.png 1x, /ai-engineering-from-scratch/b.png 2x">'
    + '<form action="/ai-engineering-from-scratch/search"></form>');
});

test('relative, protocol-relative, absolute and fragment links are left alone', () => {
  const html = '<a href="catalog">a</a><a href="../x">b</a><a href="//cdn.example/x.js">c</a>'
    + '<a href="https://aiengineeringfromscratch.com/">d</a><a href="#top">e</a><a href="/">f</a>';
  assert.equal(rewriteHtml(html, BASE),
    html.replace('<a href="/">f</a>', `<a href="${BASE}">f</a>`));
});

test('a second run changes nothing', () => {
  const once = rewriteHtml('<a href="/phase/x">x</a><img srcset="/a.png 1x">', BASE);
  assert.equal(rewriteHtml(once, BASE), once);
});

test('the Vercel Analytics tag is removed, even at the domain root', () => {
  const html = '<p>x</p>\n  <script defer src="https://va.vercel-scripts.com/v1/script.js"></script>\n</body>';
  assert.equal(rewriteHtml(html, BASE), '<p>x</p>\n</body>');
  assert.equal(rewriteHtml(html, '/'), '<p>x</p>\n</body>');
});

test('a domain-root base leaves links unchanged', () => {
  assert.equal(rewriteHtml('<a href="/phase/x">x</a>', '/'), '<a href="/phase/x">x</a>');
});

test('the base comes from PAGES_BASE, then the repository name', () => {
  assert.equal(normalizeBase('repo'), '/repo/');
  assert.equal(normalizeBase('/repo/'), '/repo/');
  assert.equal(normalizeBase(''), '/');
  assert.equal(defaultBase({ PAGES_BASE: '/x/', GITHUB_REPOSITORY: 'o/y' }), '/x/');
  assert.equal(defaultBase({ GITHUB_REPOSITORY: 'yennanliu/ai-engineering-from-scratch' }), BASE);
  assert.equal(defaultBase({}), '/');
});

test('link builders resolve against their own script and patch once', () => {
  for (const { file, literal } of JS_PATCHES) {
    const first = patchJs(`function f(m) {\n  ${literal} m;\n}\n`, file, literal);
    assert.ok(first && first.changed, file);
    assert.ok(!first.source.includes(literal), file);
    assert.match(first.source, new RegExp(`script\\[src\\*="${file.replace('.', '\\.')}"\\]`));
    const second = patchJs(first.source, file, literal);
    assert.deepEqual(second, { source: first.source, changed: false });
    assert.equal(patchJs('function f() {}', file, literal), null, `${file}: a missing line must be reported`);
  }
});

test('the real site still has every line the Pages build patches', () => {
  for (const { file, literal } of JS_PATCHES) {
    assert.ok(readFileSync(join(ROOT, 'site', file), 'utf8').includes(literal),
      `upstream changed how site/${file} builds links; update JS_PATCHES in pages_base.mjs`);
  }
});

test('the CLI rewrites a built tree and fails when a link builder is missing', () => {
  const out = mkdtempSync(join(tmpdir(), 'aifs-base-'));
  mkdirSync(join(out, 'hubs'), { recursive: true });
  writeFileSync(join(out, 'index.html'), '<link href="/favicon.svg">');
  writeFileSync(join(out, 'hubs', 'x.html'), '<a href="/phase/x">x</a>');
  for (const { file, literal } of JS_PATCHES) writeFileSync(join(out, file), `${literal} x;\n`);
  const log = execFileSync('node', [SCRIPT, out, '--base', BASE], { encoding: 'utf8' });
  assert.match(log, /rewrote 2 page\(s\), patched 2 script\(s\)/);
  assert.equal(readFileSync(join(out, 'hubs', 'x.html'), 'utf8'), `<a href="${BASE}phase/x">x</a>`);
  assert.match(readFileSync(join(out, RUNTIME_FILE), 'utf8'), /var BASE = "\/ai-engineering-from-scratch\/"/);

  writeFileSync(join(out, 'projects.js'), 'function changedUpstream() {}\n');
  assert.throws(() => execFileSync('node', [SCRIPT, out, '--base', BASE], { stdio: 'pipe' }));
});

test('the runtime rewriter loads first in <head>, once, and never on redirect stubs', () => {
  const page = '<!doctype html><html><head><meta charset="utf-8"><title>T</title></head><body></body></html>';
  const once = injectRuntime(page, BASE);
  assert.ok(once.startsWith(`<!doctype html><html><head>\n  <script src="${BASE}pages-base.js"></script><meta charset`), once);
  assert.equal(injectRuntime(once, BASE), once);
  const stub = '<!doctype html>\n<meta charset="utf-8">\n<title>Redirecting…</title>';
  assert.equal(injectRuntime(stub, BASE), stub);
  assert.equal(injectRuntime(page, '/'), page);
});

test('the runtime rewriter is valid JavaScript and only writes changed values', () => {
  const src = runtimeSource(BASE);
  assert.doesNotThrow(() => new Function(src));
  assert.match(src, /if \(next !== value\) el\.setAttribute/);
});
