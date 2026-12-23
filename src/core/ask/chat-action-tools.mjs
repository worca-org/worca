// src/core/ask/chat-action-tools.mjs
// What the chat does on the user's word (docs/chat.md): read and change a setting, pause, resume, stop or direct a run, offer
// a pull request, and ask for changes on a finished run. These only check: the turn's own process (turn.mjs _onChatAction)
// acts and posts the receipt or the card.
// No imports: the settings and the run checks come in through deps.chatActions (chat-action-deps.mjs) and deps.runChanges
// (run-changes-deps.mjs).

/** The settings and run control tools: there with deps.chatActions. */
export function chatActionToolFamily({ deps, SCHEMA, str, parseJson, UUID_RE, AskToolError, wrapErr, pinnedScope, scopeError, resolveRow, redactDeep }) {
  // worca Chat P2: the run a run-control tool acts on (resolveRow's id + scope; a live run id passes through). runId OR
  // pipelineId (R9 names the pull-request tool's input {runId|pipelineId}): the tools read whichever is given.
  const CHAT_RUN_ID = SCHEMA.s('run id (8 hex) or the app\'s live run id');
  const CHAT_PIPELINE_ID = SCHEMA.s('the run\'s pipeline id (8 hex) — the same as runId for a saved run; give runId or pipelineId');
  const CHAT_RUN_REF = SCHEMA.obj({ runId: CHAT_RUN_ID, pipelineId: CHAT_PIPELINE_ID, projectKey: SCHEMA.s('scope to a project'),
    workspaceId: SCHEMA.s('scope to a workspace') });
  // ---- worca Chat P2: the run-control tools' shared checks. A live run id (UUID) has no row the child can read: it
  // passes through and the parent resolves it; an 8-hex id is checked against its row so the model learns why not.
  const CHAT_DONE = new Set(['done', 'stopped', 'error']);
  const CHAT_APPLIED = 'worca applies this right after this call: a receipt card in the chat confirms it, or a notice says why not — do not restate its values. Only your own turn\'s call is applied; a sub-agent\'s call is recorded as not applied.';
  async function chatRunOf(input, tool) {
    const runId = str(input.runId) || str(input.pipelineId);
    if (!runId) throw new AskToolError(`${tool}: runId (or pipelineId) is required`);
    if (UUID_RE.test(runId)) return { runId, row: null };
    const row = await resolveRow({ id: runId, projectKey: input.projectKey, workspaceId: input.workspaceId }, tool);   // "<tool>: run not found"
    return { runId: row.id, row };
  }
  const chatProjectKey = (input, scope) => str(input.projectKey) || (scope === 'project' ? ((pinnedScope() || {}).projectKey || '') : '');

  const defs = [
    { name: 'list_settings',
      description: 'Read the settings you can change, with their current values: scope "user" (this machine\'s Settings — General, Runs, Chat, Memory, and the engine and model slots) or "project" (one project\'s overrides: projectKey, or the pinned project). Each row: id, label, group, value (as the user reads it), stored (its stored form; null = the default, or inherited for a project), allowed. query keeps ids or labels containing it. Credentials, keys, tokens, folders, commands, Away mode settings, team policy and metrics, plugins and guardrail sets are never listed (`excluded` names them). Read-only.',
      inputSchema: SCHEMA.obj({ scope: SCHEMA.s('user (default) | project'), projectKey: SCHEMA.s('project key for scope project (default: the pinned project)'),
        query: SCHEMA.s('keep ids or labels containing this text') }) },
    { name: 'change_setting',
      description: 'Change ONE setting now, when the user asks: the id from list_settings and the value in its stored form (list_settings "allowed"); null puts it back to the default (scope user) or to inherited (scope project). worca applies it right after this call and posts a receipt card with the old and new value and a Revert button; a notice says why when it could not. One setting per call, so each can be reverted on its own. Returns {ok:true, requested, before, after} or {ok:false, error} to fix and retry. Only from your own turn, never from a sub-agent.',
      inputSchema: SCHEMA.obj({ id: SCHEMA.s('setting id from list_settings'), scope: SCHEMA.s('user (default) | project'),
        projectKey: SCHEMA.s('project key for scope project (default: the pinned project)'),
        value: { type: ['string', 'number', 'boolean', 'object', 'null'], description: 'the new value in its stored form; null = back to the default / inherited' } }, ['id', 'value']) },
    { name: 'pause_run',
      description: 'Pause a RUNNING run now, when the user asks: its agents stop at once and its work and worktree are kept; Resume continues it. worca pauses it right after this call and posts a receipt with Revert (= resume). Only from your own turn, never from a sub-agent.',
      inputSchema: CHAT_RUN_REF },
    { name: 'resume_run',
      description: 'Resume a paused or interrupted run now, when the user asks, with its own settings. worca resumes it right after this call and posts a receipt with Revert (= pause). When the run needs the user\'s say-so first — past its cost limit, the team policy, a moved base branch, another engine — this returns ok:false and why, or the chat shows it: ask the user to press Resume on the run\'s card beside the chat. While the total cost limit is reached no resume starts. Only from your own turn.',
      inputSchema: CHAT_RUN_REF },
    { name: 'propose_stop_run',
      description: 'Ask to stop a run: puts a warning card in the chat, and the run stops only when the user presses Stop run on it. A stopped run cannot be resumed; its work so far stays on its branch. An interrupted run cannot be stopped (it stays resumable). Never claim a run stopped — the card says so. Only from your own turn.',
      inputSchema: CHAT_RUN_REF },
    { name: 'send_direction',
      description: `Send a short direction to a live or paused run when the user asks ("tell it to skip the docs"): the run reads it at its next step (a paused run when it resumes). Sent right after this call; a receipt shows it and it cannot be taken back; get_run_progress then shows whether it was delivered and consumed. text: at most ${Number(deps.chatActions?.directionMaxChars) || 4000} characters. Only from your own turn.`,
      inputSchema: SCHEMA.obj({ runId: CHAT_RUN_ID, pipelineId: CHAT_PIPELINE_ID, projectKey: SCHEMA.s('scope to a project'),
        workspaceId: SCHEMA.s('scope to a workspace'), text: SCHEMA.s('the direction, in the user\'s words') }, ['text']) },
    { name: 'propose_pull_request',
      description: 'Offer a pull request for a finished run with changes: puts a card in the chat whose button opens the Create PR dialog, where the user reviews the description and opens the pull request — nothing is pushed until they do. Never claim a pull request was opened — the card says so. Only from your own turn.',
      inputSchema: CHAT_RUN_REF },
  ];

  const handlers = {
    // ---- worca Chat P2 (act, then undo): validate only — the parent applies (turn.mjs _onChatAction).
    async list_settings(input) {
      const ca = deps.chatActions;
      const scope = str(input.scope) || 'user';
      if (scope !== 'user' && scope !== 'project') throw new AskToolError('list_settings: scope must be "user" or "project"');
      const projectKey = chatProjectKey(input, scope);
      if (scope === 'project' && !projectKey) throw new AskToolError('list_settings: scope "project" needs projectKey — list_projects gives it');
      return wrapErr('list_settings', () => ca.settings.list({ scope, projectKey: projectKey || null, query: str(input.query) }));
    },
    async change_setting(input) {
      const ca = deps.chatActions;
      const id = str(input.id);
      if (!id) throw new AskToolError('change_setting: id is required — list_settings names them');
      if (!Object.prototype.hasOwnProperty.call(input, 'value')) throw new AskToolError('change_setting: value is required (null = back to the default)');
      const scope = str(input.scope) || 'user';
      if (scope === 'project' && str(input.projectKey)) {
        const err = await scopeError({ projectKey: str(input.projectKey) });   // P4: a named project outside the chat scope is refused
        if (err) return { ok: false, error: err };
      }
      const projectKey = chatProjectKey(input, scope);
      const r = await ca.settings.check({ id, scope, projectKey: projectKey || null, value: input.value });
      if (!r.ok) return { ok: false, error: r.error };
      return { ok: true, requested: { kind: 'setting', id: r.def.id, scope: r.def.scope, ...(r.project ? { projectKey: r.project.key } : {}), value: r.value },
        before: redactDeep(r.before.text), after: redactDeep(r.after.text), note: CHAT_APPLIED };
    },
    async pause_run(input) {
      const { runId, row } = await chatRunOf(input, 'pause_run');
      if (row && row.status !== 'running') return { ok: false, error: `the run is ${row.status}; only a running run can be paused` };
      return { ok: true, requested: { kind: 'pause', runId }, note: CHAT_APPLIED };
    },
    async resume_run(input) {
      const ca = deps.chatActions;
      const { runId, row } = await chatRunOf(input, 'resume_run');
      if (row) {
        if (row.archived_at) return { ok: false, error: 'the run is archived — restore it from History first' };
        if (row.status !== 'paused' && row.status !== 'interrupted') return { ok: false, error: `the run is ${row.status}; only a paused or interrupted run can be resumed` };
        const blocker = typeof ca.resumeBlocker === 'function' ? ca.resumeBlocker(row) : null;
        if (blocker) return { ok: false, error: blocker };    // resumeBlocker words what to do (chat-action-deps.mjs)
      }
      return { ok: true, requested: { kind: 'resume', runId }, note: CHAT_APPLIED };
    },
    async propose_stop_run(input) {
      const { runId, row } = await chatRunOf(input, 'propose_stop_run');
      if (row && row.archived_at) return { ok: false, error: 'the run is archived' };
      if (row && CHAT_DONE.has(String(row.status))) return { ok: false, error: `the run is already ${row.status}` };
      if (row && row.status === 'interrupted') return { ok: false, error: 'an interrupted run cannot be stopped — it stays resumable' };
      return { ok: true, requested: { kind: 'stop', runId }, note: 'A warning card asks the user; the run stops only when they press Stop run. Never say it stopped.' };
    },
    async send_direction(input) {
      const ca = deps.chatActions;
      const text = str(input.text);
      const max = Number(ca.directionMaxChars) || 4000;
      if (!text) throw new AskToolError('send_direction: text is required');
      if (text.length > max) throw new AskToolError(`send_direction: text must be at most ${max} characters`);
      const { runId, row } = await chatRunOf(input, 'send_direction');
      if (row && (row.archived_at || CHAT_DONE.has(String(row.status)))) return { ok: false, error: `the run is ${row.archived_at ? 'archived' : row.status}; a direction would never be read` };
      return { ok: true, requested: { kind: 'direction', runId, text }, note: 'Sent right after this call; it cannot be taken back.' };
    },
    async propose_pull_request(input) {
      const ca = deps.chatActions;
      const { runId, row } = await chatRunOf(input, 'propose_pull_request');
      if (row) {
        if (row.archived_at) return { ok: false, error: 'the run is archived' };
        if (!CHAT_DONE.has(String(row.status))) return { ok: false, error: `the run is ${row.status}; a pull request is for a finished run` };
        if (row.target !== 'workspace') {      // a workspace run keeps its branches per member (workspace_meta)
          const branch = parseJson(row.branch, null);
          // 07-3 C14: a run that changed nothing keeps its feature name, but its branch was dropped at teardown.
          if (!branch || !branch.feature || branch.branchDeleted) return { ok: false, error: 'the run has no feature branch' };
          // Merged back into its source: the work is already on the source (head == base), there is nothing to review in a PR.
          if (branch.sameAsSource === true && branch.mergeBack?.merged !== false) {
            return { ok: false, error: branch.mergeBack?.merged === true
              ? `the run's work is already on ${branch.source}: offer to push ${branch.source} instead of a pull request`
              : 'the run is still merging its work back into its source branch' };
          }
          const pr = typeof ca.prState === 'function' ? ca.prState(row.id) : null;
          if (pr && pr.url) return { ok: false, error: `the run already has a pull request: ${pr.url}` };
        }
      }
      return { ok: true, requested: { kind: 'pull-request', runId }, note: 'A card offers it; the user opens the pull request from its Create PR dialog. Never say one was opened.' };
    },
  };

  return {
    when: () => !!deps.chatActions,
    off: (tool) => `${tool}: unavailable`,
    defs, handlers,
  };
}

/** propose_changes: there with the chat actions, the gate and a chat that follows a run. */
export function changesToolFamily({ deps, SCHEMA, str }) {
  // Ask for changes on a finished run (plan 08, D4): propose_changes, listed only with the chatActions bundle, the gate
  // and a thread that follows a run (run-changes-deps.mjs). The child checks; the PARENT posts the card.
  const runChanges = deps.runChanges && typeof deps.runChanges.check === 'function' ? deps.runChanges : null;
  const changesOn = !!deps.chatActions && !!runChanges && typeof runChanges.follows === 'function' && runChanges.follows() === true;
  const CHANGES_CARD_NOTE = 'worca puts the card in the chat right after this call, or a notice says why not. Nothing starts until the user presses its button: never say it started.';

  const defs = [
    { name: 'propose_changes',
      description: 'When the user asks to change the work of a finished run this chat follows, put a Changes card in the chat. worca picks where it lands: a new round on the same branch (and the same pull request), or a follow-up run from the base once merged. Nothing starts until the user presses the card\'s button. Never for a question, a summary or thanks. Returns {ok:true} or {ok:false, error} saying why not. Only from your own turn.',
      inputSchema: SCHEMA.obj({ pipelineId: SCHEMA.s('the run (8-hex id) this chat follows'),
        request: SCHEMA.s('the change, in the user\'s words') }, ['pipelineId', 'request']) },
  ];

  const handlers = {
    async propose_changes(input) {
      const req = { pipelineId: str(input.pipelineId), request: str(input.request) };
      const r = runChanges.check(req);
      if (!r || r.ok !== true) return { ok: false, error: (r && r.error) || 'not available here' };
      return { ok: true, requested: { kind: 'changes', ...req }, note: CHANGES_CARD_NOTE };
    },
  };

  return {
    when: () => changesOn,
    off: (tool) => `${tool}: unavailable`,
    defs, handlers,
  };
}
