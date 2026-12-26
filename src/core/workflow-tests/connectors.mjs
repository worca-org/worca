import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readMcpStore } from '../mcp/store.mjs';
import { MOCK_CONNECTOR_PATH } from '../mcp/mock-connector.mjs';
import { findPipelineRowById, runDirForRow } from '../runs/run-rows.mjs';
import { worcaHome } from '../projects.mjs';
import { flagEnabled } from '../flags.mjs';
import { resolveRunEngine } from '../settings-cascade.mjs';
import { engineLabel } from '../../shared/engine-switch.mjs';
import { pickEngine } from '../../shared/graph/role-slots.mjs';
import { CLAUDE_AI_RE, plainName, serverName } from '../../shared/workflow-tests/connector-name.mjs';
import { FILE_SERVER_WHY, engineNoteLine, fileServerOffLine, pluginsEngineNoteLine } from '../../shared/workflow-tests/project-text.mjs';
import { selectRunEngine } from '../engines/index.mjs';
import { guardCall } from './guard-calls.mjs';
import { createRedactor } from '../redact.mjs';
import { writeFileAtomic } from '../fs-atomic.mjs';
import { inRealFolder } from '../real-folder.mjs';
import { readRegularText } from '../regular-file.mjs';
import { pendingTryLogRedactor } from '../engines/try-log-redaction.mjs';

const brokerTokensOut = createRedactor([]).deep;

export { CONNECTOR_MODES } from './store.mjs';
export const CONNECTOR_CALLS_FILE = 'connector-calls.ndjson';
export const PREVIEW_CHARS = 80;
const CALLS_MAX = 200;
const seenFile = () => join(worcaHome(), 'workflow-tests', 'seen-connectors.json');
const NO_TOOLS_WHY = 'Worca has no list of its tools; test it once in Connectors.';

export { fileServerOffLine, engineNoteLine, pluginsEngineNoteLine };

export function standInDef(name, toolsFile, logFile) {
  return { type: 'stdio', command: process.execPath, args: [MOCK_CONNECTOR_PATH, '--server', name, '--tools', toolsFile, '--log', logFile] };
}

function standInTools(copy, tests) {
  const test = copy && !copy.untested ? tests[`${copy.setId}|${copy.serverId}`] : null;
  if (!test || test.ok !== true) return null;
  const tools = Array.isArray(test.toolDefs) && test.toolDefs.length ? test.toolDefs : test.tools;
  return Array.isArray(tools) && tools.length ? tools : null;
}

export function pretendCopies(copies, tests) {
  return (Array.isArray(copies) ? copies : []).filter((c) => standInTools(c, tests || {}));
}

export async function pretendLayer(layer, { store = null } = {}) {
  if (!layer) return layer;
  const snapshot = store || await readMcpStore();
  const copies = pretendCopies(layer.copies, (snapshot && snapshot.tests) || {});
  return { ...layer, copies, servers: Object.fromEntries(copies.map((c) => [c.name, standInDef(c.name, '', '')])) };
}

export async function pretendServers({ servers = {}, copies = [] } = {}, { pipelineDir, store = null } = {}) {
  const snapshot = store || await readMcpStore();
  const tests = (snapshot && snapshot.tests) || {};
  const out = {};
  const off = [];
  const pretend = [];
  const dir = join(pipelineDir, 'connectors');
  let n = 0;
  for (const name of Object.keys(servers).sort()) {
    const copy = copies.find((c) => c.name === name) || null;
    const tools = standInTools(copy, tests);
    if (!tools) {
      off.push(copy ? { name, reason: 'no-tools', why: NO_TOOLS_WHY } : { name, reason: 'file-server', why: FILE_SERVER_WHY });
      continue;
    }
    n += 1;
    const file = `${String(n).padStart(2, '0')}-${name.replace(/[^A-Za-z0-9_-]/g, '_')}.json`;
    // Why: An agent can leave a link here: a write by path would follow it and overwrite a file outside the run folder.
    await inRealFolder(pipelineDir, dir, (folder) => writeFileAtomic(folder.at(file), JSON.stringify(tools)));
    out[name] = standInDef(name, join(dir, file), join(pipelineDir, CONNECTOR_CALLS_FILE));
    pretend.push(name);
  }
  return { servers: out, off, pretend };
}

export const plainClaudeAiName = (name) => (plainName(name) ? serverName(name) : String(name));

export function stepEngines(graph, { runEngine = null } = {}) {
  const nodes = graph && Array.isArray(graph.nodes) ? graph.nodes : [];
  if (!nodes.some((n) => n && n.kind === 'agent')) return [];
  let engine;
  try {
    engine = selectRunEngine(typeof runEngine === 'string' && runEngine ? runEngine : (resolveRunEngine({}).engine || 'claude'));
  } catch { engine = 'claude'; }
  const out = new Set([engine]);
  for (const n of nodes) {
    if (!n || n.kind !== 'agent') continue;
    const cfg = n.config && typeof n.config === 'object' ? n.config : {};
    const own = pickEngine(cfg);
    if (own) out.add(own);
    const roles = cfg.roleReview && typeof cfg.roleReview === 'object' && Array.isArray(cfg.roleReview.roles) ? cfg.roleReview.roles : [];
    for (const r of roles) { const e = pickEngine(r); if (e) out.add(e); }
  }
  return [...out].sort();
}

export function scriptSteps(graph, registry = {}) {
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const names = [];
  const quick = [];
  for (const n of graph && Array.isArray(graph.nodes) ? graph.nodes : []) {
    if (!n || n.kind !== 'script') continue;
    const meta = (registry && registry[n.key]) || {};
    const name = meta.displayName || n.key || 'script';
    names.push(name);
    const cfg = isObj(n.config) ? n.config : {};
    if (!isObj(cfg.mock) && !isObj(meta.mock)) quick.push(name);
  }
  return { names, quick };
}

export function connectorNotes({ copies = [], fileServers = [], userScope = [], claudeAi = [], scripts = [], quickScripts = [], engines = [],
  mode = 'pretend' } = {}) {
  const isCopy = (n) => copies.some((c) => c.name === n);
  const files = [...new Set(fileServers)].filter((n) => !isCopy(n)).sort();
  return {
    pretend: mode === 'real' ? [] : copies.filter((c) => !c.untested).map((c) => c.name).sort(),
    off: [
      ...claudeAi.map((name) => ({ name: plainClaudeAiName(name), reason: 'claude-ai' })),
      ...copies.filter((c) => c.untested).map((c) => ({ name: c.name, reason: 'no-tools' })),
      ...files.map((name) => ({ name, reason: 'file-server' })),
      ...[...new Set(userScope)].filter((n) => !isCopy(n) && !files.includes(n)).map((name) => ({ name, reason: 'own-settings' })),
    ],
    scripts: [...new Set(scripts)],
    quickScripts: [...new Set(quickScripts)],
    engines: [...new Set(engines.filter((e) => typeof e === 'string' && e && e !== 'claude'))].map(engineLabel),
    personalOff: mode !== 'real' && engines.includes('claude'),
  };
}

export function userScopeServerNames(home = homedir()) {
  try {
    const m = JSON.parse(readFileSync(join(home, '.claude.json'), 'utf8')).mcpServers;
    return m && typeof m === 'object' && !Array.isArray(m) ? Object.keys(m).sort() : [];
  } catch { return []; }
}

export function noteSeenServers(list) {
  if (!flagEnabled('workflowTests')) return;
  try {
    const names = (Array.isArray(list) ? list : []).map((s) => (s && typeof s.name === 'string' ? s.name : '')).filter((x) => CLAUDE_AI_RE.test(x));
    if (!names.length) return;
    const have = seenClaudeAiServers();
    const next = [...new Set([...have, ...names])].sort().slice(0, 100);
    if (next.length === have.length) return;
    mkdirSync(join(worcaHome(), 'workflow-tests'), { recursive: true });
    writeFileSync(seenFile(), `${JSON.stringify({ claudeAi: next })}\n`, 'utf8');
  } catch {}
}

export function seenClaudeAiServers() {
  try {
    const v = JSON.parse(readFileSync(seenFile(), 'utf8'));
    return Array.isArray(v.claudeAi) ? v.claudeAi.filter((x) => typeof x === 'string') : [];
  } catch { return []; }
}

const words = (id) => String(id || '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w.toLowerCase());

export function humanizeTool(id) {
  const w = words(id);
  if (!w.length) return 'use a tool';
  if (w.length === 2 && !/s$/.test(w[1])) return `${w[0]} ${/^[aeiou]/.test(w[1]) ? 'an' : 'a'} ${w[1]}`;
  return w.join(' ');
}

export function nounOf(id) {
  const w = words(id);
  return w.length > 1 ? w.at(-1) : 'call';
}

const TEXT_KEYS = ['text', 'message', 'body', 'content', 'comment', 'description', 'summary', 'title'];
const TO_KEYS = ['channel', 'to', 'recipient', 'project', 'space', 'repo'];
const keyed = (args) => new Map(Object.entries(args && typeof args === 'object' && !Array.isArray(args) ? args : {}).map(([k, v]) => [k.toLowerCase(), v]));
const firstString = (map, keys) => { for (const k of keys) { const v = map.get(k); if (typeof v === 'string' && v.trim()) return v; } return null; };

export function sentCall(e, { forgeOf } = {}) {
  if (e && e.guard === true) return guardCall(e, { forgeOf });
  const args = e && e.arguments;
  const map = keyed(args);
  const longest = [...map.values()].filter((v) => typeof v === 'string' && v.trim()).sort((x, y) => y.length - x.length)[0] ?? null;
  const text = firstString(map, TEXT_KEYS) ?? longest;
  const flat = (text ?? JSON.stringify(args ?? {})).replace(/\s+/g, ' ').trim();
  return {
    server: String((e && e.server) || ''), tool: humanizeTool(e && e.tool), toolId: String((e && e.tool) || ''), noun: nounOf(e && e.tool),
    to: firstString(map, TO_KEYS),
    preview: flat.length > PREVIEW_CHARS ? `${flat.slice(0, PREVIEW_CHARS)}…` : flat,
    full: text ?? JSON.stringify(args ?? {}, null, 2),
  };
}

export async function readConnectorCalls(pipelineId) {
  const row = pipelineId ? findPipelineRowById(pipelineId) : null;
  if (!row) return [];
  let text = '';
  let file = null;
  try { file = join(await runDirForRow(row), CONNECTOR_CALLS_FILE); text = await readRegularText(file); } catch { return []; }
  const held = pendingTryLogRedactor(file);
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim() || out.length >= CALLS_MAX) continue;
    try { const v = JSON.parse(line); if (v && typeof v.tool === 'string') out.push(brokerTokensOut(held ? held.deep(v) : v)); } catch {}
  }
  return out;
}

export async function wouldHaveSent(pipelineId, { forgeOf } = {}) {
  const sent = [];
  const reads = new Map();
  for (const e of await readConnectorCalls(pipelineId)) {
    if (e.readOnly === true && e.guard !== true) { const s = String(e.server || ''); reads.set(s, (reads.get(s) || 0) + 1); continue; }
    sent.push(sentCall(e, { forgeOf }));
  }
  return { sent, reads: [...reads].map(([server, n]) => ({ server, n })) };
}
