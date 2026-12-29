import { applyActionsChange } from '../../src/core/ask/actions-deps.mjs';
import { actionsEventPrompt, actionsNoticeText } from '../../src/core/ask/actions-proposal.mjs';
import { applyAwayChange } from '../../src/core/ask/away-deps.mjs';
import { awayEventPrompt, awayNoticeText } from '../../src/core/ask/away-proposal.mjs';
import { cloneEventPrompt, cloneNoticeText } from '../../src/core/ask/clone-proposal.mjs';
import { applyEnvironmentChange, envEventPrompt, envNoticeText } from '../../src/core/ask/env-proposal.mjs';
import { deepStrings } from '../../src/core/ask/mask-guard.mjs';
import { applyMcpChange } from '../../src/core/ask/mcp-deps.mjs';
import { mcpEventPrompt, mcpNoticeText, scrub } from '../../src/core/ask/mcp-proposal.mjs';
import { applyMetricsChange } from '../../src/core/ask/metrics-deps.mjs';
import { metricsEventPrompt, metricsNoticeText } from '../../src/core/ask/metrics-proposal.mjs';
import { applyModelChange } from '../../src/core/ask/model-deps.mjs';
import { modelEventPrompt, modelNoticeText } from '../../src/core/ask/model-proposal.mjs';
import { applyPolicyChange } from '../../src/core/ask/policy-deps.mjs';
import { policyEventPrompt, policyNoticeText } from '../../src/core/ask/policy-proposal.mjs';
import { applyProjectChange } from '../../src/core/ask/project-deps.mjs';
import { projectEventPrompt, projectNoticeText } from '../../src/core/ask/project-proposal.mjs';
import { applyProxyChange } from '../../src/core/ask/proxy-deps.mjs';
import { proxyEventPrompt, proxyNoticeText } from '../../src/core/ask/proxy-proposal.mjs';
import { redactAskText } from '../../src/core/ask/redact.mjs';
import { scheduleEventPrompt, scheduleNoticeText } from '../../src/core/ask/schedule-spec.mjs';
import { chatScopeOf } from '../../src/core/ask/scope.mjs';
import { applyScriptCard, scriptEventPrompt, scriptNoticeText } from '../../src/core/ask/script-approval.mjs';
import { defaultScriptDeps as askScriptDeps } from '../../src/core/ask/script-deps.mjs';
import { getThread as askGetThread } from '../../src/core/ask/store.mjs';
import { webEventPrompt, webNoticeText } from '../../src/core/ask/web-proposal.mjs';
import { applyWorkspaceChange } from '../../src/core/ask/workspace-deps.mjs';
import { workspaceEventPrompt, workspaceNoticeText } from '../../src/core/ask/workspace-proposal.mjs';
import { mockEnabled } from '../../src/core/claude-runner.mjs';
import { publicBuildJob, startEnvironmentBuild } from '../../src/core/exec-env/build.mjs';
import { FS_OUTSIDE_ALLOWED, checkInside, outsideAllowedMessage } from '../../src/core/fs-scope.mjs';
import { scrubGitText } from '../../src/core/git-text.mjs';
import { actorOf, resolveIdentity } from '../../src/core/identity.mjs';
import { displayPath, normalizeProjectPath } from '../../src/core/projects.mjs';
import { PROXY_AGENT_TEXT } from '../../src/core/proxy-host.mjs';
import { HARDENED_CLONE_ONLY_TEXT, isHardenedBox } from '../../src/core/security-posture.mjs';
import { addAskWebHost } from '../../src/core/settings.mjs';
import { hostAllowed as askHostAllowed } from '../../src/core/web-allowlist.mjs';
import { RESCAN_CHOICES, memoGitProbe, readWorkspace, removeWorkspaceMember } from '../../src/core/workspaces.mjs';
import { errText } from '../../src/shared/error-text.mjs';
import { formatInstant } from '../../src/shared/schedule/recurrence.mjs';
import { GONE_STEP_REASON, GONE_STEP_TEXT } from '../../src/shared/workflow-capabilities.mjs';

async function applyScheduleCard(ctx, card, { by = null, bySource = null } = {}) {
  const map = { run_now: ['run-now', {}], move: ['patch', card.patch || {}], edit: ['patch', card.patch || {}], cancel: ['delete', {}], delete: ['delete', {}] };
  const m = map[card.action];
  if (!m) return { ok: false, error: `unknown schedule action "${card.action}"` };
  const r = await ctx.scheduleVerb(m[0], card.id, m[1], { by, bySource });
  if (r.status !== 200) return { ok: false, error: (r.body && r.body.error) || `failed (${r.status})` };
  const b = r.body || {};
  let detail = '';
  if (card.action === 'run_now' && b.status === 'skipped') detail = `nothing started: ${b.failReason}`;
  else if (card.action === 'run_now') {
    detail = b.status === 'failed' ? `could not start: ${b.failReason || 'unknown error'}`
      : b.status === 'fired' ? `started${b.pipelineId ? ` as run ${b.pipelineId}` : ''}` : 'starting within seconds';
    if (b.status === 'failed') return { ok: false, error: `could not start: ${b.failReason || 'unknown error'}`, runId: b.runId };
  } else if (card.action === 'move') detail = card.after && card.after.when ? `now at ${card.after.when}` : card.after && card.after.afterRun ? `now after ‘${card.after.afterRun.title || card.after.afterRun.id}’` : 'moved';
  else if (card.action === 'edit') {
    const it = b.item;
    detail = !it ? 'changed'
      : it.nextRunAt ? `next run ${formatInstant(Date.parse(it.nextRunAt), it.tz || 'UTC')}`
        : it.status === 'paused' && it.pauseReason === GONE_STEP_REASON ? `still paused. ${GONE_STEP_TEXT}`
        : it.status === 'paused' ? 'still paused (resume it to run again)' : `the schedule is ${it.status}`;
  }
  else detail = card.action === 'cancel' ? 'canceled' : 'deleted';
  return { ok: true, detail, ...(b.runId ? { runId: b.runId } : {}), ...(b.pipelineId ? { pipelineId: b.pipelineId } : {}) };
}

async function applyWorkspaceCard(ctx, card, body) {
  const wid = card.change && card.change.workspaceId;
  if (wid) return ctx.workspaceTurn(wid, async () => scanChangedWorkspace(ctx, card, await changeWorkspace(ctx, card, body, wid)));
  const made = await changeWorkspace(ctx, card, body, null);
  return ctx.workspaceTurn(made.result.workspaceId, () => scanChangedWorkspace(ctx, card, made));
}
async function changeWorkspace(ctx, card, body, wid) {
  if (card.kind !== 'create' && card.kind !== 'rename' && wid && ctx.workspaceMembersBusy(wid)) {
    throw new Error('cannot change the members of a workspace while a run or scan owns it');
  }
  const before = wid ? await readWorkspace(wid) : null;
  let rescanMode = 'full';
  let rec = null;
  const git = memoGitProbe();
  if (card.kind === 'remove_member') {
    rec = ctx.removeRecommendation(wid, card.change && card.change.projectPath, git);
    const pick = RESCAN_CHOICES.includes(body.rescan) ? body.rescan
      : card.rescanAsked && RESCAN_CHOICES.includes(card.rescan) ? card.rescan : rec.level;
    rescanMode = pick === 'partial' && !rec.partialAvailable ? rec.level : pick;
  }
  const result = await applyWorkspaceChange(card, card.kind === 'remove_member' ? { remove: (w, p) => removeWorkspaceMember(w, p, { git }) } : {});
  return { result, before, rec, rescanMode };
}
async function scanChangedWorkspace(ctx, card, { result, before, rec, rescanMode }) {
  if (card.kind !== 'rename') {
    const ws = await readWorkspace(result.workspaceId);
    if (ws) {
      let rescan = await ctx.afterMembersChanged(ws, ws.projectPaths.filter((p) => !(before?.projectPaths || []).includes(p)), { rescan: rescanMode, seedPick: card.kind === 'create' });
      const short = rescan.mode === 'none' ? ctx.prunedNote(rec) : null;
      if (short) rescan = { ...rescan, note: short };
      const what = rescan.mode === 'none' ? 'map pruned, not re-scanned'
        : rescan.runId ? (rescan.mode === 'partial' ? 'partial re-scan (the overview and notes are rewritten)' : 're-scanning the workspace')
        : rescan.needsModel ? 'no re-scan (the workspace has no scan model yet; pick one with Re-scan on its page)'
        : rescan.engineRefused?.overridable === true ? `no re-scan (${String(rescan.skipped).replace(/(,? or |; )tick Allow unguarded to run it (without them|with them as a partial guard)/g, '')}); press Re-scan on the workspace page to allow it`
        : `no re-scan (${rescan.skipped || 'it could not start'})`;
      result = { ...result, rescan: rescan.mode, ...(rescan.runId ? { rescanRunId: rescan.runId } : {}),
        detail: `${result.detail} · ${what}${rescan.note ? `, ${rescan.note}` : ''}` };
    }
  }
  ctx.emitChanged('workspaces-changed', card.kind === 'create' ? 'created' : card.kind === 'rename' ? 'renamed' : 'members');
  if (result.clearedHomes.includes('policy')) ctx.emitChanged('team-policy-changed', 'policy-home');
  return result;
}

const notFromAgent = (ctx, req, answer) => (ctx.agentMayBeCaller(req) ? answer : null);
const withCode = (err) => ({ ok: false, error: errText(err), code: (err && err.code) || 'ERROR' });
const withGitWords = (err) => ({ ...withCode(err), ...(err && err.hint ? { hint: err.hint } : {}), ...(err && err.stderr ? { stderr: scrubGitText(redactAskText(err.stderr)) } : {}) });
const EXEC_ENV_AGENT_REFUSAL = { status: 403, body: { error: 'Sandbox environments cannot be changed or built from inside the container while agent isolation is on. Open Worca through its published address.', code: 'EXEC_ENV_AGENT_BLOCKED' } };
const EXEC_ENV_ORIGIN_REFUSAL = { status: 403, body: { error: 'Sandbox environments can only be changed from pages served by this Worca.', code: 'EXEC_ENV_CROSS_ORIGIN' } };

const CARD_KINDS = Object.freeze({
  metrics: {
    chatApp: true,
    words: [metricsEventPrompt, metricsNoticeText],
    steps: () => ({ apply: (card) => applyMetricsChange(card), failure: withGitWords }),
  },
  policy: {
    chatApp: true,
    words: [policyEventPrompt, policyNoticeText],
    steps: () => ({ apply: (card) => applyPolicyChange(card), failure: withGitWords }),
  },
  away: {
    chatApp: true,
    words: [awayEventPrompt, awayNoticeText],
    steps: ({ ctx }) => ({
      apply: (card) => applyAwayChange(card),
      failure: withGitWords,
      after: () => {
        ctx.emitChanged('settings-changed');
        for (const e of ctx.runs.values()) { try { e.orch?.nightConfigChanged?.(); } catch {} }
      },
    }),
  },
  schedule: {
    chatApp: true,
    words: [scheduleEventPrompt, scheduleNoticeText],
    steps: ({ ctx, req }) => ({ apply: (card) => applyScheduleCard(ctx, card, { by: actorOf(req), bySource: resolveIdentity(req).source }) }),
  },
  model: {
    chatApp: true,
    words: [modelEventPrompt, modelNoticeText],
    steps: ({ ctx }) => ({ apply: async (card) => { const result = await applyModelChange(card); ctx.emitChanged('settings-changed'); return result; } }),
  },
  web: {
    chatApp: true,
    words: [webEventPrompt, webNoticeText],
    steps: ({ ctx, threadId }) => ({
      checkBody: (body) => (body.state === 'applied' && body.scope !== 'chat' && body.scope !== 'always' ? 'scope must be "chat" or "always"' : null),
      apply: async (card, { scope }) => {
        const host = card.change?.host;
        const now = ctx.askWebAccessFor(threadId, askGetThread(threadId)?.context || {});
        if (!now.enabled) throw new Error('web access is off for this chat. Switch it on in Settings → Chat → Web access');
        if (Array.isArray(now.teamCap) && !askHostAllowed(host, now.teamCap)) throw new Error(`${host} is outside the team policy's web allowlist`);
        if (scope === 'always') { await addAskWebHost(host); ctx.emitChanged('settings-changed'); }
        return { ok: true, scope };
      },
    }),
  },
  clone: { chatApp: true, words: [cloneEventPrompt, cloneNoticeText], steps: null },
  project: {
    chatApp: true,
    words: [projectEventPrompt, projectNoticeText],
    steps: ({ ctx, req }) => ({
      apply: async (card) => {
        const ch = card.change || {};
        if (ch.kind === 'add' && isHardenedBox()) throw Object.assign(new Error(HARDENED_CLONE_ONLY_TEXT), { code: 'HARDENED_CLONE_ONLY' });
        if (ch.kind === 'add' && ctx.fsLimitedHere(req)) {
          const p = normalizeProjectPath(ch.path);
          if (!p || !(await checkInside(p, await ctx.fsAllowedRoots())).inside) {
            throw Object.assign(new Error(outsideAllowedMessage(p || String(ch.path))), { code: FS_OUTSIDE_ALLOWED });
          }
        }
        await ctx.pinUiLevel();
        const { project } = await applyProjectChange(card);
        try { ctx.afterProjectRegistered(project); } catch {}
        return { ok: true, project: { key: project.key, name: project.name, path: project.path, displayPath: displayPath(project.path), vcs: project.vcs },
          scope: { pinned: true, projectKey: project.key } };
      },
      failure: (err) => ({ ok: false, code: err?.code || 'FAILED', error: errText(err) }),
      startTurn: (threadId, block) => {
        if (block.state !== 'applied') return ctx.startCardEventTurn(threadId, block);
        const { card } = block;
        const said = { cardId: block.id, state: 'applied', card, result: card.result };
        return ctx.startScopeEventTurn(threadId, { scope: card.result.scope,
          text: projectEventPrompt(deepStrings(said, redactAskText)), notice: projectNoticeText(said) });
      },
    }),
  },
  workspace: {
    chatApp: true,
    words: [workspaceEventPrompt, workspaceNoticeText],
    steps: ({ ctx }) => ({ apply: (card, body) => applyWorkspaceCard(ctx, card, body), failure: withCode }),
  },
  actions: {
    chatApp: false,
    words: [actionsEventPrompt, actionsNoticeText],
    steps: ({ ctx, req }) => ({
      gate: () => notFromAgent(ctx, req, ctx.ACTIONS_AGENT_REFUSAL),
      apply: (card) => applyActionsChange(card),
      failure: (err) => { const r = withCode(err); return err && err.field ? { ...r, error: `${r.error} (${err.field})` } : r; },
    }),
  },
  mcp: {
    chatApp: true,
    words: [mcpEventPrompt, mcpNoticeText],
    steps: ({ ctx, req, threadId }) => ({
      gate: () => notFromAgent(ctx, req, ctx.ACTIONS_AGENT_REFUSAL),
      beforeApply: () => (ctx.askInFlight(threadId) ? { status: 409, body: { error: 'turn in flight' } } : null),
      apply: (card) => applyMcpChange(card),
      failure: (err) => { const r = withCode(err); return { ...r, error: scrub(r.error) }; },
    }),
  },
  proxy: {
    chatApp: true,
    words: [proxyEventPrompt, proxyNoticeText],
    steps: ({ ctx, req }) => ({
      gate: () => notFromAgent(ctx, req, { status: 403, body: { error: PROXY_AGENT_TEXT, code: 'PROXY_AGENT_BLOCKED' } }),
      apply: (card) => applyProxyChange(card, { saveSettings: (p) => ctx.proxyHost.saveSettings(p), test: (p) => ctx.proxyHost.test(p, { record: true }) }),
      failure: withCode,
      after: () => ctx.emitChanged('settings-changed'),
    }),
  },
  environment: {
    chatApp: true,
    words: [envEventPrompt, envNoticeText],
    steps: ({ ctx, req }) => ({
      gate: () => notFromAgent(ctx, req, EXEC_ENV_AGENT_REFUSAL) || (ctx.terminalSameOrigin(req) ? null : EXEC_ENV_ORIGIN_REFUSAL),
      apply: (card) => applyEnvironmentChange(card, { startBuild: ({ projectKey, backend }) => startEnvironmentBuild({ projectKey, backend, mock: mockEnabled(),
        onState: (j) => ctx.broadcast({ type: 'exec-env-build-changed', job: publicBuildJob(j) }) }) }),
      failure: withCode,
    }),
  },
  'script-approval': {
    chatApp: false,
    words: [scriptEventPrompt, scriptNoticeText],
    steps: ({ ctx, req, threadId }) => ({
      gate: () => notFromAgent(ctx, req, ctx.ACTIONS_AGENT_REFUSAL),
      apply: async (card) => {
        const result = await applyScriptCard(card, { scripts: askScriptDeps({ threadId }).scripts, pin: chatScopeOf(askGetThread(threadId)?.context) });
        if (result.ok && card.kind === 'save') ctx.emitChanged('scripts-changed', 'updated');
        return result;
      },
    }),
  },
  'run-stop': {
    chatApp: true,
    steps: ({ ctx, req }) => ({
      startTurn: null,
      apply: async (card) => { const r = await ctx.askChatActions.stop(card, { actor: actorOf(req) }); return r.ok ? { ok: true } : { ok: false, code: r.code, error: r.error }; },
      failure: (err) => ({ ok: false, code: 'ERROR', error: errText(err) }),
    }),
  },
  'design-sound': { chatApp: false },
  'design-gate': { chatApp: false },
  'design-round': { chatApp: true },
  'design-questions': { chatApp: true },
  'canvas-edit': { chatApp: true },
  'workflow-build': { chatApp: true },
  'agent-draft': { chatApp: true },
  'script-draft': { chatApp: true },
  workflow: { chatApp: true },
  command: { chatApp: true },
  question: { chatApp: true },
  'scope-switch': { chatApp: true },
  receipt: { chatApp: true },
  progress: { chatApp: true },
  files: { chatApp: true },
  changes: { chatApp: true },
  'pull-request': { chatApp: true },
  ship: { chatApp: true },
  route: { chatApp: true },
  'req-change': { chatApp: true },
  'run-question': { chatApp: true },
  'run-sequence': { chatApp: true },
  'sequence-stop': { chatApp: true },
  memory: { chatApp: true },
});
const kindOf = (type) => (Object.hasOwn(CARD_KINDS, String(type)) ? CARD_KINDS[type] : null);

export function cardEventTexts(type) {
  const words = kindOf(type)?.words;
  if (!words) throw new Error(`a "${type}" card has no chat event`);
  return words;
}

export const cardStepsOf = (type) => kindOf(type)?.steps ?? null;

export const chatAppMayAnswer = (type) => !type || kindOf(type)?.chatApp === true;
