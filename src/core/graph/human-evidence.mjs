import { readRegularText } from '../regular-file.mjs';
import { proseWords, jsonItems } from '../../shared/human-estimate.mjs';

const REVISION_RE = /-v\d+\.md$/i;

export function serialQueue() {
  let tail = Promise.resolve();
  return (fn) => {
    const next = tail.then(fn);
    tail = next.catch(() => {});
    return next;
  };
}

export async function measureCodeCursor({ workDirs, checkpointRefs, excludeFor, numstat, stage = null }) {
  if (typeof stage === 'function') { try { await stage(); } catch {} }
  let seen = false;
  const out = { files: 0, insertions: 0, deletions: 0, byKey: {} };
  for (const [key, dir] of workDirs?.entries?.() || []) {
    const base = checkpointRefs?.[key];
    if (!base) continue;
    seen = true;
    let m;
    try { m = await numstat(dir, base, undefined, excludeFor(key) || []); } catch { continue; }
    const own = { files: 0, insertions: 0, deletions: 0 };
    for (const row of m.values()) {
      if (row.binary) continue;
      own.files += 1;
      own.insertions += row.added | 0;
      own.deletions += row.removed | 0;
    }
    out.byKey[key] = own;
    out.files += own.files;
    out.insertions += own.insertions;
    out.deletions += own.deletions;
  }
  return seen ? out : null;
}

export function withoutMembers(cursor, keys) {
  if (!cursor || !keys || !keys.size) return cursor;
  if (!cursor.byKey || typeof cursor.byKey !== 'object') return null;
  const out = { files: cursor.files | 0, insertions: cursor.insertions | 0, deletions: cursor.deletions | 0, byKey: {} };
  for (const [k, own] of Object.entries(cursor.byKey)) {
    if (!keys.has(k)) { out.byKey[k] = own; continue; }
    out.files -= own?.files | 0;
    out.insertions -= own?.insertions | 0;
    out.deletions -= own?.deletions | 0;
  }
  return out;
}

export function codeDelta(now, prev) {
  if (!now) return null;
  const p = prev || { files: 0, insertions: 0, deletions: 0 };
  return {
    files: Math.max(0, (now.files | 0) - (p.files | 0)),
    insertions: Math.max(0, (now.insertions | 0) - (p.insertions | 0)),
    deletions: Math.max(0, (now.deletions | 0) - (p.deletions | 0)),
  };
}

async function readText(read, path) {
  if (!path) return null;
  try { return await read(path); } catch { return null; }
}

function jsonItemsOf(text) {
  try { return jsonItems(JSON.parse(text)); } catch { return 0; }
}

export async function collectStepEvidence({ ctx, cursorPrev = null, cursorNow = null, read = readRegularText }) {
  const nodeKind = ctx?.node?.kind || 'agent';
  const isAgent = nodeKind === 'agent';
  const meta = ctx?.meta || {};
  const cycle = Number.isInteger(ctx?.ordinal) && ctx.ordinal > 0 ? ctx.ordinal : 1;
  const agent = isAgent ? { runnerType: meta.runnerType, sideEffect: meta.sideEffect, humanEffort: meta.humanEffort } : null;

  const outputs = [];
  const seen = new Set();
  for (const port of ctx?.ports?.outputs || []) {
    if (!port || (port.type !== 'md' && port.type !== 'json')) continue;
    const path = ctx?.outputs?.[port.id]?.path;
    if (!path || seen.has(path)) continue;
    seen.add(path);
    const text = await readText(read, path);
    if (text == null) continue;
    if (port.type === 'md') {
      const versioned = String(port.filename || '').includes('{vsuffix}') && REVISION_RE.test(path);
      outputs.push({ type: 'md', words: proseWords(text), revision: versioned || cycle > 1 });
    } else {
      outputs.push({ type: 'json', items: jsonItemsOf(text) });
    }
  }
  const verdictPath = ctx?.verdict?.path;
  if (verdictPath && !seen.has(verdictPath)) {
    const text = await readText(read, verdictPath);
    if (text != null) outputs.push({ type: 'json', items: jsonItemsOf(text) });
  }

  let reads = null;
  if (isAgent && meta.runnerType === 'verifier') {
    const inputs = ctx?.ports?.inputs || [];
    const readsWorktree = inputs.some((p) => p && p.as === 'worktree');
    const diffLines = readsWorktree && cursorPrev ? (cursorPrev.insertions | 0) + (cursorPrev.deletions | 0) : 0;
    let words = 0;
    for (const port of inputs) {
      if (!port || port.type !== 'md') continue;
      const text = await readText(read, ctx?.bindings?.[port.id]?.path);
      if (text != null) words += proseWords(text);
    }
    reads = { diffLines, words };
  }

  return { nodeKind, agent, cycle, code: isAgent ? codeDelta(cursorNow, cursorPrev) : null, outputs, reads };
}
