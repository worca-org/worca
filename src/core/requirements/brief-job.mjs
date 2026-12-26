import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tx } from '../db.mjs';
import { runClaude, mockEnabled } from '../claude-runner.mjs';
import { listModels } from '../config.mjs';
import { budgetStatus, recordRequirementsCostDelta } from '../cost-budget.mjs';
import { openRepoLook, openWorkspaceRepoLook, REPO_LOOK_MAX_MEMBERS } from '../auto/repo-look.mjs';
import { worcaHome, listProjects } from '../projects.mjs';
import { workspaceTarget } from '../ask/workflow-deps.mjs';
import { readWorkspace } from '../workspaces.mjs';
import { defaultBranchRef, commitOf, isAncestor } from '../worktree.mjs';
import { commitsAhead, commitFilesSince } from '../git-info.mjs';
import { capabilities } from '../helper-call/profiles.mjs';
import { engineLabel } from '../../shared/engine-switch.mjs';
import { andList } from '../../shared/text.mjs';
import { RequirementsError } from './spec.mjs';
import { briefDefault, checkChoice, scopeOf } from './feature-model.mjs';
import { RoundError } from './round.mjs';
import { REQUIREMENTS_READ_DENY_RULES } from '../ask/deny-rules.mjs';
import { callModel, interviewModel, foldCall, bookable, ledgerExtra } from './interview.mjs';
import {
  getContext, getBrief, beginBrief, saveBriefResult, failBrief, addBriefCost, setBriefMadeCost, listMakingBriefs, recentBriefCosts, listAttachments,
} from './store.mjs';
import { renderDocumentsForPrompt } from './attachments.mjs';
import {
  briefSystemPrompt, BRIEF_OUT_OF_STEPS, buildBriefPrompt, normalizeBrief, mergeBrief, mockBrief, touchedAreas,
} from './brief.mjs';
import { errText } from '../../shared/error-text.mjs';

export const MAX_BRIEF_JOBS = 2;
export const BRIEF_MAX_TURNS = 40;
export const BRIEF_TIMEOUT_MS = 600_000;
export const STALENESS_TIMEOUT_MS = 10_000;
// Why: If git timed out before the page gave up, a slow check would read as a missing branch.
const GIT_TIMEOUT_MS = STALENESS_TIMEOUT_MS + 2_000;
export const BRIEF_PRESS_PROBE_MS = 30_000;
export const MEMO_MS = 30_000;
const FILES_MAX = 2000;

const DEFAULTS = Object.freeze({
  runClaudeImpl: runClaude, listModels, listProjects, workspaceTarget, readWorkspace,
  openLook: openRepoLook, openWorkspaceLook: openWorkspaceRepoLook, budget: () => budgetStatus(), onChange: () => {},
  defaultBranchRef,
  mockEnabled: () => mockEnabled({}),
});
const CHECKOUT_TIMEOUT = 'Worca could not check out the code in time. Try again.';
const MIN_CALL_MS = 1_000;

const jobs = new Map();
const jobKey = (scopeType, scopeKey) => `${scopeType}:${scopeKey}`;
export const isBriefBusy = (scopeType, scopeKey) => jobs.has(jobKey(scopeType, scopeKey));
export const briefSettled = (scopeType, scopeKey) => jobs.get(jobKey(scopeType, scopeKey)) || Promise.resolve();

const coded = (code, msg) => Object.assign(new Error(msg), { code });
const byKey = (a, b) => (a.projectKey < b.projectKey ? -1 : a.projectKey > b.projectKey ? 1 : 0);
const hasGit = (dir) => { try { return !!dir && existsSync(join(dir, '.git')); } catch { return false; } };
const scratchDir = () => { const d = join(worcaHome(), 'tmp', 'requirements'); mkdirSync(d, { recursive: true }); return d; };

function within(p, ms, fallback) {
  let timer;
  const late = new Promise((res) => { timer = setTimeout(() => res(fallback), ms); });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

function notify(d, scopeType, scopeKey) {
  try { d.onChange(scopeType, scopeKey); } catch (e) { console.error('requirements: brief onChange failed:', errText(e)); }
}

export async function briefModel(d, { scopeType, scopeKey, choice } = {}) {
  if (choice) return { engine: choice.engine, model: choice.model ?? null, effort: choice.effort ?? null };
  if (!scopeType) return { engine: 'claude', ...(await interviewModel(d)) };
  const { choice: c } = await briefDefault(scopeOf({ scopeType, scopeKey }), d);
  return { engine: c.engine, model: c.model ?? null, effort: c.effort ?? null };
}

function briefCall(d, { cwd, prompt, model, effort, timeoutMs, engine = 'claude' }) {
  return callModel(d, {
    kind: 'look', cwd, prompt, model, engine, ...(effort ? { effort } : {}), timeoutMs,
    systemPrompt: briefSystemPrompt(engine), maxTurns: BRIEF_MAX_TURNS, permissionRules: { deny: [...REQUIREMENTS_READ_DENY_RULES] },
    noSessionPersistence: true,
  });
}

const SLOW_BASE = Symbol('slow');

async function withBase(list, d, probeMs) {
  const gitMs = probeMs + (GIT_TIMEOUT_MS - STALENESS_TIMEOUT_MS);
  const out = await Promise.all(list.map(async (x) => ({
    ...x, base: await within(Promise.resolve(d.defaultBranchRef(x.dir, { timeout: gitMs })).catch(() => null), probeMs, SLOW_BASE),
  })));
  return {
    dirs: out.filter((x) => x.base && x.base !== SLOW_BASE),
    slow: out.filter((x) => x.base === SLOW_BASE).map((x) => x.name || x.project),
  };
}

export async function briefTarget(scopeType, scopeKey, deps = {}, { probeMs = STALENESS_TIMEOUT_MS } = {}) {
  const d = { ...DEFAULTS, ...deps };
  if (scopeType === 'project') {
    const p = (await d.listProjects()).find((x) => x && x.key === scopeKey);
    const name = (p && p.name) || scopeKey;
    const { dirs, slow } = p && p.exists && hasGit(p.path) ? await withBase([{ project: scopeKey, name, dir: p.path }], d, probeMs) : { dirs: [], slow: [] };
    return { name, dirs, slow };
  }
  const ws = await d.workspaceTarget(scopeKey);
  if (!ws) return { name: scopeKey, description: '', seed: null, dirs: [], leftOut: [], slow: [] };
  const repos = [...(ws.members || [])].filter((m) => m && m.projectKey).sort(byKey).filter((m) => hasGit(m.projectDir));
  const leftOut = repos.slice(REPO_LOOK_MAX_MEMBERS).map((m) => m.projectName || m.projectKey);
  const description = String(ws.description || '');
  let seed = null;
  if (description.trim()) {
    let row = null;
    try { row = await d.readWorkspace(scopeKey); } catch { row = null; }
    const scannedAt = row && row.descriptionOrigin === 'generated' && row.mapSummary ? row.mapSummary.scannedAt : null;
    seed = scannedAt ? { kind: 'workspace-map', scannedAt } : { kind: 'workspace-description' };
  }
  const { dirs, slow } = await withBase(repos.slice(0, REPO_LOOK_MAX_MEMBERS)
    .map((m) => ({ project: m.projectKey, name: m.projectName || m.projectKey, dir: m.projectDir })), d, probeMs);
  return { name: ws.name || scopeKey, description, seed, dirs, leftOut, slow };
}

function assertBriefBudget(d) {
  const b = d.budget();
  if (b && b.blocked) {
    throw new RequirementsError('BUDGET', `The spending limit${b.totalLimitUsd != null ? ` of $${b.totalLimitUsd}` : ''} is reached for this period. Worca can make the brief when the limit resets or is raised.`);
  }
}

function failureOf(err) {
  if (err instanceof RoundError) {
    const m = errText(err);
    return { code: 'BAD_REPLY', message: m === BRIEF_OUT_OF_STEPS ? m : `Worca's reply could not be read (${m}). Try again.` };
  }
  return { code: (err && typeof err.code === 'string' && err.code) || 'FAILED', message: errText(err) };
}

function book(id, costUsd, model, extra = null, made = false) {
  if (!bookable(costUsd, extra)) return;
  try {
    tx(() => {
      if (costUsd > 0) addBriefCost(id, costUsd);
      if (made && extra && extra.costKind) setBriefMadeCost(id, { costUsd, costKind: extra.costKind });
      recordRequirementsCostDelta({ briefId: id, amountUsd: costUsd, model: model || null, ...ledgerExtra(extra) });
    });
  } catch (e) { console.error('requirements: could not book a brief look:', errText(e)); }
}

function cwdsOf(cwd) {
  const out = [cwd];
  try { const real = realpathSync(cwd); if (real !== cwd) out.push(real); } catch {}
  return out;
}

async function mockSources(target) {
  const out = [];
  for (const x of target.dirs) {
    out.push({ project: x.project, branch: x.base.branch, ref: x.base.ref, sha: await commitOf(x.dir, x.base.ref, { timeout: GIT_TIMEOUT_MS }) });
  }
  return out;
}

function runJob(row, target, scopeType, scopeKey, by, d, choice = null) {
  const key = jobKey(scopeType, scopeKey);
  let self = null;
  self = (async () => {
    await null;
    const deadline = Date.now() + BRIEF_TIMEOUT_MS;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), BRIEF_TIMEOUT_MS);
    let look = null;
    let model = null;
    let effort = null;
    let engine = null;
    let cost = 0;
    let spent = null;
    let made = false;
    try {
      let fresh;
      let sources;
      if (d.mockEnabled()) {
        fresh = mockBrief(target.name);
        sources = await mockSources(target);
      } else {
        const scratch = scratchDir();
        if (scopeType === 'project') {
          const x = target.dirs[0];
          look = await d.openLook(x.dir, scratch, { signal: ctrl.signal, ref: x.base.ref });
        } else {
          look = await d.openWorkspaceLook(target.dirs.map((x) => ({ projectKey: x.project, projectName: x.name, projectDir: x.dir })), scratch,
            { signal: ctrl.signal, refs: Object.fromEntries(target.dirs.map((x) => [x.project, x.base.ref])) });
        }
        if (ctrl.signal.aborted) throw coded('TIMEOUT', CHECKOUT_TIMEOUT);
        if (!look) throw coded('NO_REPO', 'Worca could not check out the code. Try again.');
        ({ model, effort, engine } = await briefModel(d, { scopeType, scopeKey, choice }));
        assertBriefBudget(d);
        const now = getBrief(scopeType, scopeKey);
        const members = look.members || null;
        const docs = listAttachments('brief', row.id);
        const prompt = buildBriefPrompt({
          scopeName: target.name, notes: getContext(scopeType, scopeKey).body, workspaceDescription: target.description || '',
          current: now && now.madeAt ? now.sections : null, edited: (now && now.edited) || {}, members, cwd: look.cwd,
          documents: docs.length ? renderDocumentsForPrompt(docs) : '',
        });
        const timeoutMs = deadline - Date.now();
        if (timeoutMs < MIN_CALL_MS) throw coded('TIMEOUT', CHECKOUT_TIMEOUT);
        let reply;
        try { reply = await briefCall(d, { cwd: look.cwd, prompt, model: model || undefined, effort, timeoutMs, engine }); }
        catch (err) { cost = Number(err?.costUsd) || 0; spent = foldCall(null, err); throw err; }
        cost = Number(reply.costUsd) || 0;
        spent = foldCall(null, reply);
        fresh = normalizeBrief(reply.text, { cwds: cwdsOf(look.cwd), members, sources: docs.map((x) => x.name) });
        sources = scopeType === 'project'
          ? [{ project: target.dirs[0].project, branch: target.dirs[0].base.branch, ref: target.dirs[0].base.ref, sha: look.commit || null }]
          : target.dirs.filter((x) => (members || []).includes(x.project))
            .map((x) => ({ project: x.project, branch: x.base.branch, ref: x.base.ref, sha: (look.commits && look.commits[x.project]) || null }));
      }
      const merged = mergeBrief(getBrief(scopeType, scopeKey), fresh);
      saveBriefResult(row.id, { sections: merged.sections, edited: merged.edited, sources, files: fresh.files, seed: target.seed || null, model, engine }, { by });
      made = true;
    } catch (err) {
      try { failBrief(row.id, failureOf(err)); } catch (e) { console.error('requirements: could not record a failed brief:', errText(e)); }
    } finally {
      clearTimeout(timer);
      book(row.id, cost, model, spent && spent.costKind && engine ? { engine, step: 'brief', costKind: spent.costKind, inputTokens: spent.inputTokens, outputTokens: spent.outputTokens } : null, made);
      if (look) { try { await look.close(); } catch (e) { console.error('requirements: could not close a brief look:', errText(e)); } }
      if (jobs.get(key) === self) jobs.delete(key);
      notify(d, scopeType, scopeKey);
    }
  })();
  jobs.set(key, self);
  return self;
}

export async function makeBrief(scopeType, scopeKey, { by = null, choice = null } = {}, deps = {}) {
  const d = { ...DEFAULTS, ...deps };
  const where = scopeType === 'workspace' ? 'workspace' : 'project';
  const assertSwitchOn = () => {
    if (!getContext(scopeType, scopeKey).lookAtCode) {
      throw new RequirementsError('CONFLICT', `Code looks are off for this ${where}. Turn them on under Your notes for Worca.`);
    }
  };
  assertSwitchOn();
  let picked = null;
  if (choice) {
    if (!capabilities(choice.engine).repo) throw new RequirementsError('BAD_REQUEST', `${engineLabel(choice.engine)} can't read the repo, so it can't make a Product brief.`);
    const ok = await checkChoice(choice, d);
    if (!ok.ok) throw new RequirementsError('BAD_REQUEST', ok.error);
    picked = ok.choice;
  }
  const target = await briefTarget(scopeType, scopeKey, d, { probeMs: BRIEF_PRESS_PROBE_MS });
  // Why: No await from here to the job: two presses would both pass the checks and pay for two looks.
  assertSwitchOn();
  const slow = target.slow || [];
  if (scopeType === 'workspace' && slow.length) throw new RequirementsError('CONFLICT', `Worca could not read ${andList(slow)} in time. Try again.`);
  if (!target.dirs.length) {
    if (slow.length) throw new RequirementsError('CONFLICT', 'Worca could not read the repository in time. Try again.');
    throw new RequirementsError('CONFLICT', 'There is no repository to look at.');
  }
  if (isBriefBusy(scopeType, scopeKey)) throw new RequirementsError('BUSY', 'Worca is already making this brief.');
  if (jobs.size >= MAX_BRIEF_JOBS) throw new RequirementsError('BUSY', 'Worca is making other briefs; try again in a moment.');
  assertBriefBudget(d);
  const row = beginBrief(scopeType, scopeKey, { by });
  const job = runJob(row, target, scopeType, scopeKey, by, d, picked);
  notify(d, scopeType, scopeKey);
  return { brief: row, job, target };
}

export function recoverBriefs() {
  let n = 0;
  for (const b of listMakingBriefs()) {
    if (isBriefBusy(b.scopeType, b.scopeKey)) continue;
    failBrief(b.id, { code: 'INTERRUPTED', message: 'The code look did not finish because Worca restarted. Try again.' });
    n += 1;
  }
  return n;
}

export async function briefEstimate(deps = {}) {
  const d = { ...DEFAULTS, ...deps };
  const costs = recentBriefCosts(10).filter((c) => Number.isFinite(c)).sort((a, b) => a - b);
  let costUsd = null;
  if (costs.length) {
    const m = costs.length >> 1;
    const median = costs.length % 2 ? costs[m] : (costs[m - 1] + costs[m]) / 2;
    costUsd = Math.round(median * 100) / 100;
  }
  const { model: id } = await briefModel(d);
  if (!id) return { costUsd, model: null };
  let label = id;
  try { const e = (await d.listModels(null)).find((x) => x && x.id === id); if (e && e.label) label = e.label; } catch {}
  return { costUsd, model: { id, label } };
}

const STALENESS_DEFAULTS = Object.freeze({
  listProjects, workspaceTarget,
  commitOf: (dir, ref) => commitOf(dir, ref, { timeout: GIT_TIMEOUT_MS }),
  isAncestor: (dir, a, b) => isAncestor(dir, a, b, { timeout: GIT_TIMEOUT_MS }),
  commitsAhead: (dir, a, b) => commitsAhead(dir, a, b, { timeout: GIT_TIMEOUT_MS }),
  commitFilesSince: (dir, a, b) => commitFilesSince(dir, a, b, { timeout: GIT_TIMEOUT_MS }),
});
const memo = new Map();
const SLOW = Object.freeze({ known: false, reason: 'slow' });

async function checkSource(src, dir, d) {
  const ref = src.ref || `refs/heads/${src.branch}`;
  const base = { project: src.project, branch: src.branch || null, ref, sha: src.sha };
  const no = (reason) => ({ entry: { ...base, known: false, reason }, commits: [], partial: false });
  if (!dir || !existsSync(dir)) return no('missing');
  if (!(await d.commitOf(dir, ref))) return no('branch-gone');
  if (!(await d.isAncestor(dir, src.sha, ref))) return no('rewritten');
  const n = await d.commitsAhead(dir, src.sha, ref);
  if (n == null) return no('rewritten');
  const list = await d.commitFilesSince(dir, src.sha, ref);
  if (!list) return no('slow');
  const commits = Array.isArray(list.commits) ? list.commits : [];
  return { entry: { ...base, known: true, commits: n }, commits, partial: n > FILES_MAX || commits.length >= FILES_MAX };
}

async function gitProject(brief, src, d) {
  const p = (await d.listProjects()).find((x) => x && x.key === brief.scopeKey);
  return { results: [await checkSource(src, p && p.exists !== false ? p.path : null, d)] };
}

async function gitWorkspace(brief, sources, d) {
  const ws = await d.workspaceTarget(brief.scopeKey);
  const members = [...((ws && ws.members) || [])].filter((m) => m && m.projectKey).sort(byKey);
  const byProject = new Map(members.map((m) => [m.projectKey, m]));
  const names = Object.fromEntries(members.map((m) => [m.projectKey, m.projectName || m.projectKey]));
  const results = await Promise.all(sources.filter((s) => byProject.has(s.project)).map((s) => checkSource(s, byProject.get(s.project).projectDir, d)));
  const covered = new Set((brief.sources || []).map((s) => s && s.project));
  const added = members.filter((m) => hasGit(m.projectDir)).slice(0, REPO_LOOK_MAX_MEMBERS)
    .filter((m) => !covered.has(m.projectKey)).map((m) => m.projectName || m.projectKey);
  return { results, names, added };
}

function staleness(brief, src, git) {
  const touched = (known) => touchedAreas(brief.sections, brief.edited, known.map((r) => ({ project: r.entry.project, commits: r.commits })));
  if (brief.scopeType !== 'workspace') {
    const r = git.results[0];
    if (!r.entry.known) return { known: false, reason: r.entry.reason, branch: src.branch || null, sha: src.sha };
    const t = touched([r]);
    return { known: true, commits: r.entry.commits, touching: t.touching, areas: t.areas, checked: t.checked, partial: r.partial, sources: [r.entry] };
  }
  const known = git.results.filter((r) => r.entry.known);
  const unknown = git.results.filter((r) => !r.entry.known).map((r) => git.names[r.entry.project] || r.entry.project);
  const entries = git.results.map((r) => r.entry);
  if (!git.results.length) return { known: false, reason: 'removed', unknown, added: git.added, sources: entries };
  if (!known.length) return { known: false, reason: (entries[0] && entries[0].reason) || 'missing', unknown, added: git.added, sources: entries };
  const t = touched(known);
  return {
    known: true, commits: known.reduce((n, r) => n + r.entry.commits, 0), touching: t.touching, areas: t.areas, checked: t.checked,
    partial: known.some((r) => r.partial), unknown, added: git.added, sources: entries,
  };
}

const isSlow = (git) => git.results.some((r) => r.entry.reason === 'slow');

export async function briefStaleness(brief, deps = {}) {
  if (!brief || !brief.madeAt) return null;
  const sources = (brief.sources || []).filter((s) => s && typeof s.sha === 'string' && s.sha && s.project);
  if (!sources.length) return null;
  const key = `${brief.id}:${brief.madeAt}`;
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < MEMO_MS) return staleness(brief, sources[0], hit.git);
  const d = { ...STALENESS_DEFAULTS, ...deps };
  const run = brief.scopeType === 'workspace' ? gitWorkspace(brief, sources, d) : gitProject(brief, sources[0], d);
  let git;
  try { git = await within(run, STALENESS_TIMEOUT_MS, SLOW); } catch { git = SLOW; }
  if (git === SLOW) return { ...SLOW };
  const now = Date.now();
  for (const [k, v] of memo) if (now - v.at >= MEMO_MS) memo.delete(k);
  if (isSlow(git)) memo.delete(key);
  else memo.set(key, { at: now, git });
  return staleness(brief, sources[0], git);
}
