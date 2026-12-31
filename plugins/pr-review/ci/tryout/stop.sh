# Usage: source it with bash: stop.sh <name>, with PID, USD and RESERVE set. It ends the sealed app, records what the model cost and sets "left" to what the review may still cost.
name="$1"
out="$RUNNER_TEMP/pr-review-$name"
kill "$PID" 2> /dev/null || true
for _ in $(seq 60); do
  if ! kill -0 "$PID" 2> /dev/null; then break; fi
  sleep 1
done
# Why: the program above removes its boxes itself; this covers one that was ended before it could.
docker ps -aq --filter name=pr-review-box- | xargs -r docker rm -f > /dev/null 2>&1 || true
tail -n 40 "$out/serve.log" || true
mkdir -p "$RUNNER_TEMP/worca" "$RUNNER_TEMP/pr-review-pictures"
if [ -f "$out/browser-pictures.html" ]; then cp "$out/browser-pictures.html" "$RUNNER_TEMP/pr-review-pictures/browser-pictures.html"; fi
# Why: the review could write to this folder, so a link left there must not be followed.
rm -rf "$RUNNER_TEMP/worca/$name-cost.json"
if [ "$(jq -r .status "$out/tryout.json" 2> /dev/null)" != done ]; then RESERVE=0; fi
left="$(node "$GITHUB_WORKSPACE/pr-review-plugin/plugins/pr-review/ci/tryout/spent.mjs" --result "$out/claude.json" --cap "$USD" --out "$RUNNER_TEMP/worca/$name-cost.json" --limit "$PR_REVIEW_COST_LIMIT_USD" --reserve "$RESERVE")"
