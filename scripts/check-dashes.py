"""Reject literal Unicode dashes on added lines of a Git diff."""
# Copyright (C) 2026 Term Organize contributors.
# SPDX-License-Identifier: AGPL-3.0-only

import os
import re
import subprocess
import sys


def has_commit(revision):
    return subprocess.run(
        ["git", "rev-parse", "--verify", "--quiet", revision + "^{commit}"],
        stdout=subprocess.DEVNULL,
    ).returncode == 0


def ci_revisions():
    head = os.environ.get("HEAD_SHA")
    if not head:
        sys.exit("Dash check: missing head revision (HEAD_SHA).")
    base = os.environ.get("BASE")
    if base:
        return [f"{base}...{head}"]

    before = os.environ.get("BEFORE")
    if not before:
        sys.exit("Dash check: missing push baseline (BEFORE).")
    if before != "0" * 40:
        # Full history only includes reachable commits. A force-push can orphan the old tip.
        if not has_commit(before):
            fetch = subprocess.run(["git", "fetch", "--no-tags", "--no-write-fetch-head", "origin", before])
            if fetch.returncode or not has_commit(before):
                sys.exit(f"Dash check: cannot fetch previous push baseline {before} from origin.")
        return [before, head]

    main = "refs/remotes/origin/main"
    ref = os.environ.get("GITHUB_REF")
    if not ref:
        sys.exit("Dash check: missing ref for new branch (GITHUB_REF).")
    if ref != "refs/heads/main" and has_commit(main):
        result = subprocess.run(["git", "merge-base", main, head], capture_output=True, text=True)
        if result.returncode == 0:
            return [result.stdout.strip(), head]
        if result.returncode != 1:
            sys.exit(f"Dash check: cannot determine the origin/main baseline. {result.stderr.strip()}")

    # Initial main, no main yet, or a new branch with unrelated history.
    empty = subprocess.check_output(["git", "hash-object", "-t", "tree", "--stdin"], input=b"")
    return [empty.decode().strip(), head]


revisions = ci_revisions() if sys.argv[1:] == ["--ci"] else sys.argv[1:]
# A distinct addition marker keeps lines starting with "++" separate from file headers.
try:
    diff = subprocess.check_output([
        "git", "diff", "--no-color", "--no-ext-diff", "--unified=0",
        "--output-indicator-new=>", *revisions, "--",
    ])
except subprocess.CalledProcessError:
    sys.exit("Dash check: Git could not compare the requested revisions.")
failed = False
for line in diff.decode("utf-8", errors="replace").split("\n"):
    if line.startswith("+++ "):
        path = line[4:].removeprefix("b/").rstrip("\t")
    elif line.startswith("@@ "):
        number = int(re.search(r"\+(\d+)", line)[1])
    elif line.startswith(">"):
        for dash in re.findall(r"[\u2013\u2014\u2212]", line):
            print(f"{path}:{number}: U+{ord(dash):04X} - use '-' or a Unicode escape")
            failed = True
        number += 1

sys.exit(failed)
