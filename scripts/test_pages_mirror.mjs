import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIXES, markPage, NOTE_MARK, NOTE_STRINGS, ROBOTS } from './pages_mirror.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PAGE = '<!DOCTYPE html>\n<html><head>\n<meta charset="utf-8">\n<link rel="canonical" href="https://aiengineeringfromscratch.com/">\n</head><body>\n<script src="header.js"></script>\n<footer class="site-footer">x</footer>\n</body></html>\n';
const STUB = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Redirecting…</title><meta http-equiv="refresh" content="0; url=catalog.html"></head><body></body></html>';

test('a real page gets noindex and the edition note', () => {
  const out = markPage(PAGE);
  assert.ok(out.includes(ROBOTS));
  assert.ok(out.includes(NOTE_MARK));
  assert.ok(out.indexOf(NOTE_MARK) < out.indexOf('</body>'));
  assert.ok(out.includes('rel="canonical" href="https://aiengineeringfromscratch.com/"'), 'canonical stays on upstream');
});

test('marking is idempotent', () => {
  const once = markPage(PAGE);
  assert.equal(markPage(once), once);
  assert.equal(once.split(ROBOTS).length, 2);
  assert.equal(once.split(NOTE_MARK).length, 2);
});

test('an existing robots meta is replaced, not duplicated', () => {
  const out = markPage(PAGE.replace('<meta charset="utf-8">', '<meta charset="utf-8">\n<meta name="robots" content="index, follow">'));
  assert.ok(out.includes(ROBOTS));
  assert.equal((out.match(/name="robots"/g) || []).length, 1);
});

test('a page that already says noindex keeps its own tag', () => {
  const own = '<meta name="robots" content="noindex">';
  const out = markPage(PAGE.replace('<meta charset="utf-8">', `<meta charset="utf-8">\n${own}`));
  assert.ok(out.includes(own));
  assert.equal((out.match(/name="robots"/g) || []).length, 1);
});

test('redirect stubs get noindex but no note', () => {
  const out = markPage(STUB);
  assert.ok(out.includes(ROBOTS));
  assert.ok(!out.includes(NOTE_MARK));
});

test('pages without header.js get no note', () => {
  const out = markPage(PAGE.replace('<script src="header.js"></script>', ''));
  assert.ok(out.includes(ROBOTS));
  assert.ok(!out.includes(NOTE_MARK));
});

test('every note sentence has a zh-Hant entry', () => {
  const dict = readFileSync(join(ROOT, 'site/i18n.zh-Hant.js'), 'utf8');
  for (const s of Object.values(NOTE_STRINGS)) {
    assert.ok(dict.includes(`'${s}':`), `missing zh-Hant entry for: ${s}`);
  }
});

test('the CLI marks pages and removes sitemaps', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pages-mirror-'));
  mkdirSync(join(dir, 'sub'));
  writeFileSync(join(dir, 'index.html'), PAGE);
  writeFileSync(join(dir, 'sub', 'catalog.html'), STUB);
  writeFileSync(join(dir, 'sitemap.xml'), '<urlset/>');
  writeFileSync(join(dir, 'sitemap-lessons.xml'), '<urlset/>');
  writeFileSync(join(dir, 'robots.txt'), 'User-agent: *\n');
  execFileSync(process.execPath, [join(ROOT, 'scripts/pages_mirror.mjs'), dir]);
  assert.ok(readFileSync(join(dir, 'index.html'), 'utf8').includes(NOTE_MARK));
  assert.ok(readFileSync(join(dir, 'sub', 'catalog.html'), 'utf8').includes(ROBOTS));
  assert.ok(!existsSync(join(dir, 'sitemap.xml')));
  assert.ok(!existsSync(join(dir, 'sitemap-lessons.xml')));
  assert.ok(existsSync(join(dir, 'robots.txt')));
});

test('translation fixes open a new issue on the fork', () => {
  assert.match(FIXES, /^https:\/\/github\.com\/yennanliu\/ai-engineering-from-scratch\/issues\/new\?/);
  assert.ok(markPage(PAGE).includes(`href="${FIXES}"`));
});
