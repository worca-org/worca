import { PR_OPEN_LABELS, PR_SEQUENCE_WAITING, prExemptText } from '../shared/pr-auto.mjs';
import { readRunPrAuto, setRunPrOutcome, logToRun } from './pr-auto.mjs';
import { readPrState, readMemberPrStates } from './runs/run-record.mjs';
import { readPipelineStateById } from './runs/run-lookup.mjs';
import { branchExists, commitsAhead } from './git-info.mjs';
import { addNotification } from './notifications.mjs';
import { withBillTo, normalizeBillTo } from './billing.mjs';
import { asPersonMode } from './github-credentials.mjs';
import { personGithubToken } from './broker-client.mjs';
import { forgeOf, parseRemoteUrl } from './forge.mjs';
import { workspaceMembers, liveFeature, runCommits } from './workspace-prs.mjs';
import { readRunSequence, sequenceOfPipeline, sequenceOwner, setSequencePrUrl } from './run-sequences.mjs';
import { RETAIN_REASONS } from './run-manifest.mjs';
import { memberRunNumber } from '../shared/run-sequence-words.mjs';
import { ENDED_SET } from '../shared/run-status.mjs';

const NOT_OPENED = 'Pull request not opened';
const SEQUENCE_CANCELED = 'the run sequence was canceled';
export const SEQUENCE_PLANNING_NO_PR = 'the planning run of a run sequence opens no pull request';
export const NO_WORK = 'the runs committed no work';

export async function accountCheck({ startedBy, repoUrls = [], env = process.env, personGithubToken: tokenFor = personGithubToken } = {}) {
  if (!asPersonMode(env)) return { ok: true };
  if (!repoUrls.some((url) => forgeOf(parseRemoteUrl(url)) === 'github')) return { ok: true };
  const person = normalizeBillTo(startedBy);
  const who = person && person !== 'local' ? person : null;
  if (!who) {
    return { ok: false, reason: `pull requests on this deployment go out as the person who started the run, and ${startedBy || 'nobody'} is not a signed-in person` };
  }
  try { await tokenFor(who); return { ok: true }; }
  catch (err) {
    return { ok: false, reason: `${who} has no usable GitHub account for pushes (${err?.message || err}). Connect one in Settings › My credentials, then use Create PR.` };
  }
}

let current = null;
export function setPrAutoFinisher(finisher) { current = finisher || null; }
export function prAutoFinisher() { return current; }

const DEFAULTS = {
  readRunPrAuto, setRunPrOutcome, logToRun,
  readPrState, readMemberPrStates, readState: readPipelineStateById, branchExists, commitsAhead, addNotification, withBillTo, accountCheck,
  readRunSequence, sequenceOfPipeline, sequenceOwner, setSequencePrUrl, noteSequenceStates: async () => {},
  now: () => new Date().toISOString(),
  pushRemoteUrls: async () => [], changed: () => {},
};

const urlsOf = (r) => (Array.isArray(r.prs) ? r.prs.filter((p) => p.url && !p.existed).map((p) => p.url) : [r.url]);
const stepOf = (c) => (c && c.step ? ` at git ${c.step}` : '');
const keptBranch = (st) => (st ? [st.branch, ...Object.values(st.branches || {})].find((b) => b && b.commitFailed) : null);
const commitFailedBranch = (st) => (st ? [st.branch, ...Object.values(st.branches || {})]
  .find((b) => b && b.commitFailed && b.commitFailed.code !== RETAIN_REASONS.NOT_WRITTEN) : null);

export function commitFailedReason(st) {
  const failed = commitFailedBranch(st);
  return failed ? `the run kept uncommitted work (commit failed${stepOf(failed.commitFailed)})` : null;
}

export async function noWorkReason(st, deps = DEFAULTS) {
  if (st.target === 'workspace') return null;
  const feature = liveFeature(st.branch);
  const work = feature ? await runCommits({ projectDir: st.projectDir, source: st.branch.source, feature }, deps) : 0;
  return work > 0 ? null : `the run committed no work on ${feature || 'a branch'}`;
}

export function uncommittedMember(members, readState) {
  return members.find((m) => m.state === 'done' && m.run && !m.plans && keptBranch(readState(m.run))) || null;
}

export function createPrAutoFinisher(deps = {}) {
  const d = { ...DEFAULTS, ...deps };
  const runsBusy = new Set();
  const sequencesBusy = new Set();
  const outcome = (status, final, extra = {}) => ({ status, final, ...extra, at: d.now() });
  let logChain = Promise.resolve();
  const say = (pipelineId, level, text) => { if (pipelineId) logChain = logChain.then(() => d.logToRun(pipelineId, level, text)).catch(() => {}); };

  function notifyProblem({ pipelineId = null, projectDir = null, message }) {
    try {
      d.addNotification({ kind: 'pr_auto', severity: 'problem', pipelineId, projectDir, title: NOT_OPENED, message });
      d.changed('notifications-changed');
    } catch {}
  }
  const draftFallbackLogger = (pipelineId) => ({ memberKey, name, error }) => say(pipelineId, 'warn',
    `Draft pull requests are not available for ${name || memberKey || 'this repository'} (${error}): opened it ready for review instead.`);

  function record(pipelineId, o, { quiet = false } = {}) {
    d.setRunPrOutcome(pipelineId, o);
    if (!quiet && (o.status === 'skipped' || o.status === 'failed')) say(pipelineId, o.status === 'failed' ? 'warn' : 'info', `${NOT_OPENED}: ${o.reason}`);
    return o;
  }

  const repoDirsOf = (st) => (st.target === 'workspace'
    ? workspaceMembers(st).filter((m) => m.workMode !== 'folder' && m.projectDir).map((m) => m.projectDir)
    : [st.projectDir].filter(Boolean));

  function failed(st, final, reason) {
    notifyProblem({ pipelineId: st.id, projectDir: st.projectDir, message: reason });
    return record(st.id, outcome('failed', final, { reason }));
  }

  async function gate(st, final) {
    if (st.status !== 'done') return record(st.id, outcome('skipped', false, { reason: `the run ended with status ${st.status}` }));
    const failedReason = commitFailedReason(st);
    if (failedReason) return record(st.id, outcome('skipped', final, { reason: failedReason }));
    const had = d.readPrState(st.id);
    const memberPrs = Object.values(d.readMemberPrStates(st.id) || {});
    const live = [had, ...memberPrs].find((p) => p && p.url && p.state !== 'CLOSED');
    if (live) return record(st.id, outcome('skipped', final, { reason: `the run already has one (${live.url})` }));
    let noWork;
    try { noWork = await noWorkReason(st, d); } catch (err) { return failed(st, final, `${err.message}. Use Create PR on the run's page.`); }
    if (noWork) return record(st.id, outcome('skipped', final, { reason: noWork }));
    const account = await d.accountCheck({ startedBy: st.startedBy, repoUrls: await d.pushRemoteUrls(repoDirsOf(st)) });
    return account.ok ? null : failed(st, final, account.reason);
  }

  const openedLine = (draft, url) => `Opened ${draft ? 'a draft pull request' : 'a pull request ready for review'}: ${url}`;

  async function openRun(st, pa) {
    const stopped = await gate(st, true);
    if (stopped) return stopped;
    const wantDraft = pa.open === 'draft';
    const r = await d.withBillTo(st.startedBy, () => d.openRunPrs(st.id, { draft: wantDraft, actor: st.startedBy || 'worca', onDraftFallback: draftFallbackLogger(st.id) }));
    if (r.ok) {
      if (r.existed) return record(st.id, outcome('skipped', true, { reason: `the run already has one (${r.url})` }));
      const draft = !!r.newDraft;
      for (const url of urlsOf(r)) say(st.id, 'info', openedLine(draft, url));
      for (const p of r.prs || []) if (!p.url) say(st.id, 'warn', `${NOT_OPENED} for ${p.name}: ${p.error}`);
      d.changed('pipelines-changed');
      return record(st.id, outcome('opened', true, { urls: urlsOf(r), draft, fellBack: !!r.fellBack }));
    }
    if (r.error === 'the run changed no repository') return record(st.id, outcome('skipped', true, { reason: r.error }));
    return failed(st, true, r.error);
  }

  async function openOwnMemberPr(st, wantDraft, final) {
    const stopped = await gate(st, final);
    if (stopped) return stopped;
    const r = await d.withBillTo(st.startedBy, () => d.openMemberPr(st.id, { actor: st.startedBy || 'worca', draft: wantDraft, onDraftFallback: draftFallbackLogger(st.id) }));
    if (!r.ok) return failed(st, final, r.error);
    if (r.existed || r.pr?.existed) return record(st.id, outcome('skipped', final, { reason: `the run already has one (${r.pr.url})` }));
    const draft = !!r.newDraft;
    say(st.id, 'info', openedLine(draft, r.pr.url));
    d.changed('pipelines-changed');
    return record(st.id, outcome('opened', final, { urls: [r.pr.url], draft, fellBack: !!r.fellBack }));
  }

  async function settleSequenceMember(st, seq) {
    try { return await sequenceMemberOutcome(st, d.readRunSequence(seq.id)); }
    finally {
      // Why: A throw here would record the member's pull request as failed for good, although nothing failed.
      try { await d.noteSequenceStates(); } catch {}
    }
  }

  async function sequenceMemberOutcome(st, v) {
    if (st.status !== 'done') return record(st.id, outcome('skipped', false, { reason: `the run ended with status ${st.status}` }));
    if (!v) return null;
    if (v.pr.open === 'none') return record(st.id, outcome('skipped', true, { reason: `the run sequence's setting is ${PR_OPEN_LABELS.none}` }), { quiet: true });
    const planning = v.members.some((m) => m.plans && m.run === st.id);
    if (planning && v.pr.mode === 'stacked') return record(st.id, outcome('skipped', true, { reason: SEQUENCE_PLANNING_NO_PR }), { quiet: true });
    if (v.pr.mode === 'stacked') return openOwnMemberPr(st, v.pr.open === 'draft', true);
    if (v.canceledAt) return record(st.id, outcome('skipped', true, { reason: SEQUENCE_CANCELED }), { quiet: true });
    const o = outcome('waiting', false, { reason: PR_SEQUENCE_WAITING });
    d.setRunPrOutcome(st.id, o);
    say(st.id, 'info', PR_SEQUENCE_WAITING);
    return o;
  }

  async function settle(settled) {
    if (!settled?.id || !ENDED_SET.has(settled.status)) return null;
    const pa = d.readRunPrAuto(settled.id);
    if (!pa || pa.outcome?.final) return null;
    const st = settled.startedBy ? settled : { ...settled, startedBy: d.readState(settled.id)?.startedBy ?? null };
    const seq = d.sequenceOfPipeline(st.id);
    if (seq) return settleSequenceMember(st, seq);
    if (pa.exempt) return record(st.id, outcome('skipped', st.status === 'done', { reason: prExemptText(pa.exempt) }), { quiet: true });
    if (pa.open === 'none') return record(st.id, outcome('skipped', true, { reason: `the run's setting is ${PR_OPEN_LABELS.none}` }), { quiet: true });
    return openRun(st, pa);
  }

  async function afterSettled(st) {
    const id = st?.id;
    if (!id || runsBusy.has(id)) return null;
    runsBusy.add(id);
    try { return await settle(st); }
    catch (err) {
      const reason = `the pull request step failed: ${err?.message || err}`;
      try { return record(id, outcome('failed', st.status === 'done', { reason })); } catch { return null; }
    } finally { runsBusy.delete(id); await logChain; }
  }

  async function onSequenceEnded(id) {
    if (!id || sequencesBusy.has(id)) return null;
    sequencesBusy.add(id);
    let done = [];
    let planning = null;
    const attempt = { tried: false, opened: false };
    try {
      const v = d.readRunSequence(id);
      if (!v || v.pr.mode !== 'one' || v.pr.open === 'none' || v.pr.url) return null;
      if (v.canceledAt || v.state === 'done') planning = v.members.find((m) => m.plans && m.state === 'done' && m.run) || null;
      done = v.members.filter((m) => m.state === 'done' && m.run && !m.plans);
      return await endSequence(v, done, attempt);
    } catch (err) {
      console.error(`[worca] run sequence ${id}: the pull request step failed: ${err?.message || err}`);
      try { return settleMembers(done, outcome('failed', true, { reason: `the pull request step failed: ${err?.message || err}` })); } catch { return null; }
    } finally {
      if (planning) {
        // Why: A throw here would leave the sequence marked busy until a restart, and its page offers no Create PR.
        try { record(planning.run, outcome('skipped', true, { reason: SEQUENCE_PLANNING_NO_PR }), { quiet: true }); } catch {}
      }
      sequencesBusy.delete(id);
      if (attempt.tried && !attempt.opened) { try { d.changed('run-groups-changed'); } catch {} }
      await logChain;
    }
  }

  function settleMembers(members, o, opts) {
    for (const m of members) record(m.run, o, opts);
    return o;
  }

  async function endSequence(v, done, attempt) {
    if (v.canceledAt) return settleMembers(done, outcome('skipped', true, { reason: SEQUENCE_CANCELED }), { quiet: true });
    if (v.state !== 'done' || !done.length) return null;
    attempt.tried = true;
    const owner = d.sequenceOwner(v.id) || {};
    const logTo = done[done.length - 1].run;
    const kept = uncommittedMember(done, d.readState);
    if (kept) {
      const why = `run ${memberRunNumber(v, kept) ?? kept.position} kept uncommitted work, so the last branch does not hold every run's work. Create each run's PR from its page.`;
      const text = `One pull request for “${v.title}” was not opened: ${why}`;
      notifyProblem({ pipelineId: kept.run, projectDir: owner.projectDir || null, message: text });
      say(kept.run, 'warn', text);
      return settleMembers(done, outcome('skipped', true, { reason: why }), { quiet: true });
    }
    const starter = owner.createdBy || null;
    const account = await d.accountCheck({ startedBy: starter, repoUrls: await d.pushRemoteUrls(owner.projectDir ? [owner.projectDir] : []) });
    if (!account.ok) {
      notifyProblem({ pipelineId: logTo, projectDir: owner.projectDir || null, message: `${NOT_OPENED} for “${v.title}”: ${account.reason}` });
      return settleMembers(done, outcome('failed', true, { reason: account.reason }));
    }
    let fellBack = false;
    const r = await d.withBillTo(starter, () => d.openSequencePr(v, { actor: starter || 'worca', draft: v.pr.open === 'draft',
      onDraftFallback: (e) => { fellBack = true; draftFallbackLogger(logTo)({ ...e, name: `“${v.title}”` }); } }));
    if (r && r.ok) {
      attempt.opened = true;
      d.setSequencePrUrl(v.id, r.url);
      const draft = !!r.newDraft;
      say(logTo, 'info', openedLine(draft, r.url));
      d.changed('pipelines-changed');
      d.changed('run-groups-changed');
      return settleMembers(done, outcome('opened', true, { urls: [r.url], draft, fellBack: fellBack || !!r.fellBack }), { quiet: true });
    }
    const reason = r?.error || 'the pull request could not be opened';
    if (reason === NO_WORK) return settleMembers(done, outcome('skipped', true, { reason }));
    notifyProblem({ pipelineId: logTo, projectDir: owner.projectDir || null, message: `${NOT_OPENED} for “${v.title}”: ${reason}` });
    return settleMembers(done, outcome('failed', true, { reason }));
  }

  const isOpeningSequence = (id) => sequencesBusy.has(id);
  const isSettlingRun = (id) => runsBusy.has(id);
  return { afterSettled, onSequenceEnded, isOpeningSequence, isSettlingRun };
}
