import { join } from 'node:path';
import { readPipelineExtras } from './runs/run-record.mjs';
import { newestPlanPath } from './runs/artifact-index.mjs';
import { readRegularText } from './folder-copy.mjs';
import { OVERVIEW_FILE } from './results.mjs';
import { scanSecrets } from './secret-scan.mjs';
import { inertClosingRefs } from '../shared/closing-refs.mjs';

export const RUN_TRAILER = 'Worca-Run';
export const WRAP_WIDTH = 72;
export const SUMMARY_MAX = 600;
export const FILE_ROWS_MAX = 20;

const CONTROL = /[\x00-\x1f\x7f]/g;
const GOAL_HEADINGS = [/^(goals?|objectives?|purpose)\b/i, /^(summary|overview)\b/i, /^(problem|motivation)\b/i];

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const oneLine = (v) => String(v ?? '').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
const pathText = (v) => String(v ?? '').replace(CONTROL, '?');

export function wrapText(text, width = WRAP_WIDTH) {
  const out = [];
  let line = '';
  for (const word of String(text ?? '').split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + word.length > width) { out.push(line); line = word; }
    else line = line ? `${line} ${word}` : word;
  }
  if (line) out.push(line);
  return out.join('\n');
}

export function planGoal(markdown) {
  if (typeof markdown !== 'string' || !markdown.trim()) return '';
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  let i = 0;
  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex((l, k) => k > 0 && l.trim() === '---');
    if (end > 0) i = end + 1;
  }
  const blocks = [];
  let heading = null;
  let cur = null;
  let fence = null;
  const flush = () => { if (cur) blocks.push(cur); cur = null; };
  for (; i < lines.length; i++) {
    const t = lines[i].trim();
    if (fence) { if (t.startsWith(fence)) fence = null; continue; }
    const f = /^(`{3,}|~{3,})/.exec(t);
    if (f) { flush(); fence = f[1]; continue; }
    if (!t) { flush(); continue; }
    const h = /^#{1,6}\s+(?!\s)(.*)$/.exec(t);
    if (h) { flush(); heading = h[1]; continue; }
    if (/^(\||>|<)/.test(t) || /^([-*_])(\s*\1){2,}$/.test(t)) { flush(); continue; }
    const item = /^(?:[-*+]|\d+[.)])\s+(?!\s)(.*)$/.exec(t);
    if (item) {
      if (cur?.kind !== 'list') { flush(); cur = { heading, kind: 'list', lines: [] }; }
      cur.lines.push(item[1]);
    } else if (cur?.kind === 'list') {
      cur.lines[cur.lines.length - 1] += ` ${t}`;
    } else {
      if (!cur) cur = { heading, kind: 'para', lines: [] };
      cur.lines.push(t);
    }
  }
  flush();
  const text = (b) => (b.kind === 'list' ? b.lines.join('; ') : b.lines.join(' '));
  const name = (b) => (b.heading || '').replace(/^[^\p{L}]+/u, '');
  for (const re of GOAL_HEADINGS) {
    const under = blocks.find((b) => re.test(name(b)));
    if (under) return text(under);
  }
  const para = blocks.find((b) => b.kind === 'para');
  return para ? text(para) : '';
}

// Why: Walked by index: a regex reads on to the end from every "[" that never closes, and long text stalls the server.
function plainLinks(s) {
  let out = ''; let pos = 0;
  for (let open = s.indexOf('['); open >= 0; open = s.indexOf('[', open)) {
    const close = s.indexOf(']', open + 1);
    if (close < 0) break;
    if (s[close + 1] !== '(') { open = close + 1; continue; }
    const end = s.indexOf(')', close + 2);
    if (end < 0) break;
    out += s.slice(pos, open > pos && s[open - 1] === '!' ? open - 1 : open) + s.slice(open + 1, close);
    pos = open = end + 1;
  }
  return out + s.slice(pos);
}

function plainBold(s) {
  const close = /(?<=\S)\*\*/g; const eol = /[\n\r\u2028\u2029]/g;
  const next = (re, from) => { re.lastIndex = from; return re.exec(s)?.index ?? Infinity; };
  let out = ''; let pos = 0; let c = -1; let e = -1;
  for (const { index: at } of s.matchAll(/(?<![\w*])\*\*(?=\S)/g)) {
    if (at < pos) continue;
    if (c < at + 3) c = next(close, at + 3);
    if (e < at + 2) e = next(eol, at + 2);
    if (c === Infinity) break;
    if (e < c) continue;
    out += s.slice(pos, at) + s.slice(at + 2, c); pos = c + 2;
  }
  return out + s.slice(pos);
}

export function cleanSummary(text) {
  const s = plainBold(plainLinks(String(text ?? '')))
    .replace(CONTROL, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s || scanSecrets(s).length) return '';
  const inert = inertClosingRefs(s);
  if (inert.length <= SUMMARY_MAX) return inert;
  const cut = inert.slice(0, SUMMARY_MAX);
  const end = cut.lastIndexOf('. ');
  if (end >= SUMMARY_MAX / 3) return cut.slice(0, end + 1);
  const space = cut.lastIndexOf(' ');
  return `${cut.slice(0, space > 0 ? space : SUMMARY_MAX)}...`;
}

export function parseStagedChanges(nameStatusZ, numstatZ) {
  const counts = new Map();
  const nt = String(numstatZ ?? '').split('\0');
  for (let i = 0; i < nt.length; i++) {
    const m = /^(-|\d+)\t(-|\d+)\t([\s\S]*)$/.exec(nt[i]);
    if (!m) continue;
    let path = m[3];
    if (path === '') { path = nt[i + 2] ?? ''; i += 2; }
    const binary = m[1] === '-' || m[2] === '-';
    counts.set(path, { added: binary ? 0 : Number(m[1]), removed: binary ? 0 : Number(m[2]), binary });
  }
  const files = [];
  const st = String(nameStatusZ ?? '').split('\0');
  for (let i = 0; i < st.length; i++) {
    if (!/^[A-Z]\d*$/.test(st[i])) continue;
    const status = st[i][0];
    let from = null;
    let path;
    if (status === 'R' || status === 'C') { from = st[i + 1]; path = st[i + 2]; i += 2; }
    else { path = st[i + 1]; i += 1; }
    if (!path) continue;
    const n = counts.get(path) || { added: 0, removed: 0, binary: false };
    files.push({ status, path, ...(from ? { from } : {}), added: n.added, removed: n.removed, ...(n.binary ? { binary: true } : {}) });
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  return {
    files,
    insertions: files.reduce((s, f) => s + f.added, 0),
    deletions: files.reduce((s, f) => s + f.removed, 0),
  };
}

export async function readStagedChanges(runGit) {
  try {
    const base = ['-c', 'core.quotePath=false', 'diff', '--cached', '--no-color', '--no-ext-diff', '-M', '-l0', '-z'];
    const ns = await runGit([...base, '--name-status']);
    if (!ns?.ok) return null;
    const num = await runGit([...base, '--numstat']);
    if (!num?.ok) return null;
    return parseStagedChanges(ns.stdout, num.stdout);
  } catch {
    return null;
  }
}

function fileRow(f) {
  const name = f.from ? `${pathText(f.from)} -> ${pathText(f.path)}` : pathText(f.path);
  const counts = f.binary ? 'binary' : [f.added ? `+${f.added}` : '', f.removed ? `-${f.removed}` : ''].filter(Boolean).join(' ');
  return `${oneLine(f.status)}  ${name}${counts ? ` (${counts})` : ''}`;
}

function changesBlock(changes) {
  const files = Array.isArray(changes?.files) ? changes.files : [];
  if (!files.length) return '';
  const ins = Number(changes.insertions) || 0;
  const del = Number(changes.deletions) || 0;
  const head = [`${plural(files.length, 'file')} changed`,
    ...(ins ? [`${plural(ins, 'insertion')}(+)`] : []),
    ...(del ? [`${plural(del, 'deletion')}(-)`] : [])].join(', ');
  const rows = files.slice(0, FILE_ROWS_MAX).map(fileRow);
  if (files.length > FILE_ROWS_MAX) rows.push(`... and ${plural(files.length - FILE_ROWS_MAX, 'more file')}`);
  return `${head}\n\n${rows.join('\n')}`;
}

export function buildRunCommitMessage({ title = '', runId = null, summary = '', changes = null } = {}) {
  const paras = [`worca: ${oneLine(title) || 'changes'}`];
  const body = wrapText(summary);
  if (body) paras.push(body);
  const stats = changesBlock(changes);
  if (stats) paras.push(stats);
  const id = oneLine(runId);
  if (id) paras.push(`${RUN_TRAILER}: ${id}`);
  return paras.join('\n\n');
}

async function readText(path) {
  try { return await readRegularText(path); } catch { return null; }
}

function latestWorkReviewSummary(reviews) {
  for (const kind of ['impl', 'ws']) {
    const rows = (reviews || []).filter((r) => r.kind === kind && typeof r.summary === 'string' && r.summary.trim());
    if (rows.length) return rows.reduce((a, b) => (b.cycle > a.cycle ? b : a)).summary;
  }
  return '';
}

export async function readCommitSummary({ pipelineId = null, pipelineDir = null, storeRoot = null } = {}) {
  try {
    if (pipelineId && storeRoot) {
      const plan = await newestPlanPath(pipelineId, storeRoot);
      const goal = plan ? cleanSummary(planGoal(await readText(plan))) : '';
      if (goal) return goal;
    }
    if (pipelineDir) {
      const raw = await readText(join(pipelineDir, OVERVIEW_FILE));
      let narrative = '';
      try { narrative = raw ? JSON.parse(raw)?.narrative : ''; } catch { narrative = ''; }
      const overview = typeof narrative === 'string' ? cleanSummary(narrative) : '';
      if (overview) return overview;
    }
    if (pipelineId) {
      const review = latestWorkReviewSummary(readPipelineExtras(pipelineId).reviews);
      if (review) return cleanSummary(review);
    }
  // Why: An error here would stop the commit of the work a run did.
  } catch {}
  return '';
}
