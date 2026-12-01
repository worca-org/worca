// src/core/import-scope-routes.mjs — the covered-projects routes of a connection that limits what Requirements imports (a task
// source with importScope: "projects"). The connection's settings read and save the list here; listProjects runs in the server
// through callSource with the saved profile. NOT behind the `ticketUpdates` flag: the admin chooses the covered repositories in a
// default install (src/core/import-scope.mjs). guard and connectionOf are Ticket updates' own, shared unchanged.
import { redactAskText } from './ask/redact.mjs';
import { callSource as shimCallSource } from './plugin-shim.mjs';
import { listProfiles, readImportScope, writeImportScope } from './plugin-config.mjs';
import { actorOf } from './identity.mjs';
import { reachSentence } from './source-reach.mjs';
import { guard, connectionOf, LIST_PROJECTS_TIMEOUT_MS } from './ticket-updates-routes.mjs';
import { validateImportScope } from './import-scope.mjs';

const isBag = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const list = (v) => (Array.isArray(v) ? v : []);
/** The shim's answer for a disabled plugin (plugin-shim.mjs): `plugin "<name>" is disabled — …`. */
const DISABLED = /^plugin "[^"]+" is disabled\b/;
const NOT_SCOPED = 'This connection does not limit what it brings in.';
const notSaved = (tracker) => `Save this connection first. The covered repositories are read through ${tracker}.`;

/**
 * Mount the three routes. Deps as registerTicketUpdatesRoutes: requirePlugin(req, res) → name | null, readManifest(name) → manifest | null,
 * onChanged() after a save, callSource for tests.
 */
export function registerImportScopeRoutes(app, { requirePlugin, readManifest, onChanged = () => {}, callSource = shimCallSource } = {}) {
  const P = '/api/plugins/:name/import-scope';

  function start(req, res, opts) {
    const name = requirePlugin(req, res);
    if (!name) return null;
    const manifest = readManifest(name);
    if (!manifest) { res.status(409).json({ error: 'plugin manifest unreadable. Run doctor' }); return null; }
    const ref = guard(req, res, manifest, name, opts);
    if (!ref) return null;
    return { name, ...ref, tracker: ref.source.displayName || name };
  }
  const scoped = (ctx) => ctx.source.importScope === 'projects';
  const run = (ctx, op, args, more = {}) => callSource({ plugin: ctx.name, sourceId: ctx.source.id, op, args,
    ...(ctx.profile ? { profile: ctx.profile } : {}), ...more });
  function failed(res, ctx, op, err) {
    const kind = (err && err.kind) || 'plugin';
    const first = String((err && err.message) || err).split(/\r?\n/)[0];
    // redacted before capped, as Ticket updates' routes do: a cut can never leave half a token
    console.error(`import scope: ${op} via ${ctx.name}/${ctx.source.id} failed (${kind}):`, redactAskText(first).slice(0, 200));
    const error = DISABLED.test(first) ? `Worca could not reach ${ctx.tracker}: the ${ctx.tracker} plugin is disabled.`
      : reachSentence(ctx.tracker, { kind, message: err && err.message });
    return res.status(502).json({ error, kind });
  }
  const safe = (handler) => async (req, res) => {
    try { await handler(req, res); } catch (err) {
      console.error('import scope: route failed:', redactAskText(String((err && err.message) || err).split(/\r?\n/)[0]).slice(0, 200));
      if (!res.headersSent) res.status(500).json({ error: err && err.message ? String(err.message) : String(err) });
    }
  };

  // GET: what the section paints. No connector call.
  app.get(P, safe(async (req, res) => {
    const ctx = start(req, res, { allowNew: true });
    if (!ctx) return;
    const connection = connectionOf(ctx);
    const profile = ctx.profile || null;
    if (!scoped(ctx)) return res.json({ available: false, connection, profile, saved: false, projects: [] });
    const rec = connection === 'saved' ? readImportScope(ctx.name, ctx.bucket, ctx.source.id) : null;
    res.json({ available: true, connection, profile, saved: !!rec, projects: rec ? list(rec.projects) : [] });
  }));

  // GET projects: every project of the connection (the section's picker sees them all).
  app.get(`${P}/projects`, safe(async (req, res) => {
    const ctx = start(req, res);
    if (!ctx) return;
    if (!scoped(ctx)) return res.status(409).json({ error: NOT_SCOPED });
    try {
      const r = await run(ctx, 'listProjects', { all: true }, { timeoutMs: LIST_PROJECTS_TIMEOUT_MS });
      res.json({ projects: list(r).filter((o) => isBag(o) && o.value != null).map((o) => ({ value: String(o.value), label: String(o.label ?? o.value),
        ...(typeof o.name === 'string' && o.name.trim() ? { name: o.name.trim() } : {}) })) });
    } catch (err) { failed(res, ctx, 'listProjects', err); }
  }));

  // PUT: the body's checks first, then the connection and the source, then the record with who saved it and when.
  app.put(P, safe(async (req, res) => {
    const ctx = start(req, res, { body: true });
    if (!ctx) return;
    let clean;
    try { clean = validateImportScope(req.body); } catch (err) {
      if (err && err.code === 'BAD_REQUEST') return res.status(400).json({ error: err.message });
      throw err;
    }
    if (connectionOf(ctx) !== 'saved') return res.status(409).json({ error: notSaved(ctx.tracker) });
    if (!scoped(ctx)) return res.status(409).json({ error: NOT_SCOPED });
    if (ctx.profile && !listProfiles(ctx.name).some((p) => p.id === ctx.profile)) {
      return res.status(400).json({ error: `plugin "${ctx.name}" has no profile "${ctx.profile}". Create it first` });
    }
    writeImportScope(ctx.name, ctx.bucket, ctx.source.id, { ...clean, savedAt: new Date().toISOString(), savedBy: actorOf(req) });
    onChanged();
    res.json({ ok: true });
  }));
}
