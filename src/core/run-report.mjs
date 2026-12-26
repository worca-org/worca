// Why: This goes into a public issue: copy named fields and never spread a record,
// or paths, free text and the names in a guardrail set leak.

import { createRequire } from 'node:module';
import { join } from 'node:path';

import { findPipelineRowById, runDirForRow } from './runs/run-rows.mjs';
import { readPipelineStateById } from './runs/run-lookup.mjs';
import { readPipelineExtras } from './runs/run-record.mjs';
import { listSubAgents } from './runs/run-parts.mjs';
import { totalsFor } from './runs/run-state.mjs';
import { RESULTS_FILE, OVERVIEW_FILE } from './results.mjs';
import { SEVERITIES, normalizeSeverity } from '../shared/graph/verdict.mjs';
import { budgetStatus, readCostCapOverride } from './cost-budget.mjs';
import { readGuardrailSet, isBuiltinGuardrailSetId } from './guardrail-store.mjs';
import { GRAPH_DEFAULT_WORKFLOW, AUTO_WORKFLOW_ID, AUTO_WORKFLOW_NAME }
  from './graph/builtin-workflows.mjs';
import { SEED_TEMPLATES } from './graph/seed-templates.mjs';
import { modelForEngine } from './config.mjs';
import { describePauseReason } from './failure-policy.mjs';
import { readRegularText } from './regular-file.mjs';
import { parseJsonOr } from './json-file.mjs';
import { REPORT_REASON_IDS, reasonById, normalizeInclude } from '../shared/report-reasons.mjs';
import { isMemberDispatch } from '../shared/graph/sessions.mjs';
import { plural } from '../shared/text.mjs';

const require = createRequire(import.meta.url);
const PKG = require('../../package.json');

export const REPORT_SCHEMA_VERSION = 1;
export const WORCA_VERSION = PKG.version || '';
export const BUGS_URL = (PKG.bugs && PKG.bugs.url) || '';

export const EXPECTATION_MAX = 2000;

const TERMINAL_STATUSES = new Set(['done', 'error', 'stopped', 'interrupted']);

const NODE_STRINGS = ['model', 'effort', 'subagentModel', 'subagentEffort', 'engine'];
const NODE_BOOLS = ['fanOut', 'askQuestions', 'awaitAll'];

const STOCK_WORKFLOW_NAMES = new Map([
  [GRAPH_DEFAULT_WORKFLOW.id, GRAPH_DEFAULT_WORKFLOW.name],
  [AUTO_WORKFLOW_ID, AUTO_WORKFLOW_NAME],
  ...SEED_TEMPLATES.map((t) => [t.id, t.name]),
]);

export function countIssues(reviews) {
  const counts = {};
  for (const s of SEVERITIES) counts[s] = 0;
  for (const review of reviews || []) {
    for (const issue of review.issues || []) counts[normalizeSeverity(issue.severity)] += 1;
  }
  return counts;
}

export function cyclesByNode(steps) {
  const out = {};
  for (const step of steps || []) {
    const nodeId = step.nodeId;
    if (!nodeId) continue;
    const cycle = Number(step.cycle);
    if (!Number.isFinite(cycle)) continue;
    if (!(nodeId in out) || cycle > out[nodeId]) out[nodeId] = cycle;
  }
  return out;
}

function pickNode(node, cyclesUsed, kind = node.kind) {
  const out = { id: node.id, kind: kind || 'agent' };
  if (node.key) out.key = node.key;
  if (node.label) out.label = node.label;
  for (const f of NODE_STRINGS) if (node[f]) out[f] = node[f];
  for (const f of NODE_BOOLS) if (typeof node[f] === 'boolean') out[f] = node[f];
  if (Number.isInteger(node.arity)) out.arity = node.arity;
  const used = cyclesUsed[node.id];
  if (Number.isFinite(used)) out.cyclesUsed = used;
  return out;
}

function pickWire(wire) {
  const out = {
    id: wire.id,
    from: { node: wire.from?.node ?? null, port: wire.from?.port ?? null },
    to: { node: wire.to?.node ?? null, port: wire.to?.port ?? null },
    loop: !!wire.loop,
  };
  if (out.loop && Number.isFinite(Number(wire.maxCycles))) out.maxCycles = Number(wire.maxCycles);
  return out;
}

function templateShape(template, auto) {
  if (!template) return null;
  const id = template.id || '';
  const name = template.name || '';
  const builtin = STOCK_WORKFLOW_NAMES.has(id) && auto?.via !== 'created' && auto?.saved !== 'created';
  const out = { builtin, id: builtin ? id : null };
  if (builtin) out.name = STOCK_WORKFLOW_NAMES.get(id) ?? '';
  else { out.id = id; out.name = name; }
  return out;
}

export function workflowShape(stepper, cyclesUsed = {}) {
  if (!stepper || typeof stepper !== 'object') return null;
  const isV2 = stepper.version === 2 && stepper.graph && Array.isArray(stepper.graph.nodes);
  const hasV1 = Array.isArray(stepper.steps) && stepper.steps.length > 0;
  if (!isV2 && !hasV1) return null;

  const nodes = isV2
    ? stepper.graph.nodes.map((n) => pickNode(n, cyclesUsed))
    : stepper.steps.flatMap((step) => (step.nodes || []).map(
        (n) => pickNode(n, cyclesUsed, step.kind === 'agent' || n.key ? 'agent' : step.kind)));

  const wires = isV2
    ? (stepper.graph.wires || []).map(pickWire)
    : (stepper.feedbacks || []).map((fb) => pickWire({
        id: fb.id, from: { node: fb.from, port: null }, to: { node: fb.to, port: null },
        loop: true, maxCycles: fb.maxCycles,
      }));

  return {
    manifestVersion: Number(stepper.version) || 1,
    template: isV2 ? templateShape(stepper.template, stepper.auto) : null,
    auto: stepper.auto
      ? { status: stepper.auto.status || '', via: stepper.auto.via || '',
          rounds: stepper.auto.rounds ?? null, humanInLoop: !!stepper.auto.humanInLoop }
      : null,
    nodes,
    wires,
  };
}

function maxCyclesFor(workflow, nodeId) {
  for (const wire of workflow?.wires || []) {
    if (wire.loop && wire.to.node === nodeId && Number.isFinite(wire.maxCycles)) return wire.maxCycles;
  }
  return null;
}

function stepFacts(steps) {
  // Why: A step's key can hold a task id made from the user's words, so it must not ship.
  return (steps || []).map((s) => ({
    nodeId: s.nodeId ?? null,
    agentKey: s.agentKey ?? s.phase ?? null,
    kind: s.kind ?? null,
    cycle: Number.isFinite(Number(s.cycle)) ? Number(s.cycle) : null,
    status: s.status ?? null,
    costUsd: Number(s.costUsd) || 0,
    activeMs: Number(s.activeMs) || 0,
    startedAt: s.startedAt ?? null,
    endedAt: s.endedAt ?? null,
  }));
}

function subAgentFacts(rows) {
  return (rows || []).map((s) => ({
    nodeId: s.nodeId ?? null,
    cycle: Number.isFinite(Number(s.cycle)) ? Number(s.cycle) : null,
    status: s.status ?? null,
    subagentType: s.subagentType ?? null,
    runModel: s.runModel ?? null,
    tokens: s.tokens ?? null,
    costUsd: s.costUsd ?? null,
    durationMs: s.durationMs ?? null,
    graphifyCount: s.graphifyCount ?? null,
  }));
}

function reviewFacts(reviews) {
  const counts = countIssues(reviews);
  return {
    reviewCount: (reviews || []).length,
    blockingIssues: counts.critical + counts.major,
    issueCounts: counts,
    byReview: (reviews || []).map((r) => ({
      kind: r.kind ?? null, cycle: r.cycle ?? null, counts: countIssues([r]),
    })),
  };
}

const SUMMARY_KEYS = ['filesNew', 'filesChanged', 'filesDeleted',
                      'linesAdded', 'linesRemoved', 'blockingIssues', 'nitpicks'];

function fileFacts(results) {
  const summary = results && typeof results.summary === 'object' ? results.summary : null;
  if (!summary) return null;
  const out = {};
  for (const k of SUMMARY_KEYS) {
    const n = Number(summary[k]);
    if (Number.isFinite(n)) out[k] = n;
  }
  if (results.perProject && typeof results.perProject === 'object') {
    out.projectCount = Object.keys(results.perProject).length;
  }
  return out;
}

function pickFile(f) {
  return { path: f.path ?? null, status: f.status ?? null,
           added: Number(f.added) || 0, removed: Number(f.removed) || 0 };
}

function toolFacts(tools) {
  if (!tools || typeof tools !== 'object') return null;
  return {
    tool: tools.tool ?? null,
    kind: tools.kind ?? null,
    graphify: !!tools.graphify,
    codeReviewGraph: !!tools.codeReviewGraph,
  };
}

async function guardrailFacts(guardrailsId) {
  if (!guardrailsId) return { legacy: true, id: null, builtin: null, origin: null };
  const builtin = isBuiltinGuardrailSetId(guardrailsId);
  const set = await readGuardrailSet(guardrailsId);
  const s = set && set.settings ? set.settings : null;
  const origin = set
    ? (set.origin === 'builtin' ? 'builtin'
       : String(set.origin || '').startsWith('plugin:') ? 'plugin' : 'user')
    : null;
  const facts = {
    legacy: false,
    id: builtin ? guardrailsId : null,
    builtin,
    origin,
    envScrub: s ? !!s.envScrub : null,
    honorProjectSettings: s ? !!s.honorProjectSettings : null,
    denyCount: s ? (s.deny || []).length : null,
    protectedPathCount: s ? (s.protectedPaths || []).length : null,
    envAllowlistCount: s ? (s.envAllowlist || []).length : null,
  };
  if (!builtin) {
    facts.id = guardrailsId;
    facts.name = set ? (set.name ?? null) : null;
  }
  return facts;
}

function costEvidence({ row, steps, subAgents, workflow }) {
  const budget = budgetStatus(new Date(), { scope: row && !row.workspace_key && row.project_key ? { projectKey: row.project_key } : null });
  const totals = subAgents.filter((s) => !isMemberDispatch(s)).reduce((acc, s) => ({
    count: acc.count + 1,
    tokens: acc.tokens + (Number(s.tokens) || 0),
    costUsd: Math.round((acc.costUsd + (Number(s.costUsd) || 0)) * 1e4) / 1e4,
  }), { count: 0, tokens: 0, costUsd: 0 });

  return {
    topSteps: [...steps].sort((a, b) => b.costUsd - a.costUsd).slice(0, 5),
    subAgentTotals: totals,
    perNode: (workflow?.nodes || []).filter((n) => n.kind === 'agent').map((n) => ({
      key: n.key ?? null, model: n.model ?? null, effort: n.effort ?? null,
      subagentModel: n.subagentModel ?? null, fanOut: n.fanOut ?? null,
      cyclesUsed: n.cyclesUsed ?? null, maxCycles: maxCyclesFor(workflow, n.id),
    })),
    budget: {
      pipelineLimitUsd: budget.pipelineLimitUsd,
      totalLimitUsd: budget.totalLimitUsd,
      resetPeriod: budget.resetPeriod,
      windowSpendUsd: budget.windowSpendUsd,
      remainingUsd: budget.remainingUsd,
      blocked: budget.blocked,
    },
    costCapOverride: readCostCapOverride(row.id),
  };
}

function speedEvidence({ steps, workflow, tools, wallClockMs, activeMs }) {
  const byActive = [...steps].sort((a, b) => b.activeMs - a.activeMs);
  const top = byActive[0] || null;
  const share = (ms) => (wallClockMs ? Math.round((ms / wallClockMs) * 1000) / 1000 : null);
  const overSubscribed = wallClockMs != null && activeMs != null && activeMs > wallClockMs;
  return {
    wallClockMs,
    activeMs,
    overSubscribed,
    waitingMs: (!overSubscribed && wallClockMs != null && activeMs != null)
      ? Math.max(0, wallClockMs - activeMs) : null,
    activeShare: (!overSubscribed && activeMs != null) ? share(activeMs) : null,
    dominatingStep: top
      ? { nodeId: top.nodeId, agentKey: top.agentKey, cycle: top.cycle,
          activeMs: top.activeMs, share: share(top.activeMs) }
      : null,
    slowestSteps: byActive.slice(0, 5),
    fanOutNodes: (workflow?.nodes || []).filter((n) => n.fanOut).map((n) => n.key || n.id),
    tools,
  };
}

function failureEvidence({ row, state, steps }) {
  const status = row.status || '';
  const failed = steps.filter((s) => s.status === 'error' || s.status === 'stopped');
  const last = steps.length ? steps[steps.length - 1] : null;
  const pauseReason = state && state.pauseReason ? state.pauseReason : null;
  return {
    status,
    terminal: TERMINAL_STATUSES.has(status),
    interrupted: status === 'interrupted',
    endReached: state && 'endReached' in state ? !!state.endReached : null,
    warningCount: Array.isArray(state?.warnings) ? state.warnings.length : null,
    failedSteps: failed.map((s) => ({ nodeId: s.nodeId, agentKey: s.agentKey,
                                      cycle: s.cycle, status: s.status })),
    lastStepStatus: last ? last.status : null,
    // Why: pauseDetail is raw error text and often holds absolute paths: it must never go into a public issue.
    pauseReason,
    pauseReasonLabel: pauseReason ? describePauseReason(pauseReason) : null,
  };
}

async function readRunArtifacts(row) {
  let dir;
  try { dir = await runDirForRow(row); } catch { return { results: null, overview: null }; }
  const readJson = async (name) => {
    try { return parseJsonOr(await readRegularText(join(dir, name)), null); } catch { return null; }
  };
  return { results: await readJson(RESULTS_FILE), overview: await readJson(OVERVIEW_FILE) };
}

function normalizeReason(raw) {
  const id = typeof raw === 'string' ? raw.trim() : '';
  return REPORT_REASON_IDS.includes(id) ? id : 'something-else';
}

const parseJson = (value) => (typeof value === 'object' ? value : parseJsonOr(value, null));

export async function buildRunReport(pipelineId, opts = {}) {
  const row = findPipelineRowById(pipelineId);
  if (!row) return null;

  const reason = normalizeReason(opts.reason);
  const include = normalizeInclude(opts.include);
  const expectation = typeof opts.expectation === 'string' && opts.expectation.trim()
    ? opts.expectation.trim().slice(0, EXPECTATION_MAX)
    : null;

  const state = readPipelineStateById(row.id);
  const steps = stepFacts(state && state.steps);
  const subAgents = subAgentFacts(listSubAgents(row.id));
  const extras = readPipelineExtras(row.id);
  const totals = totalsFor(row);
  const { results, overview } = await readRunArtifacts(row);

  const startedMs = Date.parse(row.started_at || row.updated_at || '') || null;
  const endedMs = Date.parse(row.updated_at || row.started_at || '') || null;
  const wallClockMs = (startedMs && endedMs) ? Math.max(0, endedMs - startedMs) : null;

  const workflow = workflowShape(parseJson(row.stepper), cyclesByNode(steps));
  const runEngine = (state && state.runEngine) || 'claude';
  for (const n of workflow?.nodes || []) {
    if (n.model && !modelForEngine(n.model, n.engine || runEngine, { projectDir: state?.projectDir })) { delete n.model; delete n.effort; delete n.engine; }
  }
  const tools = toolFacts(parseJson(row.tools));
  const review = reviewFacts(extras.reviews);
  const files = fileFacts(results);

  const payload = {
    schemaVersion: REPORT_SCHEMA_VERSION,
    generatedAt: (opts.now instanceof Date ? opts.now : new Date()).toISOString(),
    reason,
    expectation,
    included: include,
    app: {
      worca: WORCA_VERSION,
      node: process.version,
      platform: process.platform,
      arch: process.arch,
    },
    run: {
      id: row.id,
      target: row.target || 'project',
      status: row.status || '',
      phase: row.phase || '',
      cycle: Number(row.cycle) || 0,
      sourceType: row.source_type || 'prompt',
      engine: state && state.engine === 2 ? 2 : 1,
      runEngine,
      ...(Array.isArray(state?.runEngines) ? { runEngines: [...state.runEngines] } : {}),
      startedAt: row.started_at || null,
      updatedAt: row.updated_at || null,
      wallClockMs,
      activeMs: totals.active,
      costUsd: totals.cost,
      costCapOverride: !!row.cost_cap_override,
    },
    workflow,
    tools,
    steps,
    subAgents,
    review,
    files,
    evidence: null,
  };

  switch (reason) {
    case 'too-expensive':
      payload.evidence = costEvidence({ row, steps, subAgents, workflow });
      break;
    case 'too-slow':
      payload.evidence = speedEvidence({ steps, workflow, tools, wallClockMs, activeMs: totals.active });
      break;
    case 'poor-quality':
      payload.evidence = { ...review, cyclesUsed: cyclesByNode(steps), files: files ? { ...files } : null };
      break;
    case 'wrong-or-unsafe':
      payload.evidence = { guardrails: await guardrailFacts(row.guardrails_id), tools };
      break;
    case 'failed-or-stuck':
      payload.evidence = failureEvidence({ row, state, steps });
      break;
    default:
      payload.evidence = null;
  }

  if (include.paths) {
    payload.review.issues = (extras.reviews || []).flatMap((r) => (r.issues || []).map((i) => ({
      severity: normalizeSeverity(i.severity),
      title: i.title ?? '',
      location: i.location ?? '',
      kind: r.kind ?? null,
      cycle: r.cycle ?? null,
    })));
    if (payload.files && results) {
      if (Array.isArray(results.newFiles)) payload.files.newFiles = results.newFiles.map(pickFile);
      if (Array.isArray(results.changedFiles)) payload.files.changedFiles = results.changedFiles.map(pickFile);
    }
    // Why: The narrative is written from the diff and names files: it may only ship when `paths` was chosen.
    if (overview && typeof overview.narrative === 'string' && overview.narrative.trim()) {
      payload.narrative = overview.narrative.trim();
    }
  }

  if (include.prompt && row.prompt) payload.run.prompt = row.prompt;

  if (row.title) payload.run.title = row.title;
  if (row.project_key) payload.run.projectKey = row.project_key;
  const branch = parseJson(row.branch);
  if (branch) {
    payload.run.branch = { source: branch.source ?? null, feature: branch.feature ?? null };
  }
  const meta = parseJson(row.workspace_meta);
  if (row.target === 'workspace' && meta) {
    payload.run.workspace = {
      name: meta.workspaceName ?? null,
      projectKeys: Array.isArray(meta.projectKeys) ? meta.projectKeys : [],
    };
  }

  return payload;
}

export { reasonById, costEvidence };

export const ISSUE_URL_MAX = 8000;

const TRUNCATION_NOTICE =
  '\n\n_This prefilled report was truncated to fit a URL. Press **Copy JSON** in Worca and paste the full report here._';

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

// Why: The cut can split an emoji, and encodeURIComponent throws on half of one: the route would fail.
function enc(text) {
  const s = String(text);
  try {
    return encodeURIComponent(s);
  } catch {
    return encodeURIComponent(s.replace(LONE_SURROGATE, '�'));
  }
}

function fmtUsd(n) { return n == null ? '—' : `$${Number(n).toFixed(4)}`; }

function fmtMs(n) {
  if (n == null) return '—';
  const secs = Math.round(Number(n) / 1000);
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ${secs % 60}s`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m`;
}

function metricRows(p) {
  const rows = [
    ['worca', p.app.worca],
    ['node', p.app.node],
    ['platform', `${p.app.platform}/${p.app.arch}`],
    ['status', `${p.run.status} (phase ${p.run.phase}, cycle ${p.run.cycle})`],
    ['cost', fmtUsd(p.run.costUsd)],
    ['active time', fmtMs(p.run.activeMs)],
    ['wall clock', fmtMs(p.run.wallClockMs)],
    ['steps / sub-agents', `${p.steps.length} / ${p.subAgents.length}`],
  ];
  if (p.workflow) {
    const tpl = p.workflow.template;
    rows.push(['workflow', `${(tpl && tpl.name) || 'custom'} ` +
      `(manifest v${p.workflow.manifestVersion}, ${p.workflow.nodes.length} nodes)`]);
  }
  if (p.review) {
    rows.push(['review issues',
      SEVERITIES.map((s) => `${p.review.issueCounts[s]} ${s}`).join(', ')]);
  }
  if (p.files) {
    const touched = (p.files.filesNew ?? 0) + (p.files.filesChanged ?? 0);
    rows.push(['files', `+${p.files.linesAdded ?? 0} / −${p.files.linesRemoved ?? 0} across ${touched} files`]);
  }
  const ev = p.evidence || {};
  if (p.reason === 'too-slow' && ev.waitingMs != null) {
    rows.push(['waiting vs working', `${fmtMs(ev.waitingMs)} waiting / ${fmtMs(ev.activeMs)} working`]);
  }
  if (p.reason === 'too-expensive' && ev.budget) {
    rows.push(['per-run cost cap',
      ev.budget.pipelineLimitUsd == null ? 'none set' : fmtUsd(ev.budget.pipelineLimitUsd)]);
  }
  if (p.reason === 'failed-or-stuck' && Array.isArray(ev.failedSteps)) {
    rows.push(['failed steps', String(ev.failedSteps.length)]);
  }
  if (p.reason === 'wrong-or-unsafe' && ev.guardrails) {
    rows.push(['guardrails', ev.guardrails.legacy ? 'not recorded (legacy run)'
      : ev.guardrails.builtin ? ev.guardrails.id : 'a custom set']);
  }
  return rows;
}

export function issueTitle(payload) {
  const reason = reasonById(payload.reason);
  return `Run report: ${reason ? reason.label.toLowerCase() : payload.reason} (worca ${payload.app.worca})`;
}

function bodyHead(payload) {
  const reason = reasonById(payload.reason);
  const lines = [
    `**What went wrong:** ${reason ? reason.label : payload.reason}`,
    '',
    `Reported from Worca ${payload.app.worca} about run \`${payload.run.id}\`.`,
  ];
  if (payload.expectation) {
    lines.push('', '**What I expected:**', '', payload.expectation);
  }
  lines.push('', '| Metric | Value |', '| --- | --- |');
  for (const [key, value] of metricRows(payload)) lines.push(`| ${key} | ${value} |`);
  if (payload.narrative) {
    lines.push('', '**What this run did** (from its cached overview):', '', payload.narrative);
  }
  return lines;
}

function pasteTail(payload) {
  return [
    '',
    '---',
    '',
    `**Paste the full JSON report below** (schema v${payload.schemaVersion}); Worca put it on ` +
    'your clipboard when you opened this link. If the paste comes up empty, press ' +
    '**Copy JSON** in the Worca report dialog and try again.',
    '',
    '<!-- paste the copied JSON here -->',
  ];
}

export function renderIssueBody(payload) {
  return [...bodyHead(payload), ...pasteTail(payload)].join('\n');
}

export const ISSUE_BODY_MAX = 65536;

function fenceFor(json) {
  let longest = 0;
  for (const run of json.match(/`+/g) || []) longest = Math.max(longest, run.length);
  return '`'.repeat(Math.max(3, longest + 1));
}


function detailsBlock(payload, json) {
  const fence = fenceFor(json);
  const counts = `${plural((payload.steps || []).length, 'step')}, ` +
    `${plural((payload.subAgents || []).length, 'sub-agent')}`;
  return [
    '',
    '---',
    '',
    '<details>',
    `<summary>Full JSON report (schema v${payload.schemaVersion}, ${counts})</summary>`,
    '',
    `${fence}json`,
    json,
    fence,
    '',
    '</details>',
  ];
}

export function renderIssueBodyFull(payload) {
  const head = bodyHead(payload);
  for (const json of [JSON.stringify(payload, null, 2), JSON.stringify(payload)]) {
    const body = [...head, ...detailsBlock(payload, json)].join('\n');
    if (body.length <= ISSUE_BODY_MAX) return body;
  }
  return [...head, ...pasteTail(payload)].join('\n');
}

// Why: `gh` files on github.com: a slug taken from another host could name a stranger's repository.
export function repoSlugFromBugsUrl(bugsUrl) {
  const m = /^https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?(?:\/(?:issues|pulls)?\/?)?$/
    .exec(String(bugsUrl || '').trim());
  return m ? `${m[1]}/${m[2]}` : '';
}

export function buildIssueUrl(payload, { bugsUrl = BUGS_URL, maxLength = ISSUE_URL_MAX } = {}) {
  const root = String(bugsUrl || '').replace(/\/+$/, '');
  const title = issueTitle(payload);
  const full = renderIssueBody(payload);
  if (!root) return { url: '', title, body: full, truncated: false, length: 0 };

  const base = `${root}/new`;
  const head = `${base}?labels=${enc(payload.reason)}&title=${enc(title)}&body=`;
  const fit = (text) => head.length + enc(text).length;

  if (fit(full) <= maxLength) {
    return { url: head + enc(full), title, body: full, truncated: false, length: fit(full) };
  }
  if (fit(TRUNCATION_NOTICE) > maxLength) {
    const shed = (url) => ({ url, title, body: '', truncated: true, length: url.length });
    const withTitle = `${base}?labels=${enc(payload.reason)}&title=${enc(title)}`;
    if (withTitle.length <= maxLength) return shed(withTitle);
    const withLabel = `${base}?labels=${enc(payload.reason)}`;
    if (withLabel.length <= maxLength) return shed(withLabel);
    return shed(base.length <= maxLength ? base : '');
  }
  let lo = 0;
  let hi = full.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fit(full.slice(0, mid) + TRUNCATION_NOTICE) <= maxLength) lo = mid; else hi = mid - 1;
  }
  const body = full.slice(0, lo) + TRUNCATION_NOTICE;
  return { url: head + enc(body), title, body, truncated: true, length: fit(body) };
}

export function reportFilename(payload) {
  const id = String(payload?.run?.id || 'run').replace(/[^a-zA-Z0-9._-]/g, '-');
  const reason = String(payload?.reason || 'report').replace(/[^a-zA-Z0-9._-]/g, '-');
  return `worca-run-report-${id}-${reason}.json`;
}
