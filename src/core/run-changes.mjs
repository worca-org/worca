import { readStoreMeta, projectDirOfRow } from './runs/run-rows.mjs';
import { roundsOf, roundOrigin } from './run-rounds.mjs';
import { runLanding, changesCardVerb } from '../shared/run-landing.mjs';
import { ENDED_SET } from '../shared/run-status.mjs';
import { capabilitiesOf } from '../shared/workflow-capabilities.mjs';
import { proseHead } from './ask/redact.mjs';

export { runLanding, changesCardVerb };

export const CHANGES_TEXT_MAX = 4000;
const clip = (t) => String(t || '').trim().slice(0, CHANGES_TEXT_MAX);
const firstLine = (t) => proseHead(clip(t).split('\n')[0], 80);
const startError = (r) => ({ ok: false, status: r.status, error: (r.body && r.body.error) || 'could not start' });

const LIVE_ROUND = new Set(['running', 'starting', 'paused']);
const parse = (t) => { try { return t ? JSON.parse(t) : null; } catch { return null; } };
const tagsOf = (deps, pid) => { try { return (pid && deps.readRunTags(pid)) || []; } catch { return []; } };
const labelsOf = (deps, pid) => { try { return (pid && deps.readRunLabels && deps.readRunLabels(pid)) || []; } catch { return []; } };

export function runLandingFacts(pipelineId, deps) {
  if (!pipelineId) return null;
  const origin = roundOrigin(pipelineId);
  const row = deps.findPipelineRowById(origin);
  if (!row || row.target === 'workspace' || capabilitiesOf(parse(row.stepper)?.template?.id).scansRuns) return null;
  const rounds = roundsOf([row.id]).get(row.id) || [];
  return { feature: null, run: { pipelineId: row.id, title: row.title || 'this run', status: row.status, projectDir: row.is_test ? projectDirOfRow(row) : readStoreMeta(row.project_key)?.path ?? null,
    finished: ENDED_SET.has(row.status) && !rounds.some((r) => LIVE_ROUND.has(r.status)),
    branch: parse(row.branch), pr: deps.readPrState(row.id), rounds: 1 + rounds.length, tags: tagsOf(deps, row.id), labels: labelsOf(deps, row.id),
    guardrailsId: row.guardrails_id || null } };
}

export function runChangesCard({ text, run }) {
  const landing = runLanding(run);
  if (!landing) return null;
  const req = clip(text);
  const projectDir = run.projectDir || null;
  const tags = run.tags || [];
  const labels = run.labels || [];
  const guardrailsId = run.guardrailsId || null;
  const withTags = (b) => ({ ...b, ...(guardrailsId ? { guardrailsId } : {}), ...(tags.length ? { tags } : {}), ...(labels.length ? { labels } : {}) });
  const body = landing.kind === 'round'
    ? withTags({ prompt: req, projectDir, sourceBranch: landing.target.sourceBranch, sameAsSource: true, syncBeforeStart: false })
    : withTags({ prompt: req, projectDir, ...(landing.target.sourceBranch ? { sourceBranch: landing.target.sourceBranch } : {}) });
  return { type: 'changes', text: req, landing, run: body, featureId: null, pipelineId: run.pipelineId || null };
}

export async function startFrom(deps, body, originId, extra = {}) {
  const got = deps.inherit && originId ? await deps.inherit(body, originId, { workflow: true }) : { body, extrasPaths: [], drop: null };
  const files = got.extrasPaths.length ? { _extrasPaths: got.extrasPaths, _dropOnceCopied: got.drop } : {};
  let r;
  try { r = await deps.startRun(got.body, { ...extra, ...files }); } catch (err) { await got.drop?.(); throw err; }
  if (!(r?.status >= 200 && r.status <= 299)) await got.drop?.();
  return r;
}

export async function applyRunChanges(card, deps) {
  const { kind, target } = card.landing;
  if (kind === 'round') {
    const round = deps.nextRound ? deps.nextRound(target.roundOf) : target.round;
    const _roundOf = { pipelineId: target.roundOf, round, request: firstLine(card.text) };
    const r = await startFrom(deps, card.run, target.roundOf, { _roundOf });
    return r.status < 300 ? { ok: true, result: { runId: r.body.runId, round, pr: (target.pr && target.pr.number) || null } } : startError(r);
  }
  const r = await startFrom(deps, card.run, card.pipelineId);
  return r.status < 300 ? { ok: true, result: { runId: r.body.runId } } : startError(r);
}

export function runChangesFit(input, run, facts) {
  const no = (error) => ({ ok: false, error });
  const raw = String((input && input.request) || '').trim();
  if (!raw) return no('request is required');
  if (raw.length > CHANGES_TEXT_MAX) return no(`request must be at most ${CHANGES_TEXT_MAX} characters`);
  if (!run) return no('this run has no single branch to change');
  if (run.finished === false) return no('the run is still going');
  const card = runChangesCard({ text: raw, run: (facts && facts.run) || run });
  return card ? { ok: true, card } : no('this run has no single branch to change');
}

function runLinksOf(links, pipelineId) {
  const origin = roundOrigin(pipelineId);
  return links.filter((l) => l.pipelineId && roundOrigin(l.pipelineId) === origin);
}

export function runChangesCheck(input, links, deps) {
  const pid = String((input && input.pipelineId) || '');
  const mine = pid ? runLinksOf(links || [], pid) : [];
  if (!mine.length) return { ok: false, error: `this chat does not follow run ${pid || '(none)'}` };
  const facts = runLandingFacts(mine[0].pipelineId, deps);
  return runChangesFit(input, (facts && facts.run) || null, facts);
}

export function runThreadFacts(run) {
  const prOf = (pr) => (pr && pr.url ? { number: pr.number ?? null, state: String(pr.state || 'open').toLowerCase() } : null);
  return run ? { run: { id: run.pipelineId, title: run.title, status: run.status || '', finished: run.finished !== false, pr: prOf(run.pr), rounds: run.rounds || 1 } } : null;
}
