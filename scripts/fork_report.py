#!/usr/bin/env python3
"""Report the fork's state: curriculum counts, upstream lag and zh-Hant drift. Fork-only.

Every number here is recomputed from the filesystem and git, so nothing in it
can go stale the way hand-typed counts in CLAUDE.md did (site review K7). The
weekly fork-report.yml workflow posts the markdown to a tracking issue (K2).

Usage:
    python3 scripts/fork_report.py --counts        # curriculum counts only, as a table
    python3 scripts/fork_report.py                 # full markdown report
    python3 scripts/fork_report.py --json          # the same data, machine-readable

The upstream section needs an `upstream` remote that has been fetched; the
drift section needs full git history. Either is reported as unavailable
rather than failing.

Stdlib only. Python 3.10+.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LANGS = ("py", "ts", "rs", "jl", "go")


def lesson_dirs(root: Path) -> list[Path]:
    return sorted(p.parent.parent for p in root.glob("phases/*/*/docs/en.md"))


def counts(root: Path = ROOT) -> dict:
    lessons = lesson_dirs(root)
    out = {
        "phases": len({p.parent.name for p in lessons}),
        "lessons": len(lessons),
        "quiz": sum((p / "quiz.json").exists() for p in lessons),
        "quiz_zh": sum((p / "quiz.zh.json").exists() for p in lessons),
        "docs_zh": sum((p / "docs" / "zh.md").exists() for p in lessons),
        "tested": sum(
            (p / "code" / "tests").is_dir() or (p / "code" / "ts" / "tests").is_dir()
            for p in lessons
        ),
        "figures": sum(
            len(re.findall(r"^```figure\s*$", (p / "docs" / "en.md").read_text(encoding="utf-8"), re.M))
            for p in lessons
        ),
        "outputs": sum(
            1 for p in lessons for f in (p / "outputs").glob("*.md")
            if re.match(r"(skill|prompt|agent)-", f.name)
        ),
    }
    out["tested_phases"] = len({
        p.parent.name for p in lessons
        if (p / "code" / "tests").is_dir() or (p / "code" / "ts" / "tests").is_dir()
    })
    for ext in LANGS:
        out[f"main_{ext}"] = sum(1 for p in lessons if (p / "code" / f"main.{ext}").exists())
    return out


def git(*args: str, root: Path = ROOT) -> str | None:
    try:
        return subprocess.run(["git", *args], cwd=root, capture_output=True, text=True,
                              check=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return None


def upstream(root: Path = ROOT) -> dict | None:
    if git("rev-parse", "--verify", "--quiet", "upstream/main", root=root) is None:
        return None
    behind = git("rev-list", "--count", "--first-parent", "HEAD..upstream/main", root=root)
    last = git("log", "-1", "--format=%h %cs %s", "upstream/main", root=root)
    return {"behind": int(behind or 0), "upstream_head": last}


def run_json(*cmd: str, root: Path = ROOT):
    try:
        out = subprocess.run([sys.executable, *cmd, "--json"], cwd=root, capture_output=True,
                             text=True, check=True).stdout
        return json.loads(out)
    except (OSError, subprocess.CalledProcessError, json.JSONDecodeError):
        return None


def drift(root: Path = ROOT) -> dict | None:
    items = run_json("scripts/zh_drift.py", "--kind", "content", root=root)
    if items is None:
        return None
    by_phase: dict[str, int] = {}
    for item in items:
        phase = item["lesson"].split("/")[1]
        by_phase[phase] = by_phase.get(phase, 0) + 1
    return {"files": len(items), "hunks": sum(i.get("content_hunks", 0) for i in items),
            "by_phase": dict(sorted(by_phase.items()))}


def glossary(root: Path = ROOT) -> str | None:
    script = root / "scripts" / "i18n_curriculum.py"
    # Without --check support the script would regenerate the dictionary instead.
    if not script.exists() or "--check" not in script.read_text(encoding="utf-8"):
        return None
    try:
        proc = subprocess.run([sys.executable, "scripts/i18n_curriculum.py", "--check"], cwd=root,
                              capture_output=True, text=True)
    except OSError:
        return None
    return proc.stdout.strip() or None


def counts_table(c: dict) -> str:
    rows = [
        ("Phases", c["phases"]),
        ("Lessons", c["lessons"]),
        ("Lessons with `quiz.json`", c["quiz"]),
        ("Lessons with `docs/zh.md`", c["docs_zh"]),
        ("Lessons with `quiz.zh.json`", c["quiz_zh"]),
        ("Lessons with tests", f'{c["tested"]} (in {c["tested_phases"]} phases)'),
        ("`main.*` files", ", ".join(f'{c[f"main_{e}"]} {e}' for e in LANGS)),
        ("```` ```figure ```` fences", c["figures"]),
        ("`outputs/` skill, prompt and agent files", c["outputs"]),
    ]
    return "| What | Count |\n|---|---|\n" + "\n".join(f"| {k} | {v} |" for k, v in rows)


def report(root: Path = ROOT) -> tuple[str, dict]:
    data = {"counts": counts(root), "upstream": upstream(root), "drift": drift(root),
            "glossary": glossary(root)}
    c, up, dr, gl = data["counts"], data["upstream"], data["drift"], data["glossary"]
    parts = ["# Fork report", ""]
    parts += ["## Upstream", ""]
    if up is None:
        parts += ["No `upstream/main` ref; fetch the upstream remote to measure the lag.", ""]
    elif up["behind"] == 0:
        parts += [f'Up to date with `upstream/main` ({up["upstream_head"]}).', ""]
    else:
        parts += [f'**{up["behind"]}** upstream merge(s) not yet synced. Upstream head: {up["upstream_head"]}.',
                  "Follow `docs/fork-sync.md` on a `sync/upstream-YYYY-MM` branch.", ""]
    parts += ["## zh-Hant", ""]
    parts += [f'- Lesson bodies: {c["docs_zh"]} of {c["lessons"]}',
              f'- Quizzes: {c["quiz_zh"]} of {c["quiz"]}']
    if dr is None:
        parts += ["- Drift: unavailable (needs full git history)"]
    else:
        parts += [f'- Drift: {dr["files"]} `zh.md` file(s) behind their English, {dr["hunks"]} hunk(s)']
        if dr["by_phase"]:
            parts += ["", "| Phase | Drifted files |", "|---|---|"]
            parts += [f"| `{p}` | {n} |" for p, n in dr["by_phase"].items()]
    if gl:
        parts += ["", "Glossary check:", "", "```text", gl, "```"]
    parts += ["", "## Curriculum counts", "", counts_table(c), ""]
    return "\n".join(parts), data


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--counts", action="store_true", help="curriculum counts only")
    ap.add_argument("--json", action="store_true", help="emit JSON")
    opts = ap.parse_args(argv)
    if opts.counts:
        c = counts()
        print(json.dumps(c, indent=1) if opts.json else counts_table(c))
        return 0
    text, data = report()
    print(json.dumps(data, indent=1) if opts.json else text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
