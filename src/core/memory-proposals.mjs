// Proposed memory notes (#943): what a pipeline agent of a run in a sandbox (Docker, E2B) writes into the run's
// writable memory copy does not reach the store. After each execution worca collects the changes against the run's
// frozen set as PROPOSALS, puts the writable copy back as it was, and a person approves or rejects each proposal
// (Settings › Memory, `worca memory proposals`). A local run and a Memory defragment run write the store themselves
// (memory-sync.mjs syncBack); the proposals here are a sandbox run's and the ones earlier runs left behind.
//
// Layout: `<store>/.proposals/<runId>.json` = { runId, items: [Proposal] }. One item per note per run: a later step's
// change to the same note replaces the earlier one. Pure over injected paths (the store root and the run's dirs).
import { mkdir, readdir, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { GLOBAL_SCOPE, listMemoryDir, projectScope, readMemory, removeMemory, scopeKey, writeMemory, isValidMemoryName } from './memory-store.mjs';
import { baselineKey, goneNotes, syncHash, withStoreLock } from './memory-sync.mjs';
import { writeFileAtomic } from './fs-atomic.mjs';
import { readJsonFile } from './json-file.mjs';
import { readJsonToChange } from './json-store.mjs';
import { openFolder } from './real-folder.mjs';
import { readRegularText } from './regular-file.mjs';

const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ID_RE = /^[0-9a-f]{16}$/;
export const proposalsDir = (root) => join(root, '.proposals');
const runFile = (root, runId) => join(proposalsDir(root), `${runId}.json`);
const proposalId = (runId, scope, name) => createHash('sha1').update(`${runId}\0${scope}\0${name}`).digest('hex').slice(0, 16);

async function readRun(root, runId) {
  const j = await readJsonFile(runFile(root, runId), null);
  return j && Array.isArray(j.items) ? j : { runId, items: [] };
}
/** readRun for a writer: a file that is there and cannot be read throws, so what waits in it is not lost. */
function runToChange(root, runId) {
  const j = readJsonToChange(runFile(root, runId), { holds: (v) => Array.isArray(v.items ?? []) });
  return { ...j, runId, items: j.items ?? [] };
}
async function writeRun(root, doc) {
  const file = runFile(root, doc.runId);
  if (!doc.items.length) { await unlink(file).catch(() => {}); return; }
  await mkdir(proposalsDir(root), { recursive: true });
  await writeFileAtomic(file, `${JSON.stringify(doc, null, 2)}\n`);
}

/**
 * Collect what one execution changed in the writable copy `mount` against `baseline` (writeFrozenCopies), store it as
 * proposals of run `runId`, and put the copy back from the frozen `entries` (a changed note gets its frozen text, a new
 * file goes, an emptied or deleted note comes back). An EMPTIED or deleted note is a deletion proposal (the memory tool
 * set has no unlink, so emptying is how an agent removes one), and so is one swapped for a link; a new empty file is
 * ignored. A note that is there and cannot be read is not proposed and not put back: the next capture that can read it
 * takes it. `dirs`: the run's mount dirs ({ scope, rel }). An agent can swap any folder or note of the copy for a link: each folder is reached without following
 * one (a missing one is skipped, as syncBack does: nothing in it counts as deleted). Never throws for one file's sake;
 * the run's own proposal file, when it cannot be read, throws before the copy is touched, so the next sync finds it all.
 * @returns {Promise<{ proposed: Array<{scope:string, name:string, kind:'write'|'delete'}>, rejected: Array<{scope:string, name:string, reason:string}> }>}
 */
export async function captureProposals({ root, runId, mount, dirs, baseline, entries, executionId = null, agentKey = null, now = new Date().toISOString(), onWarn }) {
  const frozen = new Map((entries || []).map((e) => [baselineKey(e.rel, e.name), e]));
  const proposed = [], rejected = [], found = [];
  runToChange(root, runId);
  for (const d of dirs || []) {
    let why = 'is missing';
    const folder = await openFolder(dirname(mount), [basename(mount), ...d.rel.split('/')]).catch((err) => { why = `could not be read (${err.code})`; });
    if (!folder) { onWarn?.(`memory: mount dir ${d.rel} ${why}; nothing in it became a proposal`); continue; }
    try { await collect(d, folder); } finally { await folder.close(); }
  }
  if (found.length) {
    await withStoreLock(root, async () => {
      const doc = runToChange(root, runId);
      for (const f of found) {
        const scope = scopeKey(f.d.scope);
        const id = proposalId(runId, scope, f.name);
        const item = { id, runId, scope, rel: f.d.rel, name: f.name, kind: f.kind, text: f.text, baseHash: f.baseHash, executionId, agentKey, at: now };
        doc.items = [...doc.items.filter((x) => x.id !== id), item];
        proposed.push({ scope: f.d.rel, name: f.name, kind: f.kind });
      }
      await writeRun(root, doc);
    });
  }
  return { proposed, rejected };

  async function collect(d, folder) {
    const junk = [];
    const current = await listMemoryDir(folder.at(), { hashOf: syncHash, onError: (p, err) => { if (err?.code === 'ENAME') junk.push(p); else onWarn?.(`memory: cannot read ${folder.shown(p)}: ${err?.code || err?.message || err}`); } });
    // Why: An agent can swap this folder for a link while it is read; the
    // notes there would be proposed and then deleted.
    if (!(await folder.same())) { onWarn?.(`memory: mount dir ${d.rel} changed while it was read; nothing in it became a proposal`); return; }
    for (const p of junk) {
      rejected.push({ scope: d.rel, name: p.split(/[\\/]/).pop().replace(/\.md$/i, ''), reason: 'invalid name (letters, digits, ".", "_", "-" only)' });
      await unlink(p).catch(() => {});
    }
    const seen = new Set();
    for (const e of current) {
      const key = baselineKey(d.rel, e.name);
      const at = folder.at(`${e.name}.md`);
      seen.add(key);
      if (baseline[key] === e.hash) continue;
      const text = await readRegularText(at).catch(() => null);
      if (text === null) continue;
      const was = frozen.get(key);
      if (!text.trim() && !was) { await unlink(at).catch(() => {}); continue; }   // a new empty file
      found.push({ d, name: e.name, kind: text.trim() ? 'write' : 'delete', text: text.trim() ? text : null, baseHash: was ? syncHash(was.text) : null });
      // Back to the frozen set: the next execution of this run sees the notes it started with.
      if (was) await writeFileAtomic(at, was.text);
      else await unlink(at).catch(() => {});
    }
    for (const { key, name } of await goneNotes(folder, d.rel, baseline, { listed: seen, linkIsGone: true, warn: (t) => onWarn?.(t) })) {
      const was = frozen.get(key);
      if (!was) continue;
      found.push({ d, name, kind: 'delete', text: null, baseHash: syncHash(was.text) });
      await writeFileAtomic(folder.at(`${name}.md`), was.text);
    }
  }
}

/** Every pending proposal, oldest first, with `stale` (the store copy changed since the run started). */
export async function listProposals(root, { runId = null } = {}) {
  const files = runId ? [`${runId}.json`] : (await readdir(proposalsDir(root)).catch(() => [])).filter((f) => f.endsWith('.json'));
  const out = [];
  for (const f of files) {
    const id = f.slice(0, -5);
    if (!RUN_ID_RE.test(id)) continue;
    for (const item of (await readRun(root, id)).items) {
      const cur = await readMemory(root, scopeOf(item.scope), item.name).catch(() => null);
      out.push({ ...item, stale: (cur ? syncHash(cur.text) : null) !== item.baseHash, current: cur ? cur.text : null });
    }
  }
  return out.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : 1));
}

/** 'global' | 'projects/<key>' (scopeKey) back to a scope object. */
function scopeOf(key) {
  return key === 'global' ? GLOBAL_SCOPE : projectScope(String(key).slice('projects/'.length));
}

async function takeProposal(root, id) {
  if (!ID_RE.test(String(id || ''))) return null;
  for (const f of (await readdir(proposalsDir(root)).catch(() => [])).filter((x) => x.endsWith('.json'))) {
    const runId = f.slice(0, -5);
    if (!RUN_ID_RE.test(runId)) continue;
    const doc = await readRun(root, runId);
    const item = doc.items.find((x) => x.id === id);
    if (item) return { doc, item };
  }
  return null;
}

/**
 * Approve one proposal: its text is written to the store (a deletion removes the note), with a snapshot first as every
 * store write, and the proposal is dropped. A note that changed in the store since the run started is overwritten all the
 * same — the person decided; the earlier text stays in the scope's history.
 * @returns {Promise<null|{ item:object, scope:object, applied:boolean }>} null when there is no such proposal
 */
export async function approveProposal(root, id, { caps, now = new Date().toISOString(), prepare = null } = {}) {
  return withStoreLock(root, async () => {
    const hit = await takeProposal(root, id);
    if (!hit) return null;
    const { doc, item } = hit;
    const scope = scopeOf(item.scope);
    if (!isValidMemoryName(item.name)) throw new Error(`memory: invalid proposal name ${JSON.stringify(item.name)}`);
    const source = `run:${item.runId}`;
    let applied = true;
    if (item.kind === 'delete') applied = await removeMemory(root, scope, item.name, { source, now });
    else await writeMemory(root, scope, item.name, prepare ? await prepare(scope, item.name, item.text) : item.text, { source, now, caps });
    doc.items = doc.items.filter((x) => x.id !== id);
    await writeRun(root, doc);
    return { item, scope, applied };
  });
}

/** Reject (drop) one proposal. @returns {Promise<object|null>} the dropped item, or null */
export async function rejectProposal(root, id) {
  return withStoreLock(root, async () => {
    const hit = await takeProposal(root, id);
    if (!hit) return null;
    hit.doc.items = hit.doc.items.filter((x) => x.id !== id);
    await writeRun(root, hit.doc);
    return hit.item;
  });
}

