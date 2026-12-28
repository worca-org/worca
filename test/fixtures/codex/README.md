# codex `exec --json` captures

Captured 2026-09-26 with `codex-cli 0.146.0-alpha.9.2` (ChatGPT sign-in), then run
through the same sanitiser as `test/fixtures/ask` (`createSanitizer` in
`tools/ask-capture-fixtures.mjs`: paths, uuids, timestamps).

| file | command |
|---|---|
| `exec-command.jsonl` | `codex exec --json --skip-git-repo-check --sandbox workspace-write -c model_reasoning_effort=low -c 'developer_instructions="You are terse."' "Run the shell command: cat a.txt — then reply with exactly the word it printed."` in a dir holding `a.txt` = `hello` |
| `exec-resume.jsonl` | `echo "Reply with exactly: again" \| codex exec resume <thread_id> --json --skip-git-repo-check -c 'sandbox_mode="workspace-write"' -c model_reasoning_effort=low -` on the thread above. `turn.completed.usage` is CUMULATIVE for the thread (35101 then 56809 input tokens). |
| `turn-failed.jsonl` | `echo x \| codex exec --json --skip-git-repo-check -m no-such-model-xyz -` (exit 1): non-fatal `error` items, then a top-level `error` and `turn.failed`. |
| `signed-out.jsonl` | `echo hi \| CODEX_HOME=<empty dir> codex exec --json --skip-git-repo-check -c 'model_reasoning_effort="max"' -` (exit 1), captured 2026-09-30: codex's stream retries arrive as top-level `error` events (`Reconnecting... N/5 (…)`), then the final `error` and `turn.failed` (401). `cf-ray` and request ids zeroed. |
| `collab-wait.jsonl` | `echo "Use spawn_agent exactly once with agent_type worca_investigator, WITHOUT a full-history fork …, wait for it with wait_agent, then reply with its answer in one line." \| codex exec --json --skip-git-repo-check --ignore-user-config --sandbox workspace-write -c agents.worca_investigator.description=… -c agents.worca_investigator.config_file=<role.toml> -m gpt-5.6-sol -c model_reasoning_effort="low" -` in a dir holding `a.txt` = `hello`, captured 2026-10-04. The sub-agent ran (the reply is its answer), yet the stream carries only the parent's `wait` as a `collab_tool_call`: no `spawn_agent` item, `prompt` null, no receivers, no agent type. |
