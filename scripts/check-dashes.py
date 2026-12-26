"""Reject literal Unicode dashes on added lines of a Git diff."""
# Copyright (C) 2026 Term Organize contributors.
# SPDX-License-Identifier: AGPL-3.0-only

import re
import subprocess
import sys

# A distinct addition marker keeps lines starting with "++" separate from file headers.
diff = subprocess.check_output([
    "git", "diff", "--no-color", "--no-ext-diff", "--unified=0",
    "--output-indicator-new=>", *sys.argv[1:], "--",
])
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
