import { lstat, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { membersOfRow } from '../checkout.mjs';
import { runCostKnown } from '../../shared/engine-switch.mjs';
import { runEnginesOfRow } from '../runs/run-state.mjs';
import { refFromHref, refsInText } from '../../shared/chip-refs.mjs';
import { shownKindOf } from './show-files.mjs';
import { linkStartedByChat } from './store.mjs';

export const OVERVIEW_LIMIT = 50;
const PID_RE = /^[0-9a-f]{8}$/;

function parse(v) {
  if (v == null || typeof v !== 'string') return v && typeof v === 'object' ? v : null;
  try { return JSON.parse(v); } catch { return null; }
}
function runEngineOf(row) {
  return parse(row.outcome)?.runEngine || parse(row.resume_point)?.claude?.engine || 'claude';
}
function firstBranch(row) {
  try { return membersOfRow(row).map((m) => m.br?.feature).find((f) => typeof f === 'string' && f) || null; } catch { return null; }
}
function hrefOf(row) {
  const ws = row.target === 'workspace' ? parse(row.workspace_meta)?.workspaceId : null;
  const key = ws ? `workspaces/${ws}` : row.project_key;
  return key ? `#history/${key}/${row.id}` : null;
}
const time = (s) => { const t = Date.parse(s || ''); return Number.isFinite(t) ? t : 0; };
const prState = (state, draft) => (draft === true && String(state || 'open').toLowerCase() === 'open' ? 'draft' : String(state || 'open').toLowerCase());

export async function listOutFiles(dir, { max = 500, depth = 4 } = {}) {
  const out = [];
  try { const st = await lstat(dir); if (!st.isDirectory()) return []; } catch { return []; }
  async function walk(abs, rel, level) {
    let names;
    try { names = await readdir(abs); } catch { return; }
    names.sort();
    for (const name of names) {
      if (out.length >= max) return;
      const p = join(abs, name);
      let st;
      try { st = await lstat(p); } catch { continue; }
      const r = rel ? `${rel}/${name}` : name;
      if (st.isDirectory()) {
        if (name.startsWith('.') || level >= depth) continue;
        await walk(p, r, level + 1);
      } else if (st.isFile()) {
        out.push({ path: r, name, bytes: st.size, at: new Date(st.mtimeMs).toISOString() });
      }
    }
  }
  await walk(dir, '', 0);
  return out;
}

function watchParentOf(row) {
  const m = parse(row?.branch)?.roundOf;
  return m && (m.by === 'watch' || m.by === 'resolve') && typeof m.pipelineId === 'string' && PID_RE.test(m.pipelineId) && m.pipelineId !== row.id ? m.pipelineId : null;
}
function isResolveFix(row) { return parse(row?.branch)?.roundOf?.by === 'resolve'; }
function roundNo(row) { const n = parse(row?.branch)?.roundOf?.round; return Number.isInteger(n) ? n : Infinity; }
const usable = (row) => !!row && !row.deleted_at;
const costOf = (row, runEngine, runEngines = null) => (runCostKnown(runEngine, runEngines) !== 'none' && Number.isFinite(row.total_cost_usd) ? row.total_cost_usd : null);

const CODE_RE = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g;
const LINK_RE = /\[[^\]\n]*(?:\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)|\]\(\s*<?[^)\s>]*\]\((?=[^)\s>])|\]|(?![^\n]))/g;
const HISTORY_TEXT_RE = /#history\/[^\s)\]>"'`]+/g;
export function namedRunIds(messages) {
  const out = [];
  const add = (id) => { if (typeof id === 'string' && PID_RE.test(id) && !out.includes(id)) out.push(id); };
  for (const m of messages || []) {
    if (!m || m.role !== 'assistant' || typeof m.text !== 'string' || !m.text) continue;
    const text = m.text.replace(CODE_RE, ' ').replace(LINK_RE, (whole, href) => { if (href === undefined) return whole; const ref = refFromHref(href); if (ref?.kind === 'run') add(ref.id); return ' '; });
    for (const h of text.matchAll(HISTORY_TEXT_RE)) { const ref = refFromHref(h[0].replace(/(?<![.,;:!?])[.,;:!?]+$/, '')); if (ref?.kind === 'run') add(ref.id); }
    for (const { ref } of refsInText(text.replace(HISTORY_TEXT_RE, ' '))) if (ref.kind === 'run') add(ref.id);
  }
  return out;
}

const DESIGN_ID_TEXT_RE = /\bd_[0-9a-f]{12}\b/g;
export function namedDesignIds(messages) {
  const out = [];
  const add = (id) => { if (!out.includes(id)) out.push(id); };
  for (const m of messages || []) {
    if (!m || m.role === 'user') continue;
    if (m.role === 'assistant' && typeof m.text === 'string') for (const x of m.text.replace(CODE_RE, ' ').matchAll(DESIGN_ID_TEXT_RE)) add(x[0]);
    if (Array.isArray(m.blocks) && m.blocks.length) for (const x of JSON.stringify(m.blocks).matchAll(DESIGN_ID_TEXT_RE)) add(x[0]);
  }
  return out;
}

export async function buildThreadOverview(threadId, deps) {
  const rowCache = new Map();
  const rowOf = (pid) => { if (!rowCache.has(pid)) rowCache.set(pid, deps.findPipelineRowById(pid) || null); return rowCache.get(pid); };
  const links = (deps.listRunLinks(threadId) || []).filter((l) => l && typeof l.pipelineId === 'string' && PID_RE.test(l.pipelineId));

  const fixes = new Map();
  const noteFix = (pid, runId, fix) => {
    if (fixes.has(pid)) return;
    const origin = typeof fix?.originPipelineId === 'string' && PID_RE.test(fix.originPipelineId) ? fix.originPipelineId : null;
    fixes.set(pid, { runId: runId || pid, parent: watchParentOf(rowOf(pid)) || origin, prUrl: typeof fix?.prUrl === 'string' ? fix.prUrl : null });
  };

  const started = new Map();
  for (const l of links) {
    if (!linkStartedByChat(l)) continue;
    if (deps.isPrFix(l)) { noteFix(l.pipelineId, l.runId, deps.prFixOf?.(l) || null); continue; }
    if (!started.has(l.pipelineId)) started.set(l.pipelineId, l.runId || l.pipelineId);
  }
  for (const pid of deps.scheduleRunIds(threadId, OVERVIEW_LIMIT * 2) || []) {
    if (typeof pid === 'string' && PID_RE.test(pid) && !started.has(pid)) started.set(pid, pid);
  }
  const rows = [];
  for (const [pid, runId] of started) {
    const row = rowOf(pid);
    if (!usable(row)) continue;
    if (watchParentOf(row)) { noteFix(pid, runId, null); continue; }
    rows.push({ row, runId });
  }
  rows.sort((a, z) => time(z.row.started_at) - time(a.row.started_at));
  const runs = rows.slice(0, OVERVIEW_LIMIT).map(({ row, runId }) => {
    const runEngine = runEngineOf(row);
    const runEngines = runEnginesOfRow(row);
    return { runId, pipelineId: row.id, title: row.title || row.id, status: row.status || 'unknown', phase: row.phase || null,
      costUsd: costOf(row, runEngine, runEngines), runEngine, ...(runEngines ? { runEngines } : {}), startedAt: row.started_at || null, href: hrefOf(row), branch: firstBranch(row), fixes: [] };
  });
  const shownRuns = new Set(runs.map((r) => r.pipelineId));
  const startedIds = new Set(rows.map(({ row }) => row.id));

  const prs = [];
  const seen = new Set();
  const addPr = (url, { state, draft, title, runId, source }) => {
    if (typeof url !== 'string' || !url || seen.has(url) || prs.length >= OVERVIEW_LIMIT) return;
    seen.add(url);
    const ref = refFromHref(url);
    prs.push({ url, label: ref?.label || url, refKey: ref?.key || null, title: title || null, state: prState(state, draft), runId: runId || null, source });
  };
  const prOwner = new Map();
  for (const r of runs) {
    const pr = deps.readPrState(r.pipelineId);
    if (pr && pr.url) {
      addPr(pr.url, { state: pr.state, draft: pr.draft, title: r.title, runId: r.runId, source: 'run' });
      if (!prOwner.has(pr.url)) prOwner.set(pr.url, r.pipelineId);
    }
  }
  const messages = deps.listMessages(threadId) || [];
  for (const m of messages) {
    for (const b of Array.isArray(m?.blocks) ? m.blocks : []) {
      const c = b && b.kind === 'card' && b.state === 'applied' ? b.card : null;
      if (!c || c.type !== 'pull-request' || !c.result) continue;
      const results = Array.isArray(c.result.members) && c.result.members.length ? c.result.members : [c.result];
      const runId = runs.find((r) => r.pipelineId === c.pipelineId)?.runId || null;
      for (const res of results) addPr(res?.url, { state: 'open', draft: res?.draft === true, title: c.title, runId, source: 'card' });
    }
  }

  const shown = (deps.listAttachments(threadId) || []).filter((a) => a && a.messageId == null && a.hasSource)
    .map((a) => ({ source: 'shown', attId: a.id, name: a.name, bytes: a.bytes, kind: shownKindOf({ kind: a.kind, mime: a.mime, name: a.name }), mime: a.mime ?? null, at: a.createdAt }));
  let out = [];
  try { out = (await listOutFiles(deps.outDir(threadId))).map((f) => ({ source: 'out', ...f })); } catch { out = []; }
  const sources = new Set(shown.map((s) => deps.sourcePathOf?.(threadId, s.attId)).filter((p) => typeof p === 'string' && p));
  if (sources.size && out.length) {
    let real = null;
    try { real = await realpath(deps.outDir(threadId)); } catch { real = null; }
    if (real) out = out.filter((f) => !sources.has(join(real, ...f.path.split('/'))));
  }
  const designIds = [...new Set([...(deps.designIdsOfThread?.(threadId) || []), ...(deps.originDesignIds?.(threadId) || []),
    ...namedDesignIds(messages)].filter(Boolean))];
  const designs = typeof deps.getDesign === 'function' ? designIds.map((id) => deps.getDesign(id)).filter((d) => d && d.id)
    .map((d) => ({ source: 'design', designId: d.id, name: d.title || 'Untitled design', kind: d.kind || null, at: d.updatedAt || d.createdAt || null })) : [];
  const all = [...designs, ...shown, ...out].sort((a, z) => time(z.at) - time(a.at));

  let followedRun = null;
  const root = deps.followedRunOf(threadId);
  const pid = typeof root === 'string' ? /^run:([0-9a-f]{8})$/.exec(root)?.[1] : null;
  const frow = pid ? deps.findPipelineRowById(pid) : null;
  if (frow && !frow.deleted_at) followedRun = { pipelineId: frow.id, title: frow.title || frow.id, branch: firstBranch(frow) };

  const mentioned = new Map();
  const mention = (p, runId, source) => {
    if (startedIds.has(p) || mentioned.has(p) || fixes.has(p)) return;
    const row = rowOf(p);
    if (!usable(row)) return;
    if (watchParentOf(row)) { noteFix(p, runId, null); return; }
    mentioned.set(p, { runId: runId || p, source });
  };
  for (const l of links) if (!linkStartedByChat(l)) mention(l.pipelineId, l.runId, 'link');
  if (pid) mention(pid, pid, 'followed');
  for (const p of namedRunIds(messages)) mention(p, p, 'reply');

  for (const f of fixes.values()) if (!f.parent && f.prUrl && prOwner.has(f.prUrl)) f.parent = prOwner.get(f.prUrl);
  for (const f of fixes.values()) if (f.parent && !startedIds.has(f.parent)) mention(f.parent, f.parent, 'fix');
  const parents = [...shownRuns, ...mentioned.keys()];
  const rounds = parents.length && typeof deps.roundsOf === 'function' ? deps.roundsOf(parents) : null;
  for (const [origin, list] of rounds instanceof Map ? rounds : []) {
    for (const r of Array.isArray(list) ? list : []) {
      if (!r || (r.by !== 'watch' && r.by !== 'resolve') || typeof r.pipelineId !== 'string' || !PID_RE.test(r.pipelineId)) continue;
      noteFix(r.pipelineId, r.pipelineId, null);
      if (!fixes.get(r.pipelineId).parent) fixes.get(r.pipelineId).parent = origin;
    }
  }
  const fixesOf = new Map();
  for (const [fp, f] of fixes) {
    const row = rowOf(fp);
    if (!f.parent || !usable(row)) continue;
    if (!fixesOf.has(f.parent)) fixesOf.set(f.parent, []);
    fixesOf.get(f.parent).push({ row, runId: f.runId });
  }
  const fixRows = (parent, withCost) => (fixesOf.get(parent) || [])
    .sort((a, z) => (roundNo(a.row) - roundNo(z.row)) || (time(a.row.started_at) - time(z.row.started_at)))
    .map(({ row, runId }, i) => {
      const runEngine = runEngineOf(row);
      const runEngines = runEnginesOfRow(row);
      return { runId, pipelineId: row.id, n: i + 1, ...(isResolveFix(row) ? { by: 'resolve' } : {}), status: row.status || 'unknown', phase: row.phase || null,
        ...(withCost ? { costUsd: costOf(row, runEngine, runEngines), runEngine, ...(runEngines ? { runEngines } : {}) } : {}), startedAt: row.started_at || null, href: hrefOf(row) };
    });
  for (const r of runs) r.fixes = fixRows(r.pipelineId, true);
  const mentionedRows = [...mentioned].map(([p, m]) => ({ row: rowOf(p), ...m }))
    .sort((a, z) => time(z.row.started_at) - time(a.row.started_at)).slice(0, OVERVIEW_LIMIT)
    .map(({ row, runId, source }) => ({ runId, pipelineId: row.id, title: row.title || row.id, status: row.status || 'unknown', phase: row.phase || null,
      href: hrefOf(row), source, fixes: fixRows(row.id, false) }));

  for (const m of mentionedRows) {
    const pr = deps.readPrState(m.pipelineId);
    if (pr && pr.url) addPr(pr.url, { state: pr.state, draft: pr.draft, title: m.title, runId: m.runId, source: 'mentioned' });
  }

  return { environment: { followedRun }, runs, mentioned: mentionedRows, prs, artifacts: all.slice(0, OVERVIEW_LIMIT), artifactsTotal: all.length };
}
