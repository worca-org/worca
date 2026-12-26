import {
  ENGINE_NAMES, engineLabel, isBetaEngine, SESSION_SUBAGENTS_VERIFIED, SIGN_IN_ENGINE_NAMES,
} from '../../../src/shared/engine-switch.mjs';
import { remoteRefusesDefault } from '../../../src/shared/exec-env.mjs';
import { sessionStartNotices } from '../../../src/shared/graph/sessions.mjs';
import { toolDecidesText } from '../../../src/shared/model-roles.mjs';
import { applyEngineLocks, engineLock, setEngineLocks } from '../engine-locks.mjs';
import { paintExecEnvStatusChip, watchExecEnvStatus } from '../exec-env-status.mjs';
import { execEnvKnown, execEnvTitle, fillExecEnvSelect, loadExecEnvs } from '../exec-envs.mjs';
import { flagOn, onFlagChange } from '../flags.mjs';
import { safeJson } from '../http.mjs';
import { createRunPrFields } from '../pr-auto-view.mjs';
import { paintLocalRunNote } from '../run-sandbox-note.mjs';
import { keepVisible } from '../ui-level.mjs';
import { worcaBox } from '../worca-box.mjs';

export function createRunEngine({ host: el, deps, form }) {
  const { state, currentView, schedulePolicyLine, renderEngineMcpHint, notePresetChange, paintExecEnvCardSelection } = deps;

  function setRunEngine(engine) {
    const prev = state.engine;
    state.engine = ENGINE_NAMES.includes(engine) && engineLock(engine) === null ? engine : 'claude';
    if (el.engineSelect) el.engineSelect.value = state.engine;
    keepVisible(document.getElementById('engine-row'), state.engine !== 'claude');
    paintEngineHints();
    paintSessionNotes();
    paintRunExecEnv();
    showEngineRefusal(null);
    if (prev !== state.engine) {
      if (state.engine !== 'gemini') state.engineUserMcp = null;
      renderEngineMcpHint();
      void form.renderWorkflowConfig(state.workflowId);
      if (currentView() === 'new') schedulePolicyLine();
    }
  }

  function runExecEnvDefault() {
    const saved = state.execEnvDefault || 'local';
    if (saved === 'local') return 'local';
    return remoteRefusesDefault({ engine: state.engine, workspace: state.runTarget === 'workspace', workMode: form.formWorkMode() || 'git' }) ? 'local' : saved;
  }

  function setRunExecEnv(v) {
    state.execEnv = execEnvKnown(v) ? v : 'local';
    if (el.execEnvSelect) el.execEnvSelect.value = state.execEnv;
    const saved = state.execEnvDefault || 'local';
    const why = remoteRefusesDefault({ engine: state.engine, workspace: state.runTarget === 'workspace', workMode: form.formWorkMode() || 'git' });
    const skipped = state.execEnv === 'local' && saved !== 'local' && !!why;
    if (el.execEnvHint) {
      el.execEnvHint.hidden = !skipped;
      if (skipped) el.execEnvHint.textContent = `Runs locally: the saved ${execEnvTitle(saved)} default does not apply to ${why}.`;
    }
    keepVisible(document.getElementById('exec-env-row'), state.execEnv !== 'local' || skipped);
    paintLocalRunNote(document.getElementById('exec-env-local-note'), { show: state.execEnv === 'local' && !skipped && worcaBox() === 'native' });
    paintExecEnvStatus();
  }
  function paintRunExecEnv() { setRunExecEnv(state.execEnvTouched ? state.execEnv : runExecEnvDefault()); }

  function execEnvStatusOf(name) { return state.execEnvStatus?.find((e) => e.name === name) || null; }
  function paintExecEnvStatus() {
    const known = Array.isArray(state.execEnvStatus);
    const run = state.execEnv === 'local' ? null : execEnvStatusOf(state.execEnv);
    paintExecEnvStatusChip(el.execEnvStatus, run, { hide: state.execEnv === 'local' || (known && !run) });
    const picked = document.getElementById('e2b-exec-env')?.value || 'local';
    const card = picked === 'local' ? null : execEnvStatusOf(picked);
    paintExecEnvStatusChip(document.getElementById('e2b-status-chip'), card, { hide: picked === 'local' || (known && !card) });
    const server = document.getElementById('e2b-status-server');
    if (server) { server.hidden = !card?.servers?.[0]; server.textContent = card?.servers?.[0] ? `Server: ${card.servers[0].label}` : ''; }
  }

  function runSlotDefaults() { return state.runDefaults?.steps?.[state.engine] || null; }
  function paintSessionNotes(next) {
    if (next !== undefined) state.sessionNoteArgs = next;
    const box = document.getElementById('engine-session-notes');
    if (!box) return;
    const a = state.sessionNoteArgs || null;
    const mock = !!(el.mock && el.mock.checked);
    const notes = a ? sessionStartNotices(a.wf, a.portsFn, { engine: state.engine, labelOf: a.labelOf, flagOn: flagOn('sessionGroups', document),
      verified: mock ? { [state.engine]: true } : SESSION_SUBAGENTS_VERIFIED }) : [];
    box.replaceChildren(...notes.map((t) => Object.assign(document.createElement('p'), { className: 'rs-session-note', textContent: t })));
    box.hidden = !notes.length;
    keepVisible(box, state.engine !== 'claude' && notes.length > 0);
  }

  function paintEngineHints() {
    if (el.engineHint) {
      const eff = state.runDefaults?.effectiveRoles?.[state.engine];
      const toolDecides = !!eff && Object.values(eff).length > 0 && Object.values(eff).every((r) => r?.source === 'tool-decides');
      const decidesLine = toolDecides ? ` Steps with no model: ${toolDecidesText(engineLabel(state.engine))}.` : '';
      el.engineHint.hidden = state.engine === 'claude' && !toolDecides;
      const project = Object.values(state.runDefaults?.steps?.[state.engine] || {}).some((s) => s?.source === 'project');
      el.engineHint.textContent = (state.engine === 'claude' ? 'Claude Code isn’t signed in.' : state.engine === 'copilot'
        ? `GitHub Copilot CLI runs this pipeline, including titles and summaries (on its default model). Step models: ${project ? 'project Settings' : 'Models › Jobs'}. Sign in once with copilot login.`
        : state.engine === 'cursor'
        ? `Cursor runs this pipeline. Helper jobs (titles, summaries) run on Claude. Step models: ${project ? 'project Settings' : 'Models › Jobs'}.`
        : SIGN_IN_ENGINE_NAMES.includes(state.engine)
        ? `${engineLabel(state.engine)} runs this pipeline. Helper jobs (titles, summaries) run on Claude. Step models: ${project ? 'project Settings' : 'Models › Jobs'}.`
        : `Codex runs this pipeline, including titles and summaries. Its models: ${project ? 'project Settings' : 'Models › Jobs'}`) + decidesLine;
    }
    if (el.engineDefaultHint) {
      const source = state.runDefaults?.engine?.value === state.engine ? state.runDefaults.engine.source : null;
      el.engineDefaultHint.textContent = source === 'project' ? 'Default from project' : source === 'user' ? 'Default from your settings' : '';
      el.engineDefaultHint.hidden = !el.engineDefaultHint.textContent;
    }
  }

  let runDefaultsGen = 0;
  function runPrFields() {
    return (runPrFields.ctl ||= createRunPrFields({ doc: document, onChange: () => notePresetChange(), getTarget: () => ({ kind: state.runTarget === 'workspace' || state.runTarget === 'none' ? state.runTarget : 'project', projectDir: form.selectedProjectPath(), workspaceId: (el.workspaceSelect && el.workspaceSelect.value) || '' }) }));
  }
  async function loadRunDefaults(projectDir) {
    const gen = ++runDefaultsGen;
    void runPrFields().refresh();
    let data = null;
    try { const res = await fetch(projectDir ? `/api/run-defaults?projectDir=${encodeURIComponent(projectDir)}` : '/api/run-defaults'); data = res.ok ? await safeJson(res) : null; } catch {}
    if (gen !== runDefaultsGen) return;
    state.runTagsProjectKey = data?.projectKey ?? null;
    state.runTagDefaults = data?.tags || [];
    if (!form.runTagInput.dirty()) form.runTagInput.set(state.runTagDefaults);
    const saveDefault = document.getElementById('runTagsSaveDefault');
    if (saveDefault) saveDefault.hidden = !state.runTagsProjectKey;
    const prevSteps = JSON.stringify(state.runDefaults?.steps ?? null);
    state.runDefaults = data?.engine && ENGINE_NAMES.includes(data.engine.value) ? data : null;
    if (state.runDefaults && !state.engineTouched) setRunEngine(data.engine.value); else paintEngineHints();
    // Why: The backend list can come later: a check here shows Local while the run goes to a remote sandbox.
    state.execEnvDefault = typeof data?.execEnv?.value === 'string' ? data.execEnv.value : 'local';
    paintRunExecEnv();
    if (JSON.stringify(state.runDefaults?.steps ?? null) !== prevSteps) void form.renderWorkflowConfig(state.workflowId);
    await form.refreshRunTagDims();
  }

  function showEngineRefusal(data) {
    if (!el.engineRefusal) return;
    el.engineRefusal.hidden = !data;
    el.engineRefusalText.textContent = data ? data.error || '' : '';
    el.engineAllowRow.hidden = !(data && data.overridable);
    // Why: A consent left ticked after its refusal is gone would let a later
    // run start unguarded without being asked for.
    if (!data || !data.overridable) el.engineAllowUnguarded.checked = false;
  }

  function wireLocksAndStatus() {
    fetch('/api/engine-locks').then((r) => (r.ok ? r.json() : null)).catch(() => null).then((d) => {
      if (!Array.isArray(d?.engines)) return;
      setEngineLocks(d.engines); applyEngineLocks();
      if (engineLock(state.engine) !== null) setRunEngine('claude');
    });
    const execEnvStatusWatch = watchExecEnvStatus({ onStatus: (list) => { state.execEnvStatus = list; paintExecEnvStatus(); } });
    if (typeof IntersectionObserver === 'function') {
      const shown = new Set();
      const apply = () => execEnvStatusWatch.setActive(shown.size > 0 && document.visibilityState === 'visible');
      const io = new IntersectionObserver((entries) => {
        for (const e of entries) { if (e.isIntersecting) shown.add(e.target); else shown.delete(e.target); }
        apply();
      });
      for (const chip of [el.execEnvStatus, document.getElementById('e2b-status-chip')]) if (chip) io.observe(chip);
      document.addEventListener('visibilitychange', apply);
    }
    loadExecEnvs().then(() => {
      fillExecEnvSelect(el.execEnvSelect);
      fillExecEnvSelect(document.getElementById('e2b-exec-env'));
      paintRunExecEnv();
      paintExecEnvCardSelection();
    });
    onFlagChange('sessionGroups', () => paintSessionNotes());
  }

  function wireRunEngine() {
    if (el.engineSelect) {
      for (const o of el.engineSelect.options) if (isBetaEngine(o.value)) o.textContent += ' (Beta)';
      el.engineSelect.addEventListener('change', () => {
        state.engineTouched = true;
        setRunEngine(el.engineSelect.value);
        notePresetChange();
      });
    }
    el.execEnvSelect?.addEventListener('change', (e) => { state.execEnvTouched = true; setRunExecEnv(e.target.value); });
  }

  return {
    setRunEngine, runExecEnvDefault, setRunExecEnv, paintRunExecEnv, paintExecEnvStatus, runSlotDefaults, paintSessionNotes, runPrFields,
    loadRunDefaults, showEngineRefusal, wireLocksAndStatus, wireRunEngine,
  };
}
