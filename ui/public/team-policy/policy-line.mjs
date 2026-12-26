import { jsonResult } from '../http.mjs';
import { capabilitiesOf } from '../../../src/shared/workflow-capabilities.mjs';
import { renderPooledBudgetTile } from '../team-metrics-view.mjs';
import { renderPolicyNotesLine } from '../team-policy-view.mjs';
import { mcpRunsLabel, renderMcpRunsPop } from '../mcp-run-picker.mjs';
import { chooseSyncRefusal } from '../branch-sync.mjs';

export const isBaseRefusal = (data, status) => status === 409 && !!data && (data.code === 'base-moved' || data.code === 'base-missing');

async function readOrNull(method, url, body) {
  const { ok, data } = await jsonResult(method, url, body);
  return ok ? data : null;
}

export function createPolicyLine({ host: el, deps }) {
  const {
    state, currentView, selectedProjectPath, updateGuardrailsHint, promptModal, confirmModal, resumeRunFromCard,
  } = deps;

  let policyLineTimer = null;
  let policyLineSeq = 0;
  function schedulePolicyLine() {
    if (!el.policyLine) return;
    clearTimeout(policyLineTimer);
    policyLineTimer = setTimeout(() => { void paintPolicyLine(); void paintMcpRuns(); void paintMcpjsonHint(); }, 150);
  }
  let mcpjsonHintSeq = 0;
  let mcpjsonHintState = { key: null, data: null };
  function renderEngineMcpHint() {
    if (!el.engineMcpjsonHint) return;
    const { key, data } = mcpjsonHintState;
    const isAgy = state.engine === 'gemini';
    const parts = [];
    const pushPart = (...nodes) => {
      if (parts.length) parts.push(' ');
      parts.push(...nodes);
    };
    const approveLink = (count) => Object.assign(document.createElement('a'), {
      href: `#projects/${encodeURIComponent(key)}/mcp`,
      textContent: `Approve ${count === 1 ? 'it' : 'them'} on the project’s Sets tab`,
    });
    const agyServers = Array.isArray(data?.agyServers) ? data.agyServers : [];
    const agyNameSet = new Set(agyServers.map((s) => s.name));
    if (isAgy && data?.agyError) {
      pushPart(`Antigravity runs are blocked: .agents/mcp_config.json could not be read (${data.agyError}).`);
    } else if (isAgy && agyServers.length) {
      const agyUnapproved = agyServers.filter((s) => s.status === 'unapproved' || s.status === 'changed').map((s) => s.name);
      const agyDisabled = agyServers.filter((s) => s.status === 'disabled').map((s) => s.name);
      if (agyUnapproved.length) {
        pushPart(
          `${agyUnapproved.length === 1 ? '1 server' : `${agyUnapproved.length} servers`} in .agents/mcp_config.json will block Antigravity from starting (${agyUnapproved.join(', ')}). `,
          ...(key ? [approveLink(agyUnapproved.length), '.'] : []),
        );
      }
      if (agyDisabled.length) {
        pushPart(`Antigravity cannot skip disabled ${agyDisabled.length === 1 ? 'server' : 'servers'} in .agents/mcp_config.json (${agyDisabled.join(', ')}).`);
      }
    }
    const mcpOnlyUnapproved = (data?.servers || [])
      .filter((s) => s.status === 'unapproved' && s.source !== '.agents/mcp_config.json' && !(isAgy && agyNameSet.has(s.name)))
      .map((s) => s.name);
    if (mcpOnlyUnapproved.length) {
      pushPart(
        `${mcpOnlyUnapproved.length === 1 ? '1 server' : `${mcpOnlyUnapproved.length} servers`} from the repository’s .mcp.json won’t start (${mcpOnlyUnapproved.join(', ')}). `,
        ...(key ? [approveLink(mcpOnlyUnapproved.length)] : []),
      );
    }
    const userMcp = isAgy ? state.engineUserMcp : null;
    if (userMcp && Array.isArray(userMcp.servers) && userMcp.servers.length) {
      const n = userMcp.servers.length;
      pushPart(`Antigravity will also attach your own MCP ${n === 1 ? 'server' : 'servers'} from ${userMcp.source || '~/.gemini/config/mcp_config.json'}: ${userMcp.servers.join(', ')}.`);
    } else if (userMcp && userMcp.error) {
      pushPart(`Could not read ${userMcp.source || '~/.gemini/config/mcp_config.json'} (${userMcp.error}); Antigravity may still attach servers defined there.`);
    }
    el.engineMcpjsonHint.hidden = !parts.length;
    if (parts.length) el.engineMcpjsonHint.replaceChildren(...parts);
    else el.engineMcpjsonHint.replaceChildren();
  }
  async function paintMcpjsonHint() {
    if (!el.engineMcpjsonHint) return;
    const seq = ++mcpjsonHintSeq;
    const scope = currentRunScopeId();
    const key = scope.startsWith('project:') ? scope.slice('project:'.length) : null;
    let data = null;
    if (key) data = await readOrNull('GET', `/api/mcp/projects/${encodeURIComponent(key)}/mcpjson`);
    if (seq !== mcpjsonHintSeq) return;
    mcpjsonHintState = { key, data };
    renderEngineMcpHint();
  }
  function selectedRunModels() {
    const picked = [...document.querySelectorAll('#agents-rows .step-model')].map((s) => s.value).filter(Boolean);
    const models = picked.length ? picked
      : Object.values((state.config && state.config.steps) || {}).map((s) => s && s.model).filter((m) => typeof m === 'string' && m);
    return [...new Set(models)];
  }
  let mcpRunsSeq = 0;
  async function paintMcpRuns() {
    if (!el.mcpRunsField || currentView() !== 'new') return;
    const scope = currentRunScopeId();
    const seq = ++mcpRunsSeq;
    const i = scope.indexOf(':');
    const kind = scope.slice(0, i);
    let data = null;
    if (scope) {
      data = await readOrNull('POST', '/api/mcp/preview',
        { target: kind === 'project' ? { projectKey: scope.slice(i + 1) } : { workspaceId: scope.slice(i + 1) }, models: selectedRunModels(), engine: state.engine });
    }
    if (seq !== mcpRunsSeq) return;
    const valid = !!data && Array.isArray(data.sets) && Array.isArray(data.copies) && Array.isArray(data.skipped);
    const skills = valid && data.skills && Array.isArray(data.skills.mounted) && Array.isArray(data.skills.skipped) ? data.skills : null;
    if (valid) {
      const known = new Set([...data.copies, ...data.skipped].map((m) => `${m.setId}|${m.serverId}`));
      // Why: A skill missing from `known` loses its opt-out: a skill the person unticked would run again.
      for (const s of skills ? skills.mounted : []) known.add(`${s.setId}|${s.id}`);
      for (const s of skills ? skills.skipped : []) known.add(`${s.setId}|${s.skillId}`);
      state.mcpOptOut = state.mcpOptOut.filter((k) => known.has(k));
    }
    const rows = valid ? data.copies.length + data.skipped.length + (skills ? skills.mounted.length + skills.skipped.length : 0) : 0;
    state.mcpPreview = rows > 0 ? { ...data, skills, workspace: kind === 'workspace' } : null;
    state.engineUserMcp = state.engine === 'gemini' && data && data.engineUserMcp ? data.engineUserMcp : null;
    renderMcpRuns();
    renderEngineMcpHint();
  }
  function renderMcpRuns() {
    const p = capabilitiesOf(state.workflowId).takesMemoryScope ? null : state.mcpPreview;
    el.mcpRunsField.hidden = !p;
    if (!p) { el.mcpRunsPop.replaceChildren(); return; }
    el.mcpRunsLabel.textContent = mcpRunsLabel(p, state.mcpOptOut);
    const active = document.activeElement;
    const focused = active && el.mcpRunsPop.contains(active) ? { keys: active.dataset.keys, kind: active.dataset.kind } : null;
    el.mcpRunsPop.replaceChildren(renderMcpRunsPop(p, state.mcpOptOut, {
      doc: document,
      projectName: p.workspace ? (k) => (state.projects.find((x) => x && x.key === k) || {}).name || k : null,
      onToggle: (keys, on) => {
        const off = new Set(state.mcpOptOut);
        for (const k of keys) { if (on) off.delete(k); else off.add(k); }
        state.mcpOptOut = [...off];
        renderMcpRuns();
        void paintPolicyLine();
      },
    }));
    if (focused) [...el.mcpRunsPop.querySelectorAll('input')].find((i) => i.dataset.keys === focused.keys && i.dataset.kind === focused.kind)?.focus();
  }
  function currentRunScopeId() {
    if (state.runTarget === 'workspace') {
      const id = el.workspaceSelect && el.workspaceSelect.value;
      return id ? `workspace:${id}` : '';
    }
    const path = selectedProjectPath();
    if (!path) return '';
    const p = state.projects.find((x) => x && x.path === path);
    return p && p.key ? `project:${p.key}` : '';
  }
  async function paintPolicyLine() {
    if (!el.policyLine || currentView() !== 'new') return;
    const scope = currentRunScopeId();
    const seq = ++policyLineSeq;
    if (!scope) { el.policyLine.hidden = true; el.policyLine.replaceChildren(); return; }
    const qs = new URLSearchParams({ scope, guardrailsId: state.guardrailsId || state.guardrailsDefault });
    const models = selectedRunModels();
    if (models.length) qs.set('models', models.join(','));
    if (state.mcpOptOut.length) qs.set('mcpOptOut', state.mcpOptOut.join(','));
    const data = await readOrNull('GET', `/api/policy/notes?${qs}`);
    if (seq !== policyLineSeq) return;
    if (!data || !data.policy) { el.policyLine.hidden = true; el.policyLine.replaceChildren(); return; }
    if (data.guardrailsDefault && !state.guardrailsTouched && state.guardrailsId === state.guardrailsDefault
        && data.guardrailsDefault !== state.guardrailsId && el.guardrailsSelect
        && [...el.guardrailsSelect.options].some((o) => o.value === data.guardrailsDefault)) {
      state.guardrailsId = data.guardrailsDefault;
      el.guardrailsSelect.value = data.guardrailsDefault;
      updateGuardrailsHint();
      return paintPolicyLine();
    }
    el.policyLine.hidden = false;
    el.policyLine.replaceChildren(renderPolicyNotesLine(data, { doc: document }));
  }

  async function promptPastTeamCap({ total = false, required = false, home = '', windowWord = 'month' } = {}) {
    const res = await promptModal({
      title: total ? `Continue past the team's total cap this ${windowWord}?` : 'Continue past the team cap?',
      message: total
        ? `This acknowledges the team's total cap${home ? ` on ${home}` : ''} for this ${windowWord}. Your own limits still apply. Every run in the ${windowWord} is recorded to team metrics as continued past the team cap.`
        : `This pipeline will ignore the team's per-pipeline cap${home ? ` from ${home}` : ''} from now on, including future resumes. Your own limit and both total limits still apply. The override is recorded to team metrics with your name.`,
      fields: [{ id: 'reason', label: required ? 'Reason (required, visible to the team)' : 'Reason (optional, visible to the team)', placeholder: 'e.g. release hotfix, agreed with Mara', required }],
      confirmLabel: 'Continue past team cap',
    });
    if (!res) return null;
    return { reason: (res.reason || '').trim() || null };
  }
  async function baseMovedConfirm(data) {
    const m = (Array.isArray(data.members) && data.members[0]) || {};
    const remote = m.remote || 'origin';
    const message = data.code === 'base-missing'
      ? `${m.base || 'The base branch'} no longer exists locally or on ${remote}. The run keeps its own branch. Resume anyway?`
      : `${m.base || 'The base branch'} moved ${m.movedBy || 0} commit${m.movedBy === 1 ? '' : 's'} on ${remote} since this run started. The run keeps its own branch and will not pick them up. Resume anyway?`;
    return !!(await confirmModal({ title: 'The base branch changed', message, confirmLabel: 'Resume anyway', cancelLabel: 'Cancel' }));
  }
  const teamCapAsk = {
    when: (data) => !!(data.needsPolicyAck || data.needsPolicyOverride || data.code === 'reason_required'),
    ask: async (data) => {
      const total = data.code === 'team_total' || !!(data.policy && data.policy.window);
      const choice = await promptPastTeamCap({ total, required: data.code === 'reason_required' || !!data.policy?.requireReason, home: data.policy?.home || '', windowWord: data.policy?.window || 'month' });
      return choice ? { patch: { pastTeamCap: true, policyReason: choice.reason || undefined } } : { decline: true };
    },
  };
  const startTeamCapAsk = { ...teamCapAsk, once: true, when: (data) => !!(data.needsPolicyAck || data.code === 'reason_required') };

  const startAsks = [
    startTeamCapAsk,
    { once: true, when: (data, status) => status === 409 && data.code === 'RUN_IN_PROGRESS', ask: async (data) => {
      const again = await confirmModal({
        title: 'A feature is already running', confirmLabel: 'Run again', cancelLabel: 'Cancel',
        message: data.error || 'An attached feature already has a run in progress. Start another run anyway?',
      });
      return again ? { patch: { confirmAttachedRunning: true } } : { stop: null };
    } },
    { once: true, when: (data) => data.code === 'sync-diverged' || data.code === 'sync-fetch-failed', ask: async (data) => {
      const choice = await chooseSyncRefusal(data);
      return choice ? { patch: { syncPolicy: choice } } : { stop: null };
    } },
  ];
  async function confirmPastTeamCap(runId, btn) {
    const r = deps.runs.get(runId);
    const choice = await promptPastTeamCap({ total: !!r && r.pauseReason === 'cost_total_policy' });
    if (choice) resumeRunFromCard(runId, btn, { pastTeamCap: true, policyReason: choice.reason });
  }

  const tpPolicyByScope = new Map();
  async function paintPooledBudgetTile(scopeId, records) {
    if (!scopeId) return;
    let pol = tpPolicyByScope.get(scopeId);
    if (!pol || Date.now() - pol.at > 60_000) {
      const data = await readOrNull('GET', `/api/policy?scope=${encodeURIComponent(scopeId)}`);
      pol = { at: Date.now(), data };
      tpPolicyByScope.set(scopeId, pol);
    }
    if (deps.tmState.scopeId !== scopeId) return;
    const row = document.querySelector('#tm-body .tm-kpis');
    if (!row) return;
    row.querySelectorAll('.tm-pooled').forEach((x) => x.remove());
    const pooled = pol.data?.policy?.caps?.pooled;
    if (!pooled) return;
    const now = new Date();
    const start = pooled.window === 'weekly'
      ? new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7))
      : new Date(now.getFullYear(), now.getMonth(), 1);
    const end = pooled.window === 'weekly' ? new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7) : new Date(start.getFullYear(), start.getMonth() + 1, 1);
    const spent = (records || []).filter((r) => { const t = Date.parse(r.startedAt); return t >= start.getTime() && t < end.getTime(); }).reduce((a, r) => a + (Number(r.cost?.usd) || 0), 0);
    row.append(renderPooledBudgetTile({ budgetUsd: pooled.value, window: pooled.window, spentUsd: spent, windowStartMs: start.getTime(), windowEndMs: end.getTime() }, { doc: document, now: now.getTime() }));
  }

  return {
    schedulePolicyLine, renderEngineMcpHint, renderMcpRuns, promptPastTeamCap, baseMovedConfirm, teamCapAsk,
    startTeamCapAsk, startAsks, confirmPastTeamCap, paintPooledBudgetTile,
  };
}
