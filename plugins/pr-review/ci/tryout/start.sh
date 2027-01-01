# Usage: source it with bash, in a step without a key: start.sh <name> [points file]. It starts the sealed app and gives the step outputs pid, usd, reserve and seconds.
name="$1"
points="${2:-}"
here="$GITHUB_WORKSPACE/pr-review-plugin/plugins/pr-review/ci/tryout"
out="$RUNNER_TEMP/pr-review-$name"
rm -rf "$out" "$RUNNER_TEMP/pr-review-socket"
mkdir -p "$out" "$RUNNER_TEMP/pr-review-socket"
# Why: git obeys the settings inside a repository, and the review may write to its own copy. Both looks read this one, made before it.
repo="$RUNNER_TEMP/pr-review-repo"
if [ -z "$points" ]; then
  rm -rf "$repo"
  mkdir -p "$repo"
  cp -R "$GITHUB_WORKSPACE/pr/.git" "$repo/.git"
  date +%s > "$RUNNER_TEMP/pr-review-tryout-began"
fi
GIT_NO_LAZY_FETCH=1 GIT_ALLOW_PROTOCOL=none RUNNER_TRACKING_ID="" nohup node "$here/serve.mjs" --checkout "$repo" --base-ref "$BASE_REF" --head "$HEAD_SHA" --bundle "$RUNNER_TEMP/pr-review-app" \
  --facts "$RUNNER_TEMP/pr-review-decide" --out "$out" --socket "$RUNNER_TEMP/pr-review-socket/browser.sock" --cost-limit "$PR_REVIEW_COST_LIMIT_USD" \
  ${points:+--points "$points" --before "$RUNNER_TEMP/pr-review-tryout"} > "$out/serve.log" 2>&1 < /dev/null &
pid=$!
for _ in $(seq 60); do
  if [ -f "$out/go.json" ] || ! kill -0 "$pid" 2> /dev/null; then break; fi
  sleep 1
done
cat "$out/serve.log" || true
if [ -f "$out/go.json" ]; then
  { echo "pid=$pid"; jq -r '"usd=\(.costUsd)\nreserve=\(.reserveUsd)\nseconds=\(.seconds)"' "$out/go.json"; } >> "$GITHUB_OUTPUT"
elif [ -z "$points" ] && [ -f "$out/tryout.json" ]; then
  mkdir -p "$RUNNER_TEMP/pr-review-evidence"
  cp "$out/tryout.json" "$RUNNER_TEMP/pr-review-evidence/tryout.json"
fi
