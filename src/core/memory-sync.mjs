import { mkdir, copyFile, readFile, writeFile, lstat, rename, unlink, readdir, open } from 'node:fs/promises';
import { constants as fsc } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { createHash } from 'node:crypto';
import {
  GLOBAL_SCOPE, projectScope, scopeDir, listMemory, listMemoryDir, hashText,
  parseMemoryFile, writeMemory, removeMemory, snapshotScope, MemoryError, TEAM_MARKER_KEY, rolesOf,
} from './memory-store.mjs';
import { MEMORY_DEFRAG_WORKFLOW_ID, capabilitiesOf } from './graph/builtin-workflows.mjs';
import { isNoProjectKey } from '../shared/no-project.mjs';
import { createKeyedQueue } from './keyed-queue.mjs';
import { readRegularText } from './folder-copy.mjs';
import { inRealFolder, notReal, openFolder, removeTreeEntry } from './real-folder.mjs';
import { openCheckout } from './mount-folder.mjs';

// Why: Claude Code refuses agent edits under `.claude`, so agents write in the copy at MEMORY_WORK_REL.
export const MEMORY_RULES_REL = '.claude/rules/worca';
export function memoryRulesPath(cwd) { return join(cwd, ...MEMORY_RULES_REL.split('/')); }
export const MEMORY_WORK_REL = 'memory';
export function memoryWorkPath(pipelineDir) { return join(pipelineDir, MEMORY_WORK_REL); }
export const MEMORY_INJECTED_ENTRY = Object.freeze({ path: MEMORY_RULES_REL, kind: 'memory', source: null });

export const baselineKey = (rel, name) => `${rel}/${name}.md`;
export async function goneNotes(folder, rel, baseline, { listed, emptied = new Set(), linkIsGone = false, warn }) {
  const missing = Object.keys(baseline).filter((key) => key.startsWith(`${rel}/`) && !listed.has(key));
  if (!missing.length) return [];
  let there, problem = null;
  try { there = await readdir(folder.at(), { withFileTypes: true }); } catch (err) { problem = `cannot be listed (${err?.code || 'error'})`; }
  if (problem || !(await folder.same())) {
    warn(`memory: ${rel} ${problem || 'changed while it was listed'}; no note in it counts as deleted this time`);
    return [];
  }
  return missing.filter((key) => {
    const e = there.find((x) => `${rel}/${x.name}` === key);
    if (!e || emptied.has(key) || (linkIsGone && e.isSymbolicLink())) return true;
    warn(`memory: ${key} is there but could not be read; it does not count as deleted`);
    return false;
  }).map((key) => ({ key, name: key.slice(rel.length + 1).replace(/\.md$/, '') }));
}
const FRONTMATTER_RE = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;
const MARKER_LINE_RE = new RegExp(`^${TEAM_MARKER_KEY}: [0-9a-f]{40}\\r?\\n`, 'm');
export function syncHash(text) {
  const s = String(text ?? '');
  const fm = FRONTMATTER_RE.exec(s)?.[0];
  if (!fm || !MARKER_LINE_RE.test(fm)) return hashText(s);
  return hashText(fm.replace(MARKER_LINE_RE, '') + s.slice(fm.length));
}
const byKey = (a, b) => (a.projectKey < b.projectKey ? -1 : a.projectKey > b.projectKey ? 1 : 0);

let tmpSeq = 0;
async function writeReplacing(p, text) {
  // Why: A parallel step may be loading this copy: rename the note into place, never remove it first.
  const tmp = `${p}.tmp-${process.pid}-${Date.now()}-${++tmpSeq}`;
  try {
    await writeFile(tmp, text, { encoding: 'utf8', flag: 'wx' });
    await rename(tmp, p);
  } catch (err) { await unlink(tmp).catch(() => {}); throw err; }
}

export function mountDirs({ members = [], isWorkspace = false, memoryScope = null } = {}) {
  const out = [{ scope: GLOBAL_SCOPE, rel: 'global', label: 'Global' }];
  if (isWorkspace) {
    for (const m of [...members].sort(byKey)) {
      out.push({ scope: projectScope(m.projectKey), rel: `projects/${m.projectKey}`, label: `Project ${m.projectName || m.projectKey}` });
    }
  } else if (members[0] && !isNoProjectKey(members[0].projectKey)) {
    const m = members[0];
    out.push({ scope: projectScope(m.projectKey), rel: 'project', label: `Project ${m.projectName || m.projectKey}` });
  }
  if (memoryScope === 'global') return out.filter((d) => d.rel === 'global');
  if (memoryScope === 'project') {
    if (isWorkspace) throw new Error('memoryScope "project" needs a single-project run');
    return out.filter((d) => d.rel === 'project');
  }
  return out;
}

export const MEMORY_SCOPES = Object.freeze(['global', 'project']);

export function validateMemoryScope({ workflowId, memoryScope, isWorkspace = false } = {}) {
  const has = memoryScope !== undefined && memoryScope !== null && memoryScope !== '';
  const defrag = capabilitiesOf(workflowId).takesMemoryScope;
  if (has && !MEMORY_SCOPES.includes(memoryScope)) return 'memoryScope must be "global" or "project"';
  if (has && !defrag) return `memoryScope is only valid with the Memory defragment workflow (${MEMORY_DEFRAG_WORKFLOW_ID})`;
  if (defrag && !has) return 'the Memory defragment workflow needs memoryScope ("global" or "project")';
  if (has && isWorkspace) return 'a memory defragment run targets one project, not a workspace';
  return null;
}

export async function mountMemory({ root, mount, dirs, onError, gitIgnore = false, ownSource = null, within = null }) {
  const top = await freshFolder(mount, within);
  const baseline = {};
  let files = 0;
  try {
    if (gitIgnore) await writeNew(top, '.gitignore', '*\n');
    for (const d of dirs) {
      await inRealFolder(top.at(), join(top.at(), ...d.rel.split('/')), async (dest) => {
        for (const e of await listMemory(root, d.scope, { onError, hashOf: syncHash, forAgents: true, ownSource })) {
          if (d.only && !d.only.has(e.name)) continue;
          await copyFile(join(scopeDir(root, d.scope), `${e.name}.md`), dest.at(`${e.name}.md`), fsc.COPYFILE_EXCL);
          baseline[baselineKey(d.rel, e.name)] = e.hash;
          files++;
        }
      });
    }
  } finally { await top.close(); }
  return { mount, dirs, baseline, files };
}

async function freshFolder(target, within) {
  if (!within) await mkdir(dirname(target), { recursive: true });
  const parent = within ?? await openFolder(dirname(target), []);
  if (!parent) throw notReal(dirname(target));
  try {
    // Why: Not rm by path: an agent can swap a folder for a link during it, and files outside would be deleted.
    await removeTreeEntry(parent, basename(target));
    const made = await parent.child(basename(target), { create: true });
    if (!made) throw notReal(target);
    return made;
  } finally { if (!within) await parent.close(); }
}

// Why: An agent can plant a link at this name first: without wx (COPYFILE_EXCL in
// mountMemory) the write would overwrite the link's target.
const writeNew = (folder, name, text) => writeFile(folder.at(name), text, { encoding: 'utf8', flag: 'wx' });

export async function refreshMount({ root, mount, base = mount, dirs, onError, dirMode, fileMode, role = null, ownSource = null }) {
  let files = 0;
  const failed = [];
  for (const d of dirs) {
    const entries = (await listMemory(root, d.scope, { onError, forAgents: true, ownSource })).filter((e) => (!d.only || d.only.has(e.name)) && (!role || !e.roles.length || e.roles.includes(role)));
    const keep = new Set();
    await inRealFolder(base, join(mount, ...d.rel.split('/')), async (dir) => {
      for (const e of entries) {
        const text = await readFile(join(scopeDir(root, d.scope), `${e.name}.md`), 'utf8').catch(() => null);
        if (text === null) continue;
        files++;
        const target = dir.at(`${e.name}.md`);
        // Why: Before the write: if that fails (a full disk), the sweep below would delete the note's old copy.
        keep.add(`${e.name}.md`);
        // Why: A chat may be reading this mount: rename each note into place, never remove or rewrite it first.
        const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
        try {
          await writeFile(tmp, text, { encoding: 'utf8', mode: fileMode, flag: 'wx' });
          await rename(tmp, target);
        } catch (err) {
          await unlink(tmp).catch(() => {});
          failed.push(e.name);
          onError?.(dir.shown(target), err);
        }
      }
      for (const f of await readdir(dir.at()).catch(() => [])) {
        if (keep.has(f) || /\.md\.tmp-\d+-\d+$/.test(f)) continue;
        await unlink(dir.at(f)).catch(() => {});
      }
    }, { mode: dirMode });
  }
  return { files, failed };
}

const storeQueue = createKeyedQueue();
export function withStoreLock(root, fn) { return storeQueue.run(root, fn); }

const REJECTED_INVALID = 'rejected:invalid';
const STORED = 'stored:';
const isHash = (v) => typeof v === 'string' && !v.startsWith('rejected:') && !v.startsWith(STORED);
const storeHashOf = (v) => (isHash(v) ? v : ((typeof v === 'string' && v.split(':')[2]) || null));
const syncedHashOf = (v) => (isHash(v) ? v : (typeof v === 'string' && v.startsWith(STORED) ? v.split(':')[1] : null));

export function memoryTotals(changes) {
  const totals = { added: 0, modified: 0, deleted: 0, rejected: 0, failed: 0, proposed: 0 };
  for (const c of Array.isArray(changes) ? changes : []) for (const k of Object.keys(totals)) totals[k] += Array.isArray(c[k]) ? c[k].length : 0;
  return totals;
}

export function syncBack(o) { return withStoreLock(o.root, () => syncBackUnlocked(o)); }

async function syncBackUnlocked({ root, mount, dirs, baseline, source, now, caps, onWarn, onError, prepare = null }) {
  const next = { ...baseline };
  const added = [], modified = [], deleted = [], rejected = [];
  const warn = (t) => { if (typeof onWarn === 'function') onWarn(t); };
  for (const d of dirs) {
    let why = 'is missing';
    const folder = await openFolder(dirname(mount), [basename(mount), ...d.rel.split('/')]).catch((err) => { why = `could not be read (${err.code})`; });
    if (!folder) { warn(`memory: mount dir ${d.rel} ${why}; skipped this sync (nothing deleted)`); continue; }
    try { await syncDir(d, folder); } finally { await folder.close(); }
  }
  return { baseline: next, added, modified, deleted, rejected, total: added.length + modified.length + deleted.length };

  async function syncDir(d, folder) {
    const junk = [];
    const current = await listMemoryDir(folder.at(), { hashOf: syncHash, onError: (p, err) => { if (err?.code === 'ENAME') junk.push(p); else onError?.(folder.shown(p), err); } });
    if (!(await folder.same())) {
      warn(`memory: mount dir ${d.rel} changed while it was synced; the rest of it waits for the next sync (nothing deleted)`);
      return;
    }
    const seen = new Set();
    const emptied = new Set();
    for (const p of junk) {
      const name = p.split(/[\\/]/).pop().replace(/\.md$/i, '');
      const key = baselineKey(d.rel, name);
      seen.add(key);
      if (baseline[key] !== REJECTED_INVALID) rejected.push({ scope: d.rel, name, reason: 'invalid name (letters, digits, ".", "_", "-" only; no leading or trailing dot; not a Windows device name)' });
      next[key] = REJECTED_INVALID;
    }
    const store = new Map((await listMemory(root, d.scope, { onError, hashOf: syncHash })).map((e) => [e.name, e.hash]));
    let snapped = false;
    const snapshotOnce = async () => { if (!snapped) { await snapshotScope(root, d.scope, { source, now }); snapped = true; } };
    for (const e of current) {
      const key = baselineKey(d.rel, e.name);
      seen.add(key);
      if (syncedHashOf(next[key]) === e.hash) continue;
      const inStore = store.has(e.name);
      const storeHash = storeHashOf(baseline[key]);
      const marker = `rejected:${e.hash}${storeHash ? `:${storeHash}` : ''}`;
      const reject = (reason) => { if (baseline[key] !== marker) rejected.push({ scope: d.rel, name: e.name, reason }); next[key] = marker; };
      let text;
      try { text = await readRegularText(folder.at(`${e.name}.md`)); }
      catch (err) {
        if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') continue;
        warn(`memory: cannot read ${key}: ${err?.code || err?.message || err}; skipped this sync`); continue;
      }
      if (syncHash(text) !== e.hash) { warn(`memory: ${key} changed while it was synced; skipped this sync`); continue; }
      if (!text.trim()) { seen.delete(key); emptied.add(key); continue; }
      if (!inStore && store.size >= (caps?.maxFilesPerScope ?? Infinity)) { reject(`scope is full (${caps.maxFilesPerScope} files)`); continue; }
      const declared = parseMemoryFile(text).meta.name;
      if (declared && declared !== e.name) warn(`memory: ${key} declares name "${declared}"; repaired to the filename stem "${e.name}"`);
      if (inStore && !storeHash) {
        warn(`memory: ${key} is already in the store and was not mounted by this run; the run's version wins (the store's version is kept in .history)`);
      } else if (inStore && store.get(e.name) !== storeHash) {
        warn(`memory: ${key} changed in the store since this run mounted it; the run's version wins (the store's version is kept in .history)`);
      }
      let repaired;
      try {
        const stored = prepare ? await prepare(d.scope, e.name, text) : text;
        repaired = await writeMemory(root, d.scope, e.name, stored, { source, now, caps, snapshot: snapshotOnce });
      } catch (err) {
        reject(err instanceof MemoryError ? err.message.replace(/^memory: /, '') : `could not write to the store (${err?.code || err?.name || 'error'})`);
        continue;
      }
      const h = syncHash(repaired.text);
      next[key] = h === e.hash ? h : `${STORED}${e.hash}:${h}`;
      store.set(e.name, h);
      (inStore ? modified : added).push({ scope: d.rel, name: e.name });
    }
    for (const { key, name } of await goneNotes(folder, d.rel, baseline, { listed: seen, emptied, warn })) {
      if (!store.has(name)) { delete next[key]; continue; }
      const storeHash = storeHashOf(baseline[key]);
      if (storeHash === null) {
        warn(`memory: ${key} was deleted by the run after a rejected write; the store's version is kept`);
        delete next[key]; continue;
      }
      if (store.get(name) !== storeHash) {
        warn(`memory: ${key} was deleted by the run but changed in the store since this run mounted it; kept`);
        delete next[key]; continue;
      }
      try { await removeMemory(root, d.scope, name, { source, now, snapshot: snapshotOnce }); }
      catch (err) {
        warn(`memory: ${key} was deleted by the run, but the store could not remove it (${err?.code || err?.message || err}); kept; the next sync tries again`);
        continue;
      }
      delete next[key];
      deleted.push({ scope: d.rel, name });
    }
  }
}

export const MEMORY_LOADED_REL = 'memory-loaded';
export function memoryLoadedPath(pipelineDir) { return join(pipelineDir, MEMORY_LOADED_REL); }
const FROZEN_MAX_DEPTH = 2;
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

export async function readFrozenSet(dir, { onError } = {}) {
  const out = [];
  const walk = async (folder, rel, depth) => {
    let entries;
    try { entries = await readdir(folder.at(), { withFileTypes: true }); }
    catch (err) { onError?.(folder.path, err); return; }
    for (const e of entries) {
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        const sub = depth < FROZEN_MAX_DEPTH ? await folder.child(e.name).catch((err) => { onError?.(join(dir, child), err); return null; }) : null;
        try { if (sub) await walk(sub, child, depth + 1); } finally { await sub?.close(); }
        continue;
      }
      if (!e.isFile() || !e.name.endsWith('.md') || !rel) continue;
      const text = await readRegularText(folder.at(e.name)).catch((err) => { onError?.(join(dir, child), err); return null; });
      if (text === null) continue;
      const { meta } = parseMemoryFile(text);
      const roles = rolesOf(meta);
      out.push({ path: child, rel, name: e.name.slice(0, -3), text, sha256: sha256(text), bytes: Buffer.byteLength(text, 'utf8'),
        roles, alwaysOn: !roles.length && !meta.paths.length });
    }
  };
  const top = await openFolder(dirname(dir), [basename(dir)]).catch((err) => { onError?.(dir, err); });
  if (top) { try { await walk(top, '', 0); } finally { await top.close(); } }
  else if (top === null && await lstat(dir).catch(() => null)) onError?.(dir, notReal(dir));
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export function frozenManifest(entries) {
  const files = (entries || []).map((e) => ({ path: e.path, sha256: e.sha256, bytes: e.bytes, ...(e.roles.length ? { roles: e.roles } : {}) }));
  return { set: sha256(files.map((f) => `${f.path} ${f.sha256}\n`).join('')), files };
}

export async function writeFrozenCopies({ entries, mount, rules, dirs, rulesIn = null }) {
  const rels = new Set((dirs || []).map((d) => d.rel));
  const baseline = {};
  const fill = async (target, within, notes, first = async () => {}) => {
    const top = await freshFolder(target, within);
    try {
      // Why: First: a crash half way would leave notes without it, and an agent's git add would commit them.
      await first(top);
      const at = (rel, fn = async () => {}) => inRealFolder(top.at(), join(top.at(), ...rel.split('/')), fn);
      for (const d of dirs || []) await at(d.rel);
      for (const e of notes) await at(e.rel, (dir) => writeNew(dir, `${e.name}.md`, e.text));
    } finally { await top.close(); }
  };
  if (mount) {
    const own = (entries || []).filter((e) => rels.has(e.rel));
    await fill(mount, null, own);
    for (const e of own) baseline[baselineKey(e.rel, e.name)] = syncHash(e.text);
  }
  if (rules) await fill(rules, rulesIn, (entries || []).filter((e) => !e.roles.length), (top) => writeNew(top, '.gitignore', '*\n'));
  return baseline;
}

export function renderRoleNotes(entries, role) {
  const key = String(role || '').toLowerCase();
  const mine = key ? (entries || []).filter((e) => e.roles.includes(key)) : [];
  if (!mine.length) return '';
  const parts = mine.map((e) => `### ${e.path}\n\n${String(parseMemoryFile(e.text).body || '').trim()}`);
  return `## Worca memory for the ${key} role\n\nNotes kept for this role only (they are in the writable copy too, to edit).\n\n${parts.join('\n\n')}\n`;
}

export async function restoreRulesCopy(o) { return withStoreLock(memoryRulesPath(o.cwd), () => restoreRulesCopyUnlocked(o)); }

async function restoreRulesCopyUnlocked({ entries, cwd, onError }) {
  let top = await openCheckout(cwd);
  for (const part of MEMORY_RULES_REL.split('/')) {
    const above = top;
    top = above && await above.child(part, { create: true }).finally(() => above.close());
  }
  if (!top) throw notReal(memoryRulesPath(cwd));
  const notes = new Map([['', new Map([['.gitignore', '*\n']])]]);
  const subs = new Map();
  const of = (map, rel, make) => map.get(rel) || map.set(rel, make()).get(rel);
  for (const e of entries || []) {
    if (e.roles.length) continue;
    const parts = e.path.split('/');
    const name = parts.pop();
    let rel = '';
    for (const p of parts) { of(subs, rel, () => new Set()).add(p); rel = rel ? `${rel}/${p}` : p; }
    of(notes, rel, () => new Map()).set(name, e.text);
  }
  const out = [];
  const report = (rel, name, kind) => { if (rel || name !== '.gitignore') out.push({ rel, name: name.replace(/\.md$/, ''), kind }); };
  const skip = (folder, name, err) => onError?.(name ? join(folder.path, name) : folder.path, err);
  const absent = (err) => { if (err?.code === 'ENOENT') return null; throw err; };
  // Why: An agent can swap in a pipe after the lstat: a plain readFile would hang and block this queue.
  const regularBytes = async (p) => {
    let fh;
    try { fh = await open(p, fsc.O_RDONLY | (fsc.O_NOFOLLOW ?? 0) | (fsc.O_NONBLOCK ?? 0)); } catch { return null; }
    try { return (await fh.stat()).isFile() ? await fh.readFile() : null; } finally { await fh.close(); }
  };
  const check = async (folder, rel, name, text) => {
    const p = folder.at(name);
    const st = await lstat(p).catch(absent);
    if (st?.isFile() && (await regularBytes(p))?.equals(Buffer.from(text, 'utf8'))) return;
    if (st?.isDirectory()) await removeTreeEntry(folder, name);
    await folder.assertSame();
    await writeReplacing(p, text);
    report(rel, name, st ? 'changed' : 'missing');
  };
  const checked = async (folder, rel, name, text) => { try { await check(folder, rel, name, text); } catch (err) { skip(folder, name, err); } };
  const visit = async (folder, rel) => {
    const mine = notes.get(rel) || new Map();
    if (!rel) await checked(folder, rel, '.gitignore', '*\n');
    let list;
    try { list = await readdir(folder.at(), { withFileTypes: true }); } catch (err) { skip(folder, '', err); return; }
    const walked = new Set();
    for (const d of list) {
      if (mine.has(d.name)) continue;
      if (d.isDirectory()) { walked.add(d.name); await within(folder, rel, d.name, false); continue; }
      try {
        await folder.assertSame();
        await unlink(folder.at(d.name));
        report(rel, d.name, 'added');
      } catch (err) { skip(folder, d.name, err); }
    }
    for (const [name, text] of mine) if (rel || name !== '.gitignore') await checked(folder, rel, name, text);
    for (const name of subs.get(rel) || []) if (!walked.has(name)) await within(folder, rel, name, true);
  };
  const within = async (folder, rel, name, create) => {
    let sub;
    try { sub = await folder.child(name, { create }); } catch (err) { skip(folder, name, err); return; }
    if (!sub) { skip(folder, name, notReal(join(folder.path, name))); return; }
    try { await visit(sub, rel ? `${rel}/${name}` : name); } finally { await sub.close(); }
  };
  try { await visit(top, ''); } finally { await top.close(); }
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return out.sort((a, b) => cmp(a.rel, b.rel) || cmp(a.name, b.name));
}
