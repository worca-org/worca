#!/bin/bash
# Usage: tests-catch-up.sh   in the folder of a branch that is older than the big test cut; again after solving conflicts
set -e
cd "$(git rev-parse --show-toplevel)"
OLD_TESTS="Tests as they were when this branch was cut"
stop() { printf '%s\n' "$@"; exit 1; }

UNMERGED=$(git ls-files -u)
[ -z "$UNMERGED" ] && [ ! -e "$(git rev-parse --git-path MERGE_HEAD)" ] || stop "Solve the conflicts and commit first."
git fetch -q origin dev
TAKEN_OUT=$(git rev-list -1 --first-parent --basic-regexp --grep="$OLD_TESTS\$" HEAD --not origin/dev)
CHANGES=$(git status --porcelain --untracked-files="$([ -n "$TAKEN_OUT" ] && echo no || echo normal)")
[ -z "$CHANGES" ] || stop "Commit your work first."

if [ -z "$TAKEN_OUT" ]; then
  FORK=$(git merge-base HEAD origin/dev)
  trap 'git reset -q --hard; echo; echo "The tests could not be taken out. The branch is as it was."' EXIT
  git rm -rqf test e2e
  git checkout -q "$FORK" -- test e2e
  git commit -q --allow-empty -m "$OLD_TESTS"
  trap - EXIT
  TAKEN_OUT=$(git rev-parse HEAD)
fi
BEFORE=$(git rev-parse --short "$TAKEN_OUT^")
TAKEN_OUT=$(git rev-parse --short "$TAKEN_OUT")

git merge-base --is-ancestor origin/dev HEAD || git merge -q --no-edit --ff origin/dev ||
  stop "" "dev is not merged yet, git says why above. No conflict is in a test: solve them, commit, and run this again."

for file in $(git diff --name-only --diff-filter=M "$TAKEN_OUT" "$BEFORE" -- test e2e); do
  [ -e "$file" ] || continue
  if ! git diff "$TAKEN_OUT" "$BEFORE" -- "$file" | grep -qE '^\+ *(await )?(test|it)\('; then
    git diff "$TAKEN_OUT" "$BEFORE" -- "$file" | git apply --3way 2>/dev/null && continue
    git checkout -q HEAD -- "$file"
  fi
  echo "not carried over, look at it only if npm test is red: git diff $TAKEN_OUT $BEFORE -- $file"
done
git diff --cached --quiet || git commit -qm "Changes of this branch to tests that stay"
echo; echo "Left out: $(git diff --name-only --diff-filter=A "$TAKEN_OUT" "$BEFORE" -- test e2e | grep -cE '\.(test|spec)\.mjs$' || true) new test files of this branch. Most branches need none of them."
echo "Take back only what must stay: git checkout $BEFORE -- test/NAME.test.mjs"
echo "Then: npm run check && npm test"
