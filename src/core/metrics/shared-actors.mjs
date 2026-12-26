import { readdir, readFile, writeFile, rename, lstat, realpath } from 'node:fs/promises';
import { join, sep, dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { getDb } from '../db.mjs';
import { teamOverHttps } from '../git-free/team-repo.mjs';
import { sharedPersonKey, SHARED_ACTOR_RE, SHARED_ACTOR_SUFFIX } from './record.mjs';
import {
  METRICS_BRANCH, METRICS_DIR, REMOTE_REF, PROTECTION_HINT, resolveProjectSink, flushProject, listOutbox, withSlugLock, ensureWorktree,
  commitToTeamBranch, identityArgs,
} from './sync.mjs';
import { runTeamGit, fetchTeamBranch, pushHint } from '../team-branch.mjs';
import { MAX_RECORD_FILE_BYTES } from './read.mjs';

const norm = (v) => (typeof v === 'string' ? v.trim().toLowerCase() : '');

export function isGateName(name, { db = null } = {}) {
  try {
    const d = db || getDb();
    return !!d.prepare("SELECT 1 FROM pipelines WHERE started_by = ? AND started_by_source IN ('access','header') LIMIT 1").get(name);
  } catch { return false; }
}

export function isSignInAddress(name, { env = process.env } = {}) {
  const n = norm(name);
  if (!n.includes('@') || n.endsWith('@local') || n.includes(' via ')) return false;
  if (n.startsWith('github:') || n.startsWith('azure:')) return false;
  return n !== norm(env.WORCA_IDENTITY_NAME);
}

export function knownStartedByNames({ db = null } = {}) {
  const d = db || getDb();
  return d.prepare("SELECT started_by AS name, COUNT(*) AS runs FROM pipelines WHERE started_by IS NOT NULL AND started_by <> 'local' GROUP BY started_by")
    .all().map((r) => ({ name: r.name, runs: Number(r.runs) }));
}

export function sharedActorNames({ extra = [], db = null } = {}) {
  let rows = [];
  try { rows = knownStartedByNames({ db }); } catch { rows = []; }
  const all = [...rows, ...extra.filter((n) => typeof n === 'string' && n.trim()).map((name) => ({ name: name.trim(), runs: 0 }))];
  const best = new Map();
  for (const { name, runs } of all) {
    const key = sharedPersonKey(name);
    if (!key) continue;
    const cur = best.get(key);
    if (!cur || runs > cur.runs || (runs === cur.runs && name < cur.name)) best.set(key, { name, runs });
  }
  return new Map([...best].map(([key, v]) => [`${key}${SHARED_ACTOR_SUFFIX}`, v.name]));
}

export function labelSharedActors(records, names) {
  return records.map((r) => {
    if (!r || typeof r.actor !== 'string' || !SHARED_ACTOR_RE.test(r.actor)) return r;
    const actorName = names.get(r.actor);
    return actorName ? { ...r, actorName } : r;
  });
}

export function migrationNames({ names = [], db = null, env = process.env } = {}) {
  const set = new Set(names.map(norm).filter(Boolean));
  const d = db || getDb();
  for (const { started_by: v } of d.prepare("SELECT DISTINCT started_by FROM pipelines WHERE started_by IS NOT NULL AND started_by_source IN ('access','header')").all()) set.add(norm(v));
  for (const { started_by: v } of d.prepare("SELECT DISTINCT started_by FROM pipelines WHERE started_by IS NOT NULL AND started_by_source IS NULL").all()) {
    if (isSignInAddress(v, { env })) set.add(norm(v));
  }
  set.delete('');
  return set;
}

export function migrateRecordActor(rec, known) {
  if (!rec || typeof rec.actor !== 'string' || !rec.actor.trim()) return null;
  if (rec.actor.endsWith(SHARED_ACTOR_SUFFIX) || rec.actorKey != null) return null;
  if (!known.has(norm(rec.actor))) return null;
  const key = sharedPersonKey(rec.actor);
  if (!key) return null;
  const out = {};
  for (const [k, v] of Object.entries(rec)) {
    if (k === 'actor') { out.actor = `${key}${SHARED_ACTOR_SUFFIX}`; out.actorKey = key; } else out[k] = v;
  }
  return out;
}

async function rewriteFiles(dir, known, { stage }) {
  const tally = { scanned: 0, changed: 0 };
  for (const p of [join(dir, METRICS_DIR), join(dir, METRICS_DIR, 'runs')]) {
    const st = await lstat(p).catch(() => null);
    if (!st || !st.isDirectory()) return tally;
  }
  const root = join(dir, METRICS_DIR, 'runs');
  const rootReal = await realpath(root).catch(() => null);
  if (!rootReal) return tally;
  let ents;
  try { ents = await readdir(root, { recursive: true, withFileTypes: true }); } catch { return tally; }
  const touched = [];
  for (const d of ents) {
    if (!d.name.endsWith('.jsonl')) continue;
    const p = join(d.parentPath ?? d.path, d.name);
    const st = d.isFile() ? await lstat(p).catch(() => null) : null;
    const real = st ? await realpath(p).catch(() => null) : null;
    if (!st || !st.isFile() || st.size > MAX_RECORD_FILE_BYTES || !real || !real.startsWith(rootReal + sep)) continue;
    let text;
    try { text = await readFile(p, 'utf8'); } catch { continue; }
    let fileChanged = 0;
    const lines = text.split('\n').map((line) => {
      if (!line.trim()) return line;
      let rec;
      try { rec = JSON.parse(line); } catch { return line; }
      tally.scanned += 1;
      const next = migrateRecordActor(rec, known);
      if (!next) return line;
      fileChanged += 1;
      return JSON.stringify(next);
    });
    if (!fileChanged) continue;
    tally.changed += fileChanged;
    if (!stage) continue;
    const tmp = join(dirname(p), `.${d.name}.${randomBytes(4).toString('hex')}.tmp`);
    await writeFile(tmp, lines.join('\n'), 'utf8');
    await rename(tmp, p);
    touched.push(p.slice(dir.length + 1));
  }
  if (stage && touched.length) await runTeamGit(dir, ['add', '-f', '--', ...touched]);
  return tally;
}

const refuse = (code, message, extra = {}) => ({ ok: false, code, message, ...extra });

export async function migrateSharedActors(projectDir, { names = [], dryRun = false, env = process.env, db = null, hooks = {} } = {}) {
  const sink = await resolveProjectSink(projectDir);
  if (!sink.ok) return refuse('not-enabled', 'team metrics are not enabled for this project');
  const slug = sink.slug;
  if (sink.delegated) return refuse('delegated', `this project records into ${slug}; run it there`, { slug });
  if (teamOverHttps(projectDir)) return refuse('https-unsupported', 'this team branch is reached over HTTPS; run it from a machine with a git checkout', { slug });
  const known = migrationNames({ names, db, env });
  if (!known.size) return refuse('no-names', 'no known sign-in names; pass --name', { slug });

  if (!dryRun) {
    // Why: flushProject takes this lock too, and it is not re-entrant: inside it the command waits forever.
    const flushed = await flushProject(projectDir);
    if (!flushed.ok || flushed.pending > 0) return refuse('flush-failed', `${flushed.pending || 'some'} run(s) still pending; run \`worca metrics push\` first`, { slug });
    if (hooks.afterFlush) await hooks.afterFlush();
  }

  return withSlugLock(slug, async () => {
    if (!dryRun && (await listOutbox(slug)).length) return refuse('flush-failed', 'run(s) still pending; run `worca metrics push` first', { slug });
    let dir;
    try { dir = await ensureWorktree(slug, projectDir); }
    catch (err) { return refuse('push-failed', err.message || String(err), { slug, hint: pushHint(err.stderr, PROTECTION_HINT) }); }
    const base = { slug, names: known.size };
    if (dryRun) {
      const f = await fetchTeamBranch(dir, METRICS_BRANCH);
      if (!f.ok) return refuse('push-failed', 'git fetch failed', { slug, hint: pushHint(f.stderr, PROTECTION_HINT) });
      await runTeamGit(dir, ['reset', '--hard', REMOTE_REF]);
      const t = await rewriteFiles(dir, known, { stage: false });
      return { ok: true, ...base, scanned: t.scanned, changed: t.changed, pushed: false, dryRun: true };
    }
    let tally = { scanned: 0, changed: 0 };
    const res = await commitToTeamBranch({
      dir, projectDir, branch: METRICS_BRANCH, hooks: { beforePush: hooks.beforePush },
      apply: async (d) => { tally = await rewriteFiles(d, known, { stage: true }); return null; },
      verify: null,
      message: 'metrics: name signed-in people by person key',
      identity: await identityArgs(projectDir, sink.attribution),
    });
    return res.ok
      ? { ok: true, ...base, scanned: tally.scanned, changed: res.pushed ? tally.changed : 0, pushed: res.pushed, dryRun: false }
      : refuse('push-failed', `the push failed (${res.code})`, { slug, gitCode: res.code, stderr: res.stderr, hint: pushHint(res.stderr, PROTECTION_HINT) });
  });
}
