"""Exercise the CI dash check in disposable local repositories."""
# Copyright (C) 2026 Term Organize contributors.
# SPDX-License-Identifier: AGPL-3.0-only

import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


CHECKER = Path(__file__).resolve().with_name("check-dashes.py")
NEW_BRANCH = "0" * 40


class DashCheckTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.repo = self.root / "source"
        self.repo.mkdir()
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.name", "Test")
        self.git("config", "user.email", "test@example.invalid")

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.repo, text=True).strip()

    def commit(self, text, *args):
        (self.repo / "some file").write_text(text, encoding="utf-8")
        self.git("add", "some file")
        self.git("commit", "-qm", "fixture", *args)
        return self.git("rev-parse", "HEAD")

    def clone(self, name):
        destination = self.root / name
        # Local clones normally copy unreachable objects too. Use the Git transport.
        self.git("clone", "-q", "--no-local", str(self.repo), str(destination))
        self.repo = destination

    def check(self, head, *, before=NEW_BRANCH, base="", branch="topic", status=0):
        env = dict(os.environ, HEAD_SHA=head, BEFORE=before, BASE=base, GITHUB_REF="refs/heads/" + branch)
        result = subprocess.run(
            [sys.executable, CHECKER, "--ci"], cwd=self.repo, env=env, capture_output=True, text=True,
        )
        self.assertEqual(result.returncode, status, result.stdout + result.stderr)
        return result.stdout + result.stderr

    def test_rewrite_recovers_unreachable_tip_in_fresh_clone(self):
        self.commit("base\n")
        old = self.commit("kept \u2013\nold text\n")
        head = self.commit("kept \u2013\nclean rewrite\n", "--amend")
        self.clone("fresh")
        self.assertEqual(self.git("rev-parse", "--is-shallow-repository"), "false")
        self.assertNotEqual(subprocess.run(["git", "cat-file", "-e", old], cwd=self.repo).returncode, 0)
        self.check(head, before=old)
        self.assertEqual(self.git("cat-file", "-t", old), "commit")

    def test_rewrite_checks_new_text_against_recovered_tip(self):
        old = self.commit("original \u2013\n")
        head = self.commit("original \u2013\nadded \u2014\n", "--amend")
        self.clone("fresh")
        output = self.check(head, before=old, status=1)
        self.assertIn("some file:2: U+2014", output)
        self.assertNotIn("U+2013", output)

    def test_unavailable_rewrite_baseline_fails_clearly(self):
        old = self.commit("old tip\n")
        head = self.commit("clean rewrite\n", "--amend")
        self.clone("remote-without-old-tip")
        self.clone("fresh")
        output = self.check(head, before=old, status=1)
        self.assertIn("cannot fetch previous push baseline " + old, output)
        self.assertNotIn("Traceback", output)

    def test_initial_main_checks_every_line_even_when_origin_main_is_head(self):
        head = self.commit("first\n++ \u2013\u2014\n\u2212\n")
        self.clone("fresh")
        output = self.check(head, branch="main", status=1)
        self.assertIn("some file:2: U+2013", output)
        self.assertIn("some file:2: U+2014", output)
        self.assertIn("some file:3: U+2212", output)

    def test_new_orphan_branch_checks_the_whole_tree(self):
        main = self.commit("same \u2014\n")
        self.git("update-ref", "refs/remotes/origin/main", main)
        self.git("switch", "-q", "--orphan", "topic")
        head = self.commit("same \u2014\nnew\n")
        self.assertIn("some file:1: U+2014", self.check(head, status=1))

    def test_new_branch_without_main_checks_the_whole_tree(self):
        head = self.commit("first \u2212\n")
        self.assertIn("some file:1: U+2212", self.check(head, status=1))

    def test_new_feature_and_pr_use_the_merge_base(self):
        fork = self.commit("legacy \u2013\n")
        base = self.commit("base only \u2014\n")
        self.git("update-ref", "refs/remotes/origin/main", base)
        self.git("switch", "-qc", "topic", fork)
        head = self.commit("legacy \u2013\nliteral \\u2014\n")
        self.check(head)
        self.check(head, base=base)
        bad = self.commit("legacy \u2013\nnew \u2212\n")
        for pr_base in ("", base):
            output = self.check(bad, base=pr_base, status=1)
            self.assertIn("some file:2: U+2212", output)
            self.assertNotIn("U+2013", output)

    def test_push_compares_the_two_tips_including_merge_changes(self):
        before = self.commit("kept \u2013\nremoved \u2014\n")
        self.git("switch", "-qc", "topic")
        self.commit("kept \u2013\nnew \u2212\n")
        self.git("switch", "-q", "main")
        self.git("merge", "-q", "--no-ff", "-m", "merge fixture", "topic")
        output = self.check(self.git("rev-parse", "HEAD"), before=before, status=1)
        self.assertIn("some file:2: U+2212", output)
        self.assertNotIn("U+2013", output)
        self.assertNotIn("U+2014", output)


if __name__ == "__main__":
    unittest.main()
