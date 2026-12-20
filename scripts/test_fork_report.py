#!/usr/bin/env python3
"""Tests for scripts/fork_report.py.

The counts replace numbers that used to be typed into CLAUDE.md by hand and
went stale (503 lessons when there were 542). These pin what each count means
against a fixture curriculum.

Run: python3 scripts/test_fork_report.py
"""

from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import fork_report as fr


def lesson(root: Path, phase: str, slug: str, *, quiz=False, zh=False, quiz_zh=False,
           main=("py",), tests=None, figures=0, outputs=()) -> Path:
    d = root / "phases" / phase / slug
    (d / "docs").mkdir(parents=True)
    (d / "docs" / "en.md").write_text("# T\n" + "```figure\nkv-cache\n```\n" * figures, encoding="utf-8")
    if zh:
        (d / "docs" / "zh.md").write_text("# T\n", encoding="utf-8")
    if quiz:
        (d / "quiz.json").write_text("[]", encoding="utf-8")
    if quiz_zh:
        (d / "quiz.zh.json").write_text("[]", encoding="utf-8")
    (d / "code").mkdir()
    for ext in main:
        (d / "code" / f"main.{ext}").write_text("", encoding="utf-8")
    if tests == "py":
        (d / "code" / "tests").mkdir()
    elif tests == "ts":
        (d / "code" / "ts" / "tests").mkdir(parents=True)
    if outputs:
        (d / "outputs").mkdir()
        for name in outputs:
            (d / "outputs" / name).write_text("", encoding="utf-8")
    return d


class CountsTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        lesson(self.root, "00-setup", "01-a", quiz=True, zh=True, quiz_zh=True, tests="py", figures=2,
               outputs=("skill-a.md", "prompt-b.md", "notes.md"))
        lesson(self.root, "00-setup", "02-b", quiz=True, main=("py", "ts"))
        lesson(self.root, "19-capstone", "01-c", main=("rs",), tests="ts")
        (self.root / "phases" / "19-capstone" / "README.md").write_text("", encoding="utf-8")
        (self.root / "phases" / "19-capstone" / "02-no-docs" / "code").mkdir(parents=True)

    def test_a_lesson_is_a_directory_with_docs_en_md(self):
        c = fr.counts(self.root)
        self.assertEqual(c["lessons"], 3)
        self.assertEqual(c["phases"], 2)

    def test_translation_and_quiz_counts(self):
        c = fr.counts(self.root)
        self.assertEqual((c["quiz"], c["docs_zh"], c["quiz_zh"]), (2, 1, 1))

    def test_python_and_typescript_test_dirs_both_count(self):
        c = fr.counts(self.root)
        self.assertEqual(c["tested"], 2)
        self.assertEqual(c["tested_phases"], 2)

    def test_main_files_by_language(self):
        c = fr.counts(self.root)
        self.assertEqual((c["main_py"], c["main_ts"], c["main_rs"], c["main_jl"], c["main_go"]),
                         (2, 1, 1, 0, 0))

    def test_figures_and_output_artifacts(self):
        c = fr.counts(self.root)
        self.assertEqual(c["figures"], 2)
        self.assertEqual(c["outputs"], 2)

    def test_counts_table_lists_every_language(self):
        table = fr.counts_table(fr.counts(self.root))
        self.assertIn("| Lessons | 3 |", table)
        self.assertIn("2 py, 1 ts, 1 rs, 0 jl, 0 go", table)


class ReportTest(unittest.TestCase):
    def run_report(self, upstream=None, drift=None, glossary=None):
        with mock.patch.object(fr, "counts", lambda root: COUNTS), \
             mock.patch.object(fr, "upstream", lambda root: upstream), \
             mock.patch.object(fr, "drift", lambda root: drift), \
             mock.patch.object(fr, "glossary", lambda root: glossary):
            return fr.report()[0]

    def test_unsynced_upstream_says_how_far_behind(self):
        text = self.run_report(upstream={"behind": 7, "upstream_head": "abc 2026-12-27 x"})
        self.assertIn("**7** upstream merge(s) not yet synced", text)
        self.assertIn("docs/fork-sync.md", text)

    def test_missing_upstream_or_history_is_reported_not_raised(self):
        text = self.run_report()
        self.assertIn("No `upstream/main` ref", text)
        self.assertIn("Drift: unavailable", text)

    def test_drift_is_broken_down_by_phase(self):
        text = self.run_report(drift={"files": 3, "hunks": 5, "by_phase": {"14-agent": 2, "19-cap": 1}})
        self.assertIn("3 `zh.md` file(s) behind their English, 5 hunk(s)", text)
        self.assertIn("| `14-agent` | 2 |", text)

    def test_glossary_check_output_is_quoted(self):
        text = self.run_report(glossary="2 glossary term(s) English changed since translation:")
        self.assertIn("English changed since translation", text)


COUNTS = {"phases": 1, "lessons": 1, "quiz": 1, "quiz_zh": 1, "docs_zh": 1, "tested": 0,
          "tested_phases": 0, "figures": 0, "outputs": 0,
          **{f"main_{e}": 0 for e in fr.LANGS}}


class GlossaryTest(unittest.TestCase):
    def test_an_old_generator_without_check_is_never_run(self):
        # Running it would regenerate site/i18n.zh-Hant.js instead of checking.
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "scripts").mkdir()
            (root / "scripts" / "i18n_curriculum.py").write_text("raise SystemExit('ran')\n", encoding="utf-8")
            with mock.patch.object(fr.subprocess, "run") as run:
                self.assertIsNone(fr.glossary(root))
                run.assert_not_called()


if __name__ == "__main__":
    unittest.main(verbosity=2)
