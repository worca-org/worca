// src/core/ask/metrics-tools.mjs
// The chat's team metrics tools (docs/team-metrics.md "Chat"): read a scope's numbers and the runs behind them, push the
// pending records, and a card that changes the setup.
// No imports: the readers and the check of a change come in through deps.metrics (metrics-deps.mjs).

/** The team metrics tools. Listed in every chat; without deps.metrics each says it is unavailable. */
export function metricsToolFamily({ deps, L, SCHEMA, str, clampInt, AskToolError, targetOf, withPin, scopeError, tmScopeOf, tmError }) {
  // The team-metrics tools' tag filter: one shared property in both tools' own filter schemas.
  const TM_TAGS_FILTER = { type: 'array', items: { type: 'string' }, description: 'keep runs carrying every listed tag, e.g. ["client:acme"]; a bare key ("client") matches any value' };
  // ---- team metrics (docs/team-metrics.md "Chat") ------------------------------------------
  // Domain-level by design: the model sees scopes, ranges, homes and routing, never slug
  // directories, outboxes or worktrees. deps.metrics (metrics-deps.mjs) is optional: a bundle
  // without it (tests, a future read-only host) still lists the tools and answers "unavailable".
  const tmRequire = (tool) => {
    if (!deps.metrics || typeof deps.metrics !== 'object') throw new AskToolError(`${tool}: team metrics are unavailable in this session`);
    return deps.metrics;
  };
  const tmRead = async (tool, input) => {
    const m = tmRequire(tool);
    const scope = tmScopeOf(input, tool);
    const groupBy = str(input.groupBy) || 'workflow';
    const filter = input.filter && typeof input.filter === 'object' && !Array.isArray(input.filter) ? input.filter : {};
    try {
      const r = await m.read(scope, { range: str(input.range) || 'this-month', from: str(input.from) || null, to: str(input.to) || null, groupBy, filter, refresh: input.refresh === true });
      return { scope, read: r.read, agg: r.agg };
    } catch (err) { throw tmError(tool, err); }
  };
  const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);
  const tmRange = (agg) => ({ name: agg.range.range, from: iso(agg.range.startMs), to: iso(agg.range.endMs), previousFrom: iso(agg.range.prevStartMs), previousTo: iso(agg.range.prevEndMs) });
  const tmScope = (read) => ({
    kind: read.scope.kind, id: read.scope.id, name: deps.redact(String(read.scope.name ?? '')),
    ...(read.scope.kind === 'project' ? { slug: read.scope.slug ?? null, recordedIn: read.scope.recordedIn ?? null } : { home: read.scope.home ?? null, sources: read.scope.sources ?? [] }),
  });
  // What the numbers rest on: pending pushes and fetch failures are why a team figure can lag.
  const tmSync = (read) => ({
    sources: (read.sync || []).map((x) => ({ slug: x.slug, pending: x.pending ?? 0, lastSyncAt: x.lastSyncAt ?? null, fetchedAt: x.fetchedAt ?? null,
      lastError: x.lastError ? deps.redact(String(x.lastError)) : null, hint: x.hint ?? null, error: x.error ? deps.redact(String(x.error)) : null })),
    fetchError: read.fetchError ? deps.redact(String(read.fetchError)) : null,
    refreshed: !!(read.refresh && read.refresh.fetched), refreshLimited: !!(read.refresh && read.refresh.limited),
    skipped: read.stats ? { malformed: read.stats.malformed ?? 0, unknownVersion: read.stats.unknownV ?? 0 } : null,
  });

  const defs = [
    // ---- team metrics (docs/team-metrics.md "Chat"): domain-level tools — scopes, ranges, homes, routing — never git-level.
    { name: 'get_team_metrics',
      description: 'Team-wide run metrics for one scope (a project or a workspace: exactly one of projectKey / workspaceId; omitting both uses the scope pinned for this chat), read from the team\'s shared worca-metrics branch: KPIs (spend, runs, success rate, cost per run, duration, autonomy, review cycles), the previous period and deltas, breakdowns by workflow / source / actor / project (workspace scopes: the runs that touched each project — a run\'s cost is never split across projects) / models, spend and runs per week, the team-policy counts (offPolicyRuns, capOverrides, deviations, policyRuns — runs recorded under a team policy; breakdown rows carry overrides and offPolicy), and the sync state (pending pushes, fetch errors). These are TEAM numbers over the given range — every teammate\'s runs, asynchronous (pushed after each run, fetched at most once a minute) — and they differ from get_run / list_runs, which see this machine only. range: this-month (default), last-month, quarter, year, all, or custom with from/to (YYYY-MM-DD). groupBy (the weekly stacks): workflow (default), result, actor, or tag:client (one stack per value of that run-tag key plus "(no client)"; breakdowns.tag then has the same rows). filter narrows to one key per dimension, taken from a breakdown row\'s key, and filter.tags keeps runs carrying every listed tag. actor breakdowns are null when attribution is off. Read-only.',
      inputSchema: SCHEMA.obj({ projectKey: SCHEMA.s('project key from list_projects'), workspaceId: SCHEMA.s('workspace id from list_projects'),
        range: SCHEMA.s('this-month | last-month | quarter | year | all | custom'), from: SCHEMA.s('custom range start, YYYY-MM-DD'), to: SCHEMA.s('custom range end, YYYY-MM-DD (exclusive)'),
        groupBy: SCHEMA.s('workflow | result | actor | tag:KEY (e.g. tag:client: one stack per tag value plus "(no client)")'),
        filter: { type: 'object', description: 'one key per dimension: {workflow|source|actor|project|models|result: <breakdown row key>}, plus tags', properties: { tags: TM_TAGS_FILTER }, additionalProperties: { type: 'string' } },
        refresh: SCHEMA.b('fetch the branch again first (at most once a minute)') }) },
    { name: 'list_team_metrics_runs',
      description: 'The runs behind get_team_metrics for one scope and range (same scope / range / filter inputs), newest first, paged by offset: id, title, startedAt, workflow, result, cost, duration, review cycles, PR, actor, source, projects touched, and `policy` on a run recorded under a team policy (home, overrides / exceeded: the team caps it continued past or ran over, deviations: off-policy picks, unattended, the override reason). `local` is true when the run is on this machine, so get_run / get_run_diff / list_run_artifacts can open it; a teammate\'s run is a row only. Read-only.',
      inputSchema: SCHEMA.obj({ projectKey: SCHEMA.s('project key'), workspaceId: SCHEMA.s('workspace id'),
        range: SCHEMA.s('this-month | last-month | quarter | year | all | custom'), from: SCHEMA.s('custom range start, YYYY-MM-DD'), to: SCHEMA.s('custom range end, YYYY-MM-DD (exclusive)'),
        filter: { type: 'object', description: 'one key per dimension, as in get_team_metrics', properties: { tags: TM_TAGS_FILTER }, additionalProperties: { type: 'string' } },
        limit: SCHEMA.i('rows per page (default 20, max 100)', 1, L.metricsRunsMaxLimit), offset: SCHEMA.i('row offset to start at', 0, Number.MAX_SAFE_INTEGER) }) },
    { name: 'push_team_metrics',
      description: 'Push this machine\'s pending team-metrics records for a scope (projectKey or workspaceId; omitting both uses the pinned scope) or, with all:true, every pending record on this machine — the same action as the page\'s "Push now". Pushes are otherwise automatic after each run; use this when get_team_metrics reports pending records, or a push error the user has since fixed (e.g. branch protection). Returns one result per branch pushed.',
      inputSchema: SCHEMA.obj({ projectKey: SCHEMA.s('project key'), workspaceId: SCHEMA.s('workspace id'), all: SCHEMA.b('push every pending record on this machine') }) },
    { name: 'propose_metrics_change',
      description: 'Propose a team-metrics configuration change for the user to confirm — it never changes anything itself; the user sees a card and applies or declines it. kind: "enable" (projectKey; mode "here" records on the project\'s own worca-metrics branch with attribution "git-user" | "none"; mode "delegate" points the project at another recording project via delegateTo = its owner/repo slug), "record" (projectKey + record true|false — this machine\'s "Include my runs" switch), "workspace_home" (workspaceId + homeProjectKey, a member that records locally, or empty to clear the metrics home), "route_members" (workspaceId — set every member without a metrics branch to delegate to the home). A projectKey / workspaceId omitted for a kind is taken from the pinned scope. Returns {ok:true, card} or {ok:false, errors} to fix and retry. Never claim a change was applied — the card says so when it happens.',
      inputSchema: SCHEMA.obj({ kind: SCHEMA.s('enable | record | workspace_home | route_members'),
        projectKey: SCHEMA.s('target project (enable, record)'), workspaceId: SCHEMA.s('target workspace (workspace_home, route_members)'),
        mode: SCHEMA.s('enable: here (default) | delegate'), attribution: SCHEMA.s('enable, mode here: git-user (default) | none'), delegateTo: SCHEMA.s('enable, mode delegate: the target project\'s owner/repo slug'),
        record: SCHEMA.b('record: true = include my runs, false = stop recording mine'),
        homeProjectKey: SCHEMA.s('workspace_home: the member project key to record workspace runs on; empty to clear'),
        note: SCHEMA.s('one line shown on the card: why this change (≤ 200 chars)') }, ['kind']) },
  ];

  const handlers = {
    async get_team_metrics(input) {
      const { read, agg } = await tmRead('get_team_metrics', input);
      const R = deps.redact;
      const rows = (list) => (Array.isArray(list) ? list.slice(0, L.metricsBreakdownMaxRows).map((b) => ({
        key: b.key, label: R(String(b.label ?? '')), ...(b.sub ? { sub: R(String(b.sub)) } : {}),
        runs: b.runs, usd: b.usd, perRunUsd: b.perRunUsd, successRate: b.successRate, share: b.share, cyclesMean: b.cyclesMean, filesChanged: b.filesChanged,
        ...(b.overrides || b.offPolicy ? { overrides: b.overrides || 0, offPolicy: b.offPolicy || 0 } : {}) })) : null);
      return {
        scope: tmScope(read), range: tmRange(agg), groupBy: agg.groupBy, filter: agg.filter,
        totalRecords: agg.totalRecords, runsInRange: agg.kpis.runs,
        kpis: agg.kpis, previous: agg.prev, deltas: agg.deltas,
        breakdowns: { workflow: rows(agg.breakdowns.workflow), source: rows(agg.breakdowns.source), actor: rows(agg.breakdowns.actor), project: rows(agg.breakdowns.project), models: rows(agg.breakdowns.models), tag: rows(agg.breakdowns.tag) },
        spendByWeek: agg.series.spend.map((w) => ({ weekStart: iso(w.weekStartMs), totalUsd: w.totalUsd, stacks: w.stacks })),
        runsByWeek: agg.series.runs.map((w) => ({ weekStart: iso(w.weekStartMs), done: w.done, failed: w.failed, stopped: w.stopped })),
        stackKeys: agg.series.stackKeys.slice(0, L.metricsBreakdownMaxRows).map((k) => ({ key: k.key, label: R(String(k.label ?? '')), totalUsd: k.totalUsd })),
        attribution: agg.breakdowns.actor != null,
        sync: tmSync(read),
      };
    },
    async list_team_metrics_runs(input) {
      const { read, agg } = await tmRead('list_team_metrics_runs', input);
      const m = deps.metrics;
      const limit = clampInt(input.limit, 1, L.metricsRunsMaxLimit, L.metricsRunsDefaultLimit);
      const offset = clampInt(input.offset, 0, Number.MAX_SAFE_INTEGER, 0);
      const page = agg.runs.slice(offset, offset + limit);
      const R = deps.redact;
      return {
        scope: tmScope(read), range: tmRange(agg), filter: agg.filter,
        total: agg.runs.length, offset, nextOffset: offset + page.length, truncated: offset + page.length < agg.runs.length,
        rows: page.map((r) => ({
          id: r.id, title: R(String(r.title ?? '')), startedAt: r.startedAt, workflow: r.workflow, result: r.result,
          usd: r.usd, wallMs: r.wallMs, activeMs: r.activeMs, reviewCycles: r.reviewCycles, pr: r.pr,
          actor: r.actor, ...(r.actorLabel && r.actorLabel !== r.actor ? { person: R(String(r.actorLabel)) } : {}), source: r.source ? R(String(r.source)) : null, projects: r.projects,
          // Run tags: redacted like title and source (records come from a branch anyone with push access writes).
          tags: (r.tags || []).map((t) => R(String(t))),
          local: typeof m.isLocalRun === 'function' ? m.isLocalRun(r.id) === true : false,
          ...(r.policy ? { policy: { ...r.policy, reason: r.policy.reason ? R(String(r.policy.reason)) : null } } : {}),
        })),
      };
    },
    async push_team_metrics(input) {
      const m = tmRequire('push_team_metrics');
      const all = input.all === true;
      const scope = all ? null : tmScopeOf(input, 'push_team_metrics');
      let results;
      try { results = await m.flush({ scope, all }); } catch (err) { throw tmError('push_team_metrics', err); }
      return { results: (results || []).map((r) => ({
        slug: r.slug ?? null, ok: r.ok === true, pushed: r.pushed ?? 0, pending: r.pending ?? 0, code: r.code ?? null,
        error: r.stderr ? deps.redact(String(r.stderr)) : null, hint: r.hint ?? null })) };
    },
    async propose_metrics_change(input) {
      const m = tmRequire('propose_metrics_change');
      try {
        const err = await scopeError(targetOf(input));   // P4: a named target outside the chat scope is refused
        if (err) return { ok: false, errors: [err] };
        return await m.validateChange(withPin('metrics', input));
      } catch (err) { throw tmError('propose_metrics_change', err); }
    },
  };

  return { when: () => true, defs, handlers };
}
