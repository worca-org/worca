# Usage: source it with bash in the step that starts the model, with ANTHROPIC_API_KEY and ANTHROPIC_API_KEY_2 to _5 in that step's environment. It leaves only the chosen key, as ANTHROPIC_API_KEY.
pick_key() {
  local name line turn=0
  local keys=() names=()
  for name in ANTHROPIC_API_KEY ANTHROPIC_API_KEY_2 ANTHROPIC_API_KEY_3 ANTHROPIC_API_KEY_4 ANTHROPIC_API_KEY_5; do
    if [ -n "${!name:-}" ]; then keys+=("${!name}"); names+=("PR_REVIEW_$name"); fi
    unset "$name"
  done
  if [ "${#keys[@]}" -gt 1 ]; then
    turn=$(( (GITHUB_RUN_NUMBER + GITHUB_RUN_ATTEMPT - 2) % ${#keys[@]} ))
    line="PR review: model key $((turn + 1)) of ${#keys[@]} (${names[$turn]})"
    echo "$line"
    echo "$line" >> "$GITHUB_STEP_SUMMARY"
  fi
  export ANTHROPIC_API_KEY="${keys[$turn]:-}"
}
pick_key
unset -f pick_key
