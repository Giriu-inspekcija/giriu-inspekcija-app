"""Conservative draft-only classification. Ready PRs always run the full gates."""
import argparse
import subprocess
from pathlib import PurePosixPath


def targeted(paths):
    if not paths:
        return False
    for name in paths:
        path = PurePosixPath(name)
        # Shared fixtures, migrations, runtime code, configuration, tooling and
        # unrecognised locations all require full integration coverage.
        documentation = path.parent == PurePosixPath("docs") and path.suffix == ".md"
        unit_test = name in {"tests/compact-map-controls.test.mjs", "tests/map-polish-search.test.mjs",
                             "tests/branding.test.mjs"}
        if not (documentation or unit_test):
            return False
    return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.self_test:
        assert targeted(["tests/compact-map-controls.test.mjs", "docs/GI-RECEIPT-SCAN.md"])
        for path in ["pilot/app.js", "supabase/functions/auth/index.ts", "supabase/migrations/test.sql",
                     "tests/acceptance/storage.py", "tests/receipt-scan.test.mjs", ".github/workflows/ci.yml", "package.json", "new/unknown"]:
            assert not targeted(["docs/notes.md", path])
        assert not targeted([])
        return
    # PR checkout is GitHub's test merge. The first parent is the actual base.
    # No rename detection: moving shared code to docs must include the old path.
    diff = subprocess.run(["git", "diff", "--no-renames", "--name-only", "-z", "HEAD^1", "HEAD"],
                          capture_output=True)
    names = diff.stdout.decode("utf-8", errors="replace").rstrip("\0").split("\0")
    print("targeted" if diff.returncode == 0 and targeted(names) else "full")


if __name__ == "__main__":
    main()
