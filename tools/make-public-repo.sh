#!/usr/bin/env bash
# Create a fresh git repository containing only the CURRENT tracked files, with no history.
#
# Why: pushing this repository would publish every earlier commit too (including superseded vendored
# files and internal notes). A new repository starts clean; this one stays as your private archive.
# Nothing is pushed and no remote is added.
#
# Usage: tools/make-public-repo.sh <new-directory> ["commit message"]
set -euo pipefail
src="$(cd "$(dirname "$0")/.." && pwd)"
dest="${1:?usage: make-public-repo.sh <new-directory> [commit message]}"
msg="${2:-Initial public release}"

cd "$src"
[ -z "$(git status --porcelain)" ] || { echo "Uncommitted changes here - commit or stash them first." >&2; exit 1; }
if [ -e "$dest" ] && [ -n "$(ls -A "$dest" 2>/dev/null)" ]; then echo "$dest exists and is not empty." >&2; exit 1; fi

# Things that must never reach a public repository.
bad="$(git ls-files | grep -E '(^|/)(NOTES\.md|COLORCMS-STATE\.md|test/local\.json)$|^docs/' || true)"
[ -z "$bad" ] || { echo "Tracked files that should stay private:"; echo "$bad" >&2; exit 1; }
if git ls-files vendor/wasm | grep -q "LICENSE-typst-wasm.txt"; then
  echo "vendor/wasm/LICENSE-typst-wasm.txt (the old GPL notice) is still tracked." >&2; exit 1
fi

mkdir -p "$dest"
git ls-files -z | while IFS= read -r -d '' f; do
  mkdir -p "$dest/$(dirname "$f")"; cp -p "$f" "$dest/$f"
done
cd "$dest"
git init -q -b main
git add -A
git -c user.name="$(git -C "$src" config user.name)" -c user.email="$(git -C "$src" config user.email)" commit -q -m "$msg"
echo "Created $dest: $(git ls-files | wc -l) files, 1 commit, no remote."
echo "Next: run the tests there (npm test), review it, then add a remote and push when you are ready."
