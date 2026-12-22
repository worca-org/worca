import { EventEmitter } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { readFile, writeFile, readdir, mkdir, rm, rename, link, lstat, realpath } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { worcaHome, listProjects, getProjectByPath } from './projects.mjs';
import { gitState } from './git-available.mjs';
import { listRemotes } from './git-info.mjs';
import { PROJECT_KEY_RE } from './store.mjs';
import { memoryCaps, teamMemoryEnabled, teamMemoryLoad } from './settings.mjs';
import './settings-cascade.mjs';
import {
  memoryRoot, projectScope, scopeDir, listMemory, readMemory, writeMemory, removeMemory, setMemoryExtra, snapshotScope, isHeldSource,
  listSnapshots, SNAPSHOT_KEEP, parseMemoryFile, rolesOf, canonicalRoles, renderMemoryFile, repairMemoryFile, hashText, isValidMemoryName, flattenLine,
  TEAM_MARKER_KEY, MemoryError,
} from './memory-store.mjs';
import { withStoreLock } from './memory-sync.mjs';
import { createKeyedQueue } from './keyed-queue.mjs';
import { inRealFolder } from './real-folder.mjs';
import { orphanCommit, identityArgs, gitUserName, isNonFastForward, commitToTeamBranch } from './metrics/sync.mjs';
import {
  runTeamGit, fetchTeamBranch, ensureBranchWorktree, removeWorktreeDir, withQueuedLock, pushHint, MISSING_REMOTE_REF,
} from './team-branch.mjs';
import { scanSecrets, describeFindings } from './secret-scan.mjs';
import { writeJsonAtomic } from './json-atomic.mjs';
import { gitReasonLine } from '../shared/error-text.mjs';

export const TEAM_MEMORY_BRANCH = 'worca-memory';
export const TEAM_MEMORY_DIR = '.worca-memory';
// Why: Forward slashes on Windows too: git looks the notes up by this path, and every push would fail.
export const TEAM_NOTES_REL = `${TEAM_MEMORY_DIR}/notes`;
const TEAM_REMOTE_REF = `refs/remotes/origin/${TEAM_MEMORY_BRANCH}`;
export { TEAM_MARKER_KEY };
export const TEAM_FETCH_TTL_MS = 5 * 60_000;
export const TEAM_MOUNT_WAIT_MS = 15_000;
export const TEAM_TICK_MS = 30 * 60_000;
const MAX_TEAM_FILE_BYTES = 256 * 1024;
const MAX_TEAM_READ_FILES = 2000;
const MAX_TEAM_READ_BYTES = 16 * 1024 * 1024;
const README_TEXT = `# ${TEAM_MEMORY_BRANCH}\n\nThis branch is written by Worca team memory. Each file under \`${TEAM_NOTES_REL}/\` is one note that an agent or a teammate saved for this repository. Worca shares only the notes of developers who switched team memory on for this project, after a secret check. Do not edit it by hand and do not merge it into other branches; a note's history is this branch's git history.\n`;
const PROTECTION_HINT = `exempt \`${TEAM_MEMORY_BRANCH}\` from branch protection in the repository rules. Worca pushes to it directly, without a pull request`;

export const teamMemoryEvents = new EventEmitter();
const emit = (projectKey, action, extra = {}) => teamMemoryEvents.emit('changed', { projectKey, action, ...extra });

export function teamMemoryRoot() { return join(worcaHome(), 'team-memory'); }
const keyDir = (key) => join(teamMemoryRoot(), 'projects', key);
const snapshotFile = (key) => join(keyDir(key), 'team.json');
const syncFile = (key) => join(keyDir(key), 'sync.json');
const outboxDir = (key) => join(keyDir(key), 'outbox');
const inflightDir = (key) => join(keyDir(key), 'inflight');
const statusDir = (key) => join(keyDir(key), 'status');
const worktreeDir = (key) => join(keyDir(key), 'worktree');
const lockFile = (key) => join(teamMemoryRoot(), 'locks', `${key}.lock`);
const offerFile = (key) => join(teamMemoryRoot(), 'offers', `${key}.json`);
const seedFile = (key) => join(keyDir(key), 'seed.json');
const legacyIdsFile = (key) => join(keyDir(key), 'legacy-ids.json');

const isKey = (key) => typeof key === 'string' && PROJECT_KEY_RE.test(key);
export function isTeamMemoryOn(projectKey) { return isKey(projectKey) && teamMemoryEnabled({ projectKey }); }
export function teamMemoryLoadOf(projectKey) { return isKey(projectKey) ? teamMemoryLoad({ projectKey }) : 'local'; }

function teamError(code, message, extra = {}) { return Object.assign(new Error(message), { code, ...extra }); }
const byName = (map, name) => (map && Object.hasOwn(map, name) ? map[name] : null);
async function readJson(p) { try { return JSON.parse(await readFile(p, 'utf8')); } catch { return null; } }
async function jsonFiles(dir) {
  try { return (await readdir(dir, { withFileTypes: true })).filter((e) => e.isFile() && e.name.endsWith('.json')).map((e) => e.name); }
  catch { return []; }
}

export const TEAM_FORMAT = 2;
export const TEAM_FORMAT_KEY = 'teamFormat';
const contentFields = (meta, body) => [String(meta?.name || ''), String(meta?.description || ''), (meta?.paths || []).join(', '), String(body ?? '').trimEnd()];
function legacyContentHash(meta, body) { return hashText(JSON.stringify(contentFields(meta, body))); }
// Why: A note without roles hashes as before roles counted, so every marker, record and intent of one keeps its value.
export function contentHash(meta, body) {
  const roles = canonicalRoles(meta);
  return roles.length ? hashText(JSON.stringify([...contentFields(meta, body), roles.join(', ')])) : legacyContentHash(meta, body);
}
export function contentIds(meta, body) {
  return { hash: contentHash(meta, body), legacy: canonicalRoles(meta).length ? legacyContentHash(meta, body) : null };
}
const idMatches = (stored, ids) => !!stored && (stored === ids.hash || (ids.legacy !== null && stored === ids.legacy));
function isRolesAware(x) {
  const f = x?.format ?? (typeof x?.text === 'string' ? parseMemoryFile(x.text).meta.extra[TEAM_FORMAT_KEY] : x?.extra?.[TEAM_FORMAT_KEY]);
  return Number(f) >= TEAM_FORMAT;
}
// Why: A legacy copy (an older Worca's push) says nothing about roles: equal but for them is the same note.
const sameAsTeam = (team, ids) => !!team && (team.hash === ids.hash || (ids.legacy !== null && team.hash === ids.legacy && !isRolesAware(team)));
// Why: The frontmatter reader unquotes matching quotes and reads a lone `>`/`|` as a block: quote such a value once more.
const SCALAR_SAFE = (v) => (/^[>|][+-]?$/.test(v) || (v.length >= 2 && /^["']/.test(v) && v.at(-1) === v[0]) ? (v[0] === '"' ? `'${v}'` : `"${v}"`) : v);
export function teamNoteText(meta, body, { author = null } = {}) {
  const roles = canonicalRoles(meta);
  const extra = { [TEAM_FORMAT_KEY]: String(TEAM_FORMAT), ...(roles.length ? { roles: SCALAR_SAFE(roles.join(', ')) } : {}), ...(author ? { author } : {}) };
  return renderMemoryFile({ name: meta.name, description: meta.description, paths: meta.paths, source: '', updated: meta.updated, extra }, body);
}
// Why: A legacy team copy never removes local roles; a roles-aware one wins only when the local roles went through the team.
// Why: A local `teamFormat` means an older Worca followed a roles-aware copy; its marker ignored roles, so take the team's.
function followedExtra(teamMeta, localMeta, { exact, marker }) {
  const extra = { ...teamMeta.extra, [TEAM_MARKER_KEY]: marker };
  delete extra[TEAM_FORMAT_KEY];
  const roles = isRolesAware(teamMeta) && (exact || isRolesAware(localMeta)) ? teamMeta.extra.roles : localMeta?.extra?.roles;
  if (roles) extra.roles = roles; else delete extra.roles;
  return extra;
}
export function withTeamMarker(text, marker, name, { ownPush = false } = {}) {
  const s = String(text ?? '');
  const { meta, body } = parseMemoryFile(s);
  const own = meta.extra[TEAM_MARKER_KEY] ?? null;
  const keep = marker && own && own !== marker && !ownPush && idMatches(own, contentIds({ ...meta, name }, body)) ? own : (marker ?? null);
  if (own === keep) return s;
  const extra = { ...meta.extra };
  if (keep) extra[TEAM_MARKER_KEY] = keep; else delete extra[TEAM_MARKER_KEY];
  return renderMemoryFile({ ...meta, name, extra }, body);
}
// Why: Call it in the store lock: else a marker a push has just written goes back to the old one.
export async function teamClientText(scope, name, text) {
  if (scope?.kind !== 'project' || !isTeamMemoryOn(scope.projectKey) || !isValidMemoryName(name)) return text;
  const stored = await readMemory(memoryRoot(), scope, name).catch(() => null);
  const marker = stored?.meta.extra[TEAM_MARKER_KEY] || null;
  return withTeamMarker(text, marker, name, { ownPush: !!marker && readStatusNow(scope.projectKey, name)?.pushed === marker });
}
export function noteFindings(meta, body, text = '') {
  const b = String(body ?? '');
  const head = typeof text === 'string' && text.endsWith(b) ? text.slice(0, text.length - b.length) : '';
  const shift = (head.match(/\n/g) || []).length;
  const field = (name, value) => scanSecrets(String(value ?? '')).map((f) => ({ ...f, field: name, line: null }));
  const fields = [
    ...field('name', meta?.name), ...field('description', meta?.description), ...field('paths', (meta?.paths || []).join(', ')),
    ...field('updated', meta?.updated),
    // Why: As stored: the canonical form lower-cases, which hides an upper-case token from the scan of the rendered line.
    ...field('roles', meta?.extra?.roles),
  ];
  let rendered = [];
  try {
    const lines = teamNoteText(meta, '').split('\n');
    const end = lines.indexOf('---', 1);
    rendered = scanSecrets(lines.slice(1, end).join('\n')).map((f) => ({ ...f, field: /^(\w+):/.exec(lines[f.line] || '')?.[1] || 'name', line: null }));
  } catch {}
  const slot = (f) => `${f.field}\0${f.kind === 'secret' ? 'secret' : f.rule}`;
  const seen = new Set(fields.map(slot));
  return [
    ...fields, ...rendered.filter((f) => !seen.has(slot(f))),
    ...scanSecrets(b).map((f) => ({ ...f, field: 'body', line: f.line ? f.line + shift : null })),
  ];
}
function noteEntry(name, text, bytes = Buffer.byteLength(text, 'utf8')) {
  const { meta, body } = parseMemoryFile(text);
  return { text, hash: contentHash({ ...meta, name }, body), description: meta.description, paths: meta.paths, roles: canonicalRoles(meta),
    format: isRolesAware(meta) ? TEAM_FORMAT : 1, updated: meta.updated || null, author: meta.extra.author || null, bytes };
}

const statusPath = (key, name) => join(statusDir(key), `${name}.json`);
async function readStatus(key, name) { const s = await readJson(statusPath(key, name)); return s && typeof s === 'object' ? s : null; }
function readJsonNow(p) { try { const s = JSON.parse(readFileSync(p, 'utf8')); return s && typeof s === 'object' ? s : null; } catch { return null; } }
function readStatusNow(key, name) { return readJsonNow(statusPath(key, name)); }
function writeStatus(key, name, s) { writeJsonAtomic(statusPath(key, name), s); }
// Why: A legacy hash is ambiguous (an older Worca's sync, or roles added later): only notes listed here answer to it.
function readLegacyIds(key) {
  const j = readJsonNow(legacyIdsFile(key));
  return j && j.schema === 1 && j.notes && typeof j.notes === 'object' && !Array.isArray(j.notes) ? j : null;
}
function writeLegacyIds(key, notes) { writeJsonAtomic(legacyIdsFile(key), { schema: 1, notes }); }
const gatedIds = (ids, legacyIds, name) => (ids.legacy === null || !legacyIds || (Object.hasOwn(legacyIds.notes, name) && legacyIds.notes[name] === ids.hash) ? ids : { ...ids, legacy: null });
function setLegacyId(key, name, hash) {
  const cur = readLegacyIds(key);
  if (!cur || (hash ? cur.notes[name] === hash : !Object.hasOwn(cur.notes, name))) return;
  const notes = { ...cur.notes };
  if (hash) notes[name] = hash; else delete notes[name];
  writeLegacyIds(key, notes);
}
async function removeStatus(key, name) { await rm(statusPath(key, name), { force: true }); }
const keptRecord = (hash, at) => ({ state: 'kept', hash, sharedHash: null, reason: null, findings: null, error: null, at });
const baselineRecord = (hash, kept, at) => ({ ...keptRecord(hash, at), kept: kept && kept !== hash ? kept : null });
const keptHashOf = (s) => (s?.state === 'kept' ? s.hash : s?.kept) || null;
const isKeptHash = (s, ids) => idMatches(keptHashOf(s), ids) || (s?.state === 'kept' && idMatches(s.kept, ids));
const sharedFromHere = (s, { restore = false } = {}) => !!s?.sharedHash && (!restore || s.pushed === s.sharedHash);
async function readStatuses(key) {
  const out = Object.create(null);
  for (const f of await jsonFiles(statusDir(key))) {
    const name = f.slice(0, -'.json'.length);
    const s = isValidMemoryName(name) ? await readStatus(key, name) : null;
    if (s) out[name] = s;
  }
  return out;
}
function writeEntry(key, name, entry) { writeJsonAtomic(join(outboxDir(key), `${name}.json`), entry); }
async function removeEntry(key, name) { await rm(join(outboxDir(key), `${name}.json`), { force: true }); }
async function queuedNames(key) {
  const names = new Set();
  for (const d of [outboxDir(key), inflightDir(key)]) for (const f of await jsonFiles(d)) names.add(f.slice(0, -'.json'.length));
  return names;
}
export async function readTeamSnapshot(projectKey) {
  if (!isKey(projectKey)) return null;
  const s = await readJson(snapshotFile(projectKey));
  if (!s || s.schema !== 1 || !s.notes || typeof s.notes !== 'object' || Array.isArray(s.notes)) return null;
  const notes = Object.create(null);
  for (const [name, n] of Object.entries(s.notes)) if (n && typeof n === 'object' && typeof n.text === 'string' && typeof n.hash === 'string') notes[name] = n;
  return { ...s, notes };
}
function writeSnapshot(key, snap) { writeJsonAtomic(snapshotFile(key), snap); }
async function readSyncState(key) { return (await readJson(syncFile(key))) || {}; }
async function writeSyncState(key, patch) { writeJsonAtomic(syncFile(key), { ...(await readSyncState(key)), ...patch }); }

async function projectDirFor(key, explicit = null) {
  if (explicit) return explicit;
  const p = (await listProjects()).find((x) => x && x.key === key && x.exists !== false);
  if (p) return p.path;
  const s = await readSyncState(key);
  return typeof s.projectDir === 'string' && existsSync(s.projectDir) ? s.projectDir : null;
}

// Why: A legacy-only marker is a change while the team still holds what this machine synced, so the roles reach the team.
async function unchangedSinceSync(marker, ids, name, snapshot) {
  if (!marker) return false;
  if (marker === ids.hash) return true;
  if (ids.legacy === null || marker !== ids.legacy) return false;
  return teamNoteFor(await snapshot(), name)?.hash !== marker;
}
const _turns = createKeyedQueue();
function inTurn(projectKey, fn) { return _turns.run(projectKey, fn); }
function inTeamLockThenStoreLockThenTurn(projectKey, fn) {
  return withQueuedLock(lockFile(projectKey), () => withStoreLock(memoryRoot(), () => inTurn(projectKey, fn)));
}
export async function queueTeamChanges(projectKey, names, opts = {}) {
  if (!isTeamMemoryOn(projectKey)) return { queued: [], blocked: [], skipped: 'disabled' };
  return inTurn(projectKey, () => queueNow(projectKey, names, opts));
}
async function queueNow(projectKey, names, { force = false, restore = false, source = null, flush = true, now = new Date().toISOString() } = {}) {
  if (!isTeamMemoryOn(projectKey)) return { queued: [], blocked: [], skipped: 'disabled' };
  const scope = projectScope(projectKey);
  const out = { queued: [], blocked: [] };
  let snap;
  const snapshotNow = async () => (snap === undefined ? (snap = await readTeamSnapshot(projectKey)) : snap);
  const holds = async (name) => holdApplies(await snapshotNow(), name);
  const legacyIds = readLegacyIds(projectKey);
  for (const name of new Set(Array.isArray(names) ? names : [])) {
    if (!isValidMemoryName(name)) continue;
    const local = await readMemory(memoryRoot(), scope, name).catch(() => null);
    const status = await readStatus(projectKey, name);
    const queuedEntry = await readJson(join(outboxDir(projectKey), `${name}.json`));
    const pushingEntry = await readJson(join(inflightDir(projectKey), `${name}.json`));
    const queuedOp = queuedEntry?.op ?? null;
    const pushingOp = pushingEntry?.op ?? null;
    const underDelete = !!queuedEntry?.teamDelete;
    const dropQueued = async () => {
      if (!underDelete) return removeEntry(projectKey, name);
      if (isTeamMemoryOn(projectKey)) writeEntry(projectKey, name, { op: 'delete', force: false, at: now, source: queuedEntry.source ?? source });
    };
    let hash = null;
    let forced = !!force;
    if (local) {
      const meta = { ...local.meta, name };
      const ids = gatedIds(contentIds(meta, local.body), legacyIds, name);
      hash = ids.hash;
      const marker = meta.extra[TEAM_MARKER_KEY] ?? null;
      if (isHeldSource(meta.source)) {
        if (queuedOp !== 'delete') await dropQueued();
        const reason = 'held for review: a sandbox run wrote it. Approve it in Memory first';
        const prev = readStatusNow(projectKey, name);
        writeStatus(projectKey, name, { state: 'blocked', hash, sharedHash: prev?.sharedHash ?? null, kept: keptHashOf(prev), reason, findings: [], error: null, at: now });
        out.blocked.push({ name, reason });
        continue;
      }
      if (restore && meta.extra[TEAM_MARKER_KEY] && !status?.sharedHash && status?.state !== 'removed'
        && await setMemoryExtra(memoryRoot(), scope, name, TEAM_MARKER_KEY, null, { expectHash: hashText(local.text) }).catch(() => false)) {
        meta.extra = { ...meta.extra };
        delete meta.extra[TEAM_MARKER_KEY];
      }
      if (!force && status?.state === 'held' && await holds(name)) {
        if (status.hash !== hash) writeStatus(projectKey, name, { ...(readStatusNow(projectKey, name) || status), hash, at: now });
        continue;
      }
      if (restore && idMatches(marker, ids) && status?.sharedHash !== marker && sharedFromHere(status, { restore })) forced = true;
      if (!forced && (queuedOp === 'delete' || pushingOp === 'delete') && idMatches(status?.hash, ids)) continue;
      if (!forced && status?.state === 'kept' && idMatches(status.hash, ids)) continue;
      if (!forced && isKeptHash(status, ids) && !idMatches(marker, ids)) {
        if (queuedEntry?.force || pushingEntry?.force) continue;
        if (queuedOp !== 'delete') await dropQueued();
        const cur = readStatusNow(projectKey, name) || {};
        const deleting = underDelete || queuedOp === 'delete' || pushingOp === 'delete' || !!pushingEntry?.teamDelete;
        writeStatus(projectKey, name, deleting ? { ...cur, state: 'deleting', hash, kept: hash, reason: null, findings: null, error: null, at: now }
          : { ...baselineRecord(hash, cur.state === 'kept' && !idMatches(cur.hash, ids) ? cur.hash : null, now), sharedHash: marker ? cur.sharedHash ?? null : null });
        continue;
      }
      if (!forced && await unchangedSinceSync(marker, ids, name, snapshotNow)) {
        if (queuedOp === 'delete' || pushingOp === 'delete' || queuedEntry?.force || pushingEntry?.force) continue;
        if (underDelete) {
          await dropQueued();
          writeStatus(projectKey, name, { ...(readStatusNow(projectKey, name) || {}), state: 'deleting', hash, sharedHash: null, reason: null, findings: null, error: null, at: now });
          continue;
        }
        await removeEntry(projectKey, name);
        if (status && status.state !== 'shared') writeStatus(projectKey, name, { ...status, state: 'shared', hash, sharedHash: marker, kept: keptHashOf(status), reason: null, findings: null, error: null, at: now });
        continue;
      }
      if (!forced && status?.state === 'blocked' && idMatches(status.hash, ids) && status.findings?.some((f) => f?.rule === 'remote')) continue;
      const findings = noteFindings(meta, local.body, local.text);
      if (findings.length) {
        if (queuedOp !== 'delete') await dropQueued();
        const reason = describeFindings(findings);
        const prev = readStatusNow(projectKey, name);
        writeStatus(projectKey, name, { state: 'blocked', hash, sharedHash: prev?.sharedHash ?? null, kept: keptHashOf(prev), reason, findings, error: null, at: now });
        out.blocked.push({ name, reason });
        continue;
      }
    } else if (!force && status?.state === 'held' && await holds(name)) {
      const held = readStatusNow(projectKey, name) || status;
      writeStatus(projectKey, name, baselineRecord(held.hash, held.kept, now));
      continue;
    } else if (queuedOp === 'delete') {
      continue;
    } else if (!underDelete && !existsSync(join(inflightDir(projectKey), `${name}.json`)) && !sharedFromHere(readStatusNow(projectKey, name), { restore })) {
      // Why: Claim first, then the record: a push writes the record, then drops its claim; else the deletion is lost.
      await removeEntry(projectKey, name);
      const base = keptHashOf(readStatusNow(projectKey, name));
      if (base) writeStatus(projectKey, name, keptRecord(base, now)); else if (status) await removeStatus(projectKey, name);
      continue;
    }
    if (!isTeamMemoryOn(projectKey)) { out.skipped = 'disabled'; break; }
    const teamDelete = underDelete || queuedOp === 'delete' || pushingOp === 'delete';
    writeEntry(projectKey, name, { op: !local && teamDelete ? 'delete' : 'sync', force: forced, at: now, source, ...(local && teamDelete ? { teamDelete: true } : {}) });
    const prev = readStatusNow(projectKey, name);
    writeStatus(projectKey, name, { state: local ? 'pending' : 'deleting', hash, sharedHash: prev?.sharedHash ?? null, kept: keptHashOf(prev), reason: null, findings: null, error: null, at: now });
    out.queued.push(name);
  }
  if (out.blocked.length) emit(projectKey, 'blocked', { names: out.blocked.map((b) => b.name) });
  if (out.queued.length && flush) scheduleTeamFlush(projectKey);
  return out;
}

const spelledAs = (name, names) => (names.includes(name) ? name : names.find((n) => n.toLowerCase() === name.toLowerCase()) ?? null);
export async function deleteTeamNote(projectKey, name, { flush = true, now = new Date().toISOString() } = {}) {
  if (!isTeamMemoryOn(projectKey)) throw teamError('DISABLED', 'team memory is off for this project');
  if (!isValidMemoryName(name)) throw teamError('ENAME', `invalid memory name ${JSON.stringify(name)}`);
  const scope = projectScope(projectKey);
  await inTurn(projectKey, async () => {
    if (!isTeamMemoryOn(projectKey)) throw teamError('DISABLED', 'team memory is off for this project');
    name = spelledAs(name, (await listMemory(memoryRoot(), scope).catch(() => [])).map((e) => e.name))
      ?? spelledAs(name, Object.keys((await readTeamSnapshot(projectKey))?.notes || {})) ?? name;
    writeEntry(projectKey, name, { op: 'delete', force: false, at: now, source: 'user' });
    const local = await readMemory(memoryRoot(), scope, name).catch(() => null);
    const hash = local ? contentHash({ ...local.meta, name }, local.body) : null;
    const kept = (local && local.meta.extra[TEAM_MARKER_KEY]) || hash;
    writeStatus(projectKey, name, { ...(readStatusNow(projectKey, name) || {}), state: 'deleting', hash, kept, sharedHash: null, reason: null, findings: null, error: null, at: now });
  });
  await withStoreLock(memoryRoot(), async () => {
    const local = await readMemory(memoryRoot(), scope, name).catch(() => null);
    if (local?.meta.extra[TEAM_MARKER_KEY]) await setMemoryExtra(memoryRoot(), scope, name, TEAM_MARKER_KEY, null);
  });
  if (flush) scheduleTeamFlush(projectKey);
  return { queued: [name] };
}

async function restoreClaim(key, f) {
  const src = join(inflightDir(key), f);
  const dst = join(outboxDir(key), f);
  // Why: link fails when a newer intent is there; a check and then a rename could replace that intent.
  const code = await link(src, dst).then(() => null, (err) => err?.code || 'ERR');
  if (code === 'ENOENT' && !existsSync(src)) return;
  if (code && code !== 'EEXIST') {
    if (!existsSync(dst)) { await rename(src, dst).catch(() => {}); return; }
  }
  if (readJsonNow(src)?.teamDelete) {
    const cur = readJsonNow(dst);
    if (cur && cur.op !== 'delete' && !cur.teamDelete) writeEntry(key, f.slice(0, -'.json'.length), { ...cur, teamDelete: true });
  }
  await rm(src, { force: true });
}
async function claimEntries(key) {
  await mkdir(outboxDir(key), { recursive: true });
  await mkdir(inflightDir(key), { recursive: true });
  for (const f of await jsonFiles(inflightDir(key))) await restoreClaim(key, f);
  const claimed = [];
  for (const f of await jsonFiles(outboxDir(key))) {
    const name = f.slice(0, -'.json'.length);
    if (!isValidMemoryName(name)) { await rm(join(outboxDir(key), f), { force: true }); continue; }
    try { await rename(join(outboxDir(key), f), join(inflightDir(key), f)); } catch { continue; }
    let entry = null;
    try { entry = JSON.parse(await readFile(join(inflightDir(key), f), 'utf8')); }
    catch (err) {
      if (!(err instanceof SyntaxError)) { await restoreClaim(key, f); continue; }
    }
    claimed.push({ name, entry: entry && typeof entry === 'object' ? entry : { op: 'sync' } });
  }
  return claimed;
}
async function releaseClaims(key, claimed) {
  for (const { name } of claimed) await rm(join(inflightDir(key), `${name}.json`), { force: true });
}
async function failFlush(key, claimed, code, stderr, hint = null) {
  const on = isTeamMemoryOn(key);
  for (const { name } of claimed) {
    const f = `${name}.json`;
    if (on) await restoreClaim(key, f); else await rm(join(inflightDir(key), f), { force: true });
    const st = readStatusNow(key, name);
    if (st) writeStatus(key, name, { ...st, error: code });
  }
  await writeSyncState(key, { lastError: String(stderr || code).trim(), lastErrorCode: code, lastErrorAt: new Date().toISOString(), hint });
  emit(key, 'flush-failed', { code });
  return { ok: false, code, stderr: String(stderr || ''), hint, pushed: 0 };
}
async function planOps(key, claimed) {
  const scope = projectScope(key);
  const ops = [];
  let snap;
  const snapshotNow = async () => (snap === undefined ? (snap = await readTeamSnapshot(key)) : snap);
  const legacyIds = readLegacyIds(key);
  for (const { name, entry } of claimed) {
    const status = await readStatus(key, name);
    const local = entry.op === 'delete' ? null : await readMemory(memoryRoot(), scope, name).catch(() => null);
    if (!local) {
      if (entry.op !== 'delete' && existsSync(join(scopeDir(memoryRoot(), scope), `${name}.md`))) { await restoreClaim(key, `${name}.json`); continue; }
      if (entry.op === 'delete' || entry.teamDelete || status?.sharedHash) ops.push({ name, kind: 'delete', team: entry.op === 'delete' || !!entry.teamDelete });
      else if (status) {
        const base = keptHashOf(readStatusNow(key, name));
        if (base) writeStatus(key, name, keptRecord(base, new Date().toISOString())); else await removeStatus(key, name);
      }
      continue;
    }
    const meta = { ...local.meta, name };
    const ids = gatedIds(contentIds(meta, local.body), legacyIds, name);
    const hash = ids.hash;
    const marker = meta.extra[TEAM_MARKER_KEY] ?? null;
    if (isHeldSource(meta.source)) {
      writeStatus(key, name, { state: 'blocked', hash, sharedHash: status?.sharedHash ?? null, kept: keptHashOf(status),
        reason: 'held for review: a sandbox run wrote it. Approve it in Memory first', findings: [], error: null, at: new Date().toISOString() });
      emit(key, 'blocked', { names: [name] });
      if (entry.teamDelete) ops.push({ name, kind: 'delete', team: true });
      continue;
    }
    if (!entry.force && await unchangedSinceSync(marker, ids, name, snapshotNow)) { if (entry.teamDelete) ops.push({ name, kind: 'delete', team: true }); continue; }
    if (!entry.force && isKeptHash(status, ids)) { if (entry.teamDelete) ops.push({ name, kind: 'delete', team: true }); continue; }
    const findings = noteFindings(meta, local.body, local.text);
    if (findings.length) {
      writeStatus(key, name, { state: 'blocked', hash, sharedHash: status?.sharedHash ?? null, kept: keptHashOf(status), reason: describeFindings(findings), findings, error: null, at: new Date().toISOString() });
      emit(key, 'blocked', { names: [name] });
      if (entry.teamDelete) ops.push({ name, kind: 'delete', team: true });
      continue;
    }
    // Why: Shared only for its roles: the push checks the branch again (`base`), so a teammate's newer version is never reverted.
    const base = !entry.force && !entry.teamDelete && marker && marker !== hash && marker === ids.legacy ? marker : null;
    ops.push({ name, kind: 'upsert', meta, body: local.body, hash, readHash: hashText(local.text), ...(base ? { base } : {}) });
  }
  return ops;
}
async function applyOps(dir, ops, author) {
  const notes = join(dir, ...TEAM_NOTES_REL.split('/'));
  for (const p of [join(dir, TEAM_MEMORY_DIR), notes]) {
    const st = await lstat(p).catch(() => null);
    if (st && !st.isDirectory()) return { code: 'BRANCH_UNSAFE', stderr: `${p} on ${TEAM_MEMORY_BRANCH} is not a plain directory` };
  }
  await mkdir(notes, { recursive: true });
  const ls = await runTeamGit(dir, ['ls-files', '-z', '--', `${TEAM_NOTES_REL}/`]);
  if (!ls.ok) return { code: 'COMMIT_FAILED', stderr: ls.stderr };
  const onBranch = ls.stdout.split('\0').filter(Boolean);
  // Why: A roles-only share (planOps `base`) goes only while the branch, as fetched now, still holds what this machine synced.
  for (const op of ops) if (op.base) op.skipped = (await branchNoteHash(notes, op.name)) !== op.base;
  // Why: Deletions first: else a note renamed only in case is deleted right after it is written.
  for (const op of [...ops].filter((o) => !o.skipped).sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'delete' ? -1 : 1))) {
    const file = join(notes, `${op.name}.md`);
    const rel = `${TEAM_NOTES_REL}/${op.name}.md`;
    for (const twin of onBranch.filter((p) => p !== rel && p.toLowerCase() === rel.toLowerCase())) {
      const t = await runTeamGit(dir, ['rm', '-r', '--cached', '--ignore-unmatch', '-q', '--', twin]);
      if (!t.ok) return { code: 'COMMIT_FAILED', stderr: t.stderr };
      await rm(join(dir, ...twin.split('/')), { force: true, recursive: true });
    }
    await rm(file, { force: true, recursive: true });
    const r = op.kind === 'delete'
      ? await runTeamGit(dir, ['rm', '-r', '--cached', '--ignore-unmatch', '-q', '--', rel])
      : (await writeFile(file, teamNoteText(op.meta, op.body, { author }), 'utf8'), await runTeamGit(dir, ['add', '-f', '--', rel]));
    if (!r.ok) return { code: 'COMMIT_FAILED', stderr: r.stderr };
  }
  return null;
}
async function branchNoteHash(notes, name) {
  const file = join(notes, `${name}.md`);
  const st = await lstat(file).catch(() => null);
  if (!st || !st.isFile() || st.size > MAX_TEAM_READ_BYTES) return null;
  return noteEntry(name, await readFile(file, 'utf8')).hash;
}
async function verifyOps(dir, ops) {
  for (const op of ops.filter((o) => !o.skipped)) {
    const inHead = await runTeamGit(dir, ['cat-file', '-e', `HEAD:${TEAM_NOTES_REL}/${op.name}.md`]);
    if ((op.kind === 'upsert') !== inHead.ok) return `${TEAM_MEMORY_BRANCH} does not hold the expected state of ${op.name}.md`;
  }
  return null;
}
function hostRefusedNames(stderr, ops) {
  const upserts = new Set(ops.filter((o) => o.kind === 'upsert').map((o) => o.name));
  const out = new Set();
  if (!/secret/i.test(String(stderr || ''))) return out;
  const re = new RegExp(`${TEAM_NOTES_REL.replace(/[.]/g, '\\.')}/([A-Za-z0-9._-]+)\\.md\\b`, 'g');
  for (const m of String(stderr || '').matchAll(re)) if (upserts.has(m[1])) out.add(m[1]);
  return out;
}
// Why: Pinning a note needs a push the remote accepted; a half that pushed nothing (skipped ops only) proves nothing.
async function bisectRefusal(key, dir0, ops, opts, releaseSkipped = async () => {}) {
  const landed = [];
  let pending = ops, failure = null, accepted = false, pushed = 0;
  const land = async (mine, r) => {
    await releaseSkipped(mine.filter((o) => o.skipped));
    await finishFlush(key, mine, r.dir);
    landed.push(...mine);
    if (r.pushed === true) { accepted = true; pushed += mine.filter((o) => !o.skipped).length; }
  };
  while (isTeamMemoryOn(key)) {
    if (pending.length === 1) {
      const r = await pushOps(key, dir0, pending, opts);
      if (r.ok) { await land(pending, r); return { landed, pushed, refused: null, failure: null }; }
      const pinned = r.code === 'PUSH_REJECTED' && pending[0].kind === 'upsert' && accepted;
      return { landed, pushed, refused: pinned ? pending[0].name : null, failure: r };
    }
    const a = pending.slice(0, Math.ceil(pending.length / 2));
    const b = pending.slice(a.length);
    let next = null;
    for (const [mine, other] of [[a, b], [b, a]]) {
      const r = await pushOps(key, dir0, mine, opts);
      if (r.ok) { await land(mine, r); next = other; break; }
      failure = r;
      if (r.code !== 'PUSH_REJECTED') return { landed, pushed, refused: null, failure };
    }
    if (!next) return { landed, pushed, refused: null, failure };
    pending = next;
  }
  return { landed, pushed, refused: null, failure };
}
function commitMessage(ops) {
  const list = (xs) => (xs.length > 5 ? `${xs.slice(0, 5).join(', ')} +${xs.length - 5}` : xs.join(', '));
  const up = ops.filter((o) => o.kind === 'upsert').map((o) => o.name);
  const del = ops.filter((o) => o.kind === 'delete').map((o) => o.name);
  return `memory: ${[up.length ? `update ${list(up)}` : '', del.length ? `remove ${list(del)}` : ''].filter(Boolean).join('; ')}`;
}
async function createTeamBranch(projectDir) {
  let sha;
  try {
    sha = await orphanCommit(projectDir, { 'README.md': README_TEXT, [`${TEAM_MEMORY_DIR}/config.json`]: `${JSON.stringify({ schema: 1 }, null, 2)}\n` },
      `memory: start ${TEAM_MEMORY_BRANCH}`, 'git-user');
  } catch (err) { return { ok: false, code: err?.code || 'COMMIT_FAILED', stderr: String(err?.stderr || err?.message || err) }; }
  const push = await runTeamGit(projectDir, ['push', '--no-verify', 'origin', `${sha}:refs/heads/${TEAM_MEMORY_BRANCH}`], { timeoutMs: 120_000 });
  if (push.ok || isNonFastForward(push.stderr)) return { ok: true, created: push.ok };
  return { ok: false, code: 'PUSH_REJECTED', stderr: push.stderr, hint: pushHint(push.stderr, PROTECTION_HINT) };
}
async function pushOps(key, projectDir, ops, { hooks, sleep, random }) {
  const author = (await gitUserName(projectDir)) || null;
  const identity = await identityArgs(projectDir, 'git-user');
  const attempt = async () => {
    let dir;
    try { dir = await ensureBranchWorktree(worktreeDir(key), projectDir, TEAM_MEMORY_BRANCH); }
    catch (err) {
      const stderr = String(err?.stderr || err?.message || err);
      return { ok: false, code: err?.code || 'WORKTREE_FAILED', stderr, missing: MISSING_REMOTE_REF.test(stderr) };
    }
    const r = await commitToTeamBranch({
      dir, projectDir, branch: TEAM_MEMORY_BRANCH, identity, hooks, sleep, random, message: commitMessage(ops),
      apply: (wt) => applyOps(wt, ops, author), verify: (wt) => verifyOps(wt, ops),
    });
    return { ...r, dir };
  };
  let r = await attempt();
  if (!r.ok && r.missing && ops.every((o) => o.kind === 'delete')) return { ok: true, attempts: r.attempts || 1, pushed: false, missing: true, dir: null };
  if (!r.ok && r.missing) {
    const made = await createTeamBranch(projectDir);
    if (!made.ok) return made;
    r = await attempt();
  }
  return r.ok || r.code !== 'PUSH_REJECTED' ? r : { ...r, hint: pushHint(r.stderr, PROTECTION_HINT) };
}
async function finishFlush(key, pushedOps, dir) {
  const ops = pushedOps.filter((o) => !o.skipped);
  const at = new Date().toISOString();
  const scope = projectScope(key);
  const changed = [];
  await withStoreLock(memoryRoot(), async () => {
    for (const op of ops) {
      const newer = await readJson(join(outboxDir(key), `${op.name}.json`));
      if (op.kind === 'delete') {
        const survivor = newer ? null : await readMemory(memoryRoot(), scope, op.name).catch(() => null);
        const st = readStatusNow(key, op.name);
        const keep = !!newer || st?.state === 'blocked';
        if (keep) writeStatus(key, op.name, { ...(st || {}), sharedHash: null });
        else if (survivor && op.team) writeStatus(key, op.name, baselineRecord(contentHash({ ...survivor.meta, name: op.name }, survivor.body), st?.kept, at));
        else if (!survivor && keptHashOf(st)) writeStatus(key, op.name, keptRecord(keptHashOf(st), at));
        else await removeStatus(key, op.name);
        const cur = newer?.teamDelete ? readJsonNow(join(outboxDir(key), `${op.name}.json`)) : null;
        if (cur?.teamDelete) writeEntry(key, op.name, { ...cur, teamDelete: false });
        await setMemoryExtra(memoryRoot(), scope, op.name, TEAM_MARKER_KEY, null).catch(() => false);
        continue;
      }
      const st = readStatusNow(key, op.name);
      const keep = !!newer || (st?.state === 'blocked' && st.hash !== op.hash);
      const underTeamDelete = newer?.op === 'delete' || !!newer?.teamDelete;
      writeStatus(key, op.name, keep ? { ...(st || {}), sharedHash: op.hash, pushed: op.hash, kept: underTeamDelete ? op.hash : null }
        : { ...(st || {}), state: 'shared', hash: op.hash, sharedHash: op.hash, pushed: op.hash, kept: null, reason: null, findings: null, error: null, at });
      if (underTeamDelete) continue;
      if (await setMemoryExtra(memoryRoot(), scope, op.name, TEAM_MARKER_KEY, op.hash, { expectHash: op.readHash }).catch(() => false)) continue;
      const cur = await readMemory(memoryRoot(), scope, op.name).catch(() => null);
      if (cur) await setMemoryExtra(memoryRoot(), scope, op.name, TEAM_MARKER_KEY, op.hash, { expectHash: hashText(cur.text) }).catch(() => false);
      if (keep) continue;
      if (cur && contentHash({ ...cur.meta, name: op.name }, cur.body) !== op.hash) changed.push({ name: op.name, pushed: op.hash, seen: st?.hash ?? null });
    }
  });
  if (changed.length) {
    await inTurn(key, async () => {
      if (!isTeamMemoryOn(key)) return;
      const undone = [];
      for (const c of changed) {
        const cur = await readMemory(memoryRoot(), scope, c.name).catch(() => null);
        // Why: Gated: a roles-added write's legacy identity equals this version's roles-less hash; that is no undo.
        const ids = cur ? gatedIds(contentIds({ ...cur.meta, name: c.name }, cur.body), readLegacyIds(key), c.name) : null;
        if (ids && ids.hash !== c.pushed && (idMatches(c.seen, ids) || idMatches(readStatusNow(key, c.name)?.hash, ids))) undone.push(c.name);
      }
      if (undone.length) await queueNow(key, undone, { force: true, source: 'team-memory' });
    }).catch(() => {});
  }
  const snapshot = dir ? await snapshotFromWorktree(dir, at, (await readTeamSnapshot(key))?.headSha)
    : { schema: 1, branch: TEAM_MEMORY_BRANCH, headSha: null, fetchedAt: at, missing: true, notes: {} };
  writeSnapshot(key, snapshot);
  await writeSyncState(key, { lastSyncAt: at, lastError: null, lastErrorCode: null, lastErrorAt: null, hint: null });
  emit(key, 'flushed', { count: ops.length });
  if (isTeamMemoryOn(key)) await reconcileTracked(key, snapshot, { at });
}

export async function flushTeamMemory(projectKey, { projectDir = null, hooks = {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), random = Math.random } = {}) {
  if (!isKey(projectKey)) return { ok: false, code: 'BAD_REQUEST', stderr: `invalid project key ${JSON.stringify(projectKey)}`, pushed: 0 };
  if (!isTeamMemoryOn(projectKey)) { await discardTeamState(projectKey, { projectDir }).catch(() => {}); return { ok: true, skipped: 'disabled', pushed: 0 }; }
  try {
    return await withQueuedLock(lockFile(projectKey), async () => {
      if (!isTeamMemoryOn(projectKey)) return { ok: true, skipped: 'disabled', pushed: 0 };
      const claimed = await claimEntries(projectKey);
      if (!claimed.length) return { ok: true, pushed: 0 };
      const dir0 = await projectDirFor(projectKey, projectDir);
      if (!dir0) return failFlush(projectKey, claimed, 'NO_LOCAL_PROJECT', `no local checkout of ${projectKey} is known to Worca on this machine`);
      let ops = await planOps(projectKey, claimed);
      const pushing = new Set(ops.map((o) => o.name));
      await releaseClaims(projectKey, claimed.filter((c) => !pushing.has(c.name)));
      let inPush = claimed.filter((c) => pushing.has(c.name));
      if (!ops.length) return { ok: true, pushed: 0 };
      let r = await pushOps(projectKey, dir0, ops, { hooks, sleep, random });
      let refused = !r.ok && r.code === 'PUSH_REJECTED' ? hostRefusedNames(r.stderr, ops) : new Set();
      let landed = 0;
      if (!r.ok && r.code === 'PUSH_REJECTED' && !refused.size && ops.length > 1) {
        const b = await bisectRefusal(projectKey, dir0, ops, { hooks, sleep, random },
          (skippedOps) => releaseClaims(projectKey, inPush.filter((c) => skippedOps.some((o) => o.name === c.name))));
        const done = new Set(b.landed.map((o) => o.name));
        await releaseClaims(projectKey, inPush.filter((c) => done.has(c.name)));
        inPush = inPush.filter((c) => !done.has(c.name));
        ops = ops.filter((o) => !done.has(o.name));
        landed = b.pushed;
        if (!ops.length) return { ok: true, pushed: landed };
        if (b.refused) refused = new Set([b.refused]); else if (b.failure) r = b.failure;
      }
      if (refused.size) {
        for (const op of ops.filter((o) => refused.has(o.name))) {
          if (await readJson(join(outboxDir(projectKey), `${op.name}.json`))) continue;
          const st = readStatusNow(projectKey, op.name);
          writeStatus(projectKey, op.name, { state: 'blocked', hash: op.hash, sharedHash: st?.sharedHash ?? null, kept: keptHashOf(st), reason: 'the remote refused it (secret scanning or a repository rule)',
            findings: [{ rule: 'remote', kind: 'remote', label: 'refused by the remote', field: 'body', line: null }], error: null, at: new Date().toISOString() });
        }
        emit(projectKey, 'blocked', { names: [...refused] });
        const carried = new Set(inPush.filter((c) => refused.has(c.name) && c.entry?.teamDelete).map((c) => c.name));
        await releaseClaims(projectKey, inPush.filter((c) => refused.has(c.name) && !carried.has(c.name)));
        ops = [...ops.filter((o) => !refused.has(o.name)), ...[...carried].map((name) => ({ name, kind: 'delete', team: true }))];
        inPush = inPush.filter((c) => !refused.has(c.name) || carried.has(c.name));
        if (!ops.length) return failFlush(projectKey, [], r.code, r.stderr, null);
        if (!isTeamMemoryOn(projectKey)) return failFlush(projectKey, inPush, r.code, r.stderr, null);
        r = await pushOps(projectKey, dir0, ops, { hooks, sleep, random });
      }
      if (!r.ok) return failFlush(projectKey, inPush, r.code, r.stderr, r.hint || null);
      // Why: A skipped roles-only share is done: its claim goes first, so the follow after the push brings the teammate's version.
      const skipped = new Set(ops.filter((o) => o.skipped).map((o) => o.name));
      await releaseClaims(projectKey, inPush.filter((c) => skipped.has(c.name)));
      await finishFlush(projectKey, ops, r.dir);
      await releaseClaims(projectKey, inPush.filter((c) => !skipped.has(c.name)));
      return { ok: true, pushed: landed + (r.missing || r.pushed === false ? 0 : ops.length - skipped.size), attempts: r.attempts };
    });
  } catch (err) {
    return { ok: false, code: err?.code || 'FLUSH_FAILED', stderr: String(err?.message || err), pushed: 0 };
  }
}

const _scheduled = new Map();
const _inflight = new Set();
export function scheduleTeamFlush(projectKey, opts = {}) {
  if (_scheduled.has(projectKey)) return _scheduled.get(projectKey);
  const p = new Promise((r) => setImmediate(r)).then(() => { _scheduled.delete(projectKey); return flushTeamMemory(projectKey, opts); });
  _scheduled.set(projectKey, p);
  _inflight.add(p);
  void p.catch(() => {}).finally(() => _inflight.delete(p));
  return p;
}
export async function drainTeamMemoryFlushes({ timeoutMs = 30_000 } = {}) {
  if (!_inflight.size) return;
  await Promise.race([Promise.allSettled([..._inflight]), new Promise((r) => setTimeout(r, timeoutMs).unref?.())]);
}

async function readTeamNotes(dir, { maxFiles = MAX_TEAM_READ_FILES, maxBytes = MAX_TEAM_READ_BYTES } = {}) {
  const notes = Object.create(null);
  const root = join(dir, ...TEAM_NOTES_REL.split('/'));
  for (const p of [join(dir, TEAM_MEMORY_DIR), root]) {
    const st = await lstat(p).catch(() => null);
    if (!st || !st.isDirectory()) return notes;
  }
  const rootReal = await realpath(root).catch(() => null);
  if (!rootReal) return notes;
  let ents = [];
  try { ents = await readdir(root, { withFileTypes: true }); } catch { return notes; }
  const twins = await caseTwinsOnBranch(dir);
  if (twins.size) console.warn(`[worca] team memory: ${TEAM_MEMORY_BRANCH} holds notes whose names differ only in case (${[...twins].sort().join(', ')}); they are skipped until one of them is removed`);
  let count = 0, bytes = 0, capped = false;
  for (const e of ents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    if (!e.isFile() || !e.name.endsWith('.md')) continue;
    const name = e.name.slice(0, -3);
    if (!isValidMemoryName(name) || twins.has(name.toLowerCase())) continue;
    const p = join(root, e.name);
    const st = await lstat(p).catch(() => null);
    const real = st ? await realpath(p).catch(() => null) : null;
    if (!st || !st.isFile() || st.size > MAX_TEAM_FILE_BYTES || !real || !real.startsWith(rootReal + sep)) continue;
    if (count >= maxFiles || bytes + st.size > maxBytes) { capped = true; break; }
    const text = await readFile(p, 'utf8').catch(() => null);
    if (text !== null) { notes[name] = noteEntry(name, text, st.size); count++; bytes += st.size; }
  }
  if (capped) console.warn(`[worca] team memory: ${TEAM_MEMORY_BRANCH} holds more notes than this machine reads (${maxFiles} notes, ${Math.round(maxBytes / 1024 / 1024)} MiB); the rest are skipped`);
  return notes;
}
async function caseTwinsOnBranch(dir) {
  const ls = await runTeamGit(dir, ['ls-files', '-z', '--', `${TEAM_NOTES_REL}/`]);
  const seen = new Set(), twins = new Set();
  if (!ls.ok) return twins;
  for (const p of ls.stdout.split('\0').filter(Boolean)) {
    const lower = p.slice(TEAM_NOTES_REL.length + 1).replace(/\.md$/, '').toLowerCase();
    if (seen.has(lower)) twins.add(lower); else seen.add(lower);
  }
  return twins;
}
async function deletedOnBranch(dir, prevHead = null) {
  let range = 'HEAD';
  let forkUnknown = false;
  if (prevHead && !(await runTeamGit(dir, ['merge-base', '--is-ancestor', prevHead, 'HEAD'])).ok) {
    const known = (await runTeamGit(dir, ['cat-file', '-e', `${prevHead}^{commit}`])).ok;
    const base = known ? await runTeamGit(dir, ['merge-base', prevHead, 'HEAD']) : null;
    if (base?.ok && base.stdout.trim()) range = `${base.stdout.trim()}..HEAD`;
    forkUnknown = !known;
  }
  const r = await runTeamGit(dir, ['log', '--no-renames', '--diff-filter=D', '--name-only', '--format=', range, '--', `${TEAM_NOTES_REL}/`]);
  const head = await runTeamGit(dir, ['ls-files', '-z', '--', `${TEAM_NOTES_REL}/`]);
  if (!r.ok || !head.ok) return null;
  if (forkUnknown) return [];
  const present = new Set(head.stdout.split('\0').filter(Boolean));
  const names = new Set();
  for (const line of r.stdout.split('\n')) {
    const p = line.trim();
    if (!p.startsWith(`${TEAM_NOTES_REL}/`) || !p.endsWith('.md') || present.has(p)) continue;
    const name = p.slice(TEAM_NOTES_REL.length + 1, -3);
    if (isValidMemoryName(name)) names.add(name);
  }
  return [...names].sort();
}
async function snapshotFromWorktree(dir, at, prevHead = null) {
  const head = await runTeamGit(dir, ['rev-parse', 'HEAD']);
  return { schema: 1, branch: TEAM_MEMORY_BRANCH, headSha: head.ok ? head.stdout.trim() : null, fetchedAt: at, missing: false,
    notes: await readTeamNotes(dir), deleted: await deletedOnBranch(dir, prevHead) };
}

export async function refreshTeamLayer(projectKey, { projectDir = null, maxAgeMs = TEAM_FETCH_TTL_MS, now = Date.now() } = {}) {
  if (!isTeamMemoryOn(projectKey)) return null;
  const idle = (snapshot, extra = {}) => ({ snapshot, followed: [], removed: [], adopted: [], untracked: [], fetched: false, ...extra });
  const recent = (iso) => { const age = now - Date.parse(iso ?? ''); return Number.isFinite(age) && age >= 0 && age < maxAgeMs; };
  const fresh = async () => {
    const snap = await readTeamSnapshot(projectKey);
    return (snap && recent(snap.fetchedAt)) || recent((await readSyncState(projectKey)).lastFetchErrorAt) ? idle(snap) : null;
  };
  const early = await fresh();
  if (early) return early;
  try {
    return await withQueuedLock(lockFile(projectKey), () => refreshLocked(projectKey, { projectDir, now, idle, fresh }));
  } catch (err) {
    return idle(await readTeamSnapshot(projectKey), { error: err?.code || String(err?.message || err) });
  }
}
async function refreshLocked(projectKey, { projectDir, now, idle, fresh }) {
  if (!isTeamMemoryOn(projectKey)) return null;
  const done = await fresh();
  if (done) return done;
  const prev = await readTeamSnapshot(projectKey);
  const dir0 = await projectDirFor(projectKey, projectDir);
  if (!dir0) return idle(prev);
  const at = new Date(now).toISOString();
  const f = await fetchTeamBranch(dir0, TEAM_MEMORY_BRANCH, { timeoutMs: 60_000 });
  let snapshot;
  if (f.ok) {
    let dir;
    try { dir = await ensureBranchWorktree(worktreeDir(projectKey), dir0, TEAM_MEMORY_BRANCH); }
    catch (err) {
      const error = gitReasonLine(err?.stderr || err?.message) || 'worktree failed';
      await writeSyncState(projectKey, { projectDir: dir0, lastFetchError: error, lastFetchErrorAt: at });
      return idle(prev, { error });
    }
    const reset = await runTeamGit(dir, ['reset', '--hard', TEAM_REMOTE_REF]);
    if (!reset.ok) { await removeWorktreeDir(dir, dir0); return idle(prev, { error: gitReasonLine(reset.stderr) || 'git reset failed' }); }
    await runTeamGit(dir, ['clean', '-fdq']);
    snapshot = await snapshotFromWorktree(dir, at, prev?.headSha);
  } else if (MISSING_REMOTE_REF.test(f.stderr)) {
    snapshot = { schema: 1, branch: TEAM_MEMORY_BRANCH, headSha: null, fetchedAt: at, missing: true, notes: {} };
  } else {
    const error = gitReasonLine(f.stderr) || 'git fetch failed';
    await writeSyncState(projectKey, { projectDir: dir0, lastFetchError: error, lastFetchErrorAt: at });
    return idle(prev, { error });
  }
  if (!isTeamMemoryOn(projectKey)) return null;
  writeSnapshot(projectKey, snapshot);
  await writeSyncState(projectKey, { projectDir: dir0, lastFetchAt: at, lastFetchError: null, lastFetchErrorAt: null });
  return { snapshot, ...(await reconcileTracked(projectKey, snapshot, { at })), fetched: true };
}
export async function refreshTeamLayerWithin(projectKey, { projectDir = null, waitMs = TEAM_MOUNT_WAIT_MS } = {}) {
  const p = refreshTeamLayer(projectKey, { projectDir });
  p.catch(() => {});
  let timer;
  const late = new Promise((r) => { timer = setTimeout(() => r({ timedOut: true }), waitMs); timer.unref?.(); });
  try { return await Promise.race([p, late]); } finally { clearTimeout(timer); }
}
export function refreshTeamLayerSoon(projectKey) { if (isTeamMemoryOn(projectKey)) void refreshTeamLayer(projectKey).catch(() => {}); }

async function upgradeLegacyIds(key) {
  const scope = projectScope(key);
  const notes = {};
  for (const e of await listMemory(memoryRoot(), scope)) {
    const f = await readMemory(memoryRoot(), scope, e.name).catch(() => null);
    if (!f) continue;
    const ids = contentIds({ ...f.meta, name: e.name }, f.body);
    if (ids.legacy === null) continue;
    const s = readStatusNow(key, e.name);
    if ([f.meta.extra[TEAM_MARKER_KEY], s?.hash, s?.kept].includes(ids.legacy)) notes[e.name] = ids.hash;
  }
  writeLegacyIds(key, notes);
  return readLegacyIds(key);
}
function upgradeLegacyRecord(key, name, ids) {
  if (ids.legacy === null) return false;
  const s = readStatusNow(key, name);
  if (!s || (s.hash !== ids.legacy && s.kept !== ids.legacy)) return false;
  writeStatus(key, name, { ...s, ...(s.hash === ids.legacy ? { hash: ids.hash } : {}), ...(s.kept === ids.legacy ? { kept: ids.hash } : {}) });
  return true;
}
async function reconcileTracked(key, snapshot, { at = new Date().toISOString() } = {}) {
  const followed = [], removed = [], adopted = [], untracked = [];
  if (!snapshot) return { followed, removed, adopted, untracked };
  const root = memoryRoot();
  // Why: The upgrade runs at the first reconcile, also with no branch on origin.
  if (snapshot.missing) {
    if (!readLegacyIds(key)) await withStoreLock(root, async () => { if (!readLegacyIds(key)) await upgradeLegacyIds(key); });
    return { followed, removed, adopted, untracked };
  }
  const scope = projectScope(key);
  const caps = memoryCaps({ projectKey: key });
  const deleted = Array.isArray(snapshot.deleted) ? new Set(snapshot.deleted) : null;
  await withStoreLock(root, async () => {
    const queued = await queuedNames(key);
    const legacyIds = readLegacyIds(key) || await upgradeLegacyIds(key);
    let snapped = false;
    const snapshotOnce = async () => {
      if (snapped) return;
      snapped = true;
      const ring = await listSnapshots(root, scope);
      const oldTeam = ring.length >= SNAPSHOT_KEEP ? ring.find((s) => /-team(-\d+)?$/.test(s.id)) : null;
      if (oldTeam) await rm(oldTeam.dir, { recursive: true, force: true });
      await snapshotScope(root, scope, { source: 'team', now: at });
    };
    for (const e of await listMemory(root, scope)) {
      if (queued.has(e.name)) continue;
      const local = await readMemory(root, scope, e.name).catch(() => null);
      if (!local) continue;
      const meta = { ...local.meta, name: e.name };
      const raw = contentIds(meta, local.body);
      const ids = gatedIds(raw, legacyIds, e.name);
      const hash = ids.hash;
      const marker = meta.extra[TEAM_MARKER_KEY] || null;
      const team = byName(snapshot.notes, e.name);
      upgradeLegacyRecord(key, e.name, ids);
      const expectHash = hashText(local.text);
      try {
        if (!marker) {
          if (sameAsTeam(team, raw) && await setMemoryExtra(root, scope, e.name, TEAM_MARKER_KEY, team.hash, { expectHash: e.hash })) {
            writeStatus(key, e.name, { state: 'shared', hash, sharedHash: team.hash, kept: keptHashOf(readStatusNow(key, e.name)), reason: null, findings: null, error: null, at });
            setLegacyId(key, e.name, team.hash === hash ? null : hash);
            adopted.push(e.name);
          }
          continue;
        }
        const st = team ? await readStatus(key, e.name) : null;
        if (team && !st?.sharedHash) writeStatus(key, e.name, st ? { ...st, sharedHash: marker } : { state: 'shared', hash: marker, sharedHash: marker, reason: null, findings: null, error: null, at });
        if (!idMatches(marker, ids) || (team && team.hash === marker)) continue;
        if (team) {
          const t = parseMemoryFile(team.text);
          const extra = followedExtra(t.meta, meta, { exact: marker === hash, marker: team.hash });
          const text = renderMemoryFile({ ...t.meta, name: e.name, extra }, t.body);
          const hookMaxChars = Math.max(caps.hookMaxChars || 0, flattenLine(t.meta.description).trim().length);
          await writeMemory(root, scope, e.name, text, { source: 'team', now: at, caps: { ...caps, hookMaxChars }, snapshot: snapshotOnce, expectHash });
          const written = contentHash({ ...t.meta, name: e.name, extra }, t.body);
          writeStatus(key, e.name, { state: 'shared', hash: written, sharedHash: team.hash, kept: keptHashOf(readStatusNow(key, e.name)), reason: null, findings: null, error: null, at });
          // Why: Local roles kept over a legacy copy: that content answers to the team's hash legacy-wise (still in sync).
          setLegacyId(key, e.name, written !== team.hash && !isRolesAware(team) ? written : null);
          followed.push(e.name);
        } else if (deleted?.has(e.name)) {
          await removeMemory(root, scope, e.name, { source: 'team', now: at, snapshot: snapshotOnce, expectHash });
          writeStatus(key, e.name, { state: 'removed', hash, sharedHash: null, kept: keptHashOf(readStatusNow(key, e.name)), reason: null, findings: null, error: null, at });
          removed.push(e.name);
        } else if (deleted && await setMemoryExtra(root, scope, e.name, TEAM_MARKER_KEY, null, { expectHash: e.hash })) {
          writeStatus(key, e.name, baselineRecord(hash, keptHashOf(readStatusNow(key, e.name)), at));
          untracked.push(e.name);
        }
      } catch (err) {
        if (err?.code === 'ESTALE') continue;
        const tooBig = err?.code === 'ETOOBIG' && await setMemoryExtra(root, scope, e.name, TEAM_MARKER_KEY, null, { expectHash: e.hash }).catch(() => false);
        if (tooBig) writeStatus(key, e.name, baselineRecord(hash, keptHashOf(readStatusNow(key, e.name)), at));
        console.warn(`[worca] team memory: ${e.name}.md could not follow the team (${err?.code || err?.message || err}); the local copy stays${tooBig ? ' as a plain local note' : ''}`);
      }
    }
  });
  if (followed.length || removed.length || untracked.length) emit(key, 'followed', { followed, removed, untracked });
  return { followed, removed, adopted, untracked };
}

const rankTeam = (notes) => Object.keys(notes).sort((a, b) =>
  String(notes[b].updated || '').localeCompare(String(notes[a].updated || '')) || (a < b ? -1 : a > b ? 1 : 0));
export function teamMountRel(d) { return d.rel === 'project' ? 'team' : `team/${d.scope.projectKey}`; }
const noteRoles = (n) => (Array.isArray(n?.roles) ? n.roles : typeof n?.text === 'string' ? rolesOf(parseMemoryFile(n.text).meta) : []);
const isScopedNote = (n) => Array.isArray(n?.paths) && n.paths.length > 0 && !noteRoles(n).length
  && n.paths.every((g) => { const first = String(g).replace(/^\.?\/+/, '').split('/')[0]; return !!first && !/[*?[\]{}!]/.test(first); });
export const TEAM_SCOPED_PER_ALWAYS_ON = 4;
function capTeamLoads(picks, isScoped, maxFiles) {
  if (!(maxFiles > 0)) return picks;
  let alwaysOn = 0, scoped = 0;
  return picks.filter((p) => (isScoped(p) ? scoped++ < maxFiles * TEAM_SCOPED_PER_ALWAYS_ON : alwaysOn++ < maxFiles));
}
export function teamMountNames(notes, localNames, { maxFiles = 0, maxBytes = 0 } = {}) {
  const shadowed = new Set([...(localNames || [])].map((n) => String(n).toLowerCase()));
  const picks = rankTeam(notes || {}).filter((n) => !shadowed.has(n.toLowerCase()) && !(maxBytes > 0 && notes[n].bytes > maxBytes));
  return capTeamLoads(picks, (n) => isScopedNote(notes[n]), maxFiles);
}
export function teamOnlyLoad({ rows = [], snapshot = null, queued = [], maxFiles = 0, maxBytes = 0 }) {
  const team = snapshot && !snapshot.missing ? snapshot.notes || {} : {};
  const local = rows.filter((r) => r.local && (r.state === 'shared' || r.state === 'pending'));
  const shadowed = new Set([...local.map((r) => r.name), ...queued].map((n) => String(n).toLowerCase()));
  const picks = capTeamLoads([
    ...local.map((r) => ({ name: r.name, updated: r.updated, local: true, scoped: !!r.scoped })),
    ...Object.keys(team).filter((n) => !shadowed.has(n.toLowerCase()) && !(maxBytes > 0 && team[n].bytes > maxBytes))
      .map((n) => ({ name: n, updated: team[n].updated, local: false, scoped: isScopedNote(team[n]) })),
  ].sort((a, b) => String(b.updated || '').localeCompare(String(a.updated || '')) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)), (p) => p.scoped, maxFiles);
  return { local: new Set(picks.filter((p) => p.local).map((p) => p.name)), team: new Set(picks.filter((p) => !p.local).map((p) => p.name)) };
}
export function holdApplies(snapshot, name) {
  if (!snapshot) return true;
  if (snapshot.missing) return false;
  const lower = String(name).toLowerCase();
  return Object.keys(snapshot.notes || {}).some((n) => n.toLowerCase() === lower);
}
function teamNoteFor(snapshot, name) {
  const notes = snapshot && !snapshot.missing ? snapshot.notes || {} : {};
  const tName = Object.hasOwn(notes, name) ? name : Object.keys(notes).find((n) => n.toLowerCase() === name.toLowerCase());
  return tName ? { ...notes[tName], name: tName } : null;
}
export async function teamMountNotes(projectKey) {
  const snap = await readTeamSnapshot(projectKey);
  if (!snap || snap.missing) return [];
  const local = [...(await listMemory(memoryRoot(), projectScope(projectKey))).map((e) => e.name), ...(await queuedNames(projectKey))];
  const caps = memoryCaps({ projectKey });
  return teamMountNames(snap.notes, local, { maxFiles: caps.teamMaxFiles, maxBytes: caps.hardBytesPerFile })
    .map((name) => ({ name, text: snap.notes[name].text }));
}
export async function writeTeamDir(dir, notes, { base = dir, dirMode, fileMode } = {}) {
  await inRealFolder(base, dir, async (folder) => {
    const keep = new Set();
    for (const n of notes) {
      const target = folder.at(`${n.name}.md`);
      keep.add(`${n.name}.md`);
      const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
      try { await writeFile(tmp, n.text, { encoding: 'utf8', mode: fileMode, flag: 'wx' }); await rename(tmp, target); }
      catch { await rm(tmp, { force: true }).catch(() => {}); }
    }
    for (const e of await readdir(folder.at(), { withFileTypes: true }).catch(() => [])) {
      // Why: Another process may be filling this folder: without its temp file, its note is missing here.
      if (!e.isFile() || keep.has(e.name) || /\.md\.tmp-\d+-\d+$/.test(e.name)) continue;
      await rm(folder.at(e.name), { force: true });
    }
  }, { mode: dirMode });
}
export async function memoryLoadPlan(projectKey) {
  const load = teamMemoryLoadOf(projectKey);
  if (load === 'local') return { load, localNames: null, team: [] };
  if (load === 'both') return { load, localNames: null, team: await teamMountNotes(projectKey) };
  const caps = memoryCaps({ projectKey });
  const { snapshot, rows, queued } = await noteRows(projectKey, caps);
  const sets = teamOnlyLoad({ rows, snapshot, queued: [...queued.keys()], maxFiles: caps.teamMaxFiles, maxBytes: caps.hardBytesPerFile });
  return { load, localNames: sets.local, team: [...sets.team].map((name) => ({ name, text: snapshot.notes[name].text })) };
}
export function loadFilteredDirs(dirs, plans) {
  return (dirs || []).map((d) => {
    const names = d.scope?.kind === 'project' ? plans?.get(d.scope.projectKey)?.localNames : null;
    return names ? { ...d, only: names } : d;
  });
}
export async function memoryLoadPlans(dirs) {
  const plans = new Map();
  for (const d of dirs || []) {
    if (d.scope?.kind !== 'project' || plans.has(d.scope.projectKey)) continue;
    const key = d.scope.projectKey;
    try { plans.set(key, await memoryLoadPlan(key)); }
    catch (err) { console.warn(`[worca] team memory: ${key}: what to load could not be read (${err?.code || err?.message || err}); its local notes load`); }
  }
  return plans;
}
export async function mountTeamLayer({ rules, base = rules, dirs, plans = null, modes = {}, role = null }) {
  const out = [];
  for (const d of dirs || []) {
    if (d.scope?.kind !== 'project') continue;
    const key = d.scope.projectKey;
    const rel = teamMountRel(d);
    const target = join(rules, ...rel.split('/'));
    try {
      const plan = plans?.get(key) ?? (plans ? null : await memoryLoadPlan(key));
      if (!plan || plan.load === 'local') { if (existsSync(target)) await writeTeamDir(target, [], { ...modes, base }); continue; }
      const notes = role ? plan.team.filter((n) => { const r = rolesOf(parseMemoryFile(n.text).meta); return !r.length || r.includes(role); }) : plan.team;
      await writeTeamDir(target, notes, { ...modes, base });
      out.push({ key, rel, count: notes.length, load: plan.load });
    } catch (err) {
      console.warn(`[worca] team memory: ${key}: team notes not mounted (${err?.code || err?.message || err})`);
    }
  }
  return out;
}

export function teamChangesFromSync(res, dirs) {
  const keyOf = new Map((dirs || []).filter((d) => d.scope?.kind === 'project').map((d) => [d.rel, d.scope.projectKey]));
  const out = new Map();
  for (const r of [...(res?.added || []), ...(res?.modified || []), ...(res?.deleted || [])]) {
    const key = keyOf.get(r.scope);
    if (!key) continue;
    if (!out.has(key)) out.set(key, []);
    out.get(key).push(r.name);
  }
  return out;
}
export function changedNoteNames(before, after) {
  const was = new Map((before || []).map((e) => [e.name, e.hash]));
  const now = new Map((after || []).map((e) => [e.name, e.hash]));
  return [...new Set([...was.keys(), ...now.keys()])].filter((n) => was.get(n) !== now.get(n)).sort();
}

export async function teamListing(projectKey) {
  if (!isTeamMemoryOn(projectKey)) return null;
  const snap = await readTeamSnapshot(projectKey);
  if (!snap || snap.missing) return [];
  const loaded = teamMemoryLoadOf(projectKey) === 'team' ? (await memoryLoadPlan(projectKey)).localNames : null;
  const local = new Set((loaded ? [...loaded] : (await listMemory(memoryRoot(), projectScope(projectKey))).map((e) => e.name)).map((n) => n.toLowerCase()));
  const queued = new Set([...(await queuedNames(projectKey))].map((n) => n.toLowerCase()));
  return Object.keys(snap.notes).sort().filter((name) => local.has(name.toLowerCase()) || !queued.has(name.toLowerCase())).map((name) => {
    const n = snap.notes[name];
    // Why: An older team.json's entries have `roles` only in their text.
    const roles = Array.isArray(n.roles) ? n.roles : canonicalRoles(parseMemoryFile(n.text).meta);
    return { name, description: n.description, paths: n.paths, roles, updated: n.updated, author: n.author, shadowed: local.has(name.toLowerCase()) };
  });
}
export async function readTeamNote(projectKey, name) {
  if (!isTeamMemoryOn(projectKey) || !isValidMemoryName(name)) return null;
  const n = teamNoteFor(await readTeamSnapshot(projectKey), name);
  if (!n || [...(await queuedNames(projectKey))].some((q) => q.toLowerCase() === name.toLowerCase())) return null;
  const { meta, body } = parseMemoryFile(n.text);
  return { name: n.name, meta: { ...meta, name: n.name }, body, author: n.author };
}

export function teamNoteStates({ local = [], statuses = {}, queued = new Set(), snapshot = null, maxFiles = 0, maxBytes = 0, load = 'both', legacyIds = null }) {
  const idsOf = (l) => gatedIds({ hash: l.hash, legacy: l.legacy ?? null }, legacyIds, l.name);
  const team = snapshot && !snapshot.missing ? snapshot.notes || {} : {};
  const localBy = new Map(local.map((l) => [l.name, l]));
  const queuedNames = queued instanceof Map ? [...queued.keys()] : [...queued];
  const mounted = new Set(teamMountNames(team, [...local.map((l) => l.name), ...queuedNames], { maxFiles, maxBytes }));
  const teamLower = new Set(Object.keys(team).map((n) => n.toLowerCase()));
  const names = [...new Set([...localBy.keys(), ...Object.keys(team), ...Object.keys(statuses), ...queuedNames])].sort();
  const rows = [];
  for (const name of names) {
    const l = localBy.get(name) || null;
    const t = byName(team, name);
    const s = byName(statuses, name);
    const row = { name, local: !!l, team: !!t, mounted: mounted.has(name), scoped: isScopedNote(l || t), updated: l?.updated || t?.updated || null, author: t?.author || null };
    if (queued.has(name)) rows.push({ ...row, state: l && s?.state !== 'deleting' && !(queued instanceof Map && queued.get(name) === 'delete') ? 'pending' : 'deleting', error: s?.error || null });
    else if (l && s?.state === 'blocked' && idMatches(s.hash, idsOf(l))) rows.push({ ...row, state: 'blocked', reason: s.reason || '', findings: s.findings || [] });
    else if (l && s?.state === 'held' && holdApplies(snapshot, name)) rows.push({ ...row, state: 'held' });
    else if (l && idMatches(l.marker, idsOf(l))) rows.push({ ...row, state: 'shared', behind: t ? t.hash !== l.marker : !!snapshot && !snapshot.missing });
    else if (l) rows.push({ ...row, state: 'local', shadows: teamLower.has(name.toLowerCase()) });
    else if (t) rows.push({ ...row, state: 'team' });
  }
  if (load === 'team') {
    const sets = teamOnlyLoad({ rows, snapshot, queued: queuedNames, maxFiles, maxBytes });
    for (const r of rows) r.mounted = r.local ? sets.local.has(r.name) : sets.team.has(r.name);
  }
  return rows;
}
async function readLocalNotes(projectKey) {
  const scope = projectScope(projectKey);
  const out = new Map();
  for (const e of await listMemory(memoryRoot(), scope)) {
    const f = await readMemory(memoryRoot(), scope, e.name).catch(() => null);
    if (!f) continue;
    const ids = contentIds({ ...f.meta, name: e.name }, f.body);
    out.set(e.name, { ...f, ids, hash: ids.hash, marker: f.meta.extra[TEAM_MARKER_KEY] || null, updated: f.meta.updated || null });
  }
  return out;
}
async function readQueuedOps(projectKey) {
  const queued = new Map();
  for (const d of [inflightDir(projectKey), outboxDir(projectKey)]) for (const f of await jsonFiles(d)) queued.set(f.slice(0, -'.json'.length), (await readJson(join(d, f)))?.op || 'sync');
  return queued;
}
async function noteRows(projectKey, caps) {
  const local = await readLocalNotes(projectKey);
  const snapshot = await readTeamSnapshot(projectKey);
  const queued = await readQueuedOps(projectKey);
  const rows = teamNoteStates({
    local: [...local].map(([name, f]) => ({ name, hash: f.hash, legacy: f.ids.legacy, marker: f.marker, updated: f.updated, paths: f.meta.paths, roles: rolesOf(f.meta) })),
    statuses: await readStatuses(projectKey), queued, snapshot, legacyIds: readLegacyIds(projectKey),
    maxFiles: caps.teamMaxFiles, maxBytes: caps.hardBytesPerFile, load: teamMemoryLoadOf(projectKey),
  });
  return { local, snapshot, rows, queued };
}
export async function readSeedOffer(projectKey) {
  const s = isKey(projectKey) ? await readJson(offerFile(projectKey)) : null;
  return s?.state === 'done' || s?.state === 'dismissed' ? s.state : 'pending';
}
const writeSeedOffer = (key, state, at) => writeJsonAtomic(offerFile(key), { schema: 1, state, at });
async function readSeedJournal(key) {
  const j = await readJson(seedFile(key));
  return j && j.schema === 1 && j.decisions && typeof j.decisions === 'object' && !Array.isArray(j.decisions) ? j : null;
}
async function lastSeed(projectKey) {
  const j = await readSeedJournal(projectKey);
  if (!j) return null;
  const count = (action) => Object.values(j.decisions).filter((d) => d?.action === action).length;
  return { at: j.at || null, snapshotId: j.snapshotId || null, shared: count('share'), tookTeam: count('take-team'), held: count('skip') };
}
export async function teamMemoryStatus(projectKey) {
  const caps = memoryCaps(isKey(projectKey) ? { projectKey } : null);
  const enabled = isTeamMemoryOn(projectKey);
  const base = { projectKey, enabled, load: teamMemoryLoadOf(projectKey), branch: TEAM_MEMORY_BRANCH, caps: { localMaxFiles: caps.maxFilesPerScope, teamMaxFiles: caps.teamMaxFiles }, available: teamMemoryAvailability(projectKey) };
  const seed = { offer: await readSeedOffer(projectKey), last: enabled ? await lastSeed(projectKey) : null };
  if (!enabled) {
    const dir = await projectDirFor(projectKey);
    const err = dir ? await teamMemoryStartError(dir) : null;
    return { ...base, remote: null, counts: {}, notes: [], seed, canStart: dir ? !err : null, startError: err ? { code: err.code, message: err.message } : null };
  }
  const { snapshot, rows: notes } = await noteRows(projectKey, caps);
  const sync = await readSyncState(projectKey);
  const counts = {};
  for (const n of notes) counts[n.state] = (counts[n.state] || 0) + 1;
  return {
    ...base, counts, notes, seed,
    remote: {
      exists: snapshot ? !snapshot.missing : null, headSha: snapshot?.headSha ?? null, fetchedAt: snapshot?.fetchedAt ?? null,
      lastSyncAt: sync.lastSyncAt ?? null, lastError: sync.lastError ?? null, lastErrorCode: sync.lastErrorCode ?? null,
      lastErrorAt: sync.lastErrorAt ?? null, hint: sync.hint ?? null, lastFetchError: sync.lastFetchError ?? null,
    },
  };
}
export async function dismissSeedOffer(projectKey, { now = new Date().toISOString() } = {}) {
  if (!isTeamMemoryOn(projectKey)) throw teamError('DISABLED', 'team memory is off for this project');
  if ((await readSeedOffer(projectKey)) === 'pending') writeSeedOffer(projectKey, 'dismissed', now);
  emit(projectKey, 'seed-dismissed');
  return { offer: await readSeedOffer(projectKey) };
}

const availableFile = (key) => join(teamMemoryRoot(), 'available', `${key}.json`);
export const TEAM_DETECT_TIMEOUT_MS = 10_000;
function readAvailable(key) {
  try { const j = JSON.parse(readFileSync(availableFile(key), 'utf8')); return j && j.schema === 1 ? j : null; } catch { return null; }
}
const writeAvailable = (key, fields) => writeJsonAtomic(availableFile(key), { schema: 1, branchOnOrigin: null, checkedAt: null, state: 'pending', ...readAvailable(key), ...fields });
export function teamMemoryAvailability(projectKey) {
  const a = isKey(projectKey) ? readAvailable(projectKey) : null;
  const branchOnOrigin = typeof a?.branchOnOrigin === 'boolean' ? a.branchOnOrigin : null;
  const state = a?.state === 'dismissed' || a?.state === 'accepted' ? a.state : 'pending';
  return { branchOnOrigin, checkedAt: a?.checkedAt || null, state, offer: branchOnOrigin === true && state === 'pending' && !isTeamMemoryOn(projectKey) };
}
export async function detectTeamMemory(projectDir, { timeoutMs = TEAM_DETECT_TIMEOUT_MS, now = new Date().toISOString() } = {}) {
  try {
    const p = projectDir ? getProjectByPath(projectDir) : null;
    if (!p || !isKey(p.key) || await teamMemoryStartError(p.path)) return null;
    const r = await runTeamGit(p.path, ['ls-remote', '--heads', 'origin', TEAM_MEMORY_BRANCH], { timeoutMs });
    if (!r.ok) return null;
    const found = r.stdout.split('\n').some((l) => l.trim().split(/\s+/)[1] === `refs/heads/${TEAM_MEMORY_BRANCH}`);
    writeAvailable(p.key, { branchOnOrigin: found, checkedAt: now });
    emit(p.key, 'available', { branchOnOrigin: found });
    return found;
  } catch { return null; }
}
export function dismissTeamMemoryOffer(projectKey) {
  if (!isKey(projectKey)) throw teamError('EBADREQ', 'invalid project key');
  writeAvailable(projectKey, { state: 'dismissed' });
  emit(projectKey, 'available-dismissed');
  return teamMemoryAvailability(projectKey);
}

export async function teamMemoryStartError(projectDir) {
  if (!(await gitState()).available) return teamError('NO_GIT', 'team memory needs git on this machine: the team layer is fetched and pushed with git (install git, then switch it on)', { status: 400 });
  if (!projectDir || !existsSync(join(projectDir, '.git')) || getProjectByPath(projectDir)?.vcs === 'none') {
    return teamError('FOLDER_PROJECT', 'team memory needs a git project: this is a Folder project, and the team layer lives on a worca-memory branch of its repository', { status: 400 });
  }
  const { remotes } = await listRemotes(projectDir);
  if (!remotes.some((r) => r.name === 'origin')) return teamError('NO_ORIGIN', 'team memory needs an `origin` remote: the team layer lives on its worca-memory branch', { status: 400 });
  return null;
}
export async function assertTeamMemoryCanStart(projectDir) {
  const err = await teamMemoryStartError(projectDir);
  if (err) throw err;
}
export async function recordExistingNotes(projectKey) {
  if (!isKey(projectKey) || isTeamMemoryOn(projectKey)) return 0;
  const scope = projectScope(projectKey);
  const at = new Date().toISOString();
  const { hookMaxChars } = memoryCaps({ projectKey });
  let n = 0;
  const legacy = {};
  for (const e of await listMemory(memoryRoot(), scope)) {
    const f = await readMemory(memoryRoot(), scope, e.name).catch(() => null);
    if (!f) continue;
    const ids = contentIds({ ...f.meta, name: e.name }, f.body);
    const marker = f.meta.extra[TEAM_MARKER_KEY] || null;
    if (idMatches(marker, ids)) {
      if (marker !== ids.hash) legacy[e.name] = ids.hash;
      writeStatus(projectKey, e.name, { state: 'shared', hash: ids.hash, sharedHash: marker, reason: null, findings: null, error: null, at });
      continue;
    }
    const fixed = parseMemoryFile(repairMemoryFile(f.text, { name: e.name, source: 'user', now: at, hookMaxChars: Math.max(hookMaxChars ?? 0, flattenLine(f.meta.description).trim().length) }).text);
    writeStatus(projectKey, e.name, keptRecord(contentHash({ ...fixed.meta, name: e.name }, fixed.body), at));
    n++;
  }
  writeLegacyIds(projectKey, legacy);
  return n;
}
export async function switchTeamMemoryOn(projectKey, projectDir, writeSwitch) {
  await assertTeamMemoryCanStart(projectDir);
  await withQueuedLock(lockFile(projectKey), async () => { await recordExistingNotes(projectKey); writeSwitch(); });
  if (readAvailable(projectKey)) { writeAvailable(projectKey, { state: 'accepted' }); emit(projectKey, 'available'); }
}
export async function teamMemorySettingChanged(projectKey, projectDir = null) {
  if (isTeamMemoryOn(projectKey)) return refreshTeamLayer(projectKey, { projectDir, maxAgeMs: 0 });
  await discardTeamState(projectKey, { projectDir });
  return null;
}
export async function discardTeamState(projectKey, { projectDir = null } = {}) {
  if (!isKey(projectKey) || !existsSync(keyDir(projectKey))) return false;
  if (!isTeamMemoryOn(projectKey)) {
    await rm(outboxDir(projectKey), { recursive: true, force: true });
    await rm(inflightDir(projectKey), { recursive: true, force: true });
  }
  try {
    return await withQueuedLock(lockFile(projectKey), async () => {
      if (isTeamMemoryOn(projectKey)) return false;
      const wt = worktreeDir(projectKey);
      if (existsSync(wt)) await removeWorktreeDir(wt, (projectDir && existsSync(projectDir) ? projectDir : null) || await projectDirFor(projectKey));
      await rm(keyDir(projectKey), { recursive: true, force: true, maxRetries: 3 });
      emit(projectKey, 'discarded');
      return true;
    });
  } catch {
    return false;
  }
}

export function startTeamMemoryBackground({ log = (m) => console.warn(m) } = {}) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      for (const p of (await listProjects()).filter((x) => x && x.exists !== false)) {
        if (!isTeamMemoryOn(p.key)) continue;
        try {
          if ((await queuedNames(p.key)).size) await scheduleTeamFlush(p.key, { projectDir: p.path });
          await refreshTeamLayer(p.key, { projectDir: p.path });
        } catch (err) { log(`[worca-ui] team memory ${p.name || p.key}: ${err?.message || err}`); }
      }
      let keys = [];
      try { keys = (await readdir(join(teamMemoryRoot(), 'projects'), { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name); } catch {}
      for (const key of keys) if (isKey(key) && !isTeamMemoryOn(key)) await discardTeamState(key).catch(() => {});
    } catch (err) { log(`[worca-ui] team memory: ${err?.message || err}`); }
    finally { running = false; }
  };
  void tick();
  const timer = setInterval(() => void tick(), TEAM_TICK_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}

const SEED_ACTIONS = new Set(['share', 'take-team', 'skip']);
const HASH_RE = /^[0-9a-f]{40}$/;
function seedDecisions(input) {
  if (!Array.isArray(input) || !input.length) throw teamError('EBADREQ', 'decisions must be a non-empty array of {name, action, hash, teamHash}');
  if (input.length > 1000) throw teamError('EBADREQ', 'at most 1000 decisions');
  const seen = new Set();
  return input.map((d) => {
    const name = typeof d?.name === 'string' ? d.name : '';
    if (!isValidMemoryName(name)) throw teamError('EBADREQ', `invalid memory name ${JSON.stringify(name)}`);
    if (!SEED_ACTIONS.has(d.action)) throw teamError('EBADREQ', `${name}: action must be share, take-team or skip`);
    if (typeof d.hash !== 'string' || !HASH_RE.test(d.hash)) throw teamError('EBADREQ', `${name}: hash (the note as reviewed) is required`);
    const teamHash = d.teamHash ?? null;
    if (teamHash !== null && (typeof teamHash !== 'string' || !HASH_RE.test(teamHash))) throw teamError('EBADREQ', `${name}: teamHash must be a hash or null`);
    if (seen.has(name.toLowerCase())) throw teamError('EBADREQ', `${name}: listed twice`);
    seen.add(name.toLowerCase());
    return { name, action: d.action, hash: d.hash, teamHash };
  });
}
function teamCopyText(t, localMeta = null) {
  const tm = parseMemoryFile(t.text);
  return renderMemoryFile({ ...tm.meta, name: t.name, extra: followedExtra(tm.meta, localMeta, { exact: true, marker: t.hash }) }, tm.body);
}

export async function previewTeamSeed(projectKey, { projectDir = null, name = null } = {}) {
  if (!isTeamMemoryOn(projectKey)) throw teamError('DISABLED', 'team memory is off for this project');
  const refresh = await refreshTeamLayer(projectKey, { projectDir, maxAgeMs: 0 });
  const caps = memoryCaps({ projectKey });
  const { local, snapshot, rows } = await noteRows(projectKey, caps);
  const notes = [];
  for (const row of rows) {
    if (!['local', 'held', 'blocked'].includes(row.state) || (name !== null && row.name !== name)) continue;
    const f = local.get(row.name);
    if (!f) continue;
    const findings = row.state === 'blocked' ? row.findings : noteFindings({ ...f.meta, name: row.name }, f.body, f.text);
    const t = teamNoteFor(snapshot, row.name);
    notes.push({
      name: row.name, state: row.state, hash: f.hash, description: f.meta.description || '',
      blocked: findings.length || row.state === 'blocked' ? { reason: row.reason || describeFindings(findings), findings } : null,
      ...(t ? { text: f.text } : {}),
      team: t ? {
        name: t.name, hash: t.hash, text: t.text, author: t.author || null, updated: t.updated || null, bytes: t.bytes,
        same: sameAsTeam(t, f.ids), tooBig: !!caps.hardBytesPerFile && t.bytes > caps.hardBytesPerFile,
      } : null,
    });
  }
  return {
    projectKey, fetchedAt: snapshot?.fetchedAt ?? null, fetchError: refresh?.error ?? null,
    branchExists: snapshot ? !snapshot.missing : null, offer: await readSeedOffer(projectKey), notes,
  };
}

const staleError = (names) => teamError('STALE', 'Some notes changed since you reviewed them. Review them again.', { names });
async function applyTeamDecisions(projectKey, list, { journal, source, now }) {
  const root = memoryRoot();
  const scope = projectScope(projectKey);
  return inTeamLockThenStoreLockThenTurn(projectKey, async () => {
    if (!isTeamMemoryOn(projectKey)) throw teamError('DISABLED', 'team memory is off for this project');
    const caps = memoryCaps({ projectKey });
    const { local, snapshot, rows } = await noteRows(projectKey, caps);
    const byRow = new Map(rows.map((r) => [r.name, r]));
    const plan = list.map((d) => ({ ...d, row: byRow.get(d.name), f: local.get(d.name), t: teamNoteFor(snapshot, d.name) }));
    const stale = plan.filter((p) => !p.row || !['local', 'held'].includes(p.row.state) || !p.f || p.f.hash !== p.hash
      || (p.t?.hash ?? null) !== p.teamHash).map((p) => p.name);
    if (stale.length) throw staleError(stale);
    for (const p of plan) {
      p.kept = keptHashOf(readStatusNow(projectKey, p.name));
      if (p.action !== 'share' && !p.t) throw teamError('EBADREQ', `${p.name}: the team holds no note of that name`);
      if (p.action !== 'take-team') continue;
      p.text = teamCopyText(p.t, p.f.meta);
      p.caps = { ...caps, hookMaxChars: Math.max(caps.hookMaxChars || 0, flattenLine(parseMemoryFile(p.t.text).meta.description).trim().length) };
      const bytes = Buffer.byteLength(repairMemoryFile(p.text, { name: p.t.name, source: 'team', now, hookMaxChars: p.caps.hookMaxChars }).text, 'utf8');
      if (caps.hardBytesPerFile && bytes > caps.hardBytesPerFile) throw new MemoryError('ETOOBIG', `memory: the team's "${p.t.name}" is ${bytes} bytes, over this machine's ${caps.hardBytesPerFile}-byte cap`);
    }
    const snapshotId = journal || plan.some((p) => p.action === 'take-team')
      ? await snapshotScope(root, scope, { source: journal ? 'seed' : 'user', now }) : null;
    const moved = [];
    for (const p of plan.filter((x) => x.action === 'take-team')) {
      if ((await readMemory(root, scope, p.name).catch(() => null))?.text !== p.f.text) moved.push(p.name);
    }
    if (moved.length) throw staleError(moved);
    if (journal) {
      writeJsonAtomic(seedFile(projectKey), { schema: 1, at: now, snapshotId, decisions: Object.fromEntries(plan.map((p) => [p.name, {
        action: p.action, hash: p.hash, teamName: p.t?.name ?? null, teamHash: p.teamHash, kept: p.kept, before: p.action === 'skip' ? null : p.f.text,
      }])) });
    }
    const tookTeam = [];
    for (const p of plan.filter((x) => x.action === 'take-team')) {
      // Why: On a case-sensitive disk my spelling has a record of its own: without it, a restore shares my old text.
      if (p.t.name !== p.name) { await removeMemory(root, scope, p.name, { source: 'team', now, snapshot: false }); writeStatus(projectKey, p.name, baselineRecord(p.hash, p.kept, now)); }
      await writeMemory(root, scope, p.t.name, p.text, { source: 'team', now, caps: p.caps, snapshot: false });
      const w = parseMemoryFile(p.text);
      const written = contentHash({ ...w.meta, name: p.t.name }, w.body);
      writeStatus(projectKey, p.t.name, { state: 'shared', hash: written, sharedHash: p.t.hash, kept: p.kept, reason: null, findings: null, error: null, at: now });
      setLegacyId(projectKey, p.t.name, written !== p.t.hash && !isRolesAware(p.t) ? written : null);
      tookTeam.push(p.t.name);
    }
    const held = [];
    for (const p of plan.filter((x) => x.action === 'skip')) {
      const prev = readStatusNow(projectKey, p.name);
      writeStatus(projectKey, p.name, { state: 'held', hash: p.hash, sharedHash: prev?.sharedHash ?? null, kept: p.kept, reason: null, findings: null, error: null, at: now });
      held.push(p.name);
    }
    const shares = plan.filter((x) => x.action === 'share').map((x) => x.name);
    const q = shares.length ? await queueNow(projectKey, shares, { force: true, source, flush: false, now }) : { queued: [], blocked: [] };
    if (journal && !q.skipped) writeSeedOffer(projectKey, 'done', now);
    return { snapshotId, shared: q.queued, blocked: q.blocked, tookTeam, held };
  });
}
async function refreshBeforeCommit(projectKey, list, projectDir) {
  const refresh = await refreshTeamLayer(projectKey, { projectDir, maxAgeMs: 0 });
  if (refresh?.error && list.some((d) => d.action === 'share')) {
    throw teamError('FETCH_FAILED', `Could not reach the team branch to check it before sharing (${gitReasonLine(refresh.error)}). Try again.`);
  }
}

export async function seedTeamMemory(projectKey, decisions, { projectDir = null, now = new Date().toISOString() } = {}) {
  if (!isTeamMemoryOn(projectKey)) throw teamError('DISABLED', 'team memory is off for this project');
  const list = seedDecisions(decisions);
  await refreshBeforeCommit(projectKey, list, projectDir);
  const r = await applyTeamDecisions(projectKey, list, { journal: true, source: 'seed', now });
  emit(projectKey, 'seeded', { shared: r.shared, tookTeam: r.tookTeam, held: r.held });
  const flush = r.shared.length ? await flushTeamMemory(projectKey, { projectDir }) : null;
  return { ...r, flush };
}

export async function resolveTeamClash(projectKey, input, { projectDir = null, now = new Date().toISOString() } = {}) {
  if (!isTeamMemoryOn(projectKey)) throw teamError('DISABLED', 'team memory is off for this project');
  const [d] = seedDecisions([input]);
  if (d.action === 'skip') throw teamError('EBADREQ', `${d.name}: action must be share or take-team`);
  if (d.teamHash === null) throw teamError('EBADREQ', `${d.name}: teamHash is required: Compare resolves a clash with the team's version`);
  await refreshBeforeCommit(projectKey, [d], projectDir);
  const r = await applyTeamDecisions(projectKey, [d], { journal: false, source: 'user', now });
  emit(projectKey, 'resolved', { name: d.name, action: d.action });
  const flush = r.shared.length ? await flushTeamMemory(projectKey, { projectDir }) : null;
  return { ...r, flush };
}

export async function undoTeamSeed(projectKey, { now = new Date().toISOString() } = {}) {
  if (!isTeamMemoryOn(projectKey)) throw teamError('DISABLED', 'team memory is off for this project');
  const root = memoryRoot();
  const scope = projectScope(projectKey);
  const out = { restored: [], released: [], cancelled: [], failed: [] };
  let settle = false;
  await inTeamLockThenStoreLockThenTurn(projectKey, async () => {
    if (!isTeamMemoryOn(projectKey)) throw teamError('DISABLED', 'team memory is off for this project');
    const journal = await readSeedJournal(projectKey);
    if (!journal) throw teamError('ENOSEED', 'there is no seeding to undo');
    const caps = memoryCaps({ projectKey });
    const hashOf = (name, text) => { const { meta, body } = parseMemoryFile(text); return contentHash({ ...meta, name }, body); };
    const intent = (name) => existsSync(join(outboxDir(projectKey), `${name}.json`)) || existsSync(join(inflightDir(projectKey), `${name}.json`));
    const textOf = async (name) => (await readMemory(root, scope, name).catch(() => null))?.text ?? null;
    const puts = [];
    for (const [name, d] of Object.entries(journal.decisions)) {
      if (!isValidMemoryName(name) || !d || typeof d !== 'object' || d.done) continue;
      const cur = await readMemory(root, scope, name).catch(() => null);
      if (d.action === 'skip') {
        const st = readStatusNow(projectKey, name);
        if (st?.state === 'held') { writeStatus(projectKey, name, baselineRecord(cur ? hashOf(name, cur.text) : st.hash, st.kept, now)); out.released.push(name); }
        continue;
      }
      if (typeof d.before !== 'string') continue;
      const kept = typeof d.kept === 'string' && HASH_RE.test(d.kept) ? d.kept : null;
      let cancelled = false;
      for (const dir of [outboxDir(projectKey), inflightDir(projectKey)]) {
        const p = join(dir, `${name}.json`);
        const e = await readJson(p);
        if (e?.source === 'seed' && e.op === 'sync') { await rm(p, { force: true }); cancelled = true; }
      }
      if (cancelled) out.cancelled.push(name);
      const before = hashOf(name, d.before);
      const tName = d.action === 'take-team' && typeof d.teamName === 'string' && d.teamName !== name && isValidMemoryName(d.teamName) ? d.teamName : null;
      const renamed = !!tName && (await listMemory(root, scope)).some((e) => e.name === tName);
      if (cur && !renamed && hashOf(name, cur.text) === before) {
        if (cancelled) writeStatus(projectKey, name, baselineRecord(before, kept, now));
        continue;
      }
      puts.push({ name, before: d.before, kept, tName: renamed ? tName : null, seen: renamed ? await textOf(tName) : cur?.text ?? null });
    }
    const snapErr = puts.length ? await snapshotScope(root, scope, { source: 'seed-undo', now }).then(() => null, (err) => err) : null;
    for (const p of puts) {
      try {
        if (snapErr) throw snapErr;
        if (await textOf(p.tName || p.name) !== p.seen) throw new Error('it changed while Undo ran. Undo again to put it back');
        if (p.tName && await removeMemory(root, scope, p.tName, { source: 'user', now, snapshot: false })) await removeStatus(projectKey, p.tName);
        const w = await writeMemory(root, scope, p.name, p.before, { source: 'user', now, caps, snapshot: false });
        writeStatus(projectKey, p.name, baselineRecord(hashOf(p.name, w.text), p.kept, now));
        if (intent(p.name)) settle = true;
        out.restored.push(p.name);
      } catch (err) { out.failed.push({ name: p.name, error: String(err?.message || err).replace(/^memory: /, '') }); }
    }
    const failed = new Set(out.failed.map((f) => f.name));
    if (!failed.size) await rm(seedFile(projectKey), { force: true });
    else writeJsonAtomic(seedFile(projectKey), { ...journal, decisions: Object.fromEntries(Object.entries(journal.decisions)
      .map(([name, d]) => [name, failed.has(name) || !d || typeof d !== 'object' ? d : { ...d, done: true }])) });
  });
  emit(projectKey, 'seed-undone', out);
  if (settle) scheduleTeamFlush(projectKey);
  return out;
}

export const _testing = {
  reset() { _scheduled.clear(); },
  paths: (key) => ({ dir: keyDir(key), outbox: outboxDir(key), inflight: inflightDir(key), status: statusDir(key), snapshot: snapshotFile(key), worktree: worktreeDir(key), lock: lockFile(key), offer: offerFile(key), available: availableFile(key), seedJournal: seedFile(key), legacyIds: legacyIdsFile(key) }),
  markShared: (key, name, hash, { followed = false } = {}) => writeStatus(key, name, { state: 'shared', hash, sharedHash: hash, ...(followed ? {} : { pushed: hash }), reason: null, findings: null, error: null, at: new Date().toISOString() }),
  queuedNames, writeSnapshot, reconcileTracked, readTeamNotes, noteEntry, legacyContentHash, idMatches,
};
