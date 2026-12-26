// src/core/ask/actions-tools.mjs
// The chat's Actions tools (docs/actions.md "Chat"): read a project's or a workspace's config, a run's checkout and the
// running services, and a card that changes the config. Nothing here starts, stops, checks out or discards: that is a
// person's click. Every string read back is redacted: commands and logs can hold keys.
// No imports: the readers and the check of a change come in through deps.actions (actions-deps.mjs).

/** The Actions tools: there with deps.actions. */
export function actionsToolFamily({ deps, SCHEMA, str, AskToolError, pinnedScope, withPin, scopeError, resolveRow, redactDeep }) {
  const defs = [
    { name: 'get_project_actions',
      description: 'Read one project\'s Actions config: its setup command (run once per checkout, before the first action), its actions (id, label, kind service | task, cmd, cmdWin32, cwd, env rows {name, type text | port, value}, openUrl, ready check), which built-in buttons are on (editor, terminal, fileManager, copyCommand), how long setup took last time, and the workspace stacks that start its actions. projectKey defaults to the pinned project. Secrets in commands come back redacted.',
      inputSchema: SCHEMA.obj({ projectKey: SCHEMA.s('the project (default: the pinned one)') }) },
    { name: 'get_workspace_stacks',
      description: 'Read one workspace\'s stacks (one click starts actions across members, in order) and, per member, its projectKey, alias (what {alias.NAME} placeholders use) and action ids. workspaceId defaults to the pinned workspace.',
      inputSchema: SCHEMA.obj({ workspaceId: SCHEMA.s('the workspace (default: the pinned one)') }) },
    { name: 'get_run_checkout',
      description: 'Read a run\'s checkout for Actions: per member its branch, state (no-branch | not-checked-out | checked-out), checkout folder, when it was checked out and its keep policy, setup status (pending | running | ok | failed | none, with the error), and its actions; checkoutBlocked says why Check out is not offered (not finished, archived, kept uncommitted work). instances are the actions started for this run: status (starting | running | ready | exited | failed | stopped), ports, url, readyError (a service that never answered its ready check), exitCode and the last lines of the log (tail). serverRunning false means the worca server that ran them is gone, so nothing is running. Give projectKey or workspaceId when known.',
      inputSchema: SCHEMA.obj({ id: SCHEMA.s('run id'), projectKey: SCHEMA.s('the run\'s project'), workspaceId: SCHEMA.s('the run\'s workspace') }, ['id']) },
    { name: 'list_running_actions',
      description: 'Every action still starting or running, on any run: its run, label, kind, status, ports, url, readyError and log tail — what the sidebar\'s Running actions rows show (one tile on the collapsed rail). Use it for "what is running" and "which port is X on".',
      inputSchema: SCHEMA.obj({}) },
    { name: 'propose_actions_change',
      description: 'Propose an Actions config change for the user to confirm — it never changes anything itself and never runs anything; the user sees a card with every command word for word and applies or declines it. kind "project" (projectKey, default the pinned project): setup (the command run once per checkout, null for none; left out keeps the stored one), actions (the WHOLE new list — call get_project_actions first and send every action back, changed or not; [] removes them all), builtins ({editor, terminal, fileManager, copyCommand}: false turns one off; left out keeps them). An action: {id: lowercase letters, digits and dashes, label, kind: "service" (keeps running: a dev server) or "task" (runs to an exit code: tests, a build), cmd (run through /bin/sh -c in the checkout), cmdWin32?, cwd? (relative, inside the checkout), env?: [{name, type: "text" | "port", value}] (a port row with value "auto" gets a free port from the range in Settings), openUrl? (http(s), may use {PORT}), ready?: {kind: "port", port: <a port row name>, timeoutMs?} | {kind: "output", text, timeoutMs?} | {kind: "immediate"}}. Placeholders: {branch} {worktree} {runId} {member} {NAME} (a port row); ${X} is shell syntax and reaches the shell unchanged. kind "stacks" (workspaceId, default the pinned workspace): stacks, the WHOLE new list (get_workspace_stacks first): [{id, label, kind: "service" | "task", steps: [{member: projectKey, action: one of its action ids, env?: [{name, value}] (text; {alias.NAME} is an earlier step\'s port)}]}]. Build commands from the project\'s own files (open_worktree, then read package.json, Makefile, README) — never invent a script. Returns {ok:true, card} (card.warnings: stacks a change breaks) or {ok:false, errors} to fix and retry. Never claim a change was applied — the card says so when it happens.',
      inputSchema: SCHEMA.obj({ kind: SCHEMA.s('project | stacks'),
        projectKey: SCHEMA.s('project: the project (default: the pinned one)'),
        setup: { type: ['string', 'null'], description: 'project: the setup command, null for none (left out: unchanged)' },
        actions: { type: 'array', items: { type: 'object', additionalProperties: true }, description: 'project: the whole new action list' },
        builtins: { type: 'object', description: 'project: {editor?, terminal?, fileManager?, copyCommand?} booleans', additionalProperties: true },
        workspaceId: SCHEMA.s('stacks: the workspace (default: the pinned one)'),
        stacks: { type: 'array', items: { type: 'object', additionalProperties: true }, description: 'stacks: the whole new stack list' },
        note: SCHEMA.s('one line shown on the card: why (≤ 200 chars)') }, ['kind']) },
  ];

  // Why: Commands and logs can hold keys: an answer that skips redactDeep hands them to the model.
  const handlers = {
    async get_project_actions(input) {
      const a = deps.actions;
      const key = str(input.projectKey) || pinnedScope()?.projectKey || '';
      if (!key) throw new AskToolError('get_project_actions: projectKey is required (no project is pinned)');
      const out = await a.projectActions(key);
      if (!out) throw new AskToolError(`get_project_actions: unknown projectKey "${key.slice(0, 120)}" — list_projects names the registered projects`);
      return redactDeep(out);
    },
    async get_workspace_stacks(input) {
      const a = deps.actions;
      const id = str(input.workspaceId) || pinnedScope()?.workspaceId || '';
      if (!id) throw new AskToolError('get_workspace_stacks: workspaceId is required (no workspace is pinned)');
      const out = await a.workspaceStacks(id);
      if (!out) throw new AskToolError(`get_workspace_stacks: unknown workspace "${id.slice(0, 120)}" — list_projects names the workspaces`);
      return redactDeep(out);
    },
    async get_run_checkout(input) {
      const a = deps.actions;
      const row = await resolveRow(input, 'get_run_checkout');
      return redactDeep(await a.runCheckout(row));
    },
    async list_running_actions() {
      return redactDeep(await deps.actions.runningActions());
    },
    async propose_actions_change(input) {
      const a = deps.actions;
      const kind = str(input?.kind);
      const err = await scopeError(kind === 'project' && str(input.projectKey) ? { projectKey: str(input.projectKey) }
        : kind === 'stacks' && str(input.workspaceId) ? { workspaceId: str(input.workspaceId) } : null);   // P4
      if (err) return { ok: false, errors: [err] };
      return a.validateChange(withPin('actions', input));
    },
  };

  return {
    when: () => !!deps.actions,
    off: (tool) => `${tool}: actions are unavailable`,
    defs, handlers,
  };
}
