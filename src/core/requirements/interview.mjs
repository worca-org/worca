import { mkdirSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { runClaude, mockEnabled } from '../claude-runner.mjs';
import { helperCall } from '../helper-call/index.mjs';
import { capabilities, stepNotices } from '../helper-call/profiles.mjs';
import { addCost } from '../helper-call/cost.mjs';
import { featureModel } from './feature-model.mjs';
import { interviewModel, DEFAULT_INTERVIEW_EFFORT } from './interview-model.mjs';
export { interviewModel, DEFAULT_INTERVIEW_EFFORT };
import { resolveModelEnv, listModels } from '../config.mjs';
import { safeParseJson } from '../protocol.mjs';
import { budgetStatus, recordRequirementsCostDelta } from '../cost-budget.mjs';
import { openRepoLook, openWorkspaceRepoLook } from '../auto/repo-look.mjs';
import { gitAvailable } from '../git-available.mjs';
import { tx } from '../db.mjs';
import { REPO_LOOK_TOOLS, REPO_LOOK_MAX_TURNS, REPO_LOOK_TIMEOUT_MS } from '../auto/classify.mjs';
import { worcaHome, listProjects } from '../projects.mjs';
import { workspaceTarget } from '../ask/workflow-deps.mjs';
import { RequirementsError, MAX_ROUNDS, LIMITS, clip } from './spec.mjs';
import { unaskedRejections, unaskedFiles } from './ready.mjs';
import {
  requireFeature, getFeature, updateFeature, appendTurn, listTurns, getContext, addFeatureCost, listFeatures, usableBrief, listAttachments,
} from './store.mjs';
import { renderBriefForPrompt } from './brief.mjs';
import {
  ROUND_SYSTEM_PROMPT, ORIENTATION_SYSTEM_PROMPT, orientationSystemPrompt, buildRoundPrompt, buildOrientationPrompt, applyRound,
  normalizeOrientation, mockRoundReply, RoundError, removedCriteria, pendingRound,
} from './round.mjs';
import { readsSettled, queueUnread, promptFiles, isReading, isDownloading, filesPending } from './attachment-job.mjs';
import { isStarting, STARTING_MESSAGE } from './starting.mjs';

export const ROUND_TIMEOUT_MS = 180_000;
const DEFAULTS = Object.freeze({
  runClaudeImpl: runClaude, listModels, listProjects, workspaceTarget,
  openLook: openRepoLook, openWorkspaceLook: openWorkspaceRepoLook, budget: () => budgetStatus(), onChange: () => {},
  userSignIn: () => userSignInLogged(),
});

import { userClaudeSignIn } from '../claude-user-settings.mjs';
import { errText } from '../../shared/error-text.mjs';
export { userClaudeSignIn };

let signInLogged = false;
function userSignInLogged() {
  const keep = userClaudeSignIn();
  if (keep && !signInLogged) {
    signInLogged = true;
    console.warn('[worca] requirements: user Claude settings carry or may carry sign-in; keeping them for interviews');
  }
  return keep;
}

export const MAX_JOBS = 4;
const jobs = new Map();
export const isBusy = (seq) => jobs.has(Number(seq));
export const ROUND1_WAIT_MS = 360_000;
const waitingReads = new Set();
let heldSlots = 0;
const activeJobs = () => jobs.size - waitingReads.size + heldSlots;
let slotWaiters = [];
function slotFreed() { const w = slotWaiters; slotWaiters = []; for (const r of w) r(); }
async function takeSlot(seq) {
  // Why: Without this the slot is taken before startJob marks the job waiting, so its look never counts.
  await null;
  // Why: slotFreed wakes every waiter at once: check again in a loop, or more than MAX_JOBS jobs run.
  while (activeJobs() >= MAX_JOBS) await new Promise((r) => { slotWaiters.push(r); });
  waitingReads.delete(seq);
}
const within = (p, ms) => { let t; return Promise.race([p, new Promise((r) => { t = setTimeout(r, ms); })]).finally(() => clearTimeout(t)); };
export function assertCapacity() {
  if (activeJobs() >= MAX_JOBS) throw new RequirementsError('BUSY', 'Worca is working on several features; try again in a moment.');
}
export function holdSlot() {
  assertCapacity();
  heldSlots += 1;
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    heldSlots -= 1;
    slotFreed();
  };
}
export const settled = (seq) => jobs.get(Number(seq)) || Promise.resolve();

export const scratchDir = () => { const d = join(worcaHome(), 'tmp', 'requirements'); mkdirSync(d, { recursive: true }); return d; };

function startJob(seq, d, fn, by, kind = 'round', { waiting = false } = {}) {
  seq = Number(seq);
  if (jobs.has(seq)) throw new RequirementsError('BUSY', 'Worca is still working on this feature. Try again in a moment.');
  assertCapacity();
  const p = (async () => {
    const job = { kind };
    try { await fn(job); }
    catch (err) {
      try { failTurn(seq, { code: err?.code || 'FAILED', message: errText(err), job: job.kind, docsUrl: err?.docsUrl ?? null, engine: err?.engine ?? null, notices: err?.notices ?? null }, by, failedStatus(seq, job.kind)); }
      catch (e) { console.error('requirements: could not record the failure:', errText(e)); }
    } finally {
      jobs.delete(seq);
      waitingReads.delete(seq);
      slotFreed();
      if (!filesPending({ type: 'feature', id: seq })) maybeFollowUpFiles(seq, d);
      notify(d, seq);
    }
  })();
  jobs.set(seq, p);
  if (waiting) waitingReads.add(seq);
  return p;
}

function notify(d, seq) {
  try { d.onChange(seq); }
  catch (e) { console.error('requirements: onChange failed:', errText(e)); }
}

const isArchived = (seq) => getFeature(seq)?.status === 'archived';

function failTurn(seq, { code, message: msg, job, costUsd = 0, model = null, docsUrl = null, engine = null, notices = null, costKind = 'billed', inputTokens = null, outputTokens = null }, by, status) {
  const turnId = appendTurn(seq, { kind: 'error', payload: { code, message: msg, job, ...(code === 'NOT_READY' ? { docsUrl } : {}) }, model: model || null, costUsd: costUsd || null,
    engine, notices }, { by });
  charge(seq, turnId, costUsd, model, { engine, step: job, costKind, inputTokens, outputTokens });
  setStatus(seq, status, by);
}

function setStatus(seq, status, by, extra = {}) {
  const now = getFeature(seq);
  updateFeature(seq, { ...extra, status: now && now.status === 'archived' ? 'archived' : status }, { by });
}

export function assertBudget(d) {
  const b = d.budget();
  if (b && b.blocked) {
    throw new RequirementsError('BUDGET', `The spending limit${b.totalLimitUsd != null ? ` of $${b.totalLimitUsd}` : ''} is reached for this period. The interview continues when the limit resets or is raised.`);
  }
}

function charge(seq, turnId, costUsd, model, extra = null) {
  if (!bookable(costUsd, extra)) return;
  tx(() => {
    if (costUsd > 0) addFeatureCost(seq, costUsd);
    recordRequirementsCostDelta({ featureSeq: seq, turnId, amountUsd: costUsd, model: model || null, ...ledgerExtra(extra) });
  });
}

export function bookable(costUsd, extra) {
  if (extra && extra.costKind === null) return false;
  if (costUsd > 0) return true;
  return !!extra && extra.costKind === 'unknown' && !!extra.engine && extra.engine !== 'claude';
}

export function ledgerExtra(extra) {
  if (!extra || !extra.engine) return {};
  return { engine: extra.engine, step: extra.step || null, costKind: extra.costKind || 'billed', inputTokens: extra.inputTokens ?? null, outputTokens: extra.outputTokens ?? null };
}

export function foldCall(total, part) {
  const next = total || { costUsd: 0, costKind: null, inputTokens: null, outputTokens: null };
  if (part && part.costKind) {
    const p = { costUsd: Number(part.costUsd) || 0, costKind: part.costKind };
    const c = next.costKind ? addCost({ costUsd: next.costUsd, costKind: next.costKind }, p) : p;
    next.costUsd = c.costUsd; next.costKind = c.costKind;
  }
  if (part?.inputTokens != null) next.inputTokens = (next.inputTokens ?? 0) + part.inputTokens;
  if (part?.outputTokens != null) next.outputTokens = (next.outputTokens ?? 0) + part.outputTokens;
  return next;
}

export function chargeHelper(seq, costUsd, model, writeRow, extra = null) {
  return tx(() => {
    const row = writeRow();
    if (bookable(costUsd, extra)) {
      if (costUsd > 0) addFeatureCost(seq, costUsd);
      recordRequirementsCostDelta({ featureSeq: seq, helperMessageId: row.id, amountUsd: costUsd, model: model || null, ...ledgerExtra(extra) });
    }
    return row;
  });
}

const CALL_KINDS = Object.freeze({
  look: () => ({ systemPrompt: ORIENTATION_SYSTEM_PROMPT, tools: REPO_LOOK_TOOLS, maxTurns: REPO_LOOK_MAX_TURNS }),
  round: () => ({ systemPrompt: ROUND_SYSTEM_PROMPT, tools: [], maxTurns: null }),
});
const CALL_KEYS = new Set(['cwd', 'prompt', 'model', 'systemPrompt', 'tools', 'allowedTools', 'maxTurns', 'effort', 'permissionRules', 'readGuard', 'noSessionPersistence']);

export function interviewCallOptions(kind, args = {}, { keepUserSettings = false } = {}) {
  if (!Object.hasOwn(CALL_KINDS, kind)) throw new TypeError(`interviewCallOptions: unknown kind ${JSON.stringify(kind)}`);
  for (const k of Object.keys(args)) if (!CALL_KEYS.has(k)) throw new TypeError(`interviewCallOptions: unknown option "${k}"`);
  const guarded = Object.hasOwn(args, 'readGuard');
  if (guarded && (typeof args.readGuard !== 'string' || !isAbsolute(args.readGuard))) {
    throw new TypeError('interviewCallOptions: readGuard must be the absolute path of the one file the call may read');
  }
  const def = CALL_KINDS[kind]();
  const { cwd, prompt, model } = args;
  const pick = (k) => (args[k] !== undefined ? args[k] : def[k]);
  const tools = pick('tools');
  if (!Array.isArray(tools)) throw new TypeError('interviewCallOptions: tools must be an array');
  const allowed = args.allowedTools !== undefined ? args.allowedTools : tools;
  if (!Array.isArray(allowed)) throw new TypeError('interviewCallOptions: allowedTools must be an array');
  const maxTurns = pick('maxTurns');
  return {
    cwd, systemPrompt: pick('systemPrompt'), systemPromptMode: 'replace', prompt, model, modelEnv: resolveModelEnv(model),
    allowedTools: [...allowed], tools: [...tools], strictMcpConfig: true,
    ...(keepUserSettings ? {} : { settingSources: ['project'] }), disableSlashCommands: true,
    ...(maxTurns ? { maxTurns } : {}),
    ...(args.effort ? { effort: args.effort } : {}),
    ...(args.permissionRules ? { permissionRules: args.permissionRules } : {}), ...(guarded ? { readGuard: args.readGuard } : {}),
    ...(args.noSessionPersistence === true ? { noSessionPersistence: true } : {}),
    permissionMode: 'acceptEdits',
    spawnKind: 'aux',
  };
}

export async function callModel(d, { kind, cwd, prompt, model, timeoutMs, signal = null, engine = 'claude', profile = null, files = [], roots = null, ...overrides }) {
  const common = { engine, model, cwd, prompt, timeoutMs, signal };
  const deps = {
    run: d.runClaudeImpl,
    ...(d.gate ? { gate: d.gate } : {}), ...(d.engines ? { engines: d.engines() } : {}),
    ...(d.writeFilesMcpConfig ? { writeFilesMcpConfig: d.writeFilesMcpConfig } : {}), ...(d.removeCodexThread ? { removeCodexThread: d.removeCodexThread } : {}),
    ...(d.scratch ? { scratch: d.scratch } : {}), ...(d.ratesFor ? { ratesFor: d.ratesFor } : {}), ...(d.helperMock ? { mock: d.helperMock } : {}),
  };
  let res;
  if (!engine || engine === 'claude') {
    const keepUserSettings = !!(d.userSignIn || DEFAULTS.userSignIn)();
    const claudeOptions = interviewCallOptions(kind, { cwd, prompt, model, ...overrides }, { keepUserSettings });
    res = await helperCall({ ...common, engine: 'claude', claudeOptions, files }, deps);
  } else {
    const def = CALL_KINDS[kind]();
    const prof = profile ?? (kind === 'look' ? 'repo' : 'none');
    res = await helperCall({
      ...common, profile: prof, files, roots, effort: overrides.effort,
      systemPrompt: overrides.systemPrompt ?? (kind === 'look' ? orientationSystemPrompt(engine) : def.systemPrompt),
      maxTurns: overrides.maxTurns ?? def.maxTurns,
    }, deps);
  }
  const { text, costUsd, events, readGuardDecisions, costKind, inputTokens, outputTokens, notices } = res;
  return { text, costUsd, events, ...(readGuardDecisions ? { readGuardDecisions } : {}), engine: res.engine, costKind, inputTokens, outputTokens, notices };
}

async function openLookFor(f, d, signal) {
  const base = scratchDir();
  if (f.scopeType === 'project') {
    const p = (await d.listProjects()).find((x) => x.key === f.scopeKey);
    return p && p.exists ? d.openLook(p.path, base, { signal }) : null;
  }
  const ws = await d.workspaceTarget(f.scopeKey);
  return ws && ws.members.length ? d.openWorkspaceLook(ws.members, base, { signal }) : null;
}

export function briefFor(f, documents = '') {
  const b = usableBrief(f.scopeType, f.scopeKey);
  if (!b) return null;
  const day = String(b.madeAt).slice(0, 10);
  const src = (b.sources || [])[0];
  const provenance = f.scopeType === 'workspace'
    ? `Made from ${(b.sources || []).length} project${(b.sources || []).length === 1 ? '' : 's'} on ${day}.`
    : `Made from ${(src && src.branch) || 'HEAD'}${src && src.sha ? ` @ ${String(src.sha).slice(0, 7)}` : ''} on ${day}.`;
  return { id: b.id, madeAt: b.madeAt, text: renderBriefForPrompt(b.sections, { provenance, documents }) };
}

const LOOK_MIN_CALL_MS = 1000;

async function orient(f, d, brief = null) {
  const ctx = getContext(f.scopeType, f.scopeKey);
  if (!ctx.lookAtCode) return { summary: '', files: [], skipped: 'off' };
  if (!gitAvailable()) return { summary: '', files: [], skipped: 'no-git' };
  if (mockEnabled({}) && brief) {
    return { summary: `[mock] A code look: "${f.title}" needs something the brief does not describe yet.`, files: ['/tmp/mock/auto-look-0000abcd/README.md'], area: 'Orders', skipped: null };
  }
  if (mockEnabled({})) return { summary: `[mock] What exists around "${f.title}": orders, each with a status.`, files: [], skipped: null };
  let look = null;
  let model = null;
  let engine = null;
  const deadline = Date.now() + REPO_LOOK_TIMEOUT_MS;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REPO_LOOK_TIMEOUT_MS);
  try {
    const fm = await featureModel(f, d);
    engine = fm.engine;
    if (!capabilities(fm.engine).repo) {
      return { summary: '', files: [], skipped: 'engine', engine: fm.engine, notices: stepNotices({ engine: fm.engine, profile: 'repo' }).slice(0, 1) };
    }
    look = await openLookFor(f, d, ctrl.signal);
    if (!look) return { summary: '', files: [], skipped: 'no-repo' };
    model = fm.model || undefined;
    if (isArchived(f.seq)) return { summary: '', files: [], skipped: 'archived' };
    const timeoutMs = deadline - Date.now();
    if (timeoutMs < LOOK_MIN_CALL_MS) throw Object.assign(new Error('Worca could not read the code in time. Try again.'), { code: 'TIMEOUT' });
    const r = await callModel(d, {
      kind: 'look', cwd: look.cwd,
      prompt: buildOrientationPrompt({ feature: f, context: ctx.body, members: look.members || null, cwd: look.cwd, brief: brief ? brief.text : null }),
      model, engine: fm.engine, ...(fm.effort ? { effort: fm.effort } : {}), timeoutMs,
    });
    const notices = [...(fm.notice ? [fm.notice] : []), ...r.notices];
    return { ...normalizeOrientation(safeParseJson(r.text)), skipped: null, model: model || null, costUsd: r.costUsd, engine: r.engine, notices,
      costKind: r.costKind, inputTokens: r.inputTokens, outputTokens: r.outputTokens };
  } catch (err) {
    if (err?.code === 'NOT_READY') throw Object.assign(err, { engine });
    return { summary: '', files: [], skipped: 'failed', error: errText(err), model, costUsd: Number(err?.costUsd) || 0, engine,
      notices: err?.notices || null, costKind: err?.costKind, inputTokens: null, outputTokens: null };
  } finally {
    clearTimeout(timer);
    if (look) await look.close();
  }
}

async function runOrientation(seq, d, by, { useBrief = false } = {}) {
  const f0 = requireFeature(seq);
  const brief = briefFor(f0, promptFiles(f0).documents);
  const stamp = { scopeType: f0.scopeType, scopeKey: f0.scopeKey, briefId: brief ? brief.id : null };
  if (useBrief && brief) {
    appendTurn(seq, { kind: 'orientation', payload: { summary: '', files: [], skipped: 'brief', error: null, briefMadeAt: brief.madeAt } }, { by });
    updateFeature(seq, { orientation: { summary: '', files: [], skipped: 'brief', briefMadeAt: brief.madeAt, ...stamp, at: new Date().toISOString() } }, { by });
    return;
  }
  setStatus(seq, 'looking', by);
  notify(d, seq);
  const f = requireFeature(seq);
  let reads = true;
  if (getContext(f.scopeType, f.scopeKey).lookAtCode && gitAvailable() && !mockEnabled({})) {
    try { reads = capabilities((await featureModel(f, d)).engine).repo; } catch { reads = true; }
    if (reads) assertBudget(d);
  }
  const o = await orient(f, d, brief);
  if (o.skipped === 'archived') return;
  const turnId = appendTurn(seq, { kind: 'orientation', payload: { summary: o.summary, files: o.files, skipped: o.skipped, error: o.error || null },
    model: o.model || null, costUsd: o.costUsd || null, engine: o.engine || null, notices: o.notices || null }, { by });
  charge(seq, turnId, o.costUsd, o.model, { engine: o.engine, step: 'look', costKind: o.costKind, inputTokens: o.inputTokens, outputTokens: o.outputTokens });
  updateFeature(seq, { orientation: { summary: o.summary, files: o.files, skipped: o.skipped, ...(brief && o.area ? { area: o.area } : {}), ...stamp,
    at: new Date().toISOString() } }, { by });
}

async function runRound(seq, d, by, { final = false, followUp = null, followUpFiles = null } = {}) {
  if (isArchived(seq)) return;
  queueUnread(seq, d);
  setStatus(seq, 'thinking', by);
  notify(d, seq);
  const f = requireFeature(seq);
  const found = followUp ? f.spec.assumptions.filter((a) => followUp.includes(a.id) && a.status === 'rejected').map((a) => ({ id: a.id, text: a.text })) : [];
  const followItems = found.length ? found : null;
  const turns = listTurns(seq);
  const files = promptFiles(f);
  const askFiles = Array.isArray(followUpFiles) ? files.rows.filter((r) => followUpFiles.includes(r.id)) : [];
  const fileNames = askFiles.length ? askFiles.map((r) => r.name) : null;
  const isFinal = final || (!followItems && !fileNames && f.rounds + 1 >= MAX_ROUNDS);
  const brief = briefFor(f, files.documents);
  const seqs = { criteriaSeq: f.criteriaSeq, assumptionSeq: f.assumptionSeq, final: isFinal, removedCriteria: removedCriteria(turns), sources: files.sources };
  let applied = null;
  let model = null;
  let cost = 0;
  let lastErr = null;
  let engine = null;
  let notices = [];
  let acc = null;
  const addPart = (p) => { acc = acc ? addCost(acc, p) : p; };
  let inTok = null;
  let outTok = null;
  const costKind = () => (acc ? acc.costKind : null);
  const addTokens = (r) => { if (r?.inputTokens != null) inTok = (inTok ?? 0) + r.inputTokens; if (r?.outputTokens != null) outTok = (outTok ?? 0) + r.outputTokens; };
  if (mockEnabled({})) {
    applied = applyRound(f.spec, mockRoundReply(f, isFinal, { followUp: followItems, followUpFiles: fileNames, sources: files.sources }), seqs);
  } else {
    const ctx = getContext(f.scopeType, f.scopeKey);
    const prompt = buildRoundPrompt({ feature: f, context: ctx.body, turns, final: isFinal, round: f.rounds + 1, followUp: followItems, brief: brief?.text,
      attachments: files.attachments, followUpFiles: fileNames });
    const fm = await featureModel(f, d);
    engine = fm.engine;
    if (fm.notice) notices.push(fm.notice);
    model = fm.model || undefined;
    const effort = fm.effort || undefined;
    const cwd = scratchDir();
    const fail = (code, msg, extra = {}) => failTurn(seq, { code, message: msg, job: 'round', costUsd: cost, model, engine, notices, costKind: costKind(),
      inputTokens: inTok, outputTokens: outTok, ...extra }, by, 'your_turn');
    try {
      for (let attempt = 1; attempt <= 2 && !applied; attempt += 1) {
        if (isArchived(seq)) { if (cost > 0) fail('ARCHIVED', 'The feature was archived before the next attempt.'); return; }
        assertBudget(d);
        const r = await callModel(d, { kind: 'round', cwd, prompt, model, engine: fm.engine, ...(effort ? { effort } : {}), timeoutMs: ROUND_TIMEOUT_MS });
        cost += r.costUsd;
        addPart({ costUsd: r.costUsd, costKind: r.costKind });
        addTokens(r);
        for (const n of r.notices || []) if (!notices.includes(n)) notices.push(n);
        try { applied = applyRound(f.spec, safeParseJson(r.text), seqs); }
        catch (err) { if (!(err instanceof RoundError)) throw err; lastErr = err; }
      }
    } catch (err) {
      cost += Number(err?.costUsd) || 0;
      if (err?.costKind) addPart({ costUsd: Number(err.costUsd) || 0, costKind: err.costKind });
      for (const n of err?.notices || []) if (!notices.includes(n)) notices.push(n);
      fail(err?.code || 'FAILED', errText(err), { docsUrl: err?.docsUrl ?? null });
      return;
    }
  }
  if (!applied) {
    failTurn(seq, { code: 'BAD_REPLY', message: `Worca's reply could not be read (${lastErr.message}). Try again.`, job: 'round', costUsd: cost, model, engine, notices,
      costKind: costKind(), inputTokens: inTok, outputTokens: outTok }, by, 'your_turn');
    return;
  }
  const turnId = appendTurn(seq, { kind: 'round', payload: { questions: applied.questions, note: applied.note, done: applied.done, final: isFinal,
    ...(followItems || fileNames ? { followUp: (followItems || []).map((a) => a.id) } : {}), ...(fileNames ? { followUpFiles: askFiles.map((r) => r.id) } : {}),
    ...(brief ? { brief: { id: brief.id, madeAt: brief.madeAt } } : {}),
    ...(files.carried.length ? { files: files.carried } : {}) },
    model: model || null, costUsd: cost || null, engine, notices }, { by });
  charge(seq, turnId, cost, model, { engine, step: 'round', costKind: costKind(), inputTokens: inTok, outputTokens: outTok });
  setStatus(seq, applied.done ? 'done' : 'your_turn', by, {
    spec: applied.spec, criteriaSeq: applied.criteriaSeq, assumptionSeq: applied.assumptionSeq, rounds: f.rounds + 1,
  });
}

function guard(seq) {
  const f = requireFeature(seq);
  if (f.status === 'archived') throw new RequirementsError('CONFLICT', 'this feature is archived; restore it first');
  if (isBusy(seq)) throw new RequirementsError('BUSY', 'Worca is still working on this feature. Try again in a moment.');
  // Why: Before the caller writes its turn: refused later, the answers stand and no round reads them.
  assertCapacity();
  return f;
}

export function startOrientation(seq, { by = null, thenRound = true } = {}, deps = {}) {
  const d = { ...DEFAULTS, ...deps };
  const f = guard(seq);
  if (!thenRound && !getContext(f.scopeType, f.scopeKey).lookAtCode && usableBrief(f.scopeType, f.scopeKey)) {
    throw new RequirementsError('CONFLICT', `Code looks are off for this ${f.scopeType === 'workspace' ? 'workspace' : 'project'}.`);
  }
  const waits = thenRound && listAttachments('feature', f.seq).some((r) => isReading(r.id) || isDownloading(r.id));
  return startJob(seq, d, async (job) => {
    if (waits) await takeSlot(f.seq);
    await runOrientation(seq, d, by, { useBrief: thenRound });
    if (thenRound) {
      if (waits) {
        waitingReads.add(f.seq);
        slotFreed();
        try {
          await within(readsSettled({ type: 'feature', id: f.seq }), d.round1WaitMs ?? ROUND1_WAIT_MS);
          await takeSlot(f.seq);
        } finally { waitingReads.delete(f.seq); }
      }
      job.kind = 'round';
      await runRound(seq, d, by);
    } else setStatus(seq, restingStatus(seq), by);
  }, by, 'look', { waiting: waits });
}

export function followUp(seq, { by = null, filesOnly = false } = {}, deps = {}) {
  const d = { ...DEFAULTS, ...deps };
  const f = guard(seq);
  const turns = listTurns(seq);
  if (f.status === 'your_turn' && pendingRound(turns)) throw new RequirementsError('CONFLICT', 'answer the questions waiting first');
  if (isStarting(seq)) throw new RequirementsError('BUSY', STARTING_MESSAGE);
  const ids = filesOnly ? [] : unaskedRejections(f.spec, turns);
  const unasked = unaskedFiles(listAttachments('feature', f.seq), turns);
  const carried = unasked.length ? promptFiles(f).carried : [];
  const files = unasked.filter((id) => carried.includes(id));
  if (!ids.length && !files.length) {
    throw new RequirementsError('CONFLICT', unasked.length ? 'Worca is reading this file.' : 'nothing is waiting for a follow-up');
  }
  appendTurn(seq, { kind: 'followup', payload: { assumptions: ids, ...(files.length ? { files } : {}) } }, { by });
  return startJob(seq, d, () => runRound(seq, d, by, { followUp: ids, followUpFiles: files.length ? files : null }), by);
}

export function maybeFollowUpFiles(seq, deps = {}) {
  try {
    const d = { ...DEFAULTS, ...deps };
    const f = getFeature(seq);
    if (!f || f.status !== 'done' || isBusy(seq) || isStarting(seq) || activeJobs() >= MAX_JOBS) return false;
    if (!unaskedFiles(listAttachments('feature', f.seq), listTurns(seq)).length) return false;
    const b = d.budget();
    if (b && b.blocked) return false;
    followUp(seq, { by: null, filesOnly: true }, deps);
    return true;
  } catch { return false; }
}

function restingStatus(seq) {
  return listTurns(seq).filter((t) => t.kind === 'round').at(-1)?.payload.done ? 'done' : 'your_turn';
}

const failedStatus = (seq, kind) => (kind === 'look' ? restingStatus(seq) : 'your_turn');

export function submitAnswers(seq, input = {}, { by = null } = {}, deps = {}) {
  const d = { ...DEFAULTS, ...deps };
  guard(seq);
  const turns = listTurns(seq);
  const rt = turns.find((t) => t.kind === 'round' && t.id === Number(input.roundTurnId));
  if (!rt || !rt.payload.questions?.length) throw new RequirementsError('BAD_REQUEST', 'roundTurnId does not name a round with questions');
  const given = new Map((Array.isArray(input.answers) ? input.answers : []).filter((a) => a && typeof a.id === 'string').map((a) => [a.id, a]));
  const answers = rt.payload.questions.map((q) => {
    const a = given.get(q.id) || {};
    const free = clip(a.text, LIMITS.item);
    const option = typeof a.option === 'string' && q.options.includes(a.option) ? a.option : '';
    const answer = free || option || (input.useRecommended ? (q.recommended || q.options[0]) : '');
    return { id: q.id, question: q.question, answer, recommended: !free && !option };
  });
  if (answers.some((a) => !a.answer)) throw new RequirementsError('BAD_REQUEST', 'answer every question, or use the recommended answers');
  const revises = turns.some((t) => t.kind === 'answers' && t.payload.roundTurnId === rt.id);
  appendTurn(seq, { kind: 'answers', payload: { roundTurnId: rt.id, revises, answers } }, { by });
  return startJob(seq, d, () => runRound(seq, d, by), by);
}

export function finishInterview(seq, { by = null } = {}, deps = {}) {
  const d = { ...DEFAULTS, ...deps };
  const f = guard(seq);
  if (f.status === 'done') throw new RequirementsError('CONFLICT', 'the interview is already finished');
  appendTurn(seq, { kind: 'finish', payload: {} }, { by });
  return startJob(seq, d, () => runRound(seq, d, by, { final: true }), by);
}

export function retry(seq, { by = null } = {}, deps = {}) {
  const d = { ...DEFAULTS, ...deps };
  const f = guard(seq);
  const turns = listTurns(seq).filter((t) => t.kind !== 'file' && t.kind !== 'export' && t.kind !== 'import');
  if (turns.at(-1)?.kind !== 'error') throw new RequirementsError('CONFLICT', 'nothing to retry');
  const lastReal = turns.filter((t) => t.kind !== 'error').at(-1);
  if (!f.orientation) return startOrientation(seq, { by }, deps);
  if (turns.at(-1).payload.job === 'look') return startOrientation(seq, { by, thenRound: false }, deps);
  if (lastReal?.kind === 'followup') {
    return startJob(seq, d, () => runRound(seq, d, by, { followUp: lastReal.payload.assumptions, followUpFiles: lastReal.payload.files || null }), by);
  }
  return startJob(seq, d, () => runRound(seq, d, by, { final: lastReal?.kind === 'finish' }), by);
}

export function recoverInterrupted() {
  let n = 0;
  for (const f of listFeatures({ archived: true })) {
    if ((f.status !== 'looking' && f.status !== 'thinking') || isBusy(f.seq)) continue;
    const job = f.status === 'looking' ? 'look' : 'round';
    const msg = job === 'look'
      ? 'The code look did not finish because Worca restarted. Try again.'
      : 'The last round did not finish because Worca restarted. Try again.';
    appendTurn(f.seq, { kind: 'error', payload: { code: 'INTERRUPTED', message: msg, job } });
    updateFeature(f.seq, { status: failedStatus(f.seq, job) });
    n += 1;
  }
  return n;
}
