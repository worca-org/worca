// src/core/ask/schedule-tools.mjs
// The chat's scheduled run tools (docs/scheduled-runs.md "Chat"): list and read schedules and their activity, try a phrase,
// pause, resume or skip one, and a card for every other change.
// No imports: the schedules and the check of a change come in through deps.schedules (schedule-deps.mjs).

/** The scheduled run tools. Listed in every chat; without deps.schedules each says it is unavailable. */
export function scheduleToolFamily({ deps, SCHEMA, str, clampInt, AskToolError, pinnedScope, SCHEDULE_FIELDS }) {
  const schedulesOf = (tool) => {
    if (!deps.schedules) throw new AskToolError(`${tool}: scheduled runs are unavailable`);
    return deps.schedules;
  };
  const whenOf = (isoStr) => (isoStr && deps.schedules ? deps.schedules.when(isoStr) : null);
  const shapeRequest = (s) => (s ? {
    target: s.target, workflowId: s.workflowId, guardrailsId: s.guardrailsId,
    prompt: s.prompt ? deps.redact(s.prompt) : '', source: s.source ? { type: s.source.type, plugin: s.source.plugin, taskId: s.source.taskId, title: s.source.title ? deps.redact(s.source.title) : null } : null,
    sourceBranch: s.sourceBranch, featureBranch: s.featureBranch,
  } : null);
  const shapeSeries = (s) => ({
    id: s.id, kind: 'repeat', title: deps.redact(s.title || ''), projectKey: s.projectKey, workspaceId: s.workspaceId,
    sentence: s.sentence, timeZone: s.tz, status: s.status, pauseReason: s.pauseReason,
    nextRun: s.nextRunAt ? { at: s.nextRunAt, when: whenOf(s.nextRunAt) } : null,
    overlap: s.overlap, maxFailures: s.maxFailures, failureStreak: s.failureStreak, ifMissed: s.ifMissed, graceMin: s.graceMin,
    runsCount: s.runsCount, lastResult: s.lastResult, request: shapeRequest(s.summary),
    ...(s.askCardId ? { askCardId: s.askCardId } : {}),
    ...peopleOf(s),
  });
  // Who made / last changed a series or scheduled run (identity.mjs actors); absent when unknown, and
  // 'local' is not a person, so it is left out too.
  const peopleOf = (x) => {
    const person = (v) => (typeof v === 'string' && v && v !== 'local' ? v : null);
    const out = {};
    if (person(x.createdBy)) out.createdBy = person(x.createdBy);
    if (person(x.updatedBy)) out.updatedBy = person(x.updatedBy);
    return out;
  };
  const shapeTicket = (t) => {
    // Run chains (spec D11): a waiting after-ticket's run_at is the year-9999 sentinel — never a time to show.
    // The model sees what it waits for instead; `after.id` is a run id (get_run) or a scheduled run id (get_schedule).
    const waiting = !!t.after && String(t.runAt || '').startsWith('9999-12-31');
    return {
      id: t.id, kind: 'once', title: deps.redact(t.title || ''), projectKey: t.projectKey, workspaceId: t.workspaceId,
      scheduleId: t.scheduleId, runAt: waiting ? null : t.runAt, when: waiting ? 'after another run' : whenOf(t.runAt), status: t.status,
      after: t.after ? { kind: t.after.kind, id: t.after.id, policy: t.after.policy } : null, sourceFromPrevious: !!t.sourceFromPrevious,
      failReason: t.failReason ? deps.redact(t.failReason) : null, pipelineId: t.pipelineId, attempts: t.attempts,
      ifMissed: t.ifMissed, graceMin: t.graceMin, heldByTerminal: !!t.ownerPid, request: shapeRequest(t.summary),
      ...peopleOf(t),
    };
  };
  const shapeNotice = (n) => ({
    id: n.id, kind: n.kind, severity: n.severity, unread: n.unread, title: deps.redact(n.title || ''), message: deps.redact(n.message || ''),
    at: n.createdAt, when: whenOf(n.createdAt), scheduleId: n.scheduleId, runId: n.ticketId, pipelineId: n.pipelineId, resolved: !!n.resolvedAt,
  });
  const nextOf = (s) => (s.status === 'active' && typeof deps.schedules.nextDates === 'function' ? deps.schedules.nextDates(s.rule, s.runsCount) : []);

  function seriesVerb(tool, input, verb, wantStatus) {
    const sch = schedulesOf(tool);
    const id = str(input.id);
    if (!id.startsWith('sch_')) throw new AskToolError(`${tool}: id must be a repeating schedule (sch_…) — a one-off run is changed with propose_schedule_change`);
    const found = sch.getItem(id);
    if (!found) throw new AskToolError(`${tool}: no schedule "${id}"`);
    if (found.item.status !== wantStatus) throw new AskToolError(`${tool}: this schedule is ${found.item.status}`);
    const s = sch[verb](id);
    if (!s) throw new AskToolError(`${tool}: this schedule is ${found.item.status}`);
    return { ok: true, schedule: shapeSeries(s) };
  }

  const defs = [
    // ---- scheduled runs (docs/scheduled-runs.md "Chat"): a run that starts later, once or on a repeat.
    { name: 'list_schedules',
      description: 'List what is scheduled: repeating schedules (id sch_…, the rule as a sentence, status active | paused | ended, why it paused, the next run, the failure streak) and one-off scheduled runs (id = the run id it will carry, time, status scheduled | missed). Optional projectKey OR workspaceId narrows it (omitting both uses the pinned scope, when there is one); includeEnded adds ended schedules and finished, canceled, skipped and failed runs. Times come in the user\'s timezone. Read-only.',
      inputSchema: SCHEMA.obj({ projectKey: SCHEMA.s('project key from list_projects'), workspaceId: SCHEMA.s('workspace id from list_projects'),
        includeEnded: SCHEMA.b('also list ended schedules and finished or canceled runs') }) },
    { name: 'get_schedule',
      description: 'Read one repeating schedule (sch_…) or one scheduled run (its run id): the request it will start (workflow, target, prompt summary), its policies (overlap, pause after N failures, missed-slot handling), the next dates, the runs it started (pipelineId opens with get_run) and its activity. A run that waits for another carries after.policy: done (starts only when the run before finished), any (starts anyway) or hold (a run of a run sequence: it waits while the run before it failed or stopped, and only its sequence changes it). Read-only.',
      inputSchema: SCHEMA.obj({ id: SCHEMA.s('schedule id (sch_…) or scheduled run id') }, ['id']) },
    { name: 'list_schedule_activity',
      description: 'The Schedules activity feed, newest first: runs that completed, started late, were skipped, missed their slot, failed to start or ended in an error, and schedules that paused themselves after repeated failures. unread = only problems the user has not read; problems = only problems. Read-only.',
      inputSchema: SCHEMA.obj({ unread: SCHEMA.b('only unread problems'), problems: SCHEMA.b('only problems (missed, failed, paused itself, run error)'),
        limit: SCHEMA.i('max items (default 20, max 100)', 1, 100) }) },
    { name: 'preview_schedule',
      description: 'Turn the user\'s words into a schedule WITHOUT creating anything: when (once) → the exact date and time; every (repeat) → the rule as a sentence and its next three dates; after (another run) → the run it will wait for. Read in the user\'s timezone. Use it to check a phrase before propose_run or propose_schedule_change, and quote its dates — never compute dates yourself.',
      inputSchema: SCHEMA.obj({ ...SCHEDULE_FIELDS }) },
    { name: 'propose_schedule_change',
      description: 'Propose a change to an existing schedule for the user to confirm — it never changes anything itself; the user sees a card and applies or declines it. action: "run_now" (start a scheduled run now, or one extra run of a repeating schedule — the schedule keeps its times), "move" (a one-off run to a new `when`, or to `after` another run), "edit" (a repeating schedule: any of every, until, count, overlap, maxFailures, title — the pending run is replaced), "cancel" (a one-off run), "delete" (a repeating schedule). Returns {ok:true, card} or {ok:false, errors} to fix and retry. Never claim a change was applied — the card says so when it happens.',
      inputSchema: SCHEMA.obj({ id: SCHEMA.s('schedule id (sch_…) or scheduled run id'), action: SCHEMA.s('run_now | move | edit | cancel | delete'),
        ...SCHEDULE_FIELDS,
        title: SCHEMA.s('edit: a new name for the schedule'), note: SCHEMA.s('one line shown on the card: why this change (≤ 200 chars)') }, ['id', 'action']) },
    { name: 'pause_schedule',
      description: 'Pause a repeating schedule (sch_…): its pending run is dropped and nothing starts until it is resumed. Reversible; only when the user asks.',
      inputSchema: SCHEMA.obj({ id: SCHEMA.s('schedule id (sch_…)') }, ['id']) },
    { name: 'resume_schedule',
      description: 'Resume a paused repeating schedule (sch_…), including one that paused itself after repeated failures: its failure streak resets and its next run is planned from now. Only when the user asks.',
      inputSchema: SCHEMA.obj({ id: SCHEMA.s('schedule id (sch_…)') }, ['id']) },
    { name: 'skip_next_run',
      description: 'Skip the next run of a repeating schedule (sch_…); the one after it is planned instead. Only when the user asks.',
      inputSchema: SCHEMA.obj({ id: SCHEMA.s('schedule id (sch_…)') }, ['id']) },
    { name: 'mark_schedule_activity_read',
      description: 'Mark Schedules activity items read: ids from list_schedule_activity, or all:true for everything. Only when the user asks — unread items are how problems reach them.',
      inputSchema: SCHEMA.obj({ ids: { type: 'array', items: { type: 'integer' }, description: 'activity item ids' }, all: SCHEMA.b('mark every item read') }) },
  ];

  const handlers = {
    async list_schedules(input) {
      const sch = schedulesOf('list_schedules');
      const projectKey = str(input.projectKey);
      const workspaceId = str(input.workspaceId);
      if (projectKey && workspaceId) throw new AskToolError('list_schedules: give projectKey OR workspaceId, not both');
      const pin = !projectKey && !workspaceId ? pinnedScope() : null;
      const wantKey = projectKey || pin?.projectKey || null;
      const wantWs = workspaceId || pin?.workspaceId || null;
      const inScope = (x) => (wantKey ? x.projectKey === wantKey : wantWs ? x.workspaceId === wantWs : true);
      const all = sch.list({ includeEnded: input.includeEnded === true });
      return {
        timeZone: sch.timeZone(),
        scope: wantKey ? { projectKey: wantKey } : wantWs ? { workspaceId: wantWs } : null,
        schedules: all.schedules.filter(inScope).map(shapeSeries),
        runs: all.runs.filter(inScope).map(shapeTicket),
        counts: all.counts,
      };
    },
    async get_schedule(input) {
      const sch = schedulesOf('get_schedule');
      const id = str(input.id);
      if (!id) throw new AskToolError('get_schedule: id is required');
      const found = sch.get(id);
      if (!found) throw new AskToolError(`get_schedule: no schedule or scheduled run "${id}" — list_schedules shows the ids`);
      const item = found.kind === 'recurring' ? shapeSeries(found.item) : shapeTicket(found.item);
      return {
        kind: found.kind,
        timeZone: sch.timeZone(),
        ...item,
        ...(found.kind === 'recurring' ? { next: nextOf(found.item) } : {}),
        history: found.history.map(shapeTicket),
        activity: found.notifications.slice(0, 20).map(shapeNotice),
      };
    },
    async list_schedule_activity(input) {
      const sch = schedulesOf('list_schedule_activity');
      const limit = clampInt(input.limit, 1, 100, 20);
      const a = sch.activity({ unread: input.unread === true, problems: input.problems === true, limit });
      return { timeZone: sch.timeZone(), unread: a.unread, items: a.notifications.map(shapeNotice) };
    },
    async preview_schedule(input) {
      const sch = schedulesOf('preview_schedule');
      if (!str(input.when) && !str(input.every) && !str(input.after)) throw new AskToolError('preview_schedule: give when (once), every (repeat) or after (another run)');
      const r = sch.preview(input, { nowMs: sch.now() });
      if (!r.ok) return r;
      return { ok: true, ...r.schedule };
    },
    async propose_schedule_change(input) {
      const sch = schedulesOf('propose_schedule_change');
      return sch.validateChange(input);
    },
    async pause_schedule(input) { return seriesVerb('pause_schedule', input, 'pause', 'active'); },
    async resume_schedule(input) { return seriesVerb('resume_schedule', input, 'resume', 'paused'); },
    async skip_next_run(input) { return seriesVerb('skip_next_run', input, 'skipNext', 'active'); },
    async mark_schedule_activity_read(input) {
      const sch = schedulesOf('mark_schedule_activity_read');
      if (input.all === true) return { ok: true, marked: sch.markAllRead(), unread: sch.unread() };
      const ids = Array.isArray(input.ids) ? input.ids.filter((x) => Number.isSafeInteger(x)) : [];
      if (!ids.length) throw new AskToolError('mark_schedule_activity_read: give ids (from list_schedule_activity) or all:true');
      return { ok: true, marked: sch.markRead(ids), unread: sch.unread() };
    },
  };

  return { when: () => true, defs, handlers };
}
