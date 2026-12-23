// src/core/ask/away-tools.mjs
// The chat's Away mode tools: read it, switch it now (for the user, or for one run), and a card that changes the settings.
// No imports: the settings and the check of a change come in through deps.away (away-deps.mjs); a host that sees live
// runs hands them in too (deps.readLiveNight).

/** The Away mode tools. Listed in every chat. */
export function awayToolFamily({ deps, SCHEMA, str, UUID_RE, AskToolError, wrapErr, pinnedScope, withPin, scopeError, resolveRow }) {
  const defs = [
    // Agent memory (agent-memory-design.md §9.1). The words "insert", "update" and "delete" are
    // spelled in lowercase prose only — the read-only source scan looks for the SQL verbs.
    { name: 'get_away_mode',
      description: 'Read Away mode — whether worca answers a waiting run question for the user, and when. Returns `summary`: the plain-English lines the user sees at the top of Settings › Away mode, worded for chat (a line that asks for a status button says it is in Settings › Away mode; set_away_now does the same) (status, away hours, which runs, the marked-runs-by-day rule, kinds that always wait), plus the effective config and where each value comes from. projectKey (or the pinned project) reads that project\'s values. With runId, `run` says whether that run\'s waiting question is answered now, after N minutes (answersAfterMin), or never, and why; state "unknown" means only the run page can tell — say so. Use it before answering any question about whether worca will answer for the user; quote the summary lines rather than paraphrasing. Read-only.',
      inputSchema: SCHEMA.obj({ projectKey: SCHEMA.s('project key; omit for the user\'s own settings (or the pinned project)'), runId: SCHEMA.s('run id or pipeline id') }) },
    { name: 'set_away_now',
      description: 'Switch the user\'s global Away mode status NOW, when the user asks ("I\'m leaving, take over", "I\'m back", "pause it"). mode: "away" = I\'m away now (worca answers on every run until told "back"), "back" = I\'m here (worca stops answering for the user, even inside the away hours; the next away hours apply by themselves), "pause" = answer nothing, on any run, until turned back on. The status is machine-wide: on a shared sign-in it changes it for everyone. It is applied as soon as this call returns; a line in the chat confirms it. Reversible.',
      inputSchema: SCHEMA.obj({ mode: SCHEMA.s('away | back | pause') }, ['mode']) },
    { name: 'set_run_away_mode',
      description: 'Set Away mode on ONE run that is not over, when the user asks. mode: "auto" = as set up (follows Settings and whether the run was marked), "on" = answer for me now on this run, at any hour, even when paused, "off" = never on this run. Applied as soon as this call returns; a line in the chat confirms it, or says why not (a finished run cannot change). Reversible.',
      inputSchema: SCHEMA.obj({ runId: SCHEMA.s('run id or pipeline id'), mode: SCHEMA.s('auto | on | off') }, ['runId', 'mode']) },
    { name: 'propose_away_mode_change',
      description: 'Propose a change to the stored Away mode settings — away hours, time zone, which runs, marked-runs-by-day minutes, method, the model and effort that weigh the options, thresholds, limits, always-wait kinds — at user level or for one project (level "project" + projectKey, or the pinned project; the spend cap is user-only). set: {field: value} with the stored field names (enabled, window "HH:MM-HH:MM" or null, timeZone, graceMinutes or null, strategy, minConfidence, minMargin, criteria, neverDecide, spendCapUsd, maxDecisions, maxExtraCycles, allowCostCapOverride, deciderModel (a model id from the catalog), deciderEffort (medium | high | xhigh | max)); unset: [field] returns a field to inherited. It never changes anything itself: the user sees a card with the effect before and after and applies or declines it. Returns {ok:true, card} or {ok:false, errors} to fix and retry. Never claim a change was applied — the card says so when it happens. For the two live switches use set_away_now / set_run_away_mode instead.',
      inputSchema: SCHEMA.obj({ level: SCHEMA.s('user | project'), projectKey: SCHEMA.s('project key (level project; defaults to the pinned project)'), set: { type: 'object' }, unset: { type: 'array', items: { type: 'string' } }, note: SCHEMA.s('one-line reason shown on the card') }, ['level']) },
  ];

  const handlers = {
    async get_away_mode(input) {
      if (!deps.away || typeof deps.away.read !== 'function') throw new AskToolError('get_away_mode: unavailable');
      const runId = str(input.runId);
      let row = null; let live = null;
      if (runId) {
        live = typeof deps.readLiveNight === 'function' ? (deps.readLiveNight(runId) || null) : null;
        // A live run's UUID has no row, and the classic child cannot see live runs: say "unknown", never guess a status.
        if (!live) { if (UUID_RE.test(runId)) live = { status: null, night: null }; else row = await resolveRow({ id: runId, projectKey: str(input.projectKey) }, 'get_away_mode'); }
      }
      const pin = pinnedScope();
      const projectKey = str(input.projectKey) || (pin && pin.projectKey) || null;
      return wrapErr('get_away_mode', () => deps.away.read({ projectKey, row, live }));
    },
    // Validate only: the parent (turn.mjs _onAwaySwitch → ui/server.mjs createAwaySwitch) owns settings and live runs.
    async set_away_now(input) {
      const toggle = { away: 'on', back: 'here', pause: 'off' }[str(input.mode)];
      if (!toggle) throw new AskToolError('set_away_now: mode must be "away", "back" or "pause"');
      return { ok: true, requested: { kind: 'global', toggle } };
    },
    async set_run_away_mode(input) {
      const mode = str(input.mode);
      if (!['auto', 'on', 'off'].includes(mode)) throw new AskToolError('set_run_away_mode: mode must be "auto", "on" or "off"');
      const runId = str(input.runId);
      if (!runId) throw new AskToolError('set_run_away_mode: runId is required');
      // The relay host sees live runs (a just-started run may have no row yet); the classic child does not.
      const live = typeof deps.readLiveNight === 'function' ? (deps.readLiveNight(runId) || null) : null;
      let requested;
      if (live) requested = { kind: 'run', runId, status: live.status ?? null, mode };
      else if (UUID_RE.test(runId)) requested = { kind: 'run', runId, mode };                     // a live run id: no row
      else {
        const row = await resolveRow({ id: runId, projectKey: str(input.projectKey) }, 'set_run_away_mode');   // "set_run_away_mode: run not found"
        requested = { kind: 'run', runId: row.id, status: row.status ?? null, mode };
      }
      // A finished run cannot change: say so to the model too (the parent's notice tells the user).
      if (['done', 'stopped', 'error'].includes(String(requested.status))) return { ok: false, error: `the run is ${requested.status}`, requested };
      return { ok: true, requested };
    },
    async propose_away_mode_change(input) {
      if (!deps.away || typeof deps.away.validateChange !== 'function') throw new AskToolError('propose_away_mode_change: unavailable');
      if (input.level === 'project' && str(input.projectKey)) {
        const err = await scopeError({ projectKey: str(input.projectKey) });   // P4: a user-level change names no project target
        if (err) return { ok: false, errors: [err] };
      }
      return deps.away.validateChange(withPin('away', input));
    },
  };

  return { when: () => true, defs, handlers };
}
