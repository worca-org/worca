# Usage: source it with bash, in the step that holds the keys: model.sh <name> <prompt file>, with USD and SECONDS_LEFT set. The model gets no tool but the browser actions.
. "$GITHUB_WORKSPACE/pr-review-plugin/plugins/pr-review/ci/pick-key.sh"
docker run --rm -i --user "$(id -u):$(id -g)" --cap-drop ALL --security-opt no-new-privileges \
  -v "$RUNNER_TEMP/pr-review-socket:/socket" \
  -v "$GITHUB_WORKSPACE/pr-review-plugin/plugins/pr-review:/plugin:ro" \
  -e HOME=/tmp/home -e ANTHROPIC_API_KEY -e USD -e SECONDS_LEFT -e PROMPT="$2" -e MCP_TOOL_TIMEOUT=180000 -e DISABLE_AUTOUPDATER=1 \
  --workdir /tmp "$PR_REVIEW_IMAGE" sh -c '
    mkdir -p /tmp/home
    exec timeout -k 10 "$SECONDS_LEFT" node /plugin/ci/tryout/ask.mjs "/plugin/ci/tryout/$PROMPT" /plugin/ci/tryout/mcp.json
  ' < "$RUNNER_TEMP/pr-review-$1/task.md" > "$RUNNER_TEMP/pr-review-$1/claude.json"
