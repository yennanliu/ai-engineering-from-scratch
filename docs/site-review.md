# Site review: what to fix, improve and add

Reviewed 2026-12-20 at `a2bfef28c` (just after the 2026-12 upstream sync, #51). Covers this fork's
site at <https://yennj12.js.org/ai-engineering-from-scratch/>, its content, its structure, and its
code and CI/CD. 繁體中文版：[site-review.zh-TW.md](site-review.zh-TW.md).

This file is fork-only. Each item has an id so a PR can cite it (`fixes C2`). Priority: **P1** is
broken for readers today, **P2** is a clear gap, **P3** is polish.

## Summary

| Area | P1 | P2 | P3 |
|---|---|---|---|
| Content | 2 | 4 | 2 |
| Structure | 2 | 3 | 2 |
| Code and CI/CD | 0 | 7 | 3 |

Do these five first:

1. **S1**: root-relative links 404 on the published site.
2. **C1**: 348 translated lessons no longer match the English.
3. **C2**: 51 glossary definitions show old Chinese under new English keys.
4. **S2**: the fork's pages tell search engines they are upstream's.
5. **K2**: nothing tells us when upstream moves or when translations drift.

## 1. Content

| Id | P | Finding | Evidence | Suggested fix |
|---|---|---|---|---|
| C1 | P1 | zh lesson bodies lag the English. | `python3 scripts/zh_drift.py --kind content` reports 348 `zh.md` files, 396 hunks. | Port by phase with `/translate-zh`, one PR per phase or phase group, as the `i18n/zh-sync-phase-*` PRs did. Start with phases 13, 14 and 19, which upstream rewrites most. |
| C2 | P1 | Glossary definitions are stale in zh. | The 2026-12 sync changed 51 English definitions. `i18n_curriculum.py` kept the old zh text under the new keys, so the page reads fine but says something the English no longer says. | Retranslate the 51 entries. Then make `i18n_curriculum.py` fail, or list them, when an English definition changes and its zh does not. |
| C3 | P2 | 31 lessons have no zh body. | `i18n_status.py`: 511 of 542. Missing: phase 14 (12), phase 13 (14), phase 02 (3), phase 00 (1), phase 17 (1). | Translate them. `i18n_status.py --next 5` gives the order. |
| C4 | P2 | 31 quizzes have no zh version. | 392 `quiz.json`, 361 `quiz.zh.json`. | Translate alongside C3: all 31 are the lessons that also lack `zh.md`. |
| C5 | P2 | Everything outside `phases/` is English-only. | No zh file under `certifications/` (1,895 files), `interviews/` (943), `practice/` (711), `cheatsheets/` (314), `compare/` (201), `manuals/`, `projects/`. A zh reader leaves a translated lesson and lands on English pages. | Decide scope first. Suggested order by reader value: interviews, cheatsheets, then certifications. Until then, show a short "English only" note on those pages in zh mode. |
| C6 | P2 | Only one site page has its own zh string table. | `site/i18n-pages/` holds `learning-paths` only; the site has 27 HTML pages. The shared dictionary covers menus and curriculum names, not page prose. | Add tables for `index`, `catalog`, `how-to-learn` and `about` first (highest traffic). |
| C7 | P3 | 150 lessons have no quiz at all. | Phases 06–10, 12, 13, 15 and 16 (for example phase 12: 25, phase 16: 23). This is upstream content. | Leave to upstream, or contribute quizzes upstream so the fork receives them by syncing. Do not author them fork-only: they would conflict when upstream adds its own. |
| C8 | P3 | Six capstone quizzes have empty explanations. | `phases/19-capstone-projects/82`–`87` have `"explanation": ""` in English and zh. | Report upstream. |

The zh terminology check also reports 1,653 warn-tier terms (`zh_terms.py`). They do not block CI.
Clear them inside the C1 PRs rather than in a separate sweep, so each lesson is touched once.

## 2. Structure

| Id | P | Finding | Evidence | Suggested fix |
|---|---|---|---|---|
| S1 | P1 | Root-relative links escape the `/ai-engineering-from-scratch/` base path. | 149 `href="/…"` across all 27 pages: 81 favicon and touch-icon links, 20 `/phase/…`, 10 `/learn/…`, 6 `/glossary/…`, 5 `/how-to/…`. `https://yennj12.js.org/learn/agent-engineering/the-agent-loop` and `https://yennj12.js.org/favicon.svg` both return 404. The same links work under the base path. | Extend the Pages post-build step (`pages_aliases.mjs` or `pages_i18n.mjs`) to rewrite `href="/x"` and `src="/x"` to the base path in every built HTML file, and add a test that the built site has none left. This replaces the one-off `progress.js` rewrite added in #51. Do not edit upstream's templates. |
| S2 | P1 | The site tells search engines the fork is upstream. | `<link rel="canonical">`, the sitemap and Open Graph tags use `https://aiengineeringfromscratch.com`; 42 site files hard-code that origin. Pages builds a `sitemap.xml` full of upstream URLs. | Pick one: (a) keep the canonical pointing upstream and add `noindex` to the fork, which is honest for a mirror, or (b) make `ORIGIN` configurable from an env var and index only the zh-Hant pages with `hreflang`. Decide before doing SEO work. |
| S3 | P2 | "Report" and "Edit" links send fork readers to upstream's issue tracker. | 53 site files reference `rohitg00`; `index.html` has 18 such links, including the footer's bug-report link. A zh translation bug gets filed upstream, where nobody can fix it. | In the post-build step, point issue links at this fork when the page is in zh mode, or add a second "Report a translation issue" link. |
| S4 | P2 | Vercel Analytics loads on GitHub Pages. | 9 pages include `va.vercel-scripts.com/v1/script.js`. On Pages it collects nothing. | Strip the tag in the post-build step. Add privacy-friendly analytics only if you want traffic numbers. |
| S5 | P2 | The zh toggle has no URL of its own on most pages. | Language resolves from `?lang=`, then `localStorage`, then the browser. `index.html` has no `hreflang`; `lesson.html` has two. | After S2, emit `hreflang` pairs for pages that have zh content. |
| S6 | P3 | Clean-URL stubs are redirects, so the address bar changes. | 2,318 stubs, each a meta refresh to a `.html` file. | Acceptable. Revisit only if moving off GitHub Pages or adding a custom domain (which would also remove S1). |
| S7 | P3 | No reader-facing page explains what this fork is. | The site looks identical to upstream apart from the language toggle. | Add a short "About this edition" note in zh: maintained fork, synced monthly, where to report translation problems. |

## 3. Code and CI/CD

| Id | P | Finding | Evidence | Suggested fix |
|---|---|---|---|---|
| K1 | P2 | A failed deploy goes unnoticed. | Run `42730839622` (2026-11-10): the build passed, then `deploy-pages` ended with "Deployment cancelled" six seconds after creating the deployment. The log does not say why. The site stayed on the old version until someone ran `workflow_dispatch` by hand. Nothing retried and nothing alerted. The deploy after #51 succeeded. | Retry the deploy step once in `pages.yml`, and have the weekly job in K2 flag a `main` whose latest `pages` run is not green. |
| K2 | P2 | No scheduled jobs. | No workflow has a `schedule:` trigger. Upstream moved 169 commits in six weeks and the fork found out by hand. | Add a weekly workflow that reports commits behind `upstream/main`, `zh_drift.py` counts and `i18n_status.py` coverage in the job summary, and opens or updates one tracking issue. |
| K3 | P2 | The Pages build patches upstream JavaScript by string match. | `pages_aliases.mjs` replaces the literal `return '/learn/' +` in `progress.js`. A test fails if the line changes, which is the only guard. `tts.js` builds the same path and is not patched. | Superseded by S1's general rewrite for HTML. For JS, set a single `window.__AIFS_BASE` in `build-meta.js` and offer upstream a patch that reads it. |
| K4 | P2 | Action pinning is mixed. | `actions/checkout` is pinned to a commit in 19 places and to `@v4` in 8; `setup-node` and `setup-python` likewise. Node is 24 in 13 jobs, 22 in 3 and 20 in 1. No `dependabot.yml`. | Pin the fork-only workflows (`pages.yml`, `fork-tooling.yml`) to commits like upstream does, align Node to 24, and add Dependabot for `github-actions`. |
| K5 | P2 | Four workflows have no timeout and four have no concurrency group. | No `timeout-minutes`: `build-book`, `curriculum`, `fork-tooling`, `pages`. No `concurrency`: `build-book`, `curriculum`, `fork-tooling`, `projects`. | Add both to the two fork-only workflows. Leave upstream's files alone to avoid sync conflicts. |
| K6 | P2 | CI installs dependencies from scratch every run. | Only 3 of 14 workflows use a cache. `pages.yml` runs `npm install` with no lockfile (the repo never tracks one). | Cache `~/.npm` keyed on `package.json` in `pages.yml`. |
| K7 | P2 | Fork docs carry stale numbers. | `CLAUDE.md` says 503 lessons (now 542), 338 quizzes (392), tests in 59 dirs all in phase 19 (109 dirs across 7 phases), and 435/23/16/9 `main.*` files (474 py, 373 ts, 45 rs, 34 jl, 16 go). | Update `CLAUDE.md`. Better, add a `--counts` mode to a fork script and have `fork-tooling.yml` fail when the doc disagrees. |
| K8 | P3 | Local setup is undocumented and fragile. | `package.json` has no `scripts`. Site tests shell out to `python3`, `rustc` and `go`. There is no lint or format config. | Add a `scripts/check-local.sh` (or npm scripts) that runs the runbook's step 4 and prints which toolchains are missing instead of failing. |
| K9 | P3 | `lesson.html` is one 293 KB, 7,239-line file with 23 script tags; `data.js` is 1.2 MB on every page. | `wc` on `site/`. | Upstream's to fix. The fork's zh logic lives inside this file and conflicts on each sync; moving it to its own `lesson-i18n.js` would shrink the conflict surface. |
| K10 | P3 | PRs get no preview. | `pages.yml` builds on PRs but uploads nothing. | Upload the built `site/` as a workflow artifact on PRs so a reviewer can open it locally. |

## Suggested order of work

| PR | Items | Size |
|---|---|---|
| 1 | K1, K4, K5, K6 (fork workflows only) | small |
| 2 | S1, K3, S4 (one post-build rewrite, with tests) | medium |
| 3 | C2, then the guard in `i18n_curriculum.py` | small |
| 4 | K2 (weekly report) and K7 (counts) | small |
| 5 onward | C1 by phase, then C3 and C4 | large, many PRs |
| Later | S2 decision, then S3, S5, S7, C5, C6 | needs a decision first |

## How the numbers were measured

```bash
python3 scripts/i18n_status.py                      # C3
python3 scripts/zh_drift.py --kind content          # C1
find phases -name quiz.json | wc -l                 # C4, C7
grep -oh 'href="/[a-z][^"]*"' site/*.html | wc -l   # S1
grep -l 'va.vercel-scripts' site/*.html | wc -l     # S4
grep -L 'timeout-minutes' .github/workflows/*.yml   # K5
```

Not measured here: page speed, accessibility (contrast, keyboard paths, screen-reader labels in zh)
and mobile layout. Each needs a browser audit and should get its own review.
