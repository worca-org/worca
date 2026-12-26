import { existsSync, readFileSync } from 'node:fs';
import { requireFlag, flagEnabled } from '../flags.mjs';
import { validateAttachmentUploads } from '../attachment-upload.mjs';
import { attachmentDisposition } from '../download-filename.mjs';
import { isGenericBinary } from '../../shared/artifact-kinds.mjs';
import { costLimitResetPeriod } from '../settings.mjs';
import { gitAvailable, GIT_MISSING } from '../git-available.mjs';
import { actorOf, resolveIdentity } from '../identity.mjs';
import { workspaceTarget } from '../ask/workflow-deps.mjs';
import { RequirementsError, SCOPE_TYPES, parseFeatureSeq } from './spec.mjs';
import { checkTarget, readinessTarget } from './target.mjs';
import {
  createFeature, requireFeature, listFeatures, listTurns, getContext, setContext, updateFeature, setEarlyStartReason, listStarts, latestStart,
  getBrief, usableBrief, listBriefs, setBriefSections, deleteBrief, briefUsers, listAttachments, countHelperMessages,
  unknownCostCount, featureCostRows, featureCostKindCounts,
} from './store.mjs';
import {
  sendMessage, retryMessage, stopHelper, acceptProposal, rejectProposal, askAgain, clearChat, isAnswering, helperView,
} from './helper.mjs';
import { REQ_ATTACH_LIMITS, REQ_ATT_ID_RE, reqUploadOptions, checkNewFiles, fileOrigins } from './attachments.mjs';
import {
  addAttachments, removeAttachment, editSummary, setSend, readAgain, askAttachment, replaceAttachment, ownAttachment, fileView, readEstimates,
  attachmentFile, removeOwnerBodies, stopJobs, runFiles, queueSkippedReads,
} from './attachment-job.mjs';
import { isStarting, STARTING_MESSAGE } from './starting.mjs';
import { startOrientation, submitAnswers, finishInterview, followUp, retry, isBusy, assertCapacity, interviewModel } from './interview.mjs';
import { listModels } from '../config.mjs';
import { stepEstimate } from '../helper-call/cost.mjs';
import { capabilities, notReadyWords, companyOf } from '../helper-call/profiles.mjs';
import { engineLabel, engineChoiceLabel } from '../../shared/engine-switch.mjs';
import { dd, featureModel, scopeOf, defaultChoice, briefDefault, recommendedModel, checkChoice, engineDefault, claudeReach } from './feature-model.mjs';
import { setFeatureModel } from './model-choice.mjs';
import { pendingRound } from './round.mjs';
import {
  updateHeader, setSection, releaseSection, addCriterion, editCriterion, removeCriterion, setAssumption, confirmOpenAssumptions, setArchived,
  revertToStart, addToBrief, editable,
} from './edits.mjs';
import { readiness, displayState, changedSince, unaskedRejections, unaskedFiles } from './ready.mjs';
import { startFeature, startView, REASON_MAX } from './start.mjs';
import { searchFeatures, resolveAttachments } from './attach.mjs';
import { checkNote, NOTE_MAX } from './note-check.mjs';
import { exportSetupView, exportOptions, saveSetup, previewExport, runExport, forgetLink, exportView } from './export.mjs';
import { importView, importOptions, searchTickets, previewImport, prepareImport, createImported } from './import.mjs';
import { warmTrackerProbe } from './trackers.mjs';
import { budgetStatus, requirementsWindowedSpendUsd } from '../cost-budget.mjs';
import { renderSpecMarkdown } from './markdown.mjs';
import { saveSpecToCheckout, specFileName } from './save.mjs';
import { assertBriefSection, parseSectionValue, renderBriefMarkdown, briefFileName, briefMatches } from './brief.mjs';
import { makeBrief, isBriefBusy, briefTarget, briefEstimate, briefStaleness } from './brief-job.mjs';

export const STATUS = Object.freeze({ BAD_REQUEST: 400, NOT_FOUND: 404, BUSY: 409, CONFLICT: 409, BUDGET: 409, NOT_READY: 409, TOO_LARGE: 413, TRACKER: 502, UNAVAILABLE: 503 });
const P = '/api/requirements';

export const REQUIREMENTS_ROUTES = Object.freeze([
  ['GET', `${P}/context/:scopeType/:scopeKey`], ['PUT', `${P}/context/:scopeType/:scopeKey`],
  ['GET', `${P}/brief/:scopeType/:scopeKey`], ['POST', `${P}/brief/:scopeType/:scopeKey`], ['DELETE', `${P}/brief/:scopeType/:scopeKey`],
  ['GET', `${P}/brief/:scopeType/:scopeKey/markdown`],
  ['PUT', `${P}/brief/:scopeType/:scopeKey/sections/:section`], ['DELETE', `${P}/brief/:scopeType/:scopeKey/sections/:section/edited`],
  ['POST', `${P}/brief/:scopeType/:scopeKey/documents`],
  ['GET', `${P}/brief/:scopeType/:scopeKey/documents/:attId`], ['PATCH', `${P}/brief/:scopeType/:scopeKey/documents/:attId`],
  ['DELETE', `${P}/brief/:scopeType/:scopeKey/documents/:attId`], ['POST', `${P}/brief/:scopeType/:scopeKey/documents/:attId/replace`],
  ['POST', `${P}/brief/:scopeType/:scopeKey/documents/:attId/ask`], ['POST', `${P}/brief/:scopeType/:scopeKey/documents/:attId/read-again`],
  ['GET', `${P}/export-setup/:scopeType/:scopeKey`], ['PUT', `${P}/export-setup/:scopeType/:scopeKey`],
  ['POST', `${P}/export-setup/:scopeType/:scopeKey/options`],
  ['GET', `${P}/import/:scopeType/:scopeKey`], ['POST', `${P}/import/:scopeType/:scopeKey/options`],
  ['POST', `${P}/import/:scopeType/:scopeKey/search`], ['POST', `${P}/import/:scopeType/:scopeKey/preview`],
  ['GET', P], ['POST', P],
  ['GET', `${P}/models`], ['GET', `${P}/estimates`],
  ['GET', `${P}/search`], ['POST', `${P}/attach/resolve`],
  ['GET', `${P}/:seq`], ['PATCH', `${P}/:seq`],
  ['POST', `${P}/:seq/answers`], ['POST', `${P}/:seq/finish`], ['POST', `${P}/:seq/retry`], ['POST', `${P}/:seq/look`],
  ['PUT', `${P}/:seq/spec/:section`], ['DELETE', `${P}/:seq/spec/:section/edited`],
  ['POST', `${P}/:seq/criteria`], ['PUT', `${P}/:seq/criteria/:id`], ['DELETE', `${P}/:seq/criteria/:id`],
  ['POST', `${P}/:seq/assumptions`], ['POST', `${P}/:seq/assumptions/:id`], ['POST', `${P}/:seq/follow-up`], ['POST', `${P}/:seq/brief-addition`],
  ['POST', `${P}/:seq/attachments`], ['GET', `${P}/:seq/attachments/:attId`], ['PATCH', `${P}/:seq/attachments/:attId`], ['DELETE', `${P}/:seq/attachments/:attId`],
  ['POST', `${P}/:seq/attachments/:attId/replace`], ['POST', `${P}/:seq/attachments/:attId/ask`], ['POST', `${P}/:seq/attachments/:attId/read-again`],
  ['POST', `${P}/:seq/archive`],
  ['PUT', `${P}/:seq/model`], ['GET', `${P}/:seq/costs`],
  ['GET', `${P}/:seq/markdown`], ['POST', `${P}/:seq/save`],
  ['POST', `${P}/:seq/start`], ['POST', `${P}/:seq/note-check`], ['PUT', `${P}/:seq/early-start-reason`], ['POST', `${P}/:seq/revert`],
  ['POST', `${P}/:seq/export/preview`], ['POST', `${P}/:seq/export`], ['DELETE', `${P}/:seq/export/link`],
  ['GET', `${P}/:seq/helper`], ['DELETE', `${P}/:seq/helper`], ['POST', `${P}/:seq/helper/messages`], ['POST', `${P}/:seq/helper/stop`],
  ['POST', `${P}/:seq/helper/retry`], ['POST', `${P}/:seq/helper/messages/:msgId/proposals/:n/accept`],
  ['POST', `${P}/:seq/helper/messages/:msgId/proposals/:n/reject`], ['POST', `${P}/:seq/helper/messages/:msgId/proposals/:n/ask-again`],
].map(([method, path]) => Object.freeze({ method, path })));

export const REQUIREMENTS_GIT_ROUTES = Object.freeze([`POST ${P}/brief/:scopeType/:scopeKey`, `POST ${P}/:seq/look`]);
const needsGit = (_req, res, next) => (gitAvailable() ? next() : res.status(409).json({ error: GIT_MISSING.message, code: GIT_MISSING.code }));

export const REQUIREMENTS_UPLOAD_ROUTES = Object.freeze([P, `${P}/:seq/attachments`, `${P}/:seq/attachments/:attId/replace`,
  `${P}/brief/:scopeType/:scopeKey/documents`, `${P}/brief/:scopeType/:scopeKey/documents/:attId/replace`]);
export const REQUIREMENTS_UPLOAD_JSON_LIMIT = Math.ceil(REQ_ATTACH_LIMITS.requestBytes * 4 / 3) + 1024 * 1024;

const SEARCH_LIMIT_MAX = 50;
const searchLimit = (v) => {
  const n = Number.parseInt(String(v ?? ''), 10);
  return Number.isFinite(n) ? Math.min(Math.max(n, 1), SEARCH_LIMIT_MAX) : SEARCH_LIMIT_MAX;
};
const queryText = (v) => (typeof v === 'string' ? v : '');

const briefPathOf = (scopeType, scopeKey) => `${P}/brief/${scopeType}/${encodeURIComponent(scopeKey)}`;

function uploadsOf(list, opts) {
  const v = validateAttachmentUploads(list, reqUploadOptions(opts));
  if (!v.ok) throw new RequirementsError(v.status === 413 ? 'TOO_LARGE' : 'BAD_REQUEST', v.error);
  return v.files;
}

function featureOwner(seq) {
  const f = editable(seq);
  if (isStarting(seq)) throw new RequirementsError('BUSY', STARTING_MESSAGE);
  return { type: 'feature', id: f.seq };
}

export const MAX_UPLOADS_IN_FLIGHT = 2;
const UPLOADS_BUSY = 'Try again in a moment.';
export function requirementsUploadSlots(max = MAX_UPLOADS_IN_FLIGHT) {
  let inFlight = 0;
  return (req, res, next) => {
    if (req.requirementsUploadSlot) return next();
    if (inFlight >= max) return res.status(409).json({ error: UPLOADS_BUSY });
    inFlight += 1;
    req.requirementsUploadSlot = true;
    let held = true;
    const free = () => { if (held) { held = false; inFlight -= 1; } };
    res.once('finish', free);
    res.once('close', free);
    return next();
  };
}
function briefOwner(scopeType, scopeKey) {
  const b = madeBrief(scopeType, scopeKey);
  return { type: 'brief', id: b.id, scopeType, scopeKey: b.scopeKey };
}
const attIdOf = (req) => {
  const id = String(req.params.attId || '');
  if (!REQ_ATT_ID_RE.test(id)) throw new RequirementsError('NOT_FOUND', 'file not found');
  return id;
};
const bool = (v, field) => {
  if (typeof v !== 'boolean') throw new RequirementsError('BAD_REQUEST', `${field} must be true or false`);
  return v;
};

const FILE_ROUTE_FAILED = 'Worca could not finish that. Try again.';
const MODELS_NOT_LOADED = 'The models could not be loaded. Try again.';
const STORED_FILE = 'Worca could not open the stored file. Remove it and attach it again.';
const fileRoute = (fn, copy = FILE_ROUTE_FAILED) => async (req, res) => {
  try { await fn(req, res); } catch (err) {
    if (err instanceof RequirementsError) throw err;
    console.error(`requirements: ${req.method} ${req.route ? req.route.path : 'a file route'} failed:`, err && err.message ? err.message : err);
    throw new Error(copy);
  }
};

function sendBody(req, res, row) {
  if (row.status === 'failed' && row.error && row.error.code === 'STORE_FAILED') throw new RequirementsError('NOT_FOUND', row.error.message);
  const file = attachmentFile(row);
  if (!existsSync(file)) throw new RequirementsError('NOT_FOUND', 'file not found');
  // Why: No await from the row to the body read: a replace in between sends new bytes under the old ETag.
  const etag = `"${row.sha256}"`;
  const fresh = req.headers['if-none-match'] === etag;
  const body = fresh ? null : readFileSync(file);
  const generic = isGenericBinary(row);
  res.set({ 'Content-Type': row.kind === 'text' ? 'text/plain; charset=utf-8' : row.mime, 'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': generic ? attachmentDisposition(row.name) : attachmentDisposition(row.name).replace(/^attachment;/, 'inline;'), 'Cache-Control': 'private, no-cache', ETag: etag });
  return fresh ? res.status(304).end() : res.send(body);
}

export function requirementsChangeNotifier(broadcast) {
  return (seq) => { if (flagEnabled('requirements')) broadcast({ type: 'requirements-changed', seq: Number(seq) }); };
}

export function requirementsBriefNotifier(broadcast) {
  return (scopeType, scopeKey) => {
    if (flagEnabled('requirements')) broadcast({ type: 'requirements-changed', brief: `${scopeType}:${scopeKey}` });
  };
}

const noSummary = () => null;

function featureBrief(f) {
  const b = usableBrief(f.scopeType, f.scopeKey);
  if (!b) return null;
  const m = briefMatches(b.sections, f);
  return { id: b.id, status: b.status, madeAt: b.madeAt, sources: b.sources, matches: m.names, matchesMore: m.more,
    lookAtCode: getContext(f.scopeType, f.scopeKey).lookAtCode };
}

const sentFiles = (start, f) => {
  const own = (list) => list.filter((x) => x.from === 'feature');
  return { filesBefore: own(start.files || []), filesNow: own(runFiles(f)) };
};

export async function featureView(seq, d = {}) {
  const f = requireFeature(seq);
  const turns = listTurns(seq);
  const last = turns.filter((t) => t.kind !== 'file' && t.kind !== 'export' && t.kind !== 'import').at(-1);
  const busy = isBusy(seq);
  const pending = f.status === 'your_turn' ? pendingRound(turns) : null;
  const files = listAttachments('feature', seq);
  const origins = fileOrigins(turns);
  const brief = usableBrief(f.scopeType, f.scopeKey);
  const docs = brief ? listAttachments('brief', brief.id) : [];
  const ready = readiness({ ...f, pending }, { turns, target: await targetFor(f), files });
  const rows = listStarts(seq);
  const runSummary = d.runSummary || noSummary;
  const starts = await Promise.all(rows.map(async (s, i) => ({ ...(await startView(s, runSummary)), ...(i === 0 ? { spec: s.spec } : {}) })));
  let im = null;
  try { im = (await featureModel(f, d)) || null; } catch { im = null; }
  const model = (im && im.model) || null;
  const listFn = d.listModels || listModels;
  const estimates = readEstimates();
  const ledger = featureCostRows(seq);
  await rememberLabels(listFn, [...turns.map(turnModel), ...ledger.map((r) => r.model)]);
  return {
    feature: { ...f, busy, pending, lastError: last && last.kind === 'error' ? last.payload.message : null,
      readiness: ready, state: displayState({ ...f, busy }, { ready, starts: rows }), unaskedRejections: unaskedRejections(f.spec, turns),
      starts, changedSinceStart: rows.length ? changedSince(rows[0].spec, f.spec, sentFiles(rows[0], f)) : [],
      brief: featureBrief(f), lookCostUsd: lookCostUsd(model, im && im.engine),
      model: f.model || (im ? { engine: im.engine, model: im.model, effort: im.effort ?? null, legacy: true } : null),
      modelLabel: im && im.model ? await labelOn(listFn, im.model, im.engine) : null,
      anyEstimated: ledger.some((r) => r.costKind === 'estimated'),
      unknownSteps: ledger.filter((r) => r.costKind === 'unknown').length,
      attachments: files.map((r) => fileView(r, { spec: f.spec, href: `${P}/${seq}/attachments/${r.id}`, estimates, from: origins.get(r.id) || null })),
      briefDocuments: docs.map((r) => fileView(r, { spec: f.spec, href: `${briefPathOf(f.scopeType, f.scopeKey)}/documents/${r.id}`, doc: true, estimates })),
      unaskedFiles: unaskedFiles(files, turns),
      interview: await interviewInfo(async () => im, listFn),
      resetPeriod: resetPeriod(),
      export: await exportView(f, turns, d),
      helper: { answering: isAnswering(seq), messages: countHelperMessages(seq) } },
    turns: turns.map((t) => ({ ...t, modelLabel: turnModel(t) ? labelOf(turnModel(t)) : null, costKind: costKindOf(ledger, (r) => r.turnId === t.id) })),
  };
}

const LABELS = new Map();
const turnModel = (t) => t.model || (t.kind === 'model' && t.payload && t.payload.model) || null;
async function rememberLabels(list, ids) {
  for (const id of new Set(ids.filter(Boolean))) {
    if (LABELS.has(id)) continue;
    const label = await modelLabelOf(list, id);
    if (label && label !== id) LABELS.set(id, label);
  }
}
const labelOf = (id) => LABELS.get(id) || id;
function costKindOf(rows, match) {
  const mine = rows.filter(match);
  if (!mine.length) return null;
  return mine.some((r) => r.costKind === 'unknown') ? 'unknown' : mine.some((r) => r.costKind === 'estimated') ? 'estimated' : 'billed';
}
function helperWithKinds(view, seq) {
  const ledger = featureCostRows(seq);
  return { ...view, messages: view.messages.map((m) => ({ ...m, modelLabel: m.model ? labelOf(m.model) : null,
    costKind: costKindOf(ledger, (r) => r.helperMessageId === m.id) })) };
}

async function summary(f, targetOf, runSummary) {
  const { spec, orientation, description, ...rest } = f;
  const busy = isBusy(f.seq);
  const turns = listTurns(f.seq);
  const pending = f.status === 'your_turn' ? pendingRound(turns) : null;
  const ready = readiness({ ...f, pending }, { turns, target: await targetOf(f), files: listAttachments('feature', f.seq) });
  const latest = latestStart(f.seq);
  const kinds = featureCostKindCounts(f.seq);
  return { ...rest, busy, state: displayState({ ...f, busy }, { ready, starts: latest ? [latest] : [] }), ready: ready.passed,
    unknownSteps: kinds.unknown, anyEstimated: kinds.estimated > 0,
    pendingCount: pending && Array.isArray(pending.questions) ? pending.questions.length : 0,
    openAssumptions: ((spec && spec.assumptions) || []).filter((a) => a.status === 'open').length,
    latestRun: latest ? (await startView(latest, runSummary)).run : null };
}

function lookCostUsd(model = null, engine = 'claude') {
  return stepEstimate({ engine: engine || 'claude', model, step: 'look' }).usd;
}

async function modelLabelOf(list, id) {
  if (!id) return null;
  try {
    const want = String(id).toLowerCase();
    const entry = (await list('')).find((m) => m && typeof m.id === 'string' && m.id.toLowerCase() === want);
    return (entry && entry.label) || id;
  } catch { return id; }
}
async function labelOn(list, model, engine) {
  return `${await modelLabelOf(list, model)} on ${engineLabel(engine)}`;
}

async function interviewInfo(resolve, list) {
  try {
    const im = await resolve();
    if (!im || !im.model) return null;
    return { model: im.model, label: await modelLabelOf(list, im.model), effort: im.effort ?? null, source: im.source,
      ...(im.engine ? { engine: im.engine } : {}) };
  } catch { return null; }
}

async function interviewDefault(scope, d, list) {
  try {
    const { choice, fallbackReason } = await defaultChoice(scope, d);
    if (!choice || !choice.model) return null;
    return { default: { engine: choice.engine, model: choice.model, label: await modelLabelOf(list, choice.model), effort: choice.effort ?? null },
      fallbackReason: fallbackReason || null };
  } catch { return null; }
}

const round4 = (n) => Math.round(n * 1e4) / 1e4;
const STEP_OF_TURN = Object.freeze({ orientation: 'look', round: 'round' });
const COST_STEPS = ['look', 'round', 'read', 'chat'];

async function costsView(seq, d) {
  requireFeature(seq);
  const list = d.listModels || listModels;
  const rows = featureCostRows(seq);
  const roundIds = listTurns(seq).filter((t) => t.kind === 'round').map((t) => t.id);
  await rememberLabels(list, rows.map((r) => r.model));
  const stepOf = (r) => {
    if (COST_STEPS.includes(r.step)) return r.step;
    if (r.attachmentId) return 'read';
    if (r.helperMessageId != null) return 'chat';
    if (r.turnKind === 'error') return r.turnPayload && r.turnPayload.job === 'look' ? 'look' : 'round';
    return STEP_OF_TURN[r.turnKind] || 'round';
  };
  const wordsOf = (r, step) => {
    if (step === 'look') return 'Code look';
    if (step === 'read') return r.attachmentName ? `File read · ${r.attachmentName}` : 'File read';
    if (step === 'chat') return 'Feature chat';
    return `Round ${roundIds.filter((id) => r.turnId == null || id < r.turnId).length + 1}`;
  };
  const out = rows.map((r) => {
    const step = stepOf(r);
    const engine = r.engine || 'claude';
    return { step, label: wordsOf(r, step), ranOn: r.model ? `${labelOf(r.model)} on ${engineLabel(engine)}` : engineLabel(engine),
      usd: r.costKind === 'unknown' ? null : round4(r.amountUsd), kind: r.costKind };
  });
  const sum = (kind) => round4(out.filter((r) => r.kind === kind).reduce((n, r) => n + (r.usd || 0), 0));
  const billedUsd = sum('billed');
  const estimatedUsd = sum('estimated');
  return { rows: out, billedUsd, estimatedUsd, unknownSteps: out.filter((r) => r.kind === 'unknown').length,
    totalUsd: round4(billedUsd + estimatedUsd), anyEstimated: out.some((r) => r.kind === 'estimated'), ...budgetOf() };
}

function budgetOf() {
  try { const b = requirementsSpend(); return { limitUsd: b.totalLimitUsd, resetPeriod: b.resetPeriod }; } catch { return { limitUsd: null, resetPeriod: 'monthly' }; }
}

async function modelsView(d) {
  const x = dd(d);
  const engines = x.engines().filter((e) => e !== 'cursor');
  let ready = [];
  try { ready = (await x.readiness()) || []; } catch { ready = []; }
  const cat = await x.catalog();
  const claude = engines.includes('claude') ? await claudeReach(ready, x, cat) : null;
  const harnesses = engines.map((engine) => {
    const r = ready.find((e) => e.name === engine);
    const broker = !!(r && r.broker);
    const isReady = engine === 'claude' ? claude.ready : !r || (r.ready && !broker);
    const named = companyOf(engine, { id: '' });
    const { repo, files, keepsCopy, reportsCost } = capabilities(engine);
    return { engine, label: engineLabel(engine), choiceLabel: engineChoiceLabel(engine), ready: isReady,
      short: isReady ? null : notReadyWords(engine, r.reason, { broker }).short, reason: isReady ? null : (r.reason || null), broker,
      repo, files, keepsCopy, reportsCost, company: named.startsWith('the provider of') ? null : named,
      ...(engine === 'claude' && claude.only ? { onlyModels: claude.only } : {}) };
  });
  const defaults = {};
  const recommended = {};
  for (const engine of engines) {
    let pick = { model: null, effort: null };
    try { pick = await engineDefault(engine, x); } catch {}
    if (engine === 'claude' && claude.only && !claude.only.some((id) => id.toLowerCase() === String(pick.model || '').toLowerCase())) {
      pick = { model: claude.only[0], effort: null };
    }
    defaults[engine] = { model: pick.model ?? null, effort: pick.effort ?? null };
    recommended[engine] = recommendedModel(engine, d);
  }
  return { harnesses, models: cat.models, defaults, recommended };
}

function estimatesView(q, d) {
  const engine = typeof q.engine === 'string' ? q.engine : '';
  if (!engine) throw new RequirementsError('BAD_REQUEST', 'engine is required');
  if (engine === 'cursor') throw new RequirementsError('BAD_REQUEST', "Cursor can't run Requirements.");
  if (!dd(d).engines().includes(engine)) throw new RequirementsError('BAD_REQUEST', `${engineLabel(engine)} can't run Requirements.`);
  const model = typeof q.model === 'string' && q.model ? q.model : null;
  const steps = q.step === 'brief' ? ['brief'] : ['look', 'round'];
  const est = (m) => Object.fromEntries(steps.map((step) => {
    const e = stepEstimate({ engine, model: m, step });
    return [step, e.usd == null ? { usd: null, reason: e.reason } : { usd: e.usd }];
  }));
  const rec = recommendedModel(engine, d);
  return { ...est(model), recommended: rec ? { model: rec, ...est(rec) } : null };
}

async function pickOf(raw, d) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new RequirementsError('BAD_REQUEST', 'choose a harness and a model');
  const ok = await checkChoice(raw, d);
  if (!ok.ok) throw new RequirementsError('BAD_REQUEST', ok.error);
  return ok.choice;
}

export function requirementsSpend() {
  const b = budgetStatus();
  return { windowUsd: requirementsWindowedSpendUsd(b.windowStartMs), totalLimitUsd: b.totalLimitUsd ?? null,
    resetPeriod: b.resetPeriod === 'weekly' ? 'weekly' : 'monthly', unknownSteps: unknownCostCount(b.windowStartMs) };
}

function resetPeriod() {
  try { return costLimitResetPeriod() === 'weekly' ? 'weekly' : 'monthly'; } catch { return 'monthly'; }
}

const BRIEF_FIELDS = ['id', 'scopeType', 'scopeKey', 'status', 'sections', 'edited', 'sources', 'files', 'seed', 'model', 'engine',
  'costUsd', 'madeCostUsd', 'madeCostKind', 'error', 'madeBy', 'madeAt', 'updatedAt'];
const briefFields = (b) => (b ? Object.fromEntries(BRIEF_FIELDS.map((k) => [k, b[k]])) : null);

async function briefPage(scopeType, scopeKey, t, d, known = null) {
  const b = getBrief(scopeType, scopeKey);
  const [target, choiceInfo, staleness] = await Promise.all([
    known || briefTarget(scopeType, scopeKey, d), briefChoiceInfo(scopeType, scopeKey, d), b ? (gitAvailable() ? briefStaleness(b, d) : { known: false, reason: 'no-git' }) : null,
  ]);
  const first = scopeType === 'project' ? target.dirs[0] : null;
  const estimates = b && b.madeAt ? readEstimates() : null;
  return {
    brief: briefFields(b),
    target: { name: t.name, branch: (first && first.base && first.base.branch) || null, repositories: target.dirs.length,
      leftOut: target.leftOut || [], slow: target.slow || [] },
    notes: getContext(scopeType, scopeKey), estimate: choiceInfo.estimate, usedBy: briefUsers(scopeType, scopeKey), staleness,
    documents: b && b.madeAt ? listAttachments('brief', b.id).map((r) => fileView(r, { href: `${briefPathOf(scopeType, scopeKey)}/documents/${r.id}`,
      doc: true, estimates })) : [],
    interview: await interviewInfo(() => (d.interviewModel || interviewModel)(d), d.listModels || listModels),
    resetPeriod: resetPeriod(),
    madeWith: b && b.madeAt ? { engine: b.engine || 'claude', model: b.model || null, label: await modelLabelOf(d.listModels || listModels, b.model) } : null,
    briefDefault: choiceInfo.briefDefault,
  };
}

async function briefChoiceInfo(scopeType, scopeKey, d) {
  try {
    const bd = await briefDefault(scopeOf({ scopeType, scopeKey }), d);
    const c = bd.choice;
    const usd = c.model ? stepEstimate({ engine: c.engine, model: c.model, step: 'brief' }).usd : null;
    return { briefDefault: bd, estimate: { costUsd: usd ?? null, engine: c.engine,
      model: c.model ? { id: c.model, label: await modelLabelOf(d.listModels || listModels, c.model) } : null } };
  } catch { return { briefDefault: null, estimate: await briefEstimate(d) }; }
}

function madeBrief(scopeType, scopeKey) {
  const b = usableBrief(scopeType, scopeKey);
  if (!b) throw new RequirementsError('CONFLICT', 'There is no brief yet.');
  return b;
}

const targetFor = (f) => readinessTarget(f.scopeType, f.scopeKey);

async function memberKeysOf(scopeType, scopeKey) {
  if (scopeType !== 'workspace') return [];
  try { return (((await workspaceTarget(scopeKey)) || {}).members || []).map((m) => m.projectKey).filter(Boolean); } catch { return []; }
}

export function registerRequirementsRoutes(app, { broadcast, server, deps = {} } = {}) {
  const gate = requireFlag('requirements');
  if (server && typeof server.once === 'function') server.once('listening', () => warmTrackerProbe({ enabled: flagEnabled('requirements') }));
  const onChange = requirementsChangeNotifier(broadcast);
  const onBriefChange = requirementsBriefNotifier(broadcast);
  const d = { ...deps, onChange, onBriefChange };
  const briefDeps = { ...deps, onChange: onBriefChange };
  const handle = (fn) => async (req, res) => {
    try { await fn(req, res); }
    catch (err) {
      const status = (err && STATUS[err.code]) || 500;
      const data = err instanceof RequirementsError && err.data && typeof err.data === 'object' ? err.data : {};
      res.status(status).json({ ...data, error: err && err.message ? err.message : String(err) });
    }
  };
  const seqOf = (req) => {
    const seq = parseFeatureSeq(req.params.seq);
    if (seq == null) throw new RequirementsError('NOT_FOUND', 'feature not found');
    return seq;
  };
  const by = (req) => actorOf(req);
  const changed = async (res, seq, code = 200) => { onChange(seq); res.status(code).json(await featureView(seq, d)); };
  const scope = (req) => [req.params.scopeType, req.params.scopeKey];
  const briefChanged = async (res, [scopeType, scopeKey], t) => {
    onBriefChange(scopeType, scopeKey);
    res.json(await briefPage(scopeType, scopeKey, t, briefDeps));
  };
  const answer = async (res, seq, code = 200) => res.status(code).json(await featureView(seq, d));
  const answerBrief = async (req, res, t, code = 200) => res.status(code).json(await briefPage(...scope(req), t, briefDeps));
  const oneUpload = (b, owner) => {
    const [file] = uploadsOf(Array.isArray(b.attachments) ? b.attachments.slice(0, 1) : b.attachments, { owner });
    if (!file) throw new RequirementsError('BAD_REQUEST', 'send one file in "attachments"');
    return file;
  };

  const msgIdOf = (req) => {
    const v = String(req.params.msgId || '');
    if (!/^[1-9]\d{0,9}$/.test(v)) throw new RequirementsError('NOT_FOUND', 'This message is no longer in the chat.');
    return Number(v);
  };
  const proposalNOf = (req) => {
    const v = String(req.params.n || '');
    if (!/^[1-9]\d{0,2}$/.test(v)) throw new RequirementsError('NOT_FOUND', 'This change is no longer in the chat.');
    return Number(v);
  };
  const helperBody = (res, seq, code = 200) => res.status(code).json(helperWithKinds(helperView(seq), seq));

  const handlers = {
    [`GET ${P}/context/:scopeType/:scopeKey`]: async (req, res) => {
      await checkTarget(req.params.scopeType, req.params.scopeKey);
      res.json(getContext(req.params.scopeType, req.params.scopeKey));
    },
    [`PUT ${P}/context/:scopeType/:scopeKey`]: async (req, res) => {
      await checkTarget(req.params.scopeType, req.params.scopeKey);
      const b = req.body || {};
      const ctx = setContext(req.params.scopeType, req.params.scopeKey, { body: b.body, lookAtCode: b.lookAtCode }, { by: by(req) });
      onBriefChange(req.params.scopeType, req.params.scopeKey);
      res.json(ctx);
    },
    [`GET ${P}/brief/:scopeType/:scopeKey`]: async (req, res) => {
      const t = await checkTarget(...scope(req));
      res.json(await briefPage(...scope(req), t, briefDeps));
    },
    [`POST ${P}/brief/:scopeType/:scopeKey`]: async (req, res) => {
      const t = await checkTarget(...scope(req));
      const picked = (req.body || {}).choice;
      if (picked != null && (typeof picked !== 'object' || Array.isArray(picked))) throw new RequirementsError('BAD_REQUEST', 'choose a harness and a model');
      const { target } = await makeBrief(...scope(req), { by: by(req), choice: picked ?? null }, briefDeps);
      res.status(202).json(await briefPage(...scope(req), t, briefDeps, target));
    },
    [`DELETE ${P}/brief/:scopeType/:scopeKey`]: async (req, res) => {
      const t = await checkTarget(...scope(req));
      if (isBriefBusy(...scope(req))) throw new RequirementsError('BUSY', 'Worca is making this brief. Try again when it is done.');
      const b0 = getBrief(...scope(req));
      const docs = b0 ? listAttachments('brief', b0.id) : [];
      stopJobs(docs.map((x) => x.id));
      deleteBrief(...scope(req));
      removeOwnerBodies(docs);
      await briefChanged(res, scope(req), t);
    },
    [`GET ${P}/brief/:scopeType/:scopeKey/markdown`]: async (req, res) => {
      const t = await checkTarget(...scope(req));
      const b = usableBrief(...scope(req));
      if (!b) throw new RequirementsError('NOT_FOUND', 'There is no brief yet.');
      const ws = b.scopeType === 'workspace' ? await workspaceTarget(b.scopeKey) : null;
      const projectNames = Object.fromEntries(((ws && ws.members) || []).map((m) => [m.projectKey, m.projectName || m.projectKey]));
      res.type('text/markdown; charset=utf-8');
      if (req.query && req.query.download === '1') res.set('Content-Disposition', `attachment; filename="${briefFileName(t.name)}"`);
      res.send(renderBriefMarkdown(b, { scopeLabel: t.name, projectNames }));
    },
    [`PUT ${P}/brief/:scopeType/:scopeKey/sections/:section`]: async (req, res) => {
      const t = await checkTarget(...scope(req));
      const section = assertBriefSection(req.params.section);
      const b = madeBrief(...scope(req));
      const value = parseSectionValue(section, (req.body || {}).value, b.sections);
      setBriefSections(b.id, { sections: { ...b.sections, [section]: value }, edited: { ...b.edited, [section]: true } }, { by: by(req) });
      await briefChanged(res, scope(req), t);
    },
    [`DELETE ${P}/brief/:scopeType/:scopeKey/sections/:section/edited`]: async (req, res) => {
      const t = await checkTarget(...scope(req));
      const section = assertBriefSection(req.params.section);
      const b = madeBrief(...scope(req));
      if (!(b.edited && b.edited[section])) return res.json(await briefPage(...scope(req), t, briefDeps));
      const edited = { ...b.edited };
      delete edited[section];
      setBriefSections(b.id, { sections: b.sections, edited }, { by: by(req) });
      await briefChanged(res, scope(req), t);
    },
    [`POST ${P}/brief/:scopeType/:scopeKey/documents`]: fileRoute(async (req, res) => {
      const t = await checkTarget(...scope(req));
      const owner = briefOwner(...scope(req));
      addAttachments(owner, uploadsOf((req.body || {}).attachments, { owner: 'brief' }), { by: by(req) }, d);
      await answerBrief(req, res, t, 202);
    }),
    [`GET ${P}/brief/:scopeType/:scopeKey/documents/:attId`]: fileRoute(async (req, res) => {
      await checkTarget(...scope(req));
      sendBody(req, res, ownAttachment(briefOwner(...scope(req)), attIdOf(req)));
    }, STORED_FILE),
    [`PATCH ${P}/brief/:scopeType/:scopeKey/documents/:attId`]: fileRoute(async (req, res) => {
      const t = await checkTarget(...scope(req));
      const owner = briefOwner(...scope(req));
      const id = attIdOf(req);
      const b = req.body || {};
      if (b.sendWithEveryRun !== undefined) bool(b.sendWithEveryRun, 'sendWithEveryRun');
      if (b.summary !== undefined) editSummary(owner, id, b.summary, { by: by(req) }, d);
      if (b.sendWithEveryRun !== undefined) setSend(owner, id, b.sendWithEveryRun, { by: by(req) }, d);
      await answerBrief(req, res, t);
    }),
    [`DELETE ${P}/brief/:scopeType/:scopeKey/documents/:attId`]: fileRoute(async (req, res) => {
      const t = await checkTarget(...scope(req));
      removeAttachment(briefOwner(...scope(req)), attIdOf(req), { by: by(req) }, d);
      await answerBrief(req, res, t);
    }),
    [`POST ${P}/brief/:scopeType/:scopeKey/documents/:attId/replace`]: fileRoute(async (req, res) => {
      const t = await checkTarget(...scope(req));
      const owner = briefOwner(...scope(req));
      const b = req.body || {};
      replaceAttachment(owner, attIdOf(req), oneUpload(b, 'brief'), { keepSummary: b.keepSummary === true, by: by(req) }, d);
      await answerBrief(req, res, t, 202);
    }),
    [`POST ${P}/brief/:scopeType/:scopeKey/documents/:attId/ask`]: fileRoute(async (req, res) => {
      const t = await checkTarget(...scope(req));
      askAttachment(briefOwner(...scope(req)), attIdOf(req), (req.body || {}).question, { by: by(req) }, d);
      await answerBrief(req, res, t, 202);
    }),
    [`POST ${P}/brief/:scopeType/:scopeKey/documents/:attId/read-again`]: fileRoute(async (req, res) => {
      const t = await checkTarget(...scope(req));
      readAgain(briefOwner(...scope(req)), attIdOf(req), { by: by(req) }, d);
      await answerBrief(req, res, t, 202);
    }),

    [`GET ${P}/export-setup/:scopeType/:scopeKey`]: async (req, res) => {
      await checkTarget(...scope(req));
      res.json(await exportSetupView({ scopeType: req.params.scopeType, scopeKey: req.params.scopeKey }, { memberKeys: await memberKeysOf(...scope(req)) }, d));
    },
    [`PUT ${P}/export-setup/:scopeType/:scopeKey`]: async (req, res) => {
      await checkTarget(...scope(req));
      const s = { scopeType: req.params.scopeType, scopeKey: req.params.scopeKey };
      const setup = await saveSetup(s, req.body || {}, { by: by(req) }, d);
      for (const x of listFeatures(s)) onChange(x.seq);
      res.json({ setup });
    },
    [`POST ${P}/export-setup/:scopeType/:scopeKey/options`]: async (req, res) => {
      await checkTarget(...scope(req));
      res.json(await exportOptions({ scopeType: req.params.scopeType, scopeKey: req.params.scopeKey }, req.body || {}, d));
    },

    [`GET ${P}/import/:scopeType/:scopeKey`]: async (req, res) => {
      await checkTarget(...scope(req));
      res.json(await importView({ scopeType: req.params.scopeType, scopeKey: req.params.scopeKey }, { memberKeys: await memberKeysOf(...scope(req)) }, d));
    },
    [`POST ${P}/import/:scopeType/:scopeKey/options`]: async (req, res) => {
      await checkTarget(...scope(req));
      res.json(await importOptions({ scopeType: req.params.scopeType, scopeKey: req.params.scopeKey }, req.body || {}, d));
    },
    [`POST ${P}/import/:scopeType/:scopeKey/search`]: async (req, res) => {
      await checkTarget(...scope(req));
      res.json(await searchTickets({ scopeType: req.params.scopeType, scopeKey: req.params.scopeKey }, req.body || {}, d));
    },
    [`POST ${P}/import/:scopeType/:scopeKey/preview`]: async (req, res) => {
      await checkTarget(...scope(req));
      res.json(await previewImport({ scopeType: req.params.scopeType, scopeKey: req.params.scopeKey }, req.body || {}, d));
    },
    [`GET ${P}`]: async (req, res) => {
      const q = req.query || {};
      const targets = new Map();
      const targetOf = (f) => {
        const k = `${f.scopeType}:${f.scopeKey}`;
        if (!targets.has(k)) targets.set(k, targetFor(f));
        return targets.get(k);
      };
      const list = listFeatures({ scopeType: q.scopeType || null, scopeKey: q.scopeKey || null, archived: q.archived === '1' });
      const features = await Promise.all(list.map((f) => summary(f, targetOf, d.runSummary || noSummary)));
      const interview = await interviewDefault(q.scopeType === 'project' || q.scopeType === 'workspace' ? scopeOf({ scopeType: q.scopeType, scopeKey: q.scopeKey }) : {},
        d, d.listModels || listModels);
      const briefs = listBriefs().map((b) => ({ ...b, lookAtCode: getContext(b.scopeType, b.scopeKey).lookAtCode }));
      let spend = null;
      try { spend = (d.requirementsSpend || requirementsSpend)(); } catch (err) {
        console.error('requirements: the spend for the list could not be read:', err && err.message ? err.message : err);
      }
      res.json({ features, interview, lookCostUsd: lookCostUsd(interview && interview.default.model, interview && interview.default.engine), spend, briefs,
        readEstimates: readEstimates() });
    },
    [`POST ${P}`]: fileRoute(async (req, res) => {
      const b = req.body || {};
      await checkTarget(b.scopeType, b.scopeKey);
      let model = null;
      if (b.model !== undefined && b.model !== null) model = await pickOf(b.model, d);
      else {
        let choice = null;
        try { ({ choice } = await defaultChoice(scopeOf({ scopeType: b.scopeType, scopeKey: b.scopeKey }), d)); } catch (err) {
          console.error('requirements: the default model for a new feature could not be told:', err && err.message ? err.message : err);
          throw new RequirementsError('UNAVAILABLE', MODELS_NOT_LOADED);
        }
        if (choice && choice.model) model = choice;
        else if (choice && choice.engine && choice.engine !== 'claude') throw new RequirementsError('UNAVAILABLE', MODELS_NOT_LOADED);
      }
      const uploads = b.attachments === undefined ? [] : uploadsOf(b.attachments, { owner: 'feature', create: true });
      if (b.fromTicket !== undefined) {
        assertCapacity();
        const s = { scopeType: b.scopeType, scopeKey: b.scopeKey };
        const plan = await prepareImport(s, b.fromTicket, { diskFiles: uploads }, d);
        // Why: Slots can fill while the tracker answers; a feature created past the limit stays stuck at "looking".
        assertCapacity();
        const made = createImported(s, { title: b.title, description: b.description, model }, plan, { by: by(req) }, d);
        startOrientation(made.seq, { by: by(req) }, d);
        onChange(made.seq);
        return res.status(201).json({ ...(await featureView(made.seq, d)), filesNotStored: made.filesNotStored, notOnTicket: made.notOnTicket });
      }
      // Why: Both checks come before the create: a refusal after it leaves a feature stuck at "looking".
      const files = checkNewFiles('feature', [], uploads);
      // Why: Check before the create: a refusal after it leaves a feature stuck at looking.
      assertCapacity();
      const f = createFeature({ scopeType: b.scopeType, scopeKey: b.scopeKey, title: b.title, description: b.description, model }, { by: by(req) });
      let filesNotStored = [];
      if (files.length) {
        try { addAttachments({ type: 'feature', id: f.seq }, files, { by: by(req) }, d); } catch (err) {
          console.error(`requirements: storing the files of new feature ${f.seq} failed:`, err && err.message ? err.message : err);
          const stored = new Set(listAttachments('feature', f.seq).map((r) => r.name));
          filesNotStored = files.map((x) => x.name).filter((n) => !stored.has(n));
        }
      }
      startOrientation(f.seq, { by: by(req) }, d);
      onChange(f.seq);
      res.status(201).json({ ...(await featureView(f.seq, d)), filesNotStored });
    }),
    [`GET ${P}/models`]: async (_req, res) => res.json(await modelsView(d)),
    [`GET ${P}/estimates`]: async (req, res) => res.json(estimatesView(req.query || {}, d)),
    [`GET ${P}/search`]: async (req, res) => {
      const q = req.query || {};
      res.json(await searchFeatures({
        scopeType: queryText(q.scopeType), scopeKey: queryText(q.scopeKey), q: queryText(q.q),
        exclude: queryText(q.exclude).split(',').map((x) => x.trim()).filter(Boolean), limit: searchLimit(q.limit),
      }));
    },
    [`POST ${P}/attach/resolve`]: async (req, res) => {
      const b = req.body || {};
      const scope = b.scopeType !== undefined || b.scopeKey !== undefined ? { type: b.scopeType, key: b.scopeKey } : null;
      if (scope && (!SCOPE_TYPES.includes(scope.type) || typeof scope.key !== 'string' || !scope.key.trim())) {
        throw new RequirementsError('BAD_REQUEST', 'scopeType must be "project" or "workspace" and scopeKey is required');
      }
      const { items } = await resolveAttachments(b.seqs, { scope });
      res.json({ items: items.map(({ markdown: _markdown, ...rest }) => rest) });
    },
    [`GET ${P}/:seq`]: async (req, res) => res.json(await featureView(seqOf(req), d)),
    [`PATCH ${P}/:seq`]: async (req, res) => {
      const seq = seqOf(req);
      const b = req.body || {};
      if (b.scopeType !== undefined || b.scopeKey !== undefined) await checkTarget(b.scopeType, b.scopeKey);
      updateHeader(seq, b, { by: by(req) });
      await changed(res, seq);
    },
    [`POST ${P}/:seq/answers`]: async (req, res) => {
      const seq = seqOf(req);
      submitAnswers(seq, req.body || {}, { by: by(req) }, d);
      await changed(res, seq, 202);
    },
    [`POST ${P}/:seq/finish`]: async (req, res) => {
      const seq = seqOf(req);
      finishInterview(seq, { by: by(req) }, d);
      await changed(res, seq, 202);
    },
    [`POST ${P}/:seq/retry`]: async (req, res) => {
      const seq = seqOf(req);
      retry(seq, { by: by(req) }, d);
      await changed(res, seq, 202);
    },
    [`POST ${P}/:seq/look`]: async (req, res) => {
      const seq = seqOf(req);
      startOrientation(seq, { by: by(req), thenRound: false }, d);
      await changed(res, seq, 202);
    },
    [`PUT ${P}/:seq/spec/:section`]: async (req, res) => {
      const seq = seqOf(req);
      setSection(seq, req.params.section, (req.body || {}).value, { by: by(req) });
      await changed(res, seq);
    },
    [`DELETE ${P}/:seq/spec/:section/edited`]: async (req, res) => {
      const seq = seqOf(req);
      releaseSection(seq, req.params.section, { by: by(req) });
      await changed(res, seq);
    },
    [`POST ${P}/:seq/criteria`]: async (req, res) => {
      const seq = seqOf(req);
      addCriterion(seq, (req.body || {}).text, { by: by(req) });
      await changed(res, seq);
    },
    [`PUT ${P}/:seq/criteria/:id`]: async (req, res) => {
      const seq = seqOf(req);
      editCriterion(seq, req.params.id, (req.body || {}).text, { by: by(req) });
      await changed(res, seq);
    },
    [`DELETE ${P}/:seq/criteria/:id`]: async (req, res) => {
      const seq = seqOf(req);
      removeCriterion(seq, req.params.id, { by: by(req) });
      await changed(res, seq);
    },
    [`POST ${P}/:seq/assumptions`]: async (req, res) => {
      const seq = seqOf(req);
      if ((req.body || {}).confirmOpen !== true) throw new RequirementsError('BAD_REQUEST', 'send { "confirmOpen": true }');
      confirmOpenAssumptions(seq, { by: by(req) });
      await changed(res, seq);
    },
    [`POST ${P}/:seq/follow-up`]: async (req, res) => {
      const seq = seqOf(req);
      followUp(seq, { by: by(req) }, d);
      await changed(res, seq, 202);
    },
    [`POST ${P}/:seq/brief-addition`]: async (req, res) => {
      const seq = seqOf(req);
      const { scopeType, scopeKey } = addToBrief(seq, { by: by(req) });
      onBriefChange(scopeType, scopeKey);
      await changed(res, seq);
    },
    [`POST ${P}/:seq/attachments`]: fileRoute(async (req, res) => {
      const seq = seqOf(req);
      const owner = featureOwner(seq);
      addAttachments(owner, uploadsOf((req.body || {}).attachments, { owner: 'feature' }), { by: by(req) }, d);
      await answer(res, seq, 202);
    }),
    [`GET ${P}/:seq/attachments/:attId`]: fileRoute(async (req, res) => {
      const seq = seqOf(req);
      requireFeature(seq);
      sendBody(req, res, ownAttachment({ type: 'feature', id: seq }, attIdOf(req)));
    }, STORED_FILE),
    [`PATCH ${P}/:seq/attachments/:attId`]: fileRoute(async (req, res) => {
      const seq = seqOf(req);
      const owner = featureOwner(seq);
      const id = attIdOf(req);
      const b = req.body || {};
      if (b.sendWithRun !== undefined) bool(b.sendWithRun, 'sendWithRun');
      if (b.summary !== undefined) editSummary(owner, id, b.summary, { by: by(req) }, d);
      if (b.sendWithRun !== undefined) setSend(owner, id, b.sendWithRun, { by: by(req) }, d);
      await answer(res, seq);
    }),
    [`DELETE ${P}/:seq/attachments/:attId`]: fileRoute(async (req, res) => {
      const seq = seqOf(req);
      removeAttachment(featureOwner(seq), attIdOf(req), { by: by(req) }, d);
      await answer(res, seq);
    }),
    [`POST ${P}/:seq/attachments/:attId/replace`]: fileRoute(async (req, res) => {
      const seq = seqOf(req);
      const owner = featureOwner(seq);
      const b = req.body || {};
      replaceAttachment(owner, attIdOf(req), oneUpload(b, 'feature'), { keepSummary: b.keepSummary === true, by: by(req) }, d);
      await answer(res, seq, 202);
    }),
    [`POST ${P}/:seq/attachments/:attId/ask`]: fileRoute(async (req, res) => {
      const seq = seqOf(req);
      askAttachment(featureOwner(seq), attIdOf(req), (req.body || {}).question, { by: by(req) }, d);
      await answer(res, seq, 202);
    }),
    [`POST ${P}/:seq/attachments/:attId/read-again`]: fileRoute(async (req, res) => {
      const seq = seqOf(req);
      readAgain(featureOwner(seq), attIdOf(req), { by: by(req) }, d);
      await answer(res, seq, 202);
    }),
    [`POST ${P}/:seq/assumptions/:id`]: async (req, res) => {
      const seq = seqOf(req);
      setAssumption(seq, req.params.id, (req.body || {}).status, { by: by(req) });
      await changed(res, seq);
    },
    [`POST ${P}/:seq/archive`]: async (req, res) => {
      const seq = seqOf(req);
      setArchived(seq, (req.body || {}).restore !== true, { by: by(req) });
      await changed(res, seq);
    },
    [`PUT ${P}/:seq/model`]: async (req, res) => {
      const seq = seqOf(req);
      requireFeature(seq);
      const choice = await pickOf(req.body, d);
      await setFeatureModel(seq, choice, { by: by(req) }, { ...d, afterSwitch: (s, e) => queueSkippedReads(s, e, d) });
      await changed(res, seq);
    },
    [`GET ${P}/:seq/costs`]: async (req, res) => res.json(await costsView(seqOf(req), d)),
    [`GET ${P}/:seq/markdown`]: async (req, res) => {
      const f = requireFeature(seqOf(req));
      const t = await checkTarget(f.scopeType, f.scopeKey).catch(() => ({ name: null }));
      res.type('text/markdown; charset=utf-8');
      if (req.query && req.query.download === '1') res.set('Content-Disposition', `attachment; filename="${specFileName(f)}"`);
      res.send(renderSpecMarkdown(f, { targetName: t.name }));
    },
    [`POST ${P}/:seq/save`]: async (req, res) => {
      const seq = seqOf(req);
      const f = requireFeature(seq);
      if (f.scopeType !== 'project') throw new RequirementsError('CONFLICT', 'a workspace feature has no single repository to save into; use Download .md');
      const t = await checkTarget(f.scopeType, f.scopeKey);
      if (!t.exists) throw new RequirementsError('CONFLICT', "the project's folder is missing");
      const r = await saveSpecToCheckout({ projectDir: t.path, feature: f, markdown: renderSpecMarkdown(f, { targetName: t.name }), overwrite: (req.body || {}).overwrite === true });
      if (!r.ok) return res.status(r.status).json({ error: r.error, ...(r.path ? { path: r.path } : {}) });
      updateFeature(seq, { savedPath: r.path }, { by: by(req) });
      onChange(seq);
      res.json({ path: r.path });
    },
    [`POST ${P}/:seq/start`]: async (req, res) => {
      const seq = seqOf(req);
      const f = requireFeature(seq);
      if (typeof d.startRun !== 'function') throw new Error('starting runs is not available');
      const b = req.body || {};
      const r = await startFeature(seq, { reason: b.reason, workflowId: b.workflowId, sourceBranch: b.sourceBranch, reportBack: b.reportBack, overlay: b.overlay,
        note: b.note, noteOverrides: b.noteOverrides, confirmRunning: b.confirmRunning, allowUnguardedEngine: b.allowUnguardedEngine },
      { by: by(req), bySource: resolveIdentity(req).source }, { startRun: d.startRun, target: await targetFor(f), runSummary: d.runSummary });
      onChange(seq);
      res.status(201).json({ runId: r.runId, version: r.version, ...await featureView(seq, d) });
    },
    [`POST ${P}/:seq/note-check`]: async (req, res) => {
      const seq = seqOf(req);
      const f = requireFeature(seq);
      const { note } = req.body || {};
      if (typeof note !== 'string' || note.trim().length > NOTE_MAX) throw new RequirementsError('BAD_REQUEST', `the note must be text of at most ${NOTE_MAX} characters`);
      if (f.status === 'archived' && note.trim()) return res.json({ conflict: false, conflicts: [], skipped: true });
      res.json(await checkNote(seq, note, d));
    },
    [`PUT ${P}/:seq/early-start-reason`]: async (req, res) => {
      const seq = seqOf(req);
      const f = requireFeature(seq);
      const given = (req.body || {}).reason;
      if (given !== null && typeof given !== 'string') throw new RequirementsError('BAD_REQUEST', 'reason must be text or null');
      const reason = given === null ? '' : given.trim();
      if (reason.length > REASON_MAX) throw new RequirementsError('BAD_REQUEST', `the reason must be at most ${REASON_MAX} characters`);
      if (f.status === 'archived') throw new RequirementsError('CONFLICT', 'this feature is archived; restore it first');
      setEarlyStartReason(seq, reason || null);
      onChange(seq);
      res.json({ earlyStartReason: reason || null });
    },
    [`POST ${P}/:seq/revert`]: async (req, res) => {
      const seq = seqOf(req);
      const v = (req.body || {}).version;
      if (!Number.isInteger(v) || v < 1) throw new RequirementsError('BAD_REQUEST', 'version must be a whole number of at least 1');
      revertToStart(seq, v, { by: by(req) });
      await changed(res, seq);
    },
    [`POST ${P}/:seq/export/preview`]: async (req, res) => {
      const seq = seqOf(req);
      res.json(await previewExport(seq, req.body || {}, { target: await targetFor(requireFeature(seq)) }, d));
    },
    [`POST ${P}/:seq/export`]: async (req, res) => {
      const seq = seqOf(req);
      const target = await targetFor(requireFeature(seq));
      let r;
      try {
        r = await runExport(seq, req.body || {}, { by: by(req), target }, d);
      } catch (err) {
        if (err?.data?.linked) onChange(seq);
        throw err;
      }
      onChange(seq);
      res.json({ ...r, ...(await featureView(seq, d)) });
    },
    [`DELETE ${P}/:seq/export/link`]: async (req, res) => {
      const seq = seqOf(req);
      forgetLink(seq, { by: by(req) });
      await changed(res, seq);
    },
    [`GET ${P}/:seq/helper`]: async (req, res) => helperBody(res, seqOf(req)),
    [`DELETE ${P}/:seq/helper`]: async (req, res) => {
      const seq = seqOf(req);
      clearChat(seq);
      onChange(seq);
      helperBody(res, seq);
    },
    [`POST ${P}/:seq/helper/messages`]: async (req, res) => {
      const seq = seqOf(req);
      const b = req.body || {};
      sendMessage(seq, { text: b.text, focus: b.focus }, { by: by(req) }, d);
      helperBody(res, seq, 202);
    },
    [`POST ${P}/:seq/helper/stop`]: async (req, res) => {
      const seq = seqOf(req);
      requireFeature(seq);
      await stopHelper(seq);
      helperBody(res, seq);
    },
    [`POST ${P}/:seq/helper/retry`]: async (req, res) => {
      const seq = seqOf(req);
      retryMessage(seq, { by: by(req) }, d);
      helperBody(res, seq, 202);
    },
    [`POST ${P}/:seq/helper/messages/:msgId/proposals/:n/accept`]: async (req, res) => {
      const seq = seqOf(req);
      acceptProposal(seq, msgIdOf(req), proposalNOf(req), { by: by(req) });
      onChange(seq);
      helperBody(res, seq);
    },
    [`POST ${P}/:seq/helper/messages/:msgId/proposals/:n/reject`]: async (req, res) => {
      const seq = seqOf(req);
      rejectProposal(seq, msgIdOf(req), proposalNOf(req), { by: by(req) });
      onChange(seq);
      helperBody(res, seq);
    },
    [`POST ${P}/:seq/helper/messages/:msgId/proposals/:n/ask-again`]: async (req, res) => {
      const seq = seqOf(req);
      askAgain(seq, msgIdOf(req), proposalNOf(req), { by: by(req) }, d);
      helperBody(res, seq, 202);
    },
  };

  const keys = REQUIREMENTS_ROUTES.map((r) => `${r.method} ${r.path}`);
  const odd = [...keys.filter((k) => !handlers[k]), ...Object.keys(handlers).filter((k) => !keys.includes(k))];
  if (odd.length) throw new Error(`requirements routes: the table and the handlers differ (${odd.join(', ')})`);
  for (const { method, path } of REQUIREMENTS_ROUTES) {
    const key = `${method} ${path}`;
    app[method.toLowerCase()](path, gate, ...(REQUIREMENTS_GIT_ROUTES.includes(key) ? [needsGit] : []), handle(handlers[key]));
  }
}
