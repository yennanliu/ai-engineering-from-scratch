#!/usr/bin/env node
/**
 * Mark the GitHub Pages build as a mirror of upstream's site. Fork-only.
 *
 * The built pages carry upstream's canonical links, Open Graph URLs and
 * sitemaps, all pointing at aiengineeringfromscratch.com. Rather than compete
 * with the original in search (docs/site-review.md, S2: decided to be a
 * noindex mirror), this runs after the build and:
 *
 *   1. sets <meta name="robots" content="noindex, follow"> on every page, so
 *      search engines keep the original as the only indexed copy while still
 *      following its links;
 *   2. removes the sitemap*.xml files, which list upstream's URLs only;
 *   3. adds a one-line "About this edition" note at the end of every real
 *      page (S7): what this copy is, where the original lives, and a link that
 *      opens a new translation issue on the fork (S3). Its sentences are
 *      keys in site/i18n.zh-Hant.js, so the note reads in zh-Hant when the
 *      page does.
 *
 * A page that already says noindex (404, playground…) keeps its own tag.
 * Canonical links are left pointing at upstream on purpose: with noindex they
 * name the original as the page to rank. Redirect stubs and pages without
 * header.js (fragments) get the meta tag only. Running it twice changes nothing.
 *
 * Run after the site build: node scripts/pages_mirror.mjs [outDir]   # default: site/
 */

import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export const ROBOTS = '<meta name="robots" content="noindex, follow">';
const ROBOTS_ANY = /\s*<meta\s+name=["']robots["'][^>]*>/gi;
const STUB_MARK = '<title>Redirecting…</title>';
const HEADER = /<script\b[^>]*\bsrc="[^"]*header\.js(?:\?[^"]*)?"/i;

export const ORIGINAL = 'https://aiengineeringfromscratch.com/';
export const FORK = 'https://github.com/yennanliu/ai-engineering-from-scratch';
// Issues are on for the fork (2026-12-20), so fixes go straight to a new issue.
export const FIXES = `${FORK}/issues/new?labels=translation&title=${encodeURIComponent('[zh-Hant] ')}`;
// Each sentence is its own text node, so i18n.js can translate it by key.
export const NOTE_STRINGS = {
  about: 'About this edition:',
  body: 'a community copy of AI Engineering from Scratch with Traditional Chinese translations, synced from the original every month.',
  original: 'Original site',
  fixes: 'Translation fixes',
};
export const NOTE_MARK = 'data-fork-edition';
export const NOTE = `<aside ${NOTE_MARK} style="max-width:72rem;margin:2rem auto 1rem;padding:0 1.25rem;font-size:.8125rem;opacity:.75;line-height:1.6">`
  + `<strong>${NOTE_STRINGS.about}</strong> <span>${NOTE_STRINGS.body}</span> `
  + `<a href="${ORIGINAL}" rel="noopener">${NOTE_STRINGS.original}</a> · `
  + `<a href="${FIXES}" rel="noopener">${NOTE_STRINGS.fixes}</a></aside>`;

export function markPage(html) {
  let out = html;
  const robots = out.match(ROBOTS_ANY) || [];
  if (!robots.some((tag) => /noindex/i.test(tag))) {
    out = out.replace(ROBOTS_ANY, '');
    if (/<head\b[^>]*>/i.test(out)) out = out.replace(/<head\b[^>]*>/i, (head) => `${head}\n  ${ROBOTS}`);
    else out = out.replace(/<meta charset="utf-8">/i, (meta) => `${meta}\n${ROBOTS}`);
  }
  const realPage = !out.includes(STUB_MARK) && HEADER.test(out);
  if (realPage && !out.includes(NOTE_MARK) && /<\/body>/i.test(out)) {
    out = out.replace(/<\/body>(?![\s\S]*<\/body>)/i, `${NOTE}\n</body>`);
  }
  return out;
}

function walk(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : walk(full);
    return [full];
  });
}

function main() {
  const out = resolve(process.argv[2] ?? join(ROOT, 'site'));
  let pages = 0;
  let sitemaps = 0;
  for (const file of walk(out)) {
    const name = file.slice(file.lastIndexOf('/') + 1);
    if (/^sitemap.*\.xml$/.test(name)) { rmSync(file); sitemaps++; continue; }
    if (!name.endsWith('.html')) continue;
    const html = readFileSync(file, 'utf8');
    const next = markPage(html);
    if (next !== html) { writeFileSync(file, next, 'utf8'); pages++; }
  }
  console.log(`pages_mirror: marked ${pages} page(s) noindex, removed ${sitemaps} sitemap(s)`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
