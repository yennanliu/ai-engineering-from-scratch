#!/usr/bin/env node
/**
 * Keep the built site inside the GitHub Pages base path. Fork-only.
 *
 * Upstream deploys to a domain root, so its pages link root-relative:
 * href="/favicon.svg", href="/phase/…", and progress.js / projects.js build
 * "/learn/…" and "/projects/…" at runtime. This fork publishes under
 * /<repo>/, where every one of those escapes the base path and 404s
 * (docs/site-review.md, S1 and K3). Editing upstream's templates would
 * conflict on every sync, so this runs after the build and:
 *
 *   1. prefixes the base path to root-relative href, src, srcset, action and
 *      poster values in every built .html file;
 *   2. points the runtime link builders in JS_PATCHES at the directory their
 *      own script was served from, which is the site root;
 *   3. drops the Vercel Analytics tag, which collects nothing on Pages (S4);
 *   4. writes pages-base.js and loads it first on every page: header.js,
 *      app.js and others build root-relative links at runtime, so a
 *      MutationObserver prefixes the base to those as they appear.
 *
 * Running it twice changes nothing. A JS_PATCHES line that is missing and
 * not already patched fails the build, so an upstream refactor surfaces in
 * the sync PR instead of as dead links in production.
 *
 * Run after the site build:
 *   node scripts/pages_base.mjs [outDir] [--base /<repo>/]
 * The base defaults to $PAGES_BASE, else "/<name>/" from $GITHUB_REPOSITORY.
 */

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export const ANALYTICS = /[ \t]*<script\b[^>]*\bsrc="https:\/\/va\.vercel-scripts\.com\/[^"]*"[^>]*><\/script>[ \t]*\n?/gi;

// Each entry: a built JS file and the literal that starts a root-relative
// link. The literal's leading "/" becomes the script's own directory.
export const JS_PATCHES = [
  { file: 'progress.js', literal: "return '/learn/' +" },
  { file: 'projects.js', literal: "return '/projects/' +" },
];

export function normalizeBase(base) {
  const trimmed = String(base || '').replace(/^\/+|\/+$/g, '');
  return trimmed ? `/${trimmed}/` : '/';
}

export function defaultBase(env = process.env) {
  if (env.PAGES_BASE) return normalizeBase(env.PAGES_BASE);
  const repo = (env.GITHUB_REPOSITORY || '').split('/')[1];
  return normalizeBase(repo || '');
}

export const RUNTIME_FILE = 'pages-base.js';

// Runs in the browser. Only writes an attribute whose value changes: an
// identical write still queues a mutation record, and the observer would
// loop on it (the same trap CLAUDE.md records for i18n.js).
export function runtimeSource(base) {
  return `(function () {
  'use strict';
  var BASE = ${JSON.stringify(base)};
  var SELECTOR = 'a[href^="/"], area[href^="/"], img[src^="/"], source[srcset^="/"]';
  function fix(value) {
    if (!value || value.charAt(0) !== '/' || value.charAt(1) === '/' || value.indexOf(BASE) === 0) return value;
    return BASE + value.slice(1);
  }
  function fixElement(el) {
    var attr = el.hasAttribute('srcset') ? 'srcset' : el.hasAttribute('href') ? 'href' : 'src';
    var value = el.getAttribute(attr);
    var next = attr === 'srcset'
      ? value.split(',').map(function (part) { var lead = part.match(/^\\s*/)[0]; return lead + fix(part.slice(lead.length)); }).join(',')
      : fix(value);
    if (next !== value) el.setAttribute(attr, next);
  }
  function fixTree(root) {
    if (root.nodeType !== 1) return;
    if (root.matches && root.matches(SELECTOR)) fixElement(root);
    if (root.querySelectorAll) Array.prototype.forEach.call(root.querySelectorAll(SELECTOR), fixElement);
  }
  new MutationObserver(function (records) {
    records.forEach(function (record) {
      if (record.type === 'attributes') fixTree(record.target);
      else Array.prototype.forEach.call(record.addedNodes, fixTree);
    });
  }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['href', 'src', 'srcset'] });
  document.addEventListener('DOMContentLoaded', function () { fixTree(document.documentElement); });
})();
`;
}

const RUNTIME_TAG = (base) => `<script src="${base}${RUNTIME_FILE}"></script>`;

export function injectRuntime(html, base) {
  if (base === '/' || html.includes(RUNTIME_TAG(base)) || !/<head\b[^>]*>/i.test(html)) return html;
  if (html.includes('<title>Redirecting…</title>')) return html;
  return html.replace(/<head\b[^>]*>/i, (head) => `${head}\n  ${RUNTIME_TAG(base)}`);
}

function prefixed(value, base) {
  if (!value.startsWith('/') || value.startsWith('//') || value.startsWith(base)) return value;
  return base + value.slice(1);
}

export function rewriteHtml(html, base) {
  let out = html.replace(ANALYTICS, '');
  if (base === '/') return out;
  out = out.replace(/(\s(?:href|src|action|poster)\s*=\s*)(["'])(\/[^"']*)\2/gi,
    (whole, attr, quote, value) => `${attr}${quote}${prefixed(value, base)}${quote}`);
  out = out.replace(/(\ssrcset\s*=\s*)(["'])([^"']*)\2/gi, (whole, attr, quote, value) =>
    `${attr}${quote}${value.split(',').map((part) => {
      const lead = part.match(/^\s*/)[0];
      return lead + prefixed(part.slice(lead.length), base);
    }).join(',')}${quote}`);
  return out;
}

export function patchedLiteral(file, literal) {
  const rest = literal.replace(/^return '\//, "'");
  const script = `document.querySelector('script[src*="${file}"]')`;
  return `return ((typeof document !== 'undefined' && ${script}) ? new URL('.', ${script}.src).pathname : '/') + ${rest}`;
}

export function patchJs(source, file, literal) {
  if (source.includes(literal)) return { source: source.replace(literal, patchedLiteral(file, literal)), changed: true };
  if (source.includes(patchedLiteral(file, literal))) return { source, changed: false };
  return null;
}

function htmlFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return htmlFiles(full);
    return entry.name.endsWith('.html') ? [full] : [];
  });
}

function main() {
  const args = process.argv.slice(2);
  const baseAt = args.indexOf('--base');
  const base = baseAt >= 0 ? normalizeBase(args[baseAt + 1]) : defaultBase();
  const outArg = args.filter((arg, i) => !arg.startsWith('--') && args[i - 1] !== '--base')[0];
  const out = resolve(outArg ?? join(ROOT, 'site'));

  let pages = 0;
  for (const file of htmlFiles(out)) {
    const html = readFileSync(file, 'utf8');
    const next = injectRuntime(rewriteHtml(html, base), base);
    if (next !== html) { writeFileSync(file, next, 'utf8'); pages++; }
  }

  if (base !== '/') writeFileSync(join(out, RUNTIME_FILE), runtimeSource(base), 'utf8');

  const missing = [];
  let scripts = 0;
  for (const { file, literal } of JS_PATCHES) {
    const path = join(out, file);
    if (!existsSync(path)) { missing.push(`${file} (file not found)`); continue; }
    const result = patchJs(readFileSync(path, 'utf8'), file, literal);
    if (!result) { missing.push(`${file}: "${literal}"`); continue; }
    if (result.changed) { writeFileSync(path, result.source, 'utf8'); scripts++; }
  }

  console.log(`pages_base: base ${base}, rewrote ${pages} page(s), patched ${scripts} script(s)`);
  if (missing.length) {
    console.error(`pages_base: upstream changed a link builder; update JS_PATCHES:\n  ${missing.join('\n  ')}`);
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
