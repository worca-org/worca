import { requireFlag } from './flags.mjs';
import { redactAskText } from './ask/redact.mjs';
import { callSource as shimCallSource, raisedTimeoutMs } from './plugin-shim.mjs';
import { listProfiles, isValidProfileId, redactedConfig, readTicketUpdates, writeTicketUpdates, DEFAULT_PROFILE } from './plugin-config.mjs';
import { actorOf } from './identity.mjs';
import { reachSentence } from './source-reach.mjs';
import { validateTicketUpdates, isProjectKey, TU_CATEGORIES, TU_LIMITS } from './ticket-updates.mjs';

export { isProjectKey };

export const LIST_PROJECTS_TIMEOUT_MS = 60_000;
export const CANNOT_UPDATE = 'This plugin cannot update tickets.';

const isBag = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const list = (v) => (Array.isArray(v) ? v : []);
const DISABLED = /^plugin "[^"]+" is disabled\b/;
const notSaved = (tracker) => `Save this connection first. Ticket updates read ${tracker}'s projects and statuses through it.`;

function guard(req, res, manifest, name, { body = false, allowNew = false } = {}) {
  const src = body ? (isBag(req.body) ? req.body : {}) : (req.query || {});
  const sources = manifest.taskSources || [];
  const sourceId = typeof src.sourceId === 'string' && src.sourceId ? src.sourceId : (sources.length === 1 ? sources[0].id : '');
  const source = sources.find((s) => s.id === sourceId);
  if (!source) { res.status(400).json({ error: 'sourceId does not match a task source of this plugin' }); return null; }
  const profile = typeof src.profile === 'string' && src.profile ? src.profile : null;
  if (profile && !isValidProfileId(profile)) { res.status(400).json({ error: 'invalid profile id' }); return null; }
  const roster = listProfiles(name);
  if (source.multiProfile && !profile) {
    if (allowNew && !roster.length) return { source, profile: null, bucket: null, roster };
    res.status(400).json({ error: 'profile is required for this task source' });
    return null;
  }
  if (source.multiProfile && !roster.some((p) => p.id === profile)) {
    res.status(400).json({ error: `plugin "${name}" has no profile "${profile}". Create it first` });
    return null;
  }
  return { source, profile: source.multiProfile ? profile : null, bucket: source.multiProfile ? profile : DEFAULT_PROFILE, roster };
}

function connectionOf(ctx) {
  if (ctx.source.multiProfile && !ctx.profile) return 'new';
  const schema = list(ctx.source.configSchema);
  const values = redactedConfig(ctx.name, schema, ctx.profile || undefined);
  const missing = schema.filter((f) => f && f.required).some((f) => {
    const v = values[f.key];
    return f.secret ? !(isBag(v) && v.set === true) : (v == null || String(v).trim() === '');
  });
  return missing ? 'new' : 'saved';
}

function profileOf(ctx) {
  if (ctx.profile) {
    const p = ctx.roster.find((x) => x.id === ctx.profile);
    return { id: ctx.profile, label: (p && p.label) || ctx.profile };
  }
  return ctx.source.multiProfile ? null : { id: DEFAULT_PROFILE, label: ctx.tracker };
}

function legacyOf(answer, source) {
  if (!isBag(answer) || typeof answer.field !== 'string') return null;
  const field = list(source.configSchema).find((f) => f && f.key === answer.field);
  if (!field) return null;
  const t = answer.target;
  const target = isBag(t) && t.category === 'done' ? { category: 'done' }
    : isBag(t) && typeof t.typed === 'string' && t.typed.trim() ? { typed: t.typed.trim().slice(0, TU_LIMITS.text) } : null;
  return { field: field.key, label: field.label || field.key, target };
}

export function registerTicketUpdatesRoutes(app, { requirePlugin, readManifest, onChanged = () => {}, callSource = shimCallSource } = {}) {
  const gate = requireFlag('ticketUpdates');
  const P = '/api/plugins/:name/ticket-updates';

  function start(req, res, opts) {
    const name = requirePlugin(req, res);
    if (!name) return null;
    const manifest = readManifest(name);
    if (!manifest) { res.status(409).json({ error: 'plugin manifest unreadable. Run doctor' }); return null; }
    const ref = guard(req, res, manifest, name, opts);
    if (!ref) return null;
    return { name, ...ref, tracker: ref.source.displayName || name };
  }
  const run = (ctx, op, args, more = {}) => callSource({ plugin: ctx.name, sourceId: ctx.source.id, op, args,
    ...(ctx.profile ? { profile: ctx.profile } : {}), ...more });
  function failed(res, ctx, op, err) {
    const kind = (err && err.kind) || 'plugin';
    if (kind === 'unimplemented') return res.status(409).json({ error: CANNOT_UPDATE });
    const first = String((err && err.message) || err).split(/\r?\n/)[0];
    // Why: Redact first, then cut: a cut through a token leaves a half that is no longer recognised.
    console.error(`ticket updates: ${op} via ${ctx.name}/${ctx.source.id} failed (${kind}):`, redactAskText(first).slice(0, 200));
    const error = DISABLED.test(first) ? `Worca could not reach ${ctx.tracker}: the ${ctx.tracker} plugin is disabled.`
      : reachSentence(ctx.tracker, { kind, message: err && err.message });
    return res.status(502).json({ error, kind });
  }
  const safe = (handler) => async (req, res) => {
    try { await handler(req, res); } catch (err) {
      console.error('ticket updates: route failed:', redactAskText(String((err && err.message) || err).split(/\r?\n/)[0]).slice(0, 200));
      if (!res.headersSent) res.status(500).json({ error: err && err.message ? String(err.message) : String(err) });
    }
  };
  async function capable(ctx) {
    const probe = !ctx.profile && ctx.source.multiProfile ? { profile: DEFAULT_PROFILE, allowLegacyDefault: true } : {};
    try {
      const caps = await run(ctx, 'capabilities', { inputs: {} }, probe);
      return !!(caps && caps.ticketUpdates === true);
    } catch (err) {
      if ((err && err.kind) === 'unimplemented') return false;
      throw err;
    }
  }

  app.get(P, gate, safe(async (req, res) => {
    const ctx = start(req, res, { allowNew: true });
    if (!ctx) return;
    const connection = connectionOf(ctx);
    const profile = profileOf(ctx);
    const legacyP = connection === 'saved'
      ? run(ctx, 'legacyMove', {}).then((a) => legacyOf(a, ctx.source), () => null) : Promise.resolve(null);
    let ok;
    try { ok = await capable(ctx); } catch (err) { await legacyP; return failed(res, ctx, 'capabilities', err); }
    const legacy = await legacyP;
    const empty = { saved: false, projects: [], rules: [], legacy: null };
    if (!ok) return res.json({ available: false, connection, profile, ...empty });
    if (connection !== 'saved') return res.json({ available: true, connection, profile, ...empty });
    const rec = readTicketUpdates(ctx.name, ctx.bucket, ctx.source.id);
    res.json({ available: true, connection, profile, saved: !!rec, projects: rec ? list(rec.projects) : [], rules: rec ? list(rec.rules) : [], legacy });
  }));

  app.get(`${P}/projects`, gate, safe(async (req, res) => {
    const ctx = start(req, res);
    if (!ctx) return;
    try {
      const r = await run(ctx, 'listProjects', {}, { timeoutMs: raisedTimeoutMs(LIST_PROJECTS_TIMEOUT_MS, ctx.source.timeoutMs) });
      res.json({ projects: list(r).filter((o) => isBag(o) && o.value != null).map((o) => ({ value: String(o.value), label: String(o.label ?? o.value),
        ...(typeof o.name === 'string' && o.name.trim() ? { name: o.name.trim() } : {}) })) });
    } catch (err) { failed(res, ctx, 'listProjects', err); }
  }));

  app.get(`${P}/statuses`, gate, safe(async (req, res) => {
    const ctx = start(req, res);
    if (!ctx) return;
    const project = typeof req.query.project === 'string' ? req.query.project.trim() : '';
    if (!project) return res.status(400).json({ error: 'project is required' });
    if (!isProjectKey(project)) return res.status(400).json({ error: 'project is not a project key' });
    try {
      const r = await run(ctx, 'listStatuses', { project });
      res.json({ statuses: list(r).filter((s) => isBag(s) && s.value != null && TU_CATEGORIES.includes(s.category))
        .map((s) => ({ value: String(s.value), label: String(s.label ?? s.value), category: s.category })) });
    } catch (err) { failed(res, ctx, 'listStatuses', err); }
  }));

  app.put(P, gate, safe(async (req, res) => {
    const ctx = start(req, res, { body: true });
    if (!ctx) return;
    let clean;
    try { clean = validateTicketUpdates(req.body); } catch (err) {
      if (err && err.code === 'BAD_REQUEST') return res.status(400).json({ error: err.message });
      throw err;
    }
    if (connectionOf(ctx) !== 'saved') return res.status(409).json({ error: notSaved(ctx.tracker) });
    let ok;
    try { ok = await capable(ctx); } catch (err) { return failed(res, ctx, 'capabilities', err); }
    if (!ok) return res.status(409).json({ error: CANNOT_UPDATE });
    // Why: The plugin was asked just above: a profile removed meanwhile must not get its rules back.
    if (ctx.profile && !listProfiles(ctx.name).some((p) => p.id === ctx.profile)) {
      return res.status(400).json({ error: `plugin "${ctx.name}" has no profile "${ctx.profile}". Create it first` });
    }
    writeTicketUpdates(ctx.name, ctx.bucket, ctx.source.id, { ...clean, savedAt: new Date().toISOString(), savedBy: actorOf(req) });
    onChanged();
    res.json({ ok: true });
  }));
}
