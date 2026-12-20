# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Where work goes — always this fork

This checkout is **`yennanliu/ai-engineering-from-scratch`**, a fork of `rohitg00/ai-engineering-from-scratch`.

**ALWAYS make PRs in <https://github.com/yennanliu/ai-engineering-from-scratch>.** Branch, open
pull requests, and merge inside this fork. Every PR, including an upstream sync, targets
`yennanliu/ai-engineering-from-scratch` → its own `main`
(<https://github.com/yennanliu/ai-engineering-from-scratch/pulls>). `rohitg00/…` is a read-only
source: fetch from the `upstream` remote, never push to it or open a PR against it, unless the user
explicitly asks to contribute upstream.

Syncing from upstream means: branch `sync/upstream-YYYY-MM` from `main`, merge `upstream/main`,
repair the fork layers, push to `origin`, and open the PR in this fork. `docs/fork-sync.md` is the
runbook.

**Every change lands through a PR in this fork — not a direct push to `main`.** Work on a branch,
push the branch, and open the PR against this fork's `main`.

**Create the PR yourself, as `yennanliu`.** `gh`'s active account is `jerryliu7777`, which is
read-only here, so a plain `gh pr create` fails with `must be a collaborator`. The owner account
`yennanliu` is also logged in to `gh`, so pass its token for the one call without switching accounts:

```bash
git push -u origin <branch>
GH_TOKEN=$(gh auth token --user yennanliu) gh pr create \
  --repo yennanliu/ai-engineering-from-scratch --base main --head <branch> \
  --title "…" --body-file <file>
```

Always pass `--repo yennanliu/ai-engineering-from-scratch`. Without it, `gh` may offer `rohitg00`
as the base. Use the same `GH_TOKEN=…` prefix for other write calls on this fork's PRs (comment,
merge, close). The compare link is the fallback only if that token is missing:
`https://github.com/yennanliu/ai-engineering-from-scratch/compare/main...<branch>?expand=1`.

Three things go wrong when a PR is aimed upstream instead:

- Upstream deploys via Vercel, which refuses to build previews for forks — every fork PR gets a
  permanent red `Vercel — Authorization required to deploy.` that only the upstream owner can clear.
- The diff picks up fork-only files upstream has no use for, and "cleaning up" that diff means
  deleting them — which then **breaks this fork when the branch is merged back into `main`**.
- Review happens on someone else's schedule for a change that only needs to land here.

Fork-only files that must survive every merge into `main` (upstream does not have them, so never
delete them to tidy an upstream diff):

| File | Deleting it breaks |
|---|---|
| `.github/workflows/pages.yml` | the entire GitHub Pages deployment |
| `scripts/pages_aliases.mjs` | `/catalog`, `/glossary`, `/path`, `/roadmap`, `/about` clean URLs |
| `scripts/pages_base.mjs` (+ test) | every root-relative link on Pages: favicons, `/learn/…`, `/phase/…`, header menu links (they would escape the `/<repo>/` base path and 404) |
| `scripts/pages_i18n.mjs` (+ test), `site/i18n-pages/` | the zh-Hant dictionary and language toggle on every page `pages.yml` builds, and per-page string tables (e.g. `learning-paths`) |
| `scripts/pages_mirror.mjs` (+ test) | the Pages copy's `noindex` meta, sitemap removal and "About this edition" note; without it the fork competes with upstream in search |
| `.gitignore` alias-stub block | leaves generated redirect stubs untracked-but-dirty |
| `CLAUDE.md` | this file |
| `docs/fork-sync.md` | the upstream-sync runbook and the per-sync log — read it before syncing, append to it after |
| `docs/zh-translation-gap.md` | the zh-Hant gap list and improvement backlog |
| `docs/zh-translation-plan.md` | how to close those gaps step by step, and how to review and validate each PR |
| `docs/site-review.md`, `docs/site-review.zh-TW.md` | the site review backlog (ids `C*`, `S*`, `K*`) that follow-up PRs cite; keep the two languages in step |
| `TRANSLATION-STYLE.md` | the zh-Hant style guide every translation follows |
| `scripts/fork_report.py` (+ test), `.github/workflows/fork-report.yml` | the weekly report of upstream lag, zh-Hant drift, the last Pages deploy, and the curriculum counts this file no longer hard-codes |
| `scripts/i18n_glossary_source.json` | the glossary guard: the English each zh glossary definition was translated from. `i18n_curriculum.py --check` (in `fork-tooling.yml`) fails when upstream rewrites one; retranslate, then `--record` |
| `scripts/check-local.sh` | the one-command local run of the runbook's step 4 (audit, site and script tests, zh gates) that skips tests whose toolchain is missing and works around a broken `python3` shim |
| `scripts/zh_drift.py`, `scripts/zh_terms.py` (+ tests) | the drift report and the Taiwan-terminology CI gate in `fork-tooling.yml` |
| `.claude/commands/translate-zh.md` + its `.gitignore` exception | `/translate-zh`, the agent workflow for translating, syncing and reviewing zh lessons. Keep fork-only skills out of `.claude/skills/`: `site/test_skills_page.js` requires that folder to mirror upstream's public `skills/` catalog exactly |

Upstream files that carry a fork edit. Expect them in sync conflicts and keep the fork's side:

| File | Fork edit |
|---|---|
| `.github/workflows/interviews.yml` | Skips "PR leaves the generated READMEs to main" on `sync/upstream-*` branches: a sync brings in upstream's already-generated `interviews/**/README.md`. Name sync branches `sync/upstream-YYYY-MM`. |
| `.github/workflows/landscape.yml` | Skips "Check stars for added or changed entries" on `sync/upstream-*` branches: it re-checks upstream's own entries against live GitHub stars, which drift (2026-12: `genmoai/mochi` went private, `getkimchi/kimchi` fell under 2,500). |
| `.github/workflows/translate.yml` | Push trigger guarded to upstream only; this fork does not use the `translations` branch. |
| `.github/workflows/build-book.yml` | Also builds the zh-Hant edition. |
| `.github/workflows/cheatsheets-generate.yml`, `practice-generate.yml` | **Deleted on purpose**: they spend an Anthropic API key to author upstream content, which this fork receives by syncing. A modify/delete conflict on either resolves with `git rm`. `interviews-generate.yml` and `translate.yml` stay because upstream tests read them; both are inert here. |

`.github/workflows/pages.yml` (fork-only) mirrors `vercel.json`'s `buildCommand` minus its two
Vercel-only steps (`fetch-translation-coverage`, inside `site/prebuild.js`, and `clean-urls`). When a
sync changes that `buildCommand`, update `pages.yml` to match. Upstream links lessons as
`/learn/<phase>/<lesson>`; `scripts/pages_aliases.mjs` writes one stub per lesson for that.
Upstream also links root-relative everywhere, so `scripts/pages_base.mjs` runs last in the Pages
build: it prefixes the base path in every built HTML file, patches the link builders listed in its
`JS_PATCHES` (`progress.js`, `projects.js`), loads `pages-base.js` to fix links rendered at runtime,
and drops Vercel Analytics. A test fails if upstream changes a line `JS_PATCHES` rewrites.

Before merging any branch into `main`, check that it deletes nothing:
`git diff --diff-filter=D --name-only main..<branch>` must come back empty (once `main` no
longer has the two deleted generator workflows above, a sync that re-adds them is the thing to
catch, not a deletion). On a sync branch, a path may appear only if upstream deleted it too:
`git log -1 --diff-filter=D upstream/main -- <path>` names the upstream commit.

## What this repo is

A curriculum, not an application. Over 500 lessons across 20 phases (`phases/00-…` → `phases/19-…`),
plus a static website (`site/`) and an EPUB/PDF book pipeline (`book/`) that are both **generated
from the markdown**. The lessons are the product; the tooling exists to keep them coherent.

Counts change with every upstream sync, so this file states none it could get wrong. For the current
ones (lessons, quizzes, zh coverage, tests, `main.*` per language, figures, outputs):

```bash
python3 scripts/fork_report.py --counts        # table; --json for scripts
python3 scripts/fork_report.py                 # plus upstream lag and zh-Hant drift
```

The weekly `fork-report.yml` workflow runs the full report and posts it to the job summary (and to a
tracking issue, once Issues is enabled on the fork).

`AGENTS.md` is the authoritative contributor contract (hard rules, dependency allowlist, PR flow,
conflict-resolution recipes). Read it before opening a PR. Two of its claims have drifted from the
filesystem: its lesson count is out of date, and it asks for "5+ unit tests minimum" per lesson
while most lessons have none (see *Running tests*).

## Commands

```bash
# Everything below plus the zh gates, in one run; skips what this machine can't run
scripts/check-local.sh                         # sections: audit site scripts gates; --tools

# Blocking CI gate — run before any PR touching phases/
python3 scripts/audit_lessons.py               # add --phase N to scope, --json for a report

# Website: README/ROADMAP/glossary -> site/data.js
node site/build.js                             # git diff site/data.js should show only a timestamp
                                               # change if your markdown edit was structural-safe

# Count drift (advisory on PRs; main self-heals on merge)
python3 scripts/build_catalog.py               # writes gitignored catalog.json (filesystem truth)
python3 scripts/check_readme_counts.py [--fix]

# Python smoke check across the curriculum (syntax-only by default)
python3 scripts/lesson_run.py --phase 14
python3 scripts/lesson_run.py --execute --strict   # actually runs, 10s timeout per file

# External-link validation (7-day cache in .link-cache.json)
python3 scripts/link_check.py --path README.md --strict

# Book volumes (needs pandoc; --pdf needs xelatex)
python3 scripts/build_book.py --assemble-only

# Scaffolding
scripts/scaffold-lesson.sh <phase-dir> <lesson-slug> ["Title"]
python3 scripts/install_skills.py <target_dir> --type skill --phase 14
```

### Running one lesson's code

```bash
cd phases/NN-phase/MM-lesson/code
python3 main.py                                # must exit 0, self-terminating, no stdin loops
npx tsx main.ts                                # TypeScript
rustc --edition 2021 main.rs -o /tmp/m && /tmp/m   # Rust: single file, stdlib only
julia main.jl                                  # Julia
```

Most lessons are Python; many also ship a TypeScript port, and some Rust, Julia or Go
(`fork_report.py --counts` gives the spread).

### Running tests

Tests exist in a minority of lesson dirs, mostly in phases 13, 14 and 19, as
`code/tests/test_*.py` and/or `code/ts/tests/*.test.ts`. The rest ship no tests, so
`audit_lessons.py` doesn't require them; `lesson_run.py` is the only automated check on their code.

```bash
cd phases/19-capstone-projects/20-agent-harness-loop-contract/code
python3 -m unittest discover tests -v          # all tests for the lesson
python3 -m unittest tests.test_loop -v         # one file
python3 -m unittest tests.test_loop.TestHarnessLoop.test_budget   # one test

cd phases/19-capstone-projects/09-code-migration-agent/code/ts
npx tsx --test tests/cost.test.ts              # one TS test file
```

Python test files `sys.path.insert` their parent `code/` dir, so run them from `code/`, not from
the repo root.

## Architecture: markdown is a build input

The single most important thing to internalize — three prose files are **parsed by machines**, so
a cosmetic edit can silently break the website:

```
README.md  ──┐
ROADMAP.md ──┼─> site/build.js ─> site/data.js ─> site/*.html (client-side render)
glossary/    │
  terms.md ──┘

phases/**/ ──> scripts/build_catalog.py ─> catalog.json (gitignored, filesystem truth)
                                              └─> check_readme_counts.py pins README's
                                                  hardcoded counts to catalog totals
```

Parser contracts that must stay intact (see `CONTRIBUTING.md` for the full list):

- **README lesson rows** must be markdown links: `| 01 | [Title](phases/14-agent-engineering/01-the-agent-loop/) | Build | Python |`.
  `site/build.js` derives every lesson URL from that link. Plain-text rows vanish from the site.
  Diagnostic: `grep -c 'tree/main/phases/NN-' site/data.js` returning 0 means Phase NN's rows lost
  their links.
- **ROADMAP status glyphs** (`✅` `🚧` `⬚`) are matched literally on phase headers and lesson rows.
  Never replace them with words.
- **Phase headers** in either `### Phase N: Name \`X lessons\`` or the `<details><summary>` form.
- Lesson table column shape `| # | Lesson | Type | Lang |` (capstones use `| # | Project | Combines | Lang |`).

`site/lesson.html` fetches `docs/en.md` and `quiz.json` at runtime from `raw.githubusercontent.com`,
so lesson prose ships without a site rebuild — but only for lessons the README already links.

### Translations (`site/i18n.js`)

`site/i18n.js` translates by **English source string**, not by key: `site/i18n.zh-Hant.js` maps
`'Contents' → '目錄'`. A `TreeWalker` pass plus a `MutationObserver` covers static HTML *and*
whatever `app.js` / `catalog.html` render from `data.js`, so **no page markup or renderer needs
touching to add a language** — only a dictionary and a `<script>` tag. A missing entry falls back to
English, which is what makes partial translation safe.

Two traps this design has already hit, both guarded in `translateText`:

- Never assign `nodeValue`/attributes unless the value actually changes. Writing an identical value
  still queues a mutation record, so any term that is the same in both languages (`PPO`, `StyleGAN`)
  becomes an infinite observer loop that hangs the page.
- Skip-tag membership must be exact. `'script,style,pre,code,…'.indexOf(tag)` matches `<p>` inside
  `"pre"` and `<a>` inside `"textarea"`, silently dropping those subtrees.

The curriculum entries (phase names/descriptions, every lesson title, the glossary terms) are
generated by `python3 scripts/i18n_curriculum.py`, which reads the English side straight out of
`site/data.js` so a key can never drift from what the site renders, asserts the per-phase lesson
count, and is idempotent. The hand-written UI section above the generated marker is edited directly.

Lesson bodies are per-lesson files: `lesson.html` prefers `docs/zh.md` when the reader is in Chinese
and falls back to `docs/en.md` per lesson, so translated lessons light up as they land (the
`docs/<lang>.md` convention `CONTRIBUTING.md` already documents). Language resolution is
`?lang=` > `localStorage` > `navigator.language`; the toggle is injected next to `#themeToggle`.

### Translating a lesson body

`lesson.html` fetches lesson markdown at runtime from
`raw.githubusercontent.com/<repo>/<ref>/…`, where `<repo>` comes from `window.__AIFS_REPO` in the
generated `build-meta.js`. `build.js` resolves it from `GITHUB_REPOSITORY` (set by Actions), else the
`origin` remote, else upstream. **This is why a fork's own lesson edits are visible at all** — before
it existed the slug was hardcoded to `rohitg00`, so any `docs/zh.md` added here was fetched from
upstream, never found, and silently fell back to English.

When adding a `docs/zh.md`, mirror the English file's structure exactly — same headings (they build
the on-page TOC), same fenced blocks, same links and image paths. Two things must stay **verbatim**
or the page loses functionality:

- ```` ```figure ```` fences and the widget name inside them — that string is what
  `lesson-figures.js` mounts an interactive widget onto.
- Code blocks: they mirror `code/main.*`, so translating them would let the prose drift from the
  code the lesson actually ships.

ASCII diagrams inside fences stay English too: CJK glyphs are double-width and would break the
alignment. Verify parity before committing — heading count, fence count, figure names, links and
image paths should all match `en.md`.

`docs/zh.md` is invisible to the rest of the toolchain: `audit_lessons.py` only checks `en.md`, and
`build.js` extracts summaries and keywords from `en.md` only. Only the fork's own scripts read it:
`i18n_status.py --verify` (structure), `zh_terms.py` (house terms), and `zh_drift.py` (English
changes not yet ported, which `--verify` cannot see). Use `/translate-zh` (`.claude/commands/translate-zh.md`), which follows
`TRANSLATION-STYLE.md`.

### Site JS layout

Plain script tags, no bundler, no framework. `data.js` (generated) + `progress.js` (localStorage) +
`header.js` + `cmdpalette.js` on every page. Lesson pages additionally load `figures.js`,
`lesson-figures.js`, and a dozen `figures-<topic>.js` registries. A fenced block in `docs/en.md`:

````
```figure
kv-cache
```
````

renders as `<div class="lesson-figure" data-figure="kv-cache">`, hydrated by `lesson-figures.js`.
Hundreds of such fences exist. Adding a new figure name means registering it in the matching
`figures-<topic>.js` and confirming that file is script-tagged in `site/lesson.html`.

## Lesson directory contract

```
phases/NN-phase-slug/MM-lesson-slug/
├── docs/en.md      # required; H1 + hook + Type/Languages/Prerequisites/Time + Learning Objectives
├── code/           # required, non-empty; main.py / main.ts / main.rs / main.jl
├── quiz.json       # most lessons have one
├── outputs/        # skill-*.md / prompt-*.md / agent-*.md artifacts
├── notebook/       # often just .gitkeep
└── assets/         # SVG diagrams
```

`docs/en.md`'s `**Languages:**` field must match the `main.*` files actually present in `code/`.

`audit_lessons.py` enforces rules **L001–L010**: dir naming, `docs/en.md` presence/UTF-8/min-200-bytes/H1,
non-empty `code/`, `quiz.json` schema, and resolvable internal markdown links. It is currently clean
(0 issues) — keep it that way.

**quiz.json is schema-fragile.** Exactly 6 questions (1 `pre`, 3 `check`, 2 `post`), keys
`stage`/`question`/`options`/`correct`/`explanation`, `correct` zero-indexed, 2–6 options. The legacy
`q`/`choices`/`answer` shape crashes the site renderer silently.

## Generated files

| File | Status |
|---|---|
| `site/data.js` | **committed**, but rebuilt and auto-committed by CI on push to main — don't hand-edit |
| `catalog.json` | gitignored, built on demand |
| `site/sitemap.xml`, `site/llms.txt`, `site/build-meta.js` | gitignored, regenerated per Vercel deploy |
| `README.md` counts | auto-fixed by CI on push to main (badges, prose totals) |
| `book/_build/`, `dist/book/` | gitignored |
| `package-lock.json` | never tracked |

You still own by hand: README lesson-link rows, ROADMAP status rows, `glossary/terms.md` entries for
terms used by more than one lesson, and `CHANGELOG.md`.

## Dependencies (stdlib-first)

Python: `numpy`, `torch`, `h5py`, `zstandard`, `safetensors`, stdlib. TypeScript: `hono`, `zod`, `ws`,
`@hono/node-server`, Node 20+ stdlib. Rust: stdlib only. Julia: `Random`, `Statistics`,
`LinearAlgebra`, `Printf`. Scripts in `scripts/` are stdlib-only Python 3.10+ (no `requests`).
`requirements.txt` is the learner-facing superset, not the allowlist for new lesson code.

If a suggestion needs a banned dep, decline it with "stays stdlib-first for educational clarity."

## Conventions

- **One commit per lesson directory.** A 10-lesson PR has 10 commits. Subject ≤72 chars:
  `feat(phase-NN/MM): <slug>`. Bug fixes name the actual defect —
  e.g. `fix(phase-02/15): forecast fed the lag vector in reverse order`.
- Mermaid or SVG for diagrams; no ASCII/Unicode box-drawing in lesson docs.
- Every fenced code block carries a language tag.
- **No comments inside lesson code** — explanation lives in `docs/en.md`. The exception is the
  required 4–6 line header comment citing the lesson's `docs/en.md` path and any RFC/spec/paper.
- Build from scratch first, framework second ("Build It / Use It"). Original implementations only;
  cite RFCs, specs, and papers, never other curriculum repos.
- Prose style: direct, no filler, no decorative emoji in headings (the Lang-column emoji flags are
  the one exception because the parser maps them).
- A `# requires: pkg1, pkg2` first-line comment makes `lesson_run.py --execute` skip a heavy lesson.
  No lesson uses it yet; it's available when adding one that needs torch or an API key.

## Local skills

`.claude/skills/check-understanding/` and `.claude/skills/find-your-level/` ship with the repo
(tracked despite `.claude/` being in `.gitignore`) — a phase quiz and a placement quiz that read
the curriculum's own `quiz.json` files.
