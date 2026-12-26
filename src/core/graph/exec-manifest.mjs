import { createHash } from 'node:crypto';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { appendRegularFile, readRegularTextSync } from '../regular-file.mjs';

import { redactHead } from '../ask/redact.mjs';
import { isWithin, ownSpellingsOf, spellingsOf } from '../fs-scope.mjs';
import { worcaHome } from '../projects.mjs';

export const EXEC_MANIFEST_FILE = 'executions.ndjson';
const MAX_OUTSIDE = 200;
const MAX_SEEN = 1000;
const MAX_RECORD_PATHS = 50;
const MAX_MEMORY_FILES = 500;

const sha = (text) => (text == null ? null : createHash('sha256').update(String(text)).digest('hex'));
const fileSha = (p) => { try { return sha(readRegularTextSync(p, { follow: true })); } catch { return null; } };

function treeHashes(dir) {
  const out = {};
  if (typeof dir !== 'string' || !dir) return out;
  const walk = (d) => {
    let names = [];
    try { names = readdirSync(d); } catch { return; }
    for (const n of names.sort()) {
      if (Object.keys(out).length >= MAX_MEMORY_FILES) return;
      const p = join(d, n);
      let st; try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) walk(p);
      else if (st.isFile()) out[relative(dir, p).split('\\').join('/')] = fileSha(p);
    }
  };
  walk(dir);
  return out;
}

function memoryRecord(ctx) {
  const mode = typeof ctx?.memoryMode === 'string' ? ctx.memoryMode : (ctx?.memoryRules ? 'frozen' : 'off');
  const m = ctx?.memoryManifest;
  if (m && Array.isArray(m.files)) {
    return { mode, set: m.set ?? null, files: m.files.map(({ path, sha256 }) => ({ path, sha256 })) };
  }
  const tree = treeHashes(ctx?.memoryRules);
  const files = Object.keys(tree).sort().map((path) => ({ path, sha256: tree[path] }));
  return { mode, set: sha(files.map((f) => `${f.path} ${f.sha256}\n`).join('')), files };
}

const SYSTEM_PREFIXES = ['/dev/', '/usr/', '/bin/', '/sbin/', '/opt/homebrew/', '/System/', '/proc/', '/Library/Developer/'];
const ABS_IN_COMMAND = /(?:^|[\s'"=(:])(\/(?:[\w.@+~-]+\/)*[\w.@+~-]+)/g;

const topExists = new Map();
function topSegmentExists(p) {
  const top = p.split('/')[1] || '';
  if (!top) return false;
  if (!topExists.has(top)) topExists.set(top, existsSync('/' + top));
  return topExists.get(top);
}

const PLAIN_LS = /^[ \t]*ls(?:[ \t]+[^\s;&|`$()<>\\]+)*[ \t]*$/;

function isFragment(p) {
  if (p.endsWith('/.') || p.endsWith('/..')) return false;
  if (p.endsWith('.')) return true;
  const top = p.split('/')[1] || '';
  return p.length <= top.length + 3;
}

function pathsOfCall(call) {
  const input = call?.input && typeof call.input === 'object' ? call.input : {};
  const out = [];
  const name = String(call?.name || '');
  for (const k of ['file_path', 'notebook_path', 'path']) if (typeof input[k] === 'string' && input[k]) out.push({ raw: input[k], fragment: false, listing: name === 'LS' });
  if (typeof input.command === 'string') {
    const listing = PLAIN_LS.test(input.command);
    for (const m of input.command.matchAll(ABS_IN_COMMAND)) if (topSegmentExists(m[1])) out.push({ raw: m[1], fragment: isFragment(m[1]), listing });
  }
  return out;
}

function ownedFiles(ctx, asOurs) {
  const tokens = [...Object.values(ctx?.bindings || {}), ...Object.values(ctx?.outputs || {}), ctx?.verdict]
    .flatMap((t) => (Array.isArray(t) ? t : [t]));
  return new Set([...tokens.map((t) => t?.path), ctx?.questionsFile]
    .filter((p) => typeof p === 'string' && p).map((p) => asOurs(resolve(p))));
}

const uniq = (list) => [...new Set(list.filter((p) => typeof p === 'string' && p).map((p) => resolve(p)))];
const segsUnder = (p, root) => (isWithin(p, root) && p !== root ? relative(root, p).split(sep) : null);

function runIds(ctx) {
  const pipelineDir = ctx?.runCtx?.pipelineDir || ctx?.pipelineDir;
  const names = [ctx?.pipelineId, pipelineDir && basename(pipelineDir), ctx?.runRoot && basename(ctx.runRoot)]
    .filter((n) => typeof n === 'string' && n);
  const hex = names.map((n) => /-([0-9a-f]{8})$/.exec(n)?.[1]).filter(Boolean);
  return [...new Set([...names, ...hex])].filter((id) => id.length >= 6);
}

function safeWorcaHome() {
  try { return worcaHome(); } catch { return join(homedir(), '.worca-cc'); }
}

function homeAsGiven() {
  const home = resolve(safeWorcaHome());
  const all = spellingsOf(home);
  return (p) => { const at = all.find((h) => isWithin(p, h)); return at ? join(home, relative(at, p)) : p; };
}

function scopePlaces(ctx, asOurs) {
  const pipelineDir = ctx?.runCtx?.pipelineDir || ctx?.pipelineDir;
  const tmps = uniq(['/tmp', '/private/tmp', ...spellingsOf(tmpdir())]);
  const claudeDirs = uniq([join(homedir(), '.claude'), process.env.CLAUDE_CONFIG_DIR]).flatMap(spellingsOf).map((d) => join(d, 'projects'));
  const runRoot = typeof ctx?.runRoot === 'string' && ctx.runRoot ? asOurs(resolve(ctx.runRoot)) : null;
  const runsDirs = uniq([runRoot && basename(dirname(runRoot)) === 'runs' ? dirname(runRoot) : null, join(safeWorcaHome(), 'runs')]);
  const pipe = typeof pipelineDir === 'string' && pipelineDir ? asOurs(resolve(pipelineDir)) : null;
  const storeDir = pipe && basename(dirname(pipe)) === 'pipelines' ? dirname(dirname(pipe)) : null;
  return { tmps, claudeDirs, runRoot, runsDirs, pipe, storeDir, ids: runIds(ctx) };
}

function classify(p, { fragment, listing, sessionId, places, ancestors }) {
  const { tmps, claudeDirs, runRoot, runsDirs, pipe, storeDir, ids } = places;
  for (const t of tmps) {
    const segs = segsUnder(p, t);
    if (segs && /^claude-\d+$/.test(segs[0]) && segs.length >= 3) return sessionId && segs[2] === sessionId ? { why: 'own-scratch' } : { cross: true };
  }
  for (const d of claudeDirs) {
    const segs = segsUnder(p, d);
    if (segs && segs.length >= 2 && segs[1] === 'memory') return {};
    if (segs && segs.length >= 2) return sessionId && (segs[1] === sessionId || segs[1] === `${sessionId}.jsonl`) ? { why: 'own-session' } : { cross: true };
  }
  for (const d of runsDirs) {
    const segs = segsUnder(p, d);
    if (segs && !(runRoot && join(d, segs[0]) === runRoot)) return { cross: true };
  }
  const pipes = storeDir ? join(storeDir, 'pipelines') : null;
  if (pipes) {
    const segs = segsUnder(p, pipes);
    if (segs && !(pipe && join(pipes, segs[0]) === pipe)) return { cross: true };
  }
  if (ancestors.has(p)) {
    const holdsRuns = runsDirs.some((d) => isWithin(d, p)) || (pipes && isWithin(pipes, p));
    if (listing || (storeDir && p !== storeDir && isWithin(p, storeDir) && !holdsRuns)) return { why: 'ancestor' };
    if (holdsRuns) return { cross: true };
  }
  if (storeDir && p !== storeDir && isWithin(p, storeDir) && !(pipes && isWithin(pipes, p)) && !['plans', 'reviews'].some((d) => isWithin(p, join(storeDir, d)))) return { why: 'own-store' };
  if (fragment) return { why: 'fragment' };
  for (const t of tmps) {
    const segs = segsUnder(p, t);
    if (segs && ids.some((id) => segs.join('/').includes(id))) return { why: 'run-tmp' };
  }
  return {};
}

function ancestorsOf(paths) {
  const out = new Set();
  for (const p of paths) for (let d = dirname(p); !out.has(d); d = dirname(d)) { out.add(d); if (dirname(d) === d) break; }
  return out;
}

export function createScopeWatch(ctx) {
  const cwd = ctx?.runRoot || ctx?.projectDir || process.cwd();
  const asOurs = homeAsGiven();
  const roots = [ctx?.projectDir, ctx?.runRoot, ctx?.pipelineDir, ctx?.runCtx?.pipelineDir, ctx?.memoryMount,
    ...(Array.isArray(ctx?.repos) ? ctx.repos.map((r) => r?.dir || r?.path) : [])]
    .filter((r) => typeof r === 'string' && r)
    .flatMap(ownSpellingsOf).map(asOurs);
  const owned = ownedFiles(ctx, asOurs);
  const seen = new Map();
  return {
    observe(e) {
      if (e?.type !== 'tool' || !Array.isArray(e.calls)) return;
      for (const c of e.calls) {
        for (const { raw, fragment, listing } of pathsOfCall(c)) {
          if (seen.size >= MAX_SEEN) return;
          if (!isAbsolute(raw)) continue;
          const p = asOurs(resolve(cwd, raw));
          if (SYSTEM_PREFIXES.some((s) => p.startsWith(s))) continue;
          if (owned.has(p) || roots.some((r) => isWithin(p, r))) continue;
          const had = seen.get(p);
          // Why: A search must outweigh an earlier listing, or a read of other runs' files goes unreported.
          if (had) had.listing = had.listing && listing;
          else seen.set(p, { path: p, tool: String(c.name || '?'), fragment, listing });
        }
      }
    },
    result({ sessionId = null } = {}) {
      const places = scopePlaces(ctx, asOurs);
      const ancestors = ancestorsOf([...owned, ...roots]);
      const notable = [];
      const expected = [];
      for (const { path, tool, fragment, listing } of seen.values()) {
        const c = classify(path, { fragment, listing, sessionId: sessionId ? String(sessionId) : null, places, ancestors });
        if (c.why) expected.push({ path, tool, why: c.why });
        else notable.push({ path, tool, ...(c.cross ? { cross: true } : {}) });
      }
      return { notable: notable.slice(0, MAX_OUTSIDE), expected: expected.slice(0, MAX_OUTSIDE) };
    },
  };
}

export function scopeRecord(ctx, { notable = [], expected = [] } = {}) {
  if (!notable.length) return null;
  return {
    nodeId: ctx?.nodeId || ctx?.node?.id || '?', executionId: ctx?.executionId ?? null,
    count: notable.length, expectedCount: expected.length, cross: notable.some((p) => p.cross === true),
    notable: notable.slice(0, MAX_RECORD_PATHS).map(({ path, tool, cross }) => ({ path, tool, ...(cross ? { cross: true } : {}) })),
  };
}

export function outsideWarning(ctx, paths) {
  if (!paths.length) return null;
  return `${ctx?.nodeId || ctx?.node?.id || '?'} read or wrote ${paths.length} path${paths.length === 1 ? '' : 's'} outside its checkout ` +
    `(see ${EXEC_MANIFEST_FILE})`;
}

export async function writeExecManifest(ctx, { opts = {}, prompt, systemPrompt, sessionId = null, initModel = null,
  startedAt, outcome = 'ok', error = null, outside = [], outsideExpected = [] } = {}) {
  const dir = ctx?.runCtx?.pipelineDir || ctx?.pipelineDir;
  if (!dir) return;
  const cwd = opts.cwd || ctx?.runRoot || ctx?.projectDir || null;
  const settingsFile = (base, name) => (base ? fileSha(join(base, '.claude', name)) : null);
  const line = {
    v: 1, ts: new Date().toISOString(), startedAt: startedAt ?? null,
    executionId: ctx?.executionId ?? null, nodeId: ctx?.nodeId ?? ctx?.node?.id ?? null, key: ctx?.node?.key ?? null,
    ordinal: ctx?.ordinal ?? null, resumeSessionId: ctx?.resumeSessionId ?? null, sessionId,
    engine: opts.engine || ctx?.node?.engine || 'claude', cliVersion: ctx?.cliVersion ?? null,
    model: { requested: opts.model ?? null, init: initModel }, effort: opts.effort ?? null,
    prompts: { system: sha(systemPrompt), prompt: sha(prompt) },
    settings: {
      user: fileSha(join(homedir(), '.claude', 'settings.json')),
      project: settingsFile(cwd, 'settings.json'), local: settingsFile(cwd, 'settings.local.json'),
      // Why: Hashed, because these settings can hold secrets and this file stays with the run.
      worca: sha(JSON.stringify({ tools: opts.tools ?? opts.allowedTools ?? null, permissionRules: opts.permissionRules ?? null,
        extraSettings: opts.extraSettings ?? null, disallowedTools: opts.disallowedTools ?? null, settingSources: opts.settingSources ?? null })),
    },
    memory: memoryRecord(ctx),
    outside, outsideExpected,
    outcome, ...(error ? { error: redactHead(error?.code || error?.message || error, 300) } : {}),
  };
  try {
    // Why: The agent has already finished here; a log file that cannot be written must not fail its step.
    // Why: A manifest write that throws here would discard the finished agent's result.
    await mkdir(dir, { recursive: true });
    await appendRegularFile(join(dir, EXEC_MANIFEST_FILE), JSON.stringify(line) + '\n');
  } catch {}
}

