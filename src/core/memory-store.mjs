import { readFile, readdir, mkdir, rm, cp, realpath, stat } from 'node:fs/promises';
import { join, resolve, relative, isAbsolute, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { writeFileAtomic } from './fs-atomic.mjs';
import { worcaHome } from './projects.mjs';
import { teamMemoryEnabled } from './settings.mjs';
import { isValidSkillName } from './skills.mjs';
import { parseFrontmatter, stripFrontmatter } from './frontmatter.mjs';
import { plural } from '../shared/text.mjs';

export const MEMORY_DIR = 'memory';
export const HOOK_MAX_CHARS = 160;
export const SNAPSHOT_KEEP = 20;
export const TEAM_MARKER_KEY = 'team';
export const GLOBAL_SCOPE = Object.freeze({ kind: 'global' });

export class MemoryError extends Error {
  constructor(code, message) { super(message); this.name = 'MemoryError'; this.code = code; }
}

export function projectScope(projectKey) { return { kind: 'project', projectKey: String(projectKey) }; }

export function memoryRoot() { return join(worcaHome(), MEMORY_DIR); }

export function scopeKey(scope) {
  if (scope?.kind === 'global') return 'global';
  if (scope?.kind === 'project') {
    if (!isValidSkillName(scope.projectKey)) throw new Error(`memory scope: invalid projectKey ${JSON.stringify(scope?.projectKey)}`);
    return `projects/${scope.projectKey}`;
  }
  throw new Error(`memory scope: unknown kind ${JSON.stringify(scope?.kind)} (expected global|project)`);
}

export function scopeDir(root, scope) {
  return scope?.kind === 'global' ? join(root, 'global') : join(root, 'projects', scopeKey(scope).slice('projects/'.length));
}

const WIN_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
export function isValidMemoryName(name) {
  return isValidSkillName(name) && !name.startsWith('.') && !name.endsWith('.') && !/\.md$/i.test(name) && !WIN_RESERVED_RE.test(name.split('.')[0]);
}
export const MEMORY_NAME_HELP = 'letters, digits, ".", "_" and "-" only, no extension, no leading or trailing dot';

const C = String.fromCharCode;
const LINE_BREAKERS = new RegExp(`[${C(0)}-${C(31)}${C(127)}-${C(159)}${C(0x2028)}${C(0x2029)}]`, 'g');
const CONTEXT_TAG_RE = /\[\/?worca context\]/gi;

export function flattenLine(s) {
  return String(s ?? '').replace(LINE_BREAKERS, ' ').replace(CONTEXT_TAG_RE, '(worca context)');
}

const clipHook = (s, n = HOOK_MAX_CHARS) => { const t = flattenLine(s).trim(); return t.length > n ? t.slice(0, n) : t; };
const splitPaths = (s) => String(s ?? '').split(',').map((p) => p.trim()).filter(Boolean);
const KNOWN_KEYS = ['name', 'description', 'paths', 'source', 'updated'];
export function rolesOf(meta) {
  return String(meta?.extra?.roles ?? '').split(',').map((r) => r.trim().toLowerCase()).filter(Boolean);
}
const EXTRA_KEY_RE = /^[A-Za-z][A-Za-z0-9_-]*$/;

export function parseMemoryFile(text) {
  const s = typeof text === 'string' ? text : '';
  const fm = parseFrontmatter(s);
  const empty = { name: '', description: '', paths: [], source: '', updated: '', extra: {} };
  if (!fm) return { meta: empty, body: s, hasFrontmatter: false };
  const extra = {};
  for (const k of Object.keys(fm.fields).sort()) if (!KNOWN_KEYS.includes(k)) extra[k] = fm.fields[k];
  return {
    meta: {
      name: fm.fields.name || '', description: fm.fields.description || '', paths: splitPaths(fm.fields.paths),
      source: fm.fields.source || '', updated: fm.fields.updated || '', extra,
    },
    body: stripFrontmatter(s),
    hasFrontmatter: true,
  };
}

export function renderMemoryFile(meta, body) {
  if (!isValidMemoryName(meta?.name)) throw new MemoryError('ENAME', `memory: cannot render a file without a valid name (${JSON.stringify(meta?.name)})`);
  const lines = ['---'];
  if (meta.name) lines.push(`name: ${flattenLine(meta.name)}`);
  if (meta.description) lines.push(`description: ${flattenLine(meta.description)}`);
  if (meta.paths?.length) lines.push(`paths: ${meta.paths.map(flattenLine).join(', ')}`);
  if (meta.source) lines.push(`source: ${flattenLine(meta.source)}`);
  if (meta.updated) lines.push(`updated: ${flattenLine(meta.updated)}`);
  for (const k of Object.keys(meta.extra || {}).sort()) if (EXTRA_KEY_RE.test(k) && !KNOWN_KEYS.includes(k)) lines.push(`${k}: ${flattenLine(meta.extra[k])}`);
  lines.push('---');
  const b = String(body ?? '');
  return `${lines.join('\n')}\n${b.endsWith('\n') ? b : `${b}\n`}`;
}

const deriveHook = (body, n = HOOK_MAX_CHARS) =>
  clipHook((String(body ?? '').split(/\r?\n/).find((l) => l.trim() && !/^-{3,}\s*$/.test(l)) || '').replace(/^#+\s*/, ''), n);

export function repairMemoryFile(text, { name, source, now, hookMaxChars = HOOK_MAX_CHARS }) {
  const input = String(text ?? '');
  const { meta, body } = parseMemoryFile(input);
  const next = {
    name, description: clipHook(meta.description, hookMaxChars) || deriveHook(body, hookMaxChars), paths: meta.paths,
    source, updated: now, extra: meta.extra,
  };
  const out = renderMemoryFile(next, body);
  return { text: out, meta: next, changed: out !== input };
}

export const hashText = (text) => createHash('sha1').update(String(text ?? ''), 'utf8').digest('hex');
const isAbsent = (err) => err && (err.code === 'ENOENT' || err.code === 'ENOTDIR');
const bytesOf = (s) => Buffer.byteLength(String(s ?? ''), 'utf8');
const stamp = (iso) => String(iso).replace(/[-:T]/g, '').slice(0, 15).replace(/^(\d{8})(\d{6}).*$/, '$1-$2');
const sourceSlug = (source) => String(source || 'unknown').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'unknown';
async function readdirMaybe(dir, onError) {
  try { return await readdir(dir, { withFileTypes: true }); }
  catch (err) { if (!isAbsent(err)) onError?.(dir, err); return []; }
}
async function readTextMaybe(p, onError) {
  try { return await readFile(p, 'utf8'); }
  catch (err) { if (!isAbsent(err)) onError?.(p, err); return null; }
}
async function writeAtomic(p, text) {
  await mkdir(resolve(p, '..'), { recursive: true });
  await writeFileAtomic(p, text);
}
async function writableScopeDir(root, scope) {
  const dir = scopeDir(root, scope);
  await mkdir(dir, { recursive: true });
  const [realRoot, realDir] = await Promise.all([realpath(root), realpath(dir)]);
  const rel = relative(realRoot, realDir);
  // Why: On Windows relative() between two drives is absolute, so isAbsolute(rel) also means outside.
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new MemoryError('EESCAPE', `memory: ${dir} resolves to ${realDir}, outside the memory store; refusing to write`);
  }
  return dir;
}
function assertName(name) {
  if (!isValidMemoryName(name)) throw new MemoryError('ENAME', `memory: invalid name ${JSON.stringify(name)}; letters, digits, ".", "_" and "-" only, no extension`);
}

export const SANDBOX_SOURCE_PREFIX = 'sandbox:';
export const isHeldSource = (source) => typeof source === 'string' && source.startsWith(SANDBOX_SOURCE_PREFIX);

export async function listMemoryDir(dir, { onError, hashOf = hashText, forAgents = false, ownSource = null } = {}) {
  const out = [];
  for (const e of await readdirMaybe(dir, onError)) {
    if (!e.isFile() || !e.name.endsWith('.md')) continue;
    const name = e.name.slice(0, -3);
    const path = join(dir, e.name);
    if (!isValidMemoryName(name)) { onError?.(path, new MemoryError('ENAME', `memory: skipped ${e.name} (invalid name)`)); continue; }
    const text = await readTextMaybe(path, onError);
    if (text === null) continue;
    const { meta, body, hasFrontmatter } = parseMemoryFile(text);
    const held = isHeldSource(meta.source);
    if (forAgents && held && meta.source !== ownSource) continue;
    out.push({
      name, description: meta.description || deriveHook(body), paths: meta.paths, roles: rolesOf(meta), source: meta.source, updated: meta.updated,
      bytes: bytesOf(text), hasFrontmatter, hash: hashOf(text), held,
    });
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
export function listMemory(root, scope, opts) { return listMemoryDir(scopeDir(root, scope), opts); }

export async function readMemory(root, scope, name) {
  assertName(name);
  const text = await readTextMaybe(join(scopeDir(root, scope), `${name}.md`));
  if (text === null) return null;
  const { meta, body } = parseMemoryFile(text);
  return { text, meta, body };
}

const stateFile = (root, scope) => join(root, '.state', `${scopeKey(scope)}.json`);
const EMPTY_STATE = Object.freeze({ writesSinceDefrag: 0, lastWriteAt: null, lastDefragAt: null, lastDefragRunId: null, failedWrites: 0, lastFailedAt: null, lastFailedRunId: null });
export async function readScopeState(root, scope) {
  const text = await readTextMaybe(stateFile(root, scope));
  if (text === null) return { ...EMPTY_STATE };
  try { const j = JSON.parse(text); return { ...EMPTY_STATE, ...(j && typeof j === 'object' ? j : {}) }; }
  catch { return { ...EMPTY_STATE }; }
}
export async function bumpScopeState(root, scope, patch) {
  const next = { ...(await readScopeState(root, scope)), ...patch };
  await writeAtomic(stateFile(root, scope), `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

const historyDir = (root, scope) => join(root, '.history', scopeKey(scope));
export async function listSnapshots(root, scope) {
  const dir = historyDir(root, scope);
  const ids = (await readdirMaybe(dir)).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  const second = (id) => id.slice(0, 'yyyymmdd-hhmmss'.length);
  const at = new Map();
  for (const [i, id] of ids.entries()) if ([ids[i - 1], ids[i + 1]].some((x) => x && second(x) === second(id))) at.set(id, (await stat(join(dir, id), { bigint: true }).catch(() => null))?.mtimeNs ?? 0n);
  if (at.size) ids.sort((a, b) => { const [x, y] = [at.get(a), at.get(b)]; return second(a) !== second(b) || x === y ? (a < b ? -1 : 1) : x < y ? -1 : 1; });
  const out = [];
  for (const id of ids) {
    const files = (await readdirMaybe(join(dir, id))).filter((e) => e.isFile() && e.name.endsWith('.md')).map((e) => e.name).sort();
    out.push({ id, dir: join(dir, id), files });
  }
  return out;
}
const throwUnlessJunk = (p, err) => { if (err?.code !== 'ENAME') throw err; };
export async function snapshotScope(root, scope, { source, now, keep = SNAPSHOT_KEEP } = {}) {
  const entries = await listMemory(root, scope, { onError: throwUnlessJunk });
  if (!entries.length) return null;
  const base = `${stamp(now || new Date().toISOString())}-${sourceSlug(source)}`;
  const existing = (await listSnapshots(root, scope)).map((s) => s.id)
    .filter((x) => x === base || (x.startsWith(`${base}-`) && /^\d+$/.test(x.slice(base.length + 1))));
  const max = existing.reduce((m, x) => Math.max(m, x === base ? 1 : Number(x.slice(base.length + 1))), 0);
  const id = max === 0 ? base : `${base}-${String(max + 1).padStart(2, '0')}`;
  const dest = join(historyDir(root, scope), id);
  await mkdir(dest, { recursive: true });
  for (const e of entries) await cp(join(scopeDir(root, scope), `${e.name}.md`), join(dest, `${e.name}.md`));
  const all = await listSnapshots(root, scope);
  for (const s of all.slice(0, Math.max(0, all.length - keep))) await rm(s.dir, { recursive: true, force: true });
  return id;
}
export async function readPastNotes(root, scope, { source = null } = {}) {
  const slug = sourceSlug(source);
  const out = [];
  const seen = new Set();
  let after = new Map(await Promise.all((await listMemory(root, scope)).map(async ({ name }) => [`${name}.md`, await readTextMaybe(join(scopeDir(root, scope), `${name}.md`))])));
  const others = new Set();
  for (const snap of (await listSnapshots(root, scope)).reverse()) {
    const who = snap.id.slice('yyyymmdd-hhmmss-'.length);
    const mine = who === slug || (who.startsWith(`${slug}-`) && /^\d+$/.test(who.slice(slug.length + 1)));
    const held = new Map();
    for (const f of snap.files) held.set(f, await readTextMaybe(join(snap.dir, f)));
    if (!mine) for (const f of new Set([...held.keys(), ...after.keys()])) if ((held.get(f) ?? null) !== (after.get(f) ?? null)) others.add(f);
    after = held;
    for (const [f, text] of held) {
      const by = !others.has(f);
      const key = `${f}\0${text}`;
      if (text === null || seen.has(key)) continue;
      const { meta, body } = parseMemoryFile(text);
      if (isHeldSource(meta.source)) continue;
      seen.add(key);
      out.push({ name: f.slice(0, -'.md'.length), meta, body, by });
    }
  }
  return out;
}
export async function restoreSnapshot(root, scope, id, { source, now } = {}) {
  if (!isValidSkillName(id)) throw new MemoryError('ENAME', `memory: invalid snapshot id ${JSON.stringify(id)}`);
  const snap = (await listSnapshots(root, scope)).find((s) => s.id === id);
  if (!snap) throw new MemoryError('ENOSCOPE', `memory: no snapshot ${id}`);
  const dir = await writableScopeDir(root, scope);
  await snapshotScope(root, scope, { source, now });
  for (const e of await listMemory(root, scope, { onError: throwUnlessJunk })) await rm(join(dir, `${e.name}.md`), { force: true });
  for (const f of snap.files) await cp(join(snap.dir, f), join(dir, f));
  await bumpScopeState(root, scope, { lastWriteAt: now || new Date().toISOString() });
}

async function assertNoCaseTwin(dir, name) {
  const lower = name.toLowerCase();
  let count = 0;
  for (const e of await readdirMaybe(dir)) {
    if (!e.isFile() || !e.name.endsWith('.md')) continue;
    const stem = e.name.slice(0, -3);
    if (!isValidMemoryName(stem)) continue;
    count++;
    if (stem !== name && stem.toLowerCase() === lower) throw new MemoryError('ECASE', `memory: "${name}" collides with existing "${stem}" (names differ only by case)`);
  }
  return count;
}
export async function writeMemory(root, scope, name, text, { source, now, caps, onError, snapshot = true, expectHash = null } = {}) {
  assertName(name);
  const dir = await writableScopeDir(root, scope);
  const existing = await assertNoCaseTwin(dir, name);
  const when = now || new Date().toISOString();
  const target = join(dir, `${name}.md`);
  const before = await readTextMaybe(target, onError);
  const keepAllowed = scope?.kind === 'project' && teamMemoryEnabled({ projectKey: scope.projectKey });
  const keptHook = before === null || !keepAllowed ? '' : flattenLine(parseMemoryFile(before).meta.description).trim();
  const hookMaxChars = keptHook && flattenLine(parseMemoryFile(String(text ?? '')).meta.description).trim() === keptHook
    ? Math.max(caps?.hookMaxChars ?? HOOK_MAX_CHARS, keptHook.length) : caps?.hookMaxChars;
  const repaired = repairMemoryFile(String(text ?? ''), { name, source: source || 'user', now: when, hookMaxChars });
  const bytes = bytesOf(repaired.text);
  const hard = caps?.hardBytesPerFile;
  if (hard && bytes > hard) throw new MemoryError('ETOOBIG', `memory: "${name}" is ${bytes} bytes, over the ${hard}-byte cap`);
  if (before === null && caps?.maxFilesPerScope && existing >= caps.maxFilesPerScope) {
    throw new MemoryError('EFULL', `memory: scope is full (${caps.maxFilesPerScope} files)`);
  }
  await assertUnchanged(target, name, expectHash);
  if (typeof snapshot === 'function') await snapshot();
  else if (snapshot !== false) await snapshotScope(root, scope, { source, now: when });
  await assertUnchanged(target, name, expectHash);
  await writeAtomic(target, repaired.text);
  const st = await readScopeState(root, scope);
  await bumpScopeState(root, scope, { writesSinceDefrag: st.writesSinceDefrag + 1, lastWriteAt: when });
  return { created: before === null, bytes, meta: repaired.meta, changed: before !== repaired.text, text: repaired.text };
}
export const NO_NOTE = 'none';
async function assertUnchanged(target, name, expectHash) {
  if (expectHash == null) return;
  const cur = await readTextMaybe(target);
  if ((cur === null ? NO_NOTE : hashText(cur)) !== expectHash) throw new MemoryError('ESTALE', `memory: "${name}" changed since it was read`);
}
export async function removeMemory(root, scope, name, { source, now, snapshot = true, expectHash = null } = {}) {
  assertName(name);
  const names = (await readdirMaybe(scopeDir(root, scope))).filter((e) => e.isFile()).map((e) => e.name);
  if (!names.includes(`${name}.md`)) return false;
  const target = join(scopeDir(root, scope), `${name}.md`);
  await writableScopeDir(root, scope);
  const when = now || new Date().toISOString();
  if (typeof snapshot === 'function') await snapshot();
  else if (snapshot !== false) await snapshotScope(root, scope, { source, now: when });
  await assertUnchanged(target, name, expectHash);
  await rm(target, { force: true });
  const st = await readScopeState(root, scope);
  await bumpScopeState(root, scope, { writesSinceDefrag: st.writesSinceDefrag + 1, lastWriteAt: when });
  return true;
}

export const MEMORY_BLOCK_HEADING = '## Worca memory';
export const MEMORY_BLOCK_INTRO =
  'Durable rules, preferences and traps kept across runs and chats. Claude Code has already loaded them into your context as rules ' +
  '(a file with `paths` loads when you read a matching file), so never search for them (the built-in Explore and Plan sub-agents ' +
  'do not load them — read the files in the directories below if you are one). The directories below hold the WRITABLE copy of ' +
  'those files — what you write there is a proposal a person approves (this run keeps its starting notes); the read-only copy under the cwd\'s `.claude/rules/worca` is ' +
  'Claude Code\'s own and a write there is refused as a sensitive path, so never write there. ' +
  'WRITE TRIGGER: write a file into the directories below only when what you learned (a) cost you a cycle, or would have cost the next agent one, ' +
  'or (b) contradicted what you assumed when you started — AND will still be true next month. Worth a file: ' +
  'a trap (behaves differently from how it reads); a verification recipe (the exact command / env var / ' +
  'fixture-regeneration step that proves work here is correct); an invariant or contract the code depends ' +
  'on but never states; a settled user decision with its reason, including approaches ruled out and why; a ' +
  'defect class a review had to flag that will recur here. Never: procedures or extra checks for agents to run (those go in a ' +
  'role prompt), run summaries or progress notes, restatements ' +
  'of code or structure you can read, one-off task facts, anything already in CLAUDE.md / ' +
  'CONTRIBUTING / README, machine paths or secrets, unverified guesses. ' +
  'A limit of the current run or its workflow (its fixed steps or instructions, such as a slice count) is not a project convention: never write it as a note. Budget: at most 1–2 files per run; ' +
  'prefer EDITING an existing file over adding one; give `paths` whenever the rule is file-specific and `roles` (agent ' +
  'keys, e.g. `reviewer`) when only some agents need it; keep a file ' +
  'under ~8 KB. One topic per file (`<topic>.md`); ' +
  'keep the frontmatter: `name` (the filename stem), `description` (one line: when it is worth reading), ' +
  'optional `paths` and `roles` (comma-separated); worca stamps `source` and `updated`. To remove a file, empty it.';
const PROPOSAL_CLAUSE = 'what you write there is a proposal a person approves (this run keeps its starting notes)';
const DIRECT_CLAUSE = 'worca syncs them back to its store after your turn';

export const MEMORY_BLOCK_INTRO_READ = MEMORY_BLOCK_INTRO.replace(
  /^Durable rules, preferences and traps kept across runs and chats\. .*? if you are one\)\. /,
  'Durable rules, preferences and traps kept across runs and chats. Nothing has loaded them for you: before you start, ' +
  'read the files in the directories below whose `description` fits your task (a file with `paths` applies when you work on a ' +
  'matching file). ',
).replace('is Claude Code\'s own and a write there is refused as a sensitive path, so never write there', 'is a read-only copy, so never write there');

const BUDGET_CLAUSE = 'Budget: at most 1–2 files per run; ';
const BUDGET_CLAUSE_LOCAL = 'Budget: at most 1–2 files for the whole run; the notes this run already wrote are in the ' +
  'directories below, not loaded: look there before adding a file; ';
const READ_PLACE = 'read the files in the directories below if you are one';
const READ_PLACE_LOCAL = 'read the files under the cwd\'s `.claude/rules/worca` if you are one';
const READ_PLACE_FILES = 'read the files in the directories below whose `description` fits your task';
const READ_PLACE_FILES_LOCAL = 'read the files under the cwd\'s `.claude/rules/worca` whose `description` fits your task; ' +
  'list that folder by its path, it is git-ignored and a search skips it; if you cannot list it, read the files in the ' +
  'directories below instead';
const localIntro = (intro, place, placeLocal) =>
  intro.replace(PROPOSAL_CLAUSE, DIRECT_CLAUSE).replace(BUDGET_CLAUSE, BUDGET_CLAUSE_LOCAL).replace(place, placeLocal);
export const MEMORY_BLOCK_INTRO_LOCAL = localIntro(MEMORY_BLOCK_INTRO, READ_PLACE, READ_PLACE_LOCAL);
export const MEMORY_BLOCK_INTRO_READ_LOCAL = localIntro(MEMORY_BLOCK_INTRO_READ, READ_PLACE_FILES, READ_PLACE_FILES_LOCAL);

export async function setMemoryExtra(root, scope, name, key, value, { expectHash = null } = {}) {
  assertName(name);
  if (!EXTRA_KEY_RE.test(key) || KNOWN_KEYS.includes(key)) throw new MemoryError('ENAME', `memory: invalid extra key ${JSON.stringify(key)}`);
  const dir = await writableScopeDir(root, scope);
  const target = join(dir, `${name}.md`);
  const text = await readTextMaybe(target);
  if (text === null || (expectHash && hashText(text) !== expectHash)) return false;
  const { meta, body, hasFrontmatter } = parseMemoryFile(text);
  if (!hasFrontmatter) return false;
  const extra = { ...meta.extra };
  if (value === null || value === undefined) {
    if (!Object.hasOwn(extra, key)) return false;
    delete extra[key];
  } else {
    if (extra[key] === String(value)) return false;
    extra[key] = String(value);
  }
  await writeAtomic(target, renderMemoryFile({ ...meta, name, extra }, body));
  return true;
}

export function memoryBlockTeamSentence(teamDir, { engine = 'claude' } = {}) {
  const where = engine && engine !== 'claude'
    ? `are under ${teamDir} — read the ones whose \`description\` fits your task too`
    : `also load as rules, from ${teamDir} (an Explore or Plan sub-agent reads them there)`;
  return ` Teammates' shared notes (team memory) ${where}; they have no writable copy: to change one, write a file with ` +
    'the same name into the matching Project directory below — it then replaces the team version for everyone.';
}

export function renderMemoryBlock(sections, { engine = 'claude', teamDir = null, direct = false, local = false } = {}) {
  const reads = engine && engine !== 'claude';
  const base = reads ? MEMORY_BLOCK_INTRO_READ : MEMORY_BLOCK_INTRO;
  const intro = local ? (reads ? MEMORY_BLOCK_INTRO_READ_LOCAL : MEMORY_BLOCK_INTRO_LOCAL)
    : direct ? base.replace(PROPOSAL_CLAUSE, DIRECT_CLAUSE) : base;
  const lines = [MEMORY_BLOCK_HEADING, teamDir ? `${intro}${memoryBlockTeamSentence(flattenLine(teamDir), { engine })}` : intro];
  for (const s of sections || []) lines.push(`${flattenLine(s.label)} — ${s.dir}:`);
  return `${lines.join('\n')}\n`;
}

const DEFAULT_DEFRAG = Object.freeze({ writes: 10, files: 30, bytesPct: 60, alwaysOnBytes: 16384 });
const isAlwaysOn = (e) => !(Array.isArray(e?.paths) && e.paths.length) && !(Array.isArray(e?.roles) && e.roles.length);

export function alwaysOnTotals(groups) {
  const byScope = {};
  let total = 0, files = 0;
  for (const label of ['global', 'project', 'team']) {
    const on = (Array.isArray(groups?.[label]) ? groups[label] : []).filter(isAlwaysOn);
    const bytes = on.reduce((n, e) => n + (Number(e.bytes) || 0), 0);
    byScope[label] = { bytes, files: on.length };
    total += bytes; files += on.length;
  }
  return { total, files, byScope };
}
const names = (list) => `${list.slice(0, 3).map((e) => `${e.name}.md`).join(', ')}${list.length > 3 ? ', …' : ''}`;

export function memoryHealth(entries, state, caps) {
  const list = Array.isArray(entries) ? entries : [];
  const st = { ...EMPTY_STATE, ...(state && typeof state === 'object' ? state : {}) };
  const T = { ...DEFAULT_DEFRAG, ...(caps?.defrag && typeof caps.defrag === 'object' ? caps.defrag : {}) };
  const soft = caps?.softBytesPerFile ?? 8192;
  const hard = caps?.hardBytesPerFile ?? 32768;
  const maxFiles = caps?.maxFilesPerScope ?? 50;
  const size = (e) => Number(e.bytes) || 0;
  const files = list.length;
  const bytes = list.reduce((n, e) => n + size(e), 0);
  const oversized = list.filter((e) => size(e) > soft);
  const overHard = list.filter((e) => size(e) > hard);
  const invalid = list.filter((e) => e.hasFrontmatter === false);
  const alwaysOn = list.filter(isAlwaysOn);
  const alwaysOnBytes = alwaysOn.reduce((n, e) => n + size(e), 0);
  const budget = maxFiles * soft;
  const overBudget = budget > 0 && bytes * 100 >= T.bytesPct * budget;
  const pct = budget > 0 ? Math.floor((bytes * 100) / budget) : 0;
  const writes = Number(st.writesSinceDefrag) || 0;
  const failedWrites = Number(st.failedWrites) || 0;
  const failing = failedWrites > 0 && !(st.lastWriteAt && st.lastFailedAt && st.lastWriteAt > st.lastFailedAt);
  const full = files >= maxFiles;
  const fileReasons = [];
  if (files > 0) {
    if (writes >= T.writes) fileReasons.push(`${plural(writes, 'memory write')} since the last defragment (due at ${T.writes})`);
    if (files >= T.files) fileReasons.push(`${plural(files, 'file')} in this scope (due at ${T.files})`);
    if (full) fileReasons.push(`scope is full (${files} of ${maxFiles} files): runs cannot add notes until a defragment`);
    if (overBudget) fileReasons.push(`${pct}% of the scope's byte budget in use (due at ${T.bytesPct}%)`);
    if (oversized.length) fileReasons.push(`${plural(oversized.length, 'file')} over the ${soft}-byte soft cap: ${names(oversized)}`);
    if (overHard.length) fileReasons.push(`${plural(overHard.length, 'file')} over the ${hard}-byte hard cap — runs cannot update them: ${names(overHard)}`);
    if (invalid.length) fileReasons.push(`${plural(invalid.length, 'file')} without frontmatter — added by hand? worca still serves them; a defragment rewrites them: ${names(invalid)}`);
    if (alwaysOnBytes >= T.alwaysOnBytes) fileReasons.push(`${alwaysOnBytes} bytes of memory load into the context of every agent that mounts this scope (${plural(alwaysOn.length, 'file')} without paths; due at ${T.alwaysOnBytes})`);
  }
  const reasons = [...fileReasons];
  if (failedWrites > 0) {
    reasons.push(`${plural(failedWrites, 'memory write')} by runs failed since the last defragment` +
      `${st.lastFailedRunId ? ` — last in run ${st.lastFailedRunId}` : ''}; that run's History detail carries the reason`);
  }
  const level = failing ? 'failing'
    : files === 0 ? 'fresh'
    : (writes >= 2 * T.writes || overHard.length || full || alwaysOnBytes >= 2 * T.alwaysOnBytes) ? 'overdue'
    : fileReasons.length ? 'due' : 'ok';
  return {
    files, bytes, oversized: oversized.length, overHard: overHard.length, invalidFrontmatter: invalid.length,
    alwaysOnBytes, alwaysOnFiles: alwaysOn.length,
    writesSinceDefrag: writes, lastWriteAt: st.lastWriteAt, lastDefragAt: st.lastDefragAt, lastDefragRunId: st.lastDefragRunId,
    failedWrites, lastFailedAt: st.lastFailedAt, lastFailedRunId: st.lastFailedRunId,
    level, reasons,
  };
}

export const DEFRAG_BRIEF_HEADING = '## Memory health';

export function renderDefragBrief(health, caps, loaded) {
  const h = health && typeof health === 'object' ? health : memoryHealth([], null, caps);
  const T = { ...DEFAULT_DEFRAG, ...(caps?.defrag && typeof caps.defrag === 'object' ? caps.defrag : {}) };
  const soft = caps?.softBytesPerFile ?? 8192;
  const hard = caps?.hardBytesPerFile ?? 32768;
  const maxFiles = caps?.maxFilesPerScope ?? 50;
  const reasons = Array.isArray(h.reasons) ? h.reasons : [];
  const share = (k) => `${loaded?.byScope?.[k]?.bytes ?? 0} ${k}`;
  const lines = ['', DEFRAG_BRIEF_HEADING, ''];
  if (reasons.length) {
    lines.push(`Level: ${h.level}. worca flags this scope for the reasons below — the defragment is finished only when none of them still holds ` +
      '(a write-count or failed-write reason clears by itself when this run ends; every other one needs your edits):', '');
    for (const r of reasons) lines.push(`- ${flattenLine(r)}`);
  } else {
    lines.push(`Level: ${h.level}. No threshold is crossed — keep it that way.`);
  }
  const alwaysOnLine = loaded
    ? `Budgets: always-on memory across ALL scopes — global, project and team notes WITHOUT \`paths\` or \`roles\`, loaded into every agent's context — ` +
      `under ${T.alwaysOnBytes} bytes in total — now ${loaded.total} in ${plural(loaded.files, 'file')} (${share('global')}, ${share('project')}, ${share('team')}). ` +
      `This scope holds ${h.alwaysOnBytes} of it in ${plural(h.alwaysOnFiles, 'file')}; shrinking only this scope is not enough while the total stays over. ` +
      `You can edit only this scope, so cut it as far as the rules allow. A note of a team-shared project is shared again when you change it, and removed from the team when you empty it; ` +
      `the team copy keeps \`paths\` but not \`roles\`. ` +
      `Per scope: fewer`
    : `Budgets for this scope: always-on memory (files WITHOUT \`paths\` or \`roles\` — loaded into every agent's context) under ${T.alwaysOnBytes} bytes — ` +
      `now ${h.alwaysOnBytes} in ${plural(h.alwaysOnFiles, 'file')}; fewer`;
  if (loaded && loaded.total >= T.alwaysOnBytes) {
    lines.push('', `Context (not a condition for finishing): ${loaded.total} bytes load into every agent across all scopes (${share('global')}, ${share('project')}, ${share('team')}), ` +
      `over the ${T.alwaysOnBytes} limit. Cut this scope's share as far as the rules allow; the other scopes are not yours to edit.`);
  }
  lines.push('',
    `${alwaysOnLine} than ${T.files} files — now ${h.files}; ` +
    `each file under ${soft} bytes (hard cap ${hard}); all files together under ${T.bytesPct}% of ${maxFiles} × ${soft} bytes — now ${h.bytes}.`);
  return `${lines.join('\n')}\n`;
}

export async function memoryScopeReport(root, scope, caps, { onError } = {}) {
  const entries = await listMemory(root, scope, { onError });
  const state = await readScopeState(root, scope);
  return { scope: scopeKey(scope), entries, state, health: memoryHealth(entries, state, caps) };
}
