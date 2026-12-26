import { chmodSync, constants as fsConstants, copyFileSync, createReadStream, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { copyFile, mkdir, rm } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tx } from '../db.mjs';
import { runClaude, mockEnabled } from '../claude-runner.mjs';
import { listModels } from '../config.mjs';
import { budgetStatus, recordRequirementsCostDelta } from '../cost-budget.mjs';
import { worcaHome, listProjects } from '../projects.mjs';
import { workspaceTarget } from '../ask/workflow-deps.mjs';
import { redactAskText } from '../ask/redact.mjs';
import { REQUIREMENTS_READ_DENY_RULES } from '../ask/deny-rules.mjs';
import { extensionForAttachment, isGenericBinary } from '../ask/attachment-kind.mjs';
import { guardDecisionsCover, toolCalls } from '../file-read-guard.mjs';
import { engineLabel } from '../../shared/engine-switch.mjs';
import { RequirementsError, clip } from './spec.mjs';
import { featureModel, briefDefault, scopeOf, engineDefault, dd } from './feature-model.mjs';
import { RoundError } from './round.mjs';
import {
  REQ_ATT_ID_RE, REQ_ATTACH_LIMITS, ATTACHMENT_SYSTEM_PROMPT, buildReadPrompt, buildAskPrompt, normalizeSummary, mockSummary, checkNewFiles,
  readRule, normalizeAnswer, mockAnswer, pushHistory, selectInlineAttachments, renderAttachmentsForPrompt, renderDocumentsForPrompt, sourceNames, hasText,
  mentions, displayName, fileOrigins, fenceTrackerText, genericSummary,
} from './attachments.mjs';
import {
  mintAttachmentId, insertAttachment, getAttachment, listAttachments, updateAttachment, addAttachmentCost, deleteAttachmentRow,
  listReadingAttachments, listDownloadingAttachments, recentReadCosts, appendTurn, addFeatureCost, getFeature, usableBrief, listTurns, getBriefById,
} from './store.mjs';
import { callModel, maybeFollowUpFiles, bookable, ledgerExtra } from './interview.mjs';
import { attachmentsDir, attachmentFile } from './attachment-paths.mjs';
import { MAX_DOWNLOAD_JOBS, runDownload, downloadInterrupted } from './attachment-fetch.mjs';
import { stagedName, uniqueStagedName } from './staged-name.mjs';
import { errText } from '../../shared/error-text.mjs';

export { attachmentsDir, attachmentFile };
export { stagedName, uniqueStagedName } from './staged-name.mjs';

export const MAX_READ_JOBS = 2;
export const READ_TIMEOUT_MS = 180_000;
export const READ_MAX_TURNS = 5;
const DEFAULTS = Object.freeze({
  runClaudeImpl: runClaude, listModels, listProjects, workspaceTarget, budget: () => budgetStatus(),
  onChange: () => {}, onBriefChange: () => {}, mockEnabled: () => mockEnabled({}), readTimeoutMs: READ_TIMEOUT_MS,
  renameBody: renameSync, copyBody: copyFileSync,
  writeBody: writeFileSync,
});
const READING = 'Worca is reading this file.';
const UNCHECKED = 'Worca stopped this read: it could not confirm the read stayed inside this file. Try again.';
const STORED_FILE = 'Worca could not open the stored file. Remove it and attach it again.';
const TRY_AGAIN = 'Worca could not read it. Try again.';
const FS_CODES = new Set(['ENOENT', 'EEXIST', 'EACCES', 'EBUSY', 'EPERM', 'EISDIR', 'ENOTDIR', 'EMFILE', 'ENFILE', 'ENOSPC', 'EROFS', 'ENAMETOOLONG']);
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const iso = () => new Date().toISOString();

const readBase = () => { const d = join(worcaHome(), 'tmp', 'requirements'); mkdirSync(d, { recursive: true, mode: DIR_MODE }); return d; };

function removeBody(row) {
  try { rmSync(attachmentFile(row), { force: true }); } catch (e) { console.error('requirements: could not remove a file body:', errText(e)); }
}
export function removeOwnerBodies(rows) { for (const r of rows || []) removeBody(r); }

const ownerKey = (o) => `${o.type}:${o.id}`;
function notifyOwner(owner, d) {
  try {
    if (owner.type === 'feature') d.onChange(owner.id);
    else if (owner.scopeType) d.onBriefChange(owner.scopeType, owner.scopeKey);
  } catch (e) { console.error('requirements: a file frame failed:', errText(e)); }
}

export function ownAttachment(owner, id) {
  const row = typeof id === 'string' && REQ_ATT_ID_RE.test(id) ? getAttachment(id) : null;
  if (!row || row.ownerType !== owner.type || row.ownerId !== Number(owner.id)) throw new RequirementsError('NOT_FOUND', 'file not found');
  return row;
}

const queue = [];
const running = new Map();
const waiters = new Map();
const laneOf = (kind) => (kind === 'download' ? 'download' : 'read');
const LANE_LIMIT = Object.freeze({ read: MAX_READ_JOBS, download: MAX_DOWNLOAD_JOBS });
const runningIn = (lane) => [...running.values()].filter((e) => laneOf(e.kind) === lane).length;

const pendingFor = (key) => queue.some((e) => ownerKey(e.owner) === key) || [...running.values()].some((e) => ownerKey(e.owner) === key);
export const isReading = (id) => queue.some((e) => e.id === id && e.kind === 'read') || running.get(id)?.kind === 'read';
export const isAsking = (id) => queue.some((e) => e.id === id && e.kind === 'ask') || running.get(id)?.kind === 'ask';
export function askingQuestion(id) {
  const r = running.get(id);
  if (r && r.kind === 'ask') return r.question;
  const q = queue.find((e) => e.id === id && e.kind === 'ask');
  return q ? q.question : null;
}
export const isDownloading = (id) => queue.some((e) => e.id === id && e.kind === 'download') || running.get(id)?.kind === 'download';
export const filesPending = (owner) => pendingFor(ownerKey(owner));

export function readsSettled(owner) {
  const key = ownerKey(owner);
  if (!pendingFor(key)) return Promise.resolve();
  return new Promise((resolve) => { waiters.set(key, [...(waiters.get(key) || []), resolve]); });
}
function release(key) {
  if (pendingFor(key)) return false;
  for (const resolve of waiters.get(key) || []) resolve();
  waiters.delete(key);
  return true;
}

function enqueue(e) { queue.push(e); pump(); }
export function queueDownloads(owner, ids, { by = null } = {}, deps = {}) {
  const d = { ...DEFAULTS, ...deps };
  for (const id of ids || []) if (!isDownloading(id)) queue.push({ id, name: null, owner, kind: 'download', by, d });
  pump();
}
export function redownload(owner, row, { by = null } = {}, deps = {}) {
  const out = updateAttachment(row.id, { status: 'downloading', error: null }, { by });
  queueDownloads(owner, [row.id], { by }, deps);
  return out;
}
async function runDownloadJob(e) {
  if (!(await runDownload(e)) || e.cancelled) return;
  const row = getAttachment(e.id);
  if (row) queue.push({ id: row.id, name: row.name, owner: e.owner, kind: 'read', by: e.by, d: e.d });
}
const runJob = (e) => (e.kind === 'ask' ? runAsk(e) : e.kind === 'download' ? runDownloadJob(e) : runRead(e));
function pump() {
  for (;;) {
    // Why: A second job on a busy file would end its entry in `running`, and a round would not wait for the read.
    const i = queue.findIndex((e) => !running.has(e.id) && runningIn(laneOf(e.kind)) < LANE_LIMIT[laneOf(e.kind)]);
    if (i < 0) return;
    const [e] = queue.splice(i, 1);
    e.ctrl = new AbortController();
    running.set(e.id, e);
    void (async () => {
      try { await runJob(e); } catch (err) {
        console.error(`requirements: a file job (${e.kind}) failed:`, e.kind === 'download' ? errText(err).split(/\r?\n/)[0].slice(0, 200) : errText(err));
      }
      finally { running.delete(e.id); settle(e); pump(); }
    })();
  }
}
function settle(e) {
  notifyOwner(e.owner, e.d);
  if (release(ownerKey(e.owner)) && e.owner.type === 'feature') maybeFollowUpFiles(e.owner.id, e.d);
}

export function stopJobs(ids) {
  const set = new Set(ids);
  for (let i = queue.length - 1; i >= 0; i -= 1) if (set.has(queue[i].id)) queue.splice(i, 1);
  for (const id of set) { const j = running.get(id); if (j) { j.cancelled = true; j.ctrl.abort(); } }
}

function bookWrites(e, costUsd, model, action, row, via = {}) {
  const extra = via.costKind === undefined ? null : { engine: via.engine, step: 'read', costKind: via.costKind, inputTokens: via.inputTokens, outputTokens: via.outputTokens };
  const book = bookable(costUsd, extra);
  const cols = ledgerExtra(extra);
  if (e.owner.type === 'feature') {
    const turnId = appendTurn(e.owner.id, { kind: 'file', payload: { action, id: e.id, name: row ? row.name : e.name },
      model: model || null, costUsd: costUsd > 0 ? costUsd : null, engine: via.engine || null, notices: via.notices || null }, { by: e.by });
    if (!book) return;
    if (costUsd > 0) {
      addFeatureCost(e.owner.id, costUsd);
      if (row) addAttachmentCost(row.id, costUsd);
    }
    recordRequirementsCostDelta({ featureSeq: e.owner.id, turnId, attachmentId: e.id, amountUsd: costUsd, model: model || null, ...cols });
    return;
  }
  if (!book) return;
  if (costUsd > 0 && row) addAttachmentCost(row.id, costUsd);
  recordRequirementsCostDelta({ briefId: e.owner.id, attachmentId: e.id, amountUsd: costUsd, model: model || null, ...cols });
}

async function promptContext(owner, d) {
  if (owner.type === 'feature') {
    const f = getFeature(owner.id);
    return { feature: { title: f ? f.title : '', description: f ? f.description : '' } };
  }
  let name = owner.scopeKey || '';
  try {
    if (owner.scopeType === 'project') name = ((await d.listProjects()).find((p) => p && p.key === owner.scopeKey) || {}).name || name;
    else { const ws = await d.workspaceTarget(owner.scopeKey); if (ws && ws.name) name = ws.name; }
  } catch {}
  return { scopeName: name };
}

function guardCovered(r) {
  if (!Array.isArray(r.readGuardDecisions)) return false;
  const events = Array.isArray(r.events) ? r.events : [];
  const results = events.filter((x) => x && x.type === 'result');
  if (!results.length) return false;
  const turns = results.filter((x) => Number.isFinite(x.numTurns)).map((x) => x.numTurns);
  if (Math.max(0, ...turns) > 1 && toolCalls(events).length === 0) return false;
  return guardDecisionsCover(events, r.readGuardDecisions);
}
const inlineClean = (r) => toolCalls(Array.isArray(r.events) ? r.events : []).length === 0;
const unchecked = (costUsd, r = {}) => Object.assign(new Error(UNCHECKED), { code: 'UNCHECKED', costUsd, costKind: r.costKind, inputTokens: r.inputTokens, outputTokens: r.outputTokens });

async function readerOf(e, d) {
  const o = e.owner;
  if (o.type === 'feature') return featureModel(getFeature(o.id) || { model: null }, d);
  const b = getBriefById(o.id);
  if (b && b.madeAt) {
    if (!b.engine) return featureModel({ model: null }, d);
    if (b.engine === 'claude') {
      const pair = await featureModel({ model: null }, d);
      return b.model ? { ...pair, model: b.model } : pair;
    }
    if (b.model) return featureModel({ model: { engine: b.engine, model: b.model, effort: null } }, d);
    return { ...(await engineDefault(b.engine, dd(d))), notice: null };
  }
  return briefScopeDefault(o, b, d);
}

async function briefScopeDefault(o, b, d) {
  const scope = scopeOf({ scopeType: o.scopeType || (b && b.scopeType), scopeKey: o.scopeKey || (b && b.scopeKey) });
  return { ...(await briefDefault(scope, d)).choice, notice: null };
}

async function readerEngine(e, d) {
  const o = e.owner;
  if (o.type === 'feature') return (getFeature(o.id)?.model?.engine) || 'claude';
  const b = getBriefById(o.id);
  if (b && b.madeAt) return b.engine || 'claude';
  return (await briefScopeDefault(o, b, d)).engine || 'claude';
}

async function mockSkip(e, row) {
  const engine = await readerEngine(e, e.d);
  if (engine !== 'claude' && !(row.kind === 'text' && row.bytes <= REQ_ATTACH_LIMITS.inlineBytes)) {
    throw Object.assign(new Error(skipWords(row, engine)), { code: 'SKIPPED_ENGINE', costUsd: 0, engine });
  }
}

const skipWords = (row, engine) => (row.kind === 'text'
  ? `${row.name} skipped: it is too large for ${engineLabel(engine)}.`
  : `${row.name} skipped: ${engineLabel(engine)} gets files as text only.`);

async function readCall(e, row, { question = null } = {}) {
  const d = e.d;
  const im = await readerOf(e, d);
  const model = im.model || null;
  const engine = im.engine || 'claude';
  const notices = im.notice ? [im.notice] : [];
  const inline = row.kind === 'text' && row.bytes <= REQ_ATTACH_LIMITS.inlineBytes;
  let dir = null;
  try {
    if (engine !== 'claude' && !inline) throw Object.assign(new Error(skipWords(row, engine)), { code: 'SKIPPED_ENGINE', costUsd: 0 });
    const text = row.kind === 'text' ? redactAskText(readFileSync(attachmentFile(row), 'utf8')) : null;
    let path = null;
    if (!inline) {
      dir = join(readBase(), `att-read-${randomBytes(4).toString('hex')}`);
      mkdirSync(dir, { mode: DIR_MODE });
      path = join(dir, `${row.id}${extensionForAttachment(row.kind, row.mime, row.name)}`);
      if (text != null) writeFileSync(path, text, { encoding: 'utf8', mode: FILE_MODE });
      else { copyFileSync(attachmentFile(row), path); chmodSync(path, FILE_MODE); }
    }
    const framing = { ...(await promptContext(e.owner, d)), file: row, text: inline ? text : null, dir, path };
    const prompt = question != null ? buildAskPrompt({ ...framing, summary: row.summary, question }) : buildReadPrompt(framing);
    const deny = { deny: [...REQUIREMENTS_READ_DENY_RULES] };
    const call = inline ? { kind: 'round', cwd: readBase(), prompt, tools: [], permissionRules: deny, noSessionPersistence: true }
      : { kind: 'look', cwd: dir, prompt, tools: ['Read'], allowedTools: [readRule(path)], maxTurns: READ_MAX_TURNS, permissionRules: deny, readGuard: path,
        noSessionPersistence: true };
    const r = await callModel(d, { ...call, model: model || undefined, engine, ...(im.effort ? { effort: im.effort } : {}),
      systemPrompt: ATTACHMENT_SYSTEM_PROMPT, timeoutMs: d.readTimeoutMs, signal: e.ctrl.signal });
    const costUsd = Number(r.costUsd) || 0;
    if (inline ? !inlineClean(r) : !guardCovered(r)) throw unchecked(costUsd, r);
    for (const n of r.notices || []) if (!notices.includes(n)) notices.push(n);
    return { text: r.text, costUsd, model, engine, notices, costKind: r.costKind, inputTokens: r.inputTokens, outputTokens: r.outputTokens };
  } catch (err) {
    const out = err instanceof Error ? err : new Error(String(err));
    throw Object.assign(out, { model, engine, notices: out.notices || notices });
  } finally {
    if (dir) { try { rmSync(dir, { recursive: true, force: true }); } catch (x) { console.error('requirements: could not remove a read folder:', errText(x)); } }
  }
}

function failureOf(err) {
  if (err instanceof RoundError) return { code: 'BAD_REPLY', message: `Worca's reply could not be read (${errText(err)}).` };
  if (err && err.code === 'UNCHECKED') return { code: 'UNCHECKED', message: UNCHECKED };
  if (err && err.code === 'TIMEOUT') return { code: 'TIMEOUT', message: errText(err) };
  if (err && (err.code === 'SKIPPED_ENGINE' || err.code === 'NOT_READY' || err.code === 'NOT_OFFERED')) return { code: err.code, message: errText(err) };
  const fs = !!err && (typeof err.syscall === 'string' || FS_CODES.has(err.code));
  return { code: 'FAILED', message: fs ? STORED_FILE : TRY_AGAIN };
}

async function runRead(e) {
  await null;
  const row = getAttachment(e.id);
  if (!row || row.status !== 'reading') return;
  if (isGenericBinary(row)) { finishRead(e, { summary: genericSummary(row.name), costUsd: 0, model: null }); return; }
  const d = e.d;
  let cost = 0;
  let model = null;
  try {
    const b = d.budget();
    if (b && b.blocked) { updateAttachment(row.id, { status: 'unread-budget' }); return; }
    if (d.mockEnabled()) {
      const ms = Number(process.env.WORCA_MOCK_READ_MS) || 0;
      if (ms > 0) await new Promise((r) => setTimeout(r, ms));
      await mockSkip(e, row);
      finishRead(e, { summary: mockSummary(row.name), costUsd: 0, model: null });
      return;
    }
    const r = await readCall(e, row);
    cost = r.costUsd;
    model = r.model;
    if (e.cancelled) { tx(() => bookWrites(e, cost, model, 'read', null, { engine: r.engine, notices: r.notices, costKind: r.costKind, inputTokens: r.inputTokens, outputTokens: r.outputTokens })); return; }
    finishRead(e, { summary: normalizeSummary(r.text), costUsd: cost, model, engine: r.engine, notices: r.notices, costKind: r.costKind, inputTokens: r.inputTokens, outputTokens: r.outputTokens });
  } catch (err) {
    cost = cost || Number(err?.costUsd) || 0;
    model = model || err?.model || null;
    const now = getAttachment(e.id);
    const failure = failureOf(err);
    if (failure.code === 'FAILED') console.error(`requirements: reading file ${e.id} failed:`, errText(err));
    tx(() => {
      if (now && !e.cancelled) updateAttachment(now.id, { status: 'failed', error: { ...failure, at: iso() } });
      bookWrites(e, cost, model, 'read', e.cancelled ? null : now, { engine: err?.engine, notices: err?.notices, costKind: err?.costKind, inputTokens: err?.inputTokens, outputTokens: err?.outputTokens });
    });
  }
}

function finishRead(e, { summary, costUsd, model, engine = null, notices = null, costKind, inputTokens, outputTokens }) {
  const row = getAttachment(e.id);
  const at = iso();
  tx(() => {
    if (row) {
      const patch = { status: 'done', error: null, readCostUsd: costUsd > 0 ? costUsd : null, readModel: model, readAt: at, ...(engine ? { readEngine: engine } : {}) };
      if (row.summaryEdited) patch.history = pushHistory(row.history, { at, by: null, reason: 'read', name: row.name, sha256: row.sha256, summary, edited: false, asks: [] });
      else patch.summary = summary;
      updateAttachment(row.id, patch);
    }
    bookWrites(e, costUsd, model, 'read', row, { engine, notices, costKind, inputTokens, outputTokens });
  });
}

async function runAsk(e) {
  await null;
  const row = getAttachment(e.id);
  if (!row) return;
  const d = e.d;
  let cost = 0;
  let model = null;
  try {
    const b = d.budget();
    if (b && b.blocked) { failAsk(e, { code: 'BUDGET', message: budgetMessage(b) }, 0, null, { book: false }); return; }
    if (d.mockEnabled()) {
      const ms = Number(process.env.WORCA_MOCK_READ_MS) || 0;
      if (ms > 0) await new Promise((r) => setTimeout(r, ms));
      if (e.cancelled) return;
      await mockSkip(e, row);
      finishAsk(e, { answer: mockAnswer(e.question), costUsd: 0, model: null });
      return;
    }
    const r = await readCall(e, row, { question: e.question });
    cost = r.costUsd;
    model = r.model;
    if (e.cancelled) { tx(() => bookWrites(e, cost, model, 'asked', null, { engine: r.engine, notices: r.notices, costKind: r.costKind, inputTokens: r.inputTokens, outputTokens: r.outputTokens })); return; }
    finishAsk(e, { answer: normalizeAnswer(r.text), costUsd: cost, model, engine: r.engine, notices: r.notices, costKind: r.costKind, inputTokens: r.inputTokens, outputTokens: r.outputTokens });
  } catch (err) {
    const failure = failureOf(err);
    if (failure.code === 'FAILED') console.error(`requirements: asking about file ${e.id} failed:`, errText(err));
    failAsk(e, failure, cost || Number(err?.costUsd) || 0, model || err?.model || null, { via: { engine: err?.engine, notices: err?.notices, costKind: err?.costKind, inputTokens: err?.inputTokens, outputTokens: err?.outputTokens } });
  }
}

const askError = (row) => !row.error || row.error.job === 'ask';

function failAsk(e, failure, costUsd, model, { book = true, via = {} } = {}) {
  tx(() => {
    const now = e.cancelled ? null : getAttachment(e.id);
    if (now && askError(now)) updateAttachment(now.id, { error: { ...failure, at: iso(), job: 'ask', question: e.question } });
    if (book) bookWrites(e, costUsd, model, 'asked', now, via);
  });
}

function finishAsk(e, { answer, costUsd, model, engine = null, notices = null, costKind, inputTokens, outputTokens }) {
  tx(() => {
    const row = getAttachment(e.id);
    if (row) {
      updateAttachment(row.id, { ...(row.error && askError(row) ? { error: null } : {}),
        asks: [...row.asks, { question: e.question, answer, by: e.by, at: iso(), costUsd }] });
    }
    bookWrites(e, costUsd, model, 'asked', row, { engine, notices, costKind, inputTokens, outputTokens });
  });
}

export function addAttachments(owner, files, { by = null, from = null } = {}, deps = {}) {
  const d = { ...DEFAULTS, ...deps };
  const planned = checkNewFiles(owner.type, listAttachments(owner.type, owner.id), files).map((f) => ({ ...f, id: mintAttachmentId() }));
  mkdirSync(attachmentsDir(), { recursive: true, mode: DIR_MODE });
  const rows = [];
  try {
    for (const p of planned) {
      let row;
      try {
        d.writeBody(attachmentFile(p), p.data, { mode: FILE_MODE });
        row = tx(() => {
          const r = insertAttachment({ id: p.id, ownerType: owner.type, ownerId: owner.id, name: p.name, kind: p.kind, mime: p.mime,
            bytes: p.bytes, sha256: p.sha256 }, { by });
          if (owner.type === 'feature') appendTurn(owner.id, { kind: 'file', payload: { action: 'added', id: p.id, name: p.name, ...(from ? { from } : {}) } }, { by });
          return r;
        });
      } catch (err) { removeBody(p); throw err; }
      rows.push(row);
      enqueue({ id: row.id, name: row.name, owner, kind: 'read', by, d });
    }
  } finally {
    if (rows.length) notifyOwner(owner, d);
  }
  return rows;
}

export function removeAttachment(owner, id, { by = null } = {}, deps = {}) {
  const d = { ...DEFAULTS, ...deps };
  const row = ownAttachment(owner, id);
  stopJobs([row.id]);
  tx(() => {
    deleteAttachmentRow(row.id);
    if (owner.type === 'feature') appendTurn(owner.id, { kind: 'file', payload: { action: 'removed', id: row.id, name: row.name } }, { by });
  });
  // Why: The body goes after the row commits: a failed delete must not leave a file without its body.
  removeBody(row);
  if (release(ownerKey(owner)) && owner.type === 'feature') maybeFollowUpFiles(owner.id, d);
  notifyOwner(owner, d);
  return row;
}

export function editSummary(owner, id, summary, { by = null } = {}, deps = {}) {
  const d = { ...DEFAULTS, ...deps };
  const row = ownAttachment(owner, id);
  if (row.status === 'downloading' || isDownloading(row.id)) throw new RequirementsError('CONFLICT', gettingOf(row));
  if (row.status === 'reading' || isReading(row.id)) throw new RequirementsError('CONFLICT', READING);
  const text = clip(summary, REQ_ATTACH_LIMITS.summary);
  if (!text) throw new RequirementsError('BAD_REQUEST', 'What Worca took from it cannot be empty.');
  const out = tx(() => {
    if (owner.type === 'feature') appendTurn(owner.id, { kind: 'file', payload: { action: 'edited', id: row.id, name: row.name } }, { by });
    return updateAttachment(row.id, { summary: text, summaryEdited: true }, { by });
  });
  notifyOwner(owner, d);
  return out;
}

export function setSend(owner, id, on, { by = null } = {}, deps = {}) {
  const d = { ...DEFAULTS, ...deps };
  const row = ownAttachment(owner, id);
  const out = updateAttachment(row.id, { sendWithRun: !!on }, { by });
  notifyOwner(owner, d);
  return out;
}

const ASKING = 'Worca is already answering a question about this file.';
const STORE_FAILED = 'Worca could not store the new version. Replace it again.';
const READ_FIRST = 'Read it again first: Worca could not read this file.';
const storeFailed = (row) => row.status === 'failed' && row.error?.code === 'STORE_FAILED';
const budgetMessage = (b) => `The spending limit${b && b.totalLimitUsd != null ? ` of $${b.totalLimitUsd}` : ''} is reached for this period. Worca can read the file when the limit resets or is raised.`;
const gettingOf = (row) => `Worca is still getting this file from ${(row.fetch && row.fetch.tracker) || 'the tracker'}.`;
const CANNOT_USE = 'Worca cannot use this file. Remove it from the ⋯ menu.';
function notIdle(row) {
  if (row.status === 'downloading' || isDownloading(row.id)) throw new RequirementsError('CONFLICT', gettingOf(row));
  if (row.status === 'reading' || isReading(row.id)) throw new RequirementsError('CONFLICT', READING);
  if (isAsking(row.id)) throw new RequirementsError('CONFLICT', ASKING);
}

export function readAgain(owner, id, { by = null } = {}, deps = {}) {
  const d = { ...DEFAULTS, ...deps };
  const row = ownAttachment(owner, id);
  notIdle(row);
  if (storeFailed(row)) throw new RequirementsError('CONFLICT', STORE_FAILED);
  if (row.status === 'failed' && row.error && row.error.job === 'download') {
    if (row.error.code === 'REFUSED') throw new RequirementsError('CONFLICT', CANNOT_USE);
    const out = redownload(owner, row, { by }, d);
    notifyOwner(owner, d);
    return out;
  }
  const patch = { status: 'reading', error: null };
  if (row.summary) {
    patch.history = pushHistory(row.history, { at: iso(), by, reason: 'read-again', name: row.name, sha256: row.sha256, summary: row.summary,
      edited: row.summaryEdited, asks: [] });
  }
  if (row.summaryEdited) patch.summaryEdited = false;
  const out = updateAttachment(row.id, patch, { by });
  enqueue({ id: row.id, name: row.name, owner, kind: 'read', by, d });
  notifyOwner(owner, d);
  return out;
}

export function askAttachment(owner, id, question, { by = null } = {}, deps = {}) {
  const d = { ...DEFAULTS, ...deps };
  const row = ownAttachment(owner, id);
  if (isGenericBinary(row)) throw new RequirementsError('CONFLICT', "Worca can't read this kind of file, so it can't answer questions about it.");
  const q = typeof question === 'string' ? question.trim().replace(/\s+/g, ' ') : '';
  if (!q || q.length > REQ_ATTACH_LIMITS.question) throw new RequirementsError('BAD_REQUEST', `the question must be 1 to ${REQ_ATTACH_LIMITS.question} characters`);
  notIdle(row);
  if (storeFailed(row)) throw new RequirementsError('CONFLICT', STORE_FAILED);
  if (row.status === 'failed' && !(row.error && row.error.job === 'ask')) throw new RequirementsError('CONFLICT', READ_FIRST);
  if (row.asks.length >= REQ_ATTACH_LIMITS.asks) throw new RequirementsError('CONFLICT', `This file has ${REQ_ATTACH_LIMITS.asks} answers already.`);
  let b;
  try { b = d.budget(); } catch (err) {
    console.error(`requirements: the budget check for an ask about file ${row.id} failed:`, errText(err));
    const out = updateAttachment(row.id, { error: { code: 'FAILED', message: TRY_AGAIN, at: iso(), job: 'ask', question: q } }, { by });
    notifyOwner(owner, d);
    return out;
  }
  if (b && b.blocked) throw new RequirementsError('BUDGET', budgetMessage(b));
  enqueue({ id: row.id, name: row.name, owner, kind: 'ask', question: q, by, d });
  notifyOwner(owner, d);
  return row;
}

// Why: Windows refuses a rename onto a file another reader holds open, so a copy is the second try.
function storeBody(temp, target, id, d) {
  try { d.renameBody(temp, target); return true; } catch {}
  try {
    d.copyBody(temp, target);
    return true;
  } catch (err) {
    console.error(`requirements: could not store the new version of file ${id}:`, errText(err));
  } finally {
    try { rmSync(temp, { force: true }); } catch (x) { console.error('requirements: could not remove a temp body:', errText(x)); }
  }
  try { rmSync(target, { force: true }); } catch (x) { console.error(`requirements: could not remove the stale body of file ${id}:`, errText(x)); }
  try { updateAttachment(id, { status: 'failed', error: { code: 'STORE_FAILED', message: STORE_FAILED, at: iso() } }); } catch (x) {
    console.error('requirements: could not mark a replaced file failed:', errText(x));
  }
  return false;
}

export function replaceAttachment(owner, id, upload, { keepSummary = false, by = null } = {}, deps = {}) {
  const d = { ...DEFAULTS, ...deps };
  const row = ownAttachment(owner, id);
  notIdle(row);
  if (upload && upload.sha256 === row.sha256 && !storeFailed(row)) throw new RequirementsError('CONFLICT', `This is the same version as ${row.name}.`);
  const [next] = checkNewFiles(owner.type, listAttachments(owner.type, owner.id).filter((r) => r.id !== row.id), [upload]);
  const keep = !!keepSummary && row.summaryEdited;
  const history = pushHistory(row.history, { at: iso(), by, reason: 'replaced', name: row.name, sha256: row.sha256,
    summary: row.summary, edited: row.summaryEdited, asks: row.asks });
  const oldFile = attachmentFile(row);
  const newFile = attachmentFile({ id: row.id, kind: next.kind, mime: next.mime, name: next.name });
  mkdirSync(attachmentsDir(), { recursive: true, mode: DIR_MODE });
  const temp = `${newFile}.tmp-${randomBytes(4).toString('hex')}`;
  let out;
  try {
    writeFileSync(temp, next.data, { mode: FILE_MODE });
    out = tx(() => updateAttachment(row.id, { name: next.name, kind: next.kind, mime: next.mime, bytes: next.bytes, sha256: next.sha256,
        status: 'reading', error: null, summary: keep ? row.summary : '', summaryEdited: keep, asks: [], history,
        readCostUsd: null, readModel: null, readAt: null }, { by }));
  } catch (err) {
    try { rmSync(temp, { force: true }); } catch (x) { console.error('requirements: could not remove a temp body:', errText(x)); }
    throw err;
  }
  const stored = storeBody(temp, newFile, row.id, d);
  if (newFile !== oldFile) { try { rmSync(oldFile, { force: true }); } catch (x) { console.error('requirements: could not remove an old body:', errText(x)); } }
  if (stored) {
    if (owner.type === 'feature') {
      // Why: If this threw, the new version would stay `reading` with no read queued.
      try { appendTurn(owner.id, { kind: 'file', payload: { action: 'replaced', id: row.id, name: next.name, before: row.name } }, { by }); } catch (x) {
        console.error(`requirements: could not record the replace of file ${row.id}:`, errText(x));
      }
    }
    enqueue({ id: row.id, name: next.name, owner, kind: 'read', by, d });
  }
  notifyOwner(owner, d);
  return stored ? out : getAttachment(row.id);
}

export function queueUnread(seq, deps = {}) {
  const d = { ...DEFAULTS, ...deps };
  const f = getFeature(seq);
  if (!f) return 0;
  const brief = usableBrief(f.scopeType, f.scopeKey);
  const groups = [[{ type: 'feature', id: f.seq }, listAttachments('feature', f.seq)]];
  if (brief) groups.push([{ type: 'brief', id: brief.id, scopeType: brief.scopeType, scopeKey: brief.scopeKey }, listAttachments('brief', brief.id)]);
  const waiting = groups.flatMap(([owner, rows]) => rows.filter((r) => r.status === 'unread-budget' && !isReading(r.id)).map((r) => [owner, r]));
  if (!waiting.length) return 0;
  const b = d.budget();
  if (b && b.blocked) return 0;
  for (const [owner, r] of waiting) {
    updateAttachment(r.id, { status: 'reading' });
    enqueue({ id: r.id, name: r.name, owner, kind: 'read', by: null, d });
  }
  return waiting.length;
}

export function queueSkippedReads(seq, engine, deps = {}) {
  const d = { ...DEFAULTS, ...deps };
  const owner = { type: 'feature', id: Number(seq) };
  const canRead = (r) => !engine || engine === 'claude' || (r.kind === 'text' && r.bytes <= REQ_ATTACH_LIMITS.inlineBytes);
  const rows = listAttachments('feature', Number(seq)).filter((r) => r.status === 'failed' && r.error && r.error.code === 'SKIPPED_ENGINE'
    && !isReading(r.id) && canRead(r));
  for (const r of rows) {
    updateAttachment(r.id, { status: 'reading', error: null });
    enqueue({ id: r.id, name: r.name, owner, kind: 'read', by: null, d });
  }
  if (rows.length) notifyOwner(owner, d);
  return rows.length;
}

export function bodyUsable(row) {
  if (!row || storeFailed(row)) return false;
  try { const st = statSync(attachmentFile(row)); return st.isFile() && st.size === row.bytes; } catch { return false; }
}

export function runFiles(f) {
  const brief = usableBrief(f.scopeType, f.scopeKey);
  const pick = (rows, from) => rows.filter((r) => r.sendWithRun).map((r) => ({ id: r.id, name: r.name, sha256: r.sha256, from,
    path: attachmentFile(r), bytes: r.bytes, row: r }));
  return [...pick(listAttachments('feature', f.seq), 'feature'), ...(brief ? pick(listAttachments('brief', brief.id), 'brief') : [])];
}

export function unsendableRunFile(list) {
  return (list || []).find((x) => !bodyUsable(x.row)) || null;
}

const sha256OfFile = (path) => new Promise((resolve, reject) => {
  const h = createHash('sha256');
  createReadStream(path).on('error', reject).on('data', (c) => h.update(c)).on('end', () => resolve(h.digest('hex')));
});

export const cannotGoWithRun = (name) => `${name} cannot go with the run: Worca could not open the stored file. Replace it, or leave it out of the run.`;

const sourceIntact = async (path, sha256) => { try { return (await sha256OfFile(path)) === sha256; } catch { return false; } };

function rowAsChosen(f) {
  if (!f.id || !f.sha256) return false;
  try { const row = getAttachment(f.id); return !!row && row.sha256 === f.sha256; } catch { return false; }
}

export async function withStagedRunFiles(runId, list, start, { base = tmpdir() } = {}) {
  const dir = join(base, `orchestrator-extras-${runId}`);
  const drop = () => rm(dir, { recursive: true, force: true }).catch((e) => console.error(`requirements: could not remove the staged files of run ${runId}:`, errText(e)));
  try { await mkdir(dir, { recursive: true, mode: DIR_MODE }); } catch (err) {
    console.error(`requirements: could not stage the files of run ${runId}:`, errText(err));
    await drop();
    return { status: 500, body: { error: 'Worca could not finish that. Try again.' } };
  }
  const taken = [];
  const paths = [];
  for (const f of list) {
    let dest;
    try {
      for (let tries = 0; ; tries += 1) {
        const name = uniqueStagedName(stagedName(f.name), taken);
        taken.push(name);
        dest = join(dir, name);
        try {
          await copyFile(f.path, dest, fsConstants.COPYFILE_EXCL);
          break;
        } catch (err) { if (!(err && err.code === 'EEXIST') || tries >= 20) throw err; }
      }
      if (f.sha256 && (await sha256OfFile(dest)) !== f.sha256) throw new Error('the copy is not the version the start chose');
    } catch (err) {
      console.error(`requirements: a file of run ${runId} could not be staged:`, errText(err));
      await drop();
      const shown = displayName(f.name);
      if (!rowAsChosen(f)) return { status: 409, body: { error: `${shown} could not be sent with the run: it changed while the run started. Try again.` } };
      if (await sourceIntact(f.path, f.sha256)) return { status: 500, body: { error: 'Worca could not finish that. Try again.' } };
      return { status: 409, body: { error: cannotGoWithRun(shown) } };
    }
    paths.push(dest);
  }
  let out;
  try { out = await start(paths, { drop }); } catch (err) { await drop(); throw err; }
  const status = Number(out && out.status);
  if (!(status >= 200 && status <= 299)) await drop();
  return out;
}

export function promptFiles(f) {
  const rows = listAttachments('feature', f.seq);
  const brief = usableBrief(f.scopeType, f.scopeKey);
  const docs = brief ? listAttachments('brief', brief.id) : [];
  const origins = fileOrigins(listTurns(f.seq));
  const readText = (r) => {
    let t;
    try { t = redactAskText(readFileSync(attachmentFile(r), 'utf8')); } catch { return null; }
    const from = origins.get(r.id);
    return from ? fenceTrackerText(t, from) : t;
  };
  const texts = selectInlineAttachments(rows, readText);
  return { rows, docs, attachments: rows.length ? renderAttachmentsForPrompt(rows, { texts }) : null,
    documents: docs.length ? renderDocumentsForPrompt(docs) : '', sources: sourceNames(rows, docs),
    carried: rows.filter((r) => hasText(r) || texts.has(r.id)).map((r) => r.id) };
}

export function recoverAttachmentReads() {
  let n = 0;
  for (const r of listReadingAttachments()) {
    if (isReading(r.id)) continue;
    updateAttachment(r.id, { status: 'failed', error: { code: 'INTERRUPTED', message: 'Worca restarted before it finished reading this file.', at: iso() } });
    n += 1;
  }
  for (const r of listDownloadingAttachments()) {
    if (isDownloading(r.id)) continue;
    updateAttachment(r.id, { status: 'failed', error: downloadInterrupted(r) });
    n += 1;
  }
  return n;
}

export function sweepReadFolders(base = join(worcaHome(), 'tmp', 'requirements'), { olderThanMs = 60 * 60 * 1000, now = Date.now() } = {}) {
  const out = { removed: [], failed: [] };
  let names = [];
  try { names = readdirSync(base); } catch { return out; }
  for (const n of names) {
    if (!/^att-(?:read|get)-[0-9a-f]{8}$/.test(n)) continue;
    const p = join(base, n);
    try {
      if (now - statSync(p).mtimeMs < olderThanMs) continue;
      rmSync(p, { recursive: true, force: true });
      out.removed.push(p);
    } catch { out.failed.push(p); }
  }
  return out;
}

export function sweepTempBodies(dir = attachmentsDir(), { olderThanMs = 60 * 60 * 1000, now = Date.now() } = {}) {
  const out = { removed: [], failed: [] };
  let names = [];
  try { names = readdirSync(dir); } catch { return out; }
  for (const n of names) {
    if (!/^ratt_[0-9a-f]{12}\.[a-z0-9]+\.tmp-[0-9a-f]{8}$/.test(n)) continue;
    const p = join(dir, n);
    try {
      if (now - statSync(p).mtimeMs < olderThanMs) continue;
      rmSync(p, { force: true });
      out.removed.push(p);
    } catch { out.failed.push(p); }
  }
  return out;
}

export function readEstimate(kind) {
  const c = recentReadCosts(kind, 10).filter(Number.isFinite).sort((a, b) => a - b);
  if (!c.length) return null;
  const m = c.length >> 1;
  return Math.round((c.length % 2 ? c[m] : (c[m - 1] + c[m]) / 2) * 100) / 100;
}

export const readEstimates = () => ({ text: readEstimate('text'), image: readEstimate('image'), binary: readEstimate('binary') });

export function fileView(row, { spec = null, href, doc = false, estimates = null, from = null } = {}) {
  return {
    id: row.id, name: row.name, kind: row.kind, mime: row.mime, bytes: row.bytes, status: row.status, error: row.error,
    summary: row.summary, summaryEdited: row.summaryEdited, asks: row.asks, history: row.history,
    [doc ? 'sendWithEveryRun' : 'sendWithRun']: row.sendWithRun, costUsd: row.costUsd, readAt: row.readAt, readModel: row.readModel,
    estimateUsd: isGenericBinary(row) ? 0 : estimates ? (estimates[row.kind] ?? null) : readEstimate(row.kind), mentions: spec ? mentions(spec, row.name) : [], href,
    asking: askingQuestion(row.id),
    from, fetched: !!row.fetch,
    sendable: bodyUsable(row),
  };
}
