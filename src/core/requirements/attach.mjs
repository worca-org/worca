import { realpath } from 'node:fs/promises';
import { RequirementsError, SCOPE_TYPES, parseFeatureSeq, featureId } from './spec.mjs';
import { getFeature, latestStart, listFeatures, listTurns, listAttachments } from './store.mjs';
import { renderSpecMarkdown } from './markdown.mjs';
import { checkTarget, readinessTarget } from './target.mjs';
import { readiness } from './ready.mjs';
import { pendingRound } from './round.mjs';
import { liveRunId } from './start.mjs';

export const MAX_ATTACHED = 10;
export const NOT_READY_LABEL = 'Not Ready yet';

function parseSeqs(seqs) {
  if (!Array.isArray(seqs)) throw new RequirementsError('BAD_REQUEST', 'seqs must be a list');
  const out = [];
  for (const v of seqs) {
    const seq = parseFeatureSeq(v);
    if (seq === null) throw new RequirementsError('BAD_REQUEST', `"${String(v).slice(0, 40)}" is not a feature number`);
    if (!out.includes(seq)) out.push(seq);
  }
  if (out.length > MAX_ATTACHED) {
    throw new RequirementsError('BAD_REQUEST', `You can attach up to ${MAX_ATTACHED} features.`, { code: 'REQUIREMENTS_LIMIT' });
  }
  return out;
}

const realOrNull = async (p) => { try { return await realpath(p); } catch { return null; } };

async function inScope(feature, scope) {
  if (feature.scopeType !== scope.type) return false;
  if (scope.key && feature.scopeKey === scope.key) return true;
  if (scope.type !== 'project' || !scope.projectDir) return false;
  try {
    const target = await checkTarget('project', feature.scopeKey);
    const [a, b] = await Promise.all([realOrNull(target.path), realOrNull(scope.projectDir)]);
    return Boolean(a) && a === b;
  } catch { return false; }
}

function startedMarkdown(feature, start) {
  const title = start.title || feature.title;
  const lines = renderSpecMarkdown({ ...feature, title, spec: start.spec }).split('\n');
  lines[0] = `# ${feature.id} v${start.version}: ${title}`;
  return lines.join('\n');
}

function currentMarkdown(feature) {
  const lines = renderSpecMarkdown(feature).split('\n');
  lines[0] = `# ${feature.id} (current spec): ${feature.title}`;
  return lines.join('\n');
}

// Why: A cache kept between calls would call a feature Ready after its project folder is gone.
const targetCache = () => {
  const targets = new Map();
  return (f) => {
    const k = `${f.scopeType}:${f.scopeKey}`;
    if (!targets.has(k)) targets.set(k, readinessTarget(f.scopeType, f.scopeKey));
    return targets.get(k);
  };
};

async function readyNow(feature, targetOf) {
  const turns = listTurns(feature.seq);
  const pending = feature.status === 'your_turn' ? pendingRound(turns) : null;
  const files = listAttachments('feature', feature.seq);
  return readiness({ ...feature, pending }, { turns, target: await targetOf(feature), files }).ok === true;
}

const blank = (seq, status, title = null) => ({
  seq, id: featureId(seq), title, status, version: null, ready: null, criteriaCount: null, markdown: null, liveRunId: null,
  current: null,
});

const sourceFields = (feature, start, current) => {
  if (current) return { version: null, ready: true, criteriaCount: feature.spec.criteria.length, current: true };
  if (start) return { version: start.version, ready: Boolean(start.ready), criteriaCount: start.spec.criteria.length, current: false };
  return { version: null, ready: false, criteriaCount: null, current: false };
};

async function resolveOne(seq, { scope, runSummary, withMarkdown, targetOf }) {
  const feature = getFeature(seq);
  if (!feature) return blank(seq, 'missing');
  const start = latestStart(seq);
  if (feature.status === 'archived') {
    return {
      ...blank(seq, 'archived', feature.title),
      version: start ? start.version : null, ready: start ? Boolean(start.ready) : null,
      criteriaCount: start ? start.spec.criteria.length : null,
    };
  }
  const current = await readyNow(feature, targetOf);
  const item = { ...blank(seq, 'ok', feature.title), ...sourceFields(feature, start, current) };
  if (!current && !start) return { ...item, status: 'not_ready' };
  if (scope && !(await inScope(feature, scope))) return { ...item, status: 'wrong_scope' };
  return {
    ...item,
    markdown: withMarkdown ? (current ? currentMarkdown(feature) : startedMarkdown(feature, start)) : null,
    liveRunId: runSummary ? await liveRunId(seq, runSummary) : null,
  };
}

export async function resolveAttachments(seqs, { scope = null, runSummary = null, withMarkdown = false } = {}) {
  const parsed = parseSeqs(seqs);
  const targetOf = targetCache();
  const items = [];
  for (const seq of parsed) items.push(await resolveOne(seq, { scope, runSummary, withMarkdown, targetOf }));
  return { items };
}

const rank = (r) => (!r.startable ? 2 : r.ready ? 0 : 1);

async function searchRow(f, targetOf) {
  const start = latestStart(f.seq);
  const current = await readyNow(f, targetOf);
  const startable = current || Boolean(start);
  return {
    seq: f.seq, id: f.id, title: f.title,
    criteriaCount: current ? f.spec.criteria.length : start ? start.spec.criteria.length : null,
    ready: current || Boolean(start && start.ready), startable, label: startable ? null : NOT_READY_LABEL, current,
  };
}

export async function searchFeatures({ scopeType, scopeKey, q = '', exclude = [], limit = 50 } = {}) {
  if (!SCOPE_TYPES.includes(scopeType)) throw new RequirementsError('BAD_REQUEST', 'scopeType must be "project" or "workspace"');
  if (typeof scopeKey !== 'string' || !scopeKey.trim()) throw new RequirementsError('BAD_REQUEST', 'scopeKey is required');
  const skip = new Set((Array.isArray(exclude) ? exclude : []).map(parseFeatureSeq).filter((s) => s !== null));
  const needle = String(q ?? '').trim().toLowerCase();
  const idMatch = parseFeatureSeq(needle.toUpperCase());
  const max = Number.isInteger(limit) && limit > 0 ? limit : 50;
  const targetOf = targetCache();
  const kept = listFeatures({ scopeType, scopeKey })
    .filter((f) => !skip.has(f.seq) && (!needle || f.title.toLowerCase().includes(needle) || f.seq === idMatch));
  const rows = await Promise.all(kept.map((f) => searchRow(f, targetOf)));
  rows.sort((a, b) => rank(a) - rank(b) || b.seq - a.seq);
  return { features: rows.slice(0, max) };
}

export function composeAttachedPrompt(items, userText) {
  return `${userText || ''}\n\n## Attached requirements\n\n${items.map((i) => i.markdown).join('\n')}`;
}

const UNAVAILABLE_WHY = { archived: 'archived', missing: 'deleted', not_ready: 'not Ready', wrong_scope: 'not in this target' };
const refuse = (status, body) => ({ refusal: { status, body } });
const featureLabel = (f) => `${f.id}${f.title ? ` "${f.title}"` : ''}`;

export function unavailableRefusal(items) {
  const gone = items.filter((i) => i.status !== 'ok');
  if (!gone.length) return null;
  const features = gone.map((i) => ({ seq: i.seq, id: i.id, title: i.title, reason: UNAVAILABLE_WHY[i.status] || i.status }));
  return refuse(409, { code: 'REQUIREMENTS_UNAVAILABLE', features,
    error: `Remove ${featureLabel(features[0])} (${features[0].reason}) to continue.` });
}

export async function resolveRunAttachments(body, { noProject, hasWorkspace, source }, deps) {
  const none = { attached: [], items: [] };
  if (body.requirements === undefined || body.requirements === null) return none;
  if (!Array.isArray(body.requirements)) return refuse(400, { error: 'requirements must be a list of { seq }' });
  if (!body.requirements.length) return none;
  if (!deps.flagEnabled('requirements')) return refuse(403, { error: 'Requirements disabled', code: 'REQUIREMENTS_DISABLED' });
  if (noProject) return refuse(400, { error: 'Requirements attach to a project or workspace run, not to a run without a project.', code: 'REQUIREMENTS_SCOPE' });
  if (source) return refuse(400, { error: 'Requirements cannot be attached to a run that starts from a plugin task.', code: 'REQUIREMENTS_SOURCE' });
  const dir = hasWorkspace ? null : deps.resolveProjectDir(body.projectDir);
  const scope = hasWorkspace
    ? { type: 'workspace', key: String(body.workspaceId).trim().replace(/^workspaces\//, '') }
    : { type: 'project', key: dir ? deps.projectKey(dir) : null, projectDir: dir };
  let items;
  try {
    ({ items } = await resolveAttachments(body.requirements.map((r) => (r && typeof r === 'object' ? r.seq : undefined)),
      { scope, runSummary: deps.runSummary, withMarkdown: true }));
  } catch (err) {
    if (!(err instanceof RequirementsError)) throw err;
    return refuse(deps.httpStatus[err.code] || 500, { ...(err.data || {}), error: err.message });
  }
  const unavailable = unavailableRefusal(items);
  if (unavailable) return unavailable;
  const busy = items.filter((i) => i.liveRunId);
  if (busy.length && body.confirmAttachedRunning !== true) {
    return refuse(409, { code: 'RUN_IN_PROGRESS', runId: busy[0].liveRunId,
      error: `${featureLabel(busy[0])} already has a run in progress. Start another run anyway?`,
      features: busy.map((i) => ({ seq: i.seq, id: i.id, title: i.title, runId: i.liveRunId })) });
  }
  const attached = items.map((i) => ({ seq: i.seq, id: i.id, title: i.title, version: i.version, ready: i.ready,
    criteriaCount: i.criteriaCount, agreed: i.ready }));
  return { attached, items };
}
