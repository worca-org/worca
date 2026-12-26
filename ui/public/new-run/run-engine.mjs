// ui/public/new-run/run-engine.mjs — what a run of the New run form runs on: the engine, where it runs, the saved defaults both start
// from, the notes under them, and the pull request fields those defaults fill.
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

  // Engine (harness bridge §10.4): per run, never remembered — every New pipeline starts on Claude.
  function setRunEngine(engine) {
    const prev = state.engine;
    // An engine the instance never starts (the credential broker is on) is not preselected: New pipeline falls back to Claude.
    state.engine = ENGINE_NAMES.includes(engine) && engineLock(engine) === null ? engine : 'claude';
    if (el.engineSelect) el.engineSelect.value = state.engine;
    keepVisible(document.getElementById('engine-row'), state.engine !== 'claude');   // Simple shows a non-Claude engine
    paintEngineHints();
    paintSessionNotes();
    paintRunExecEnv();
    showEngineRefusal(null);
    // D10: the run's engine is the Agents rows' default harness: what their inherit and soft picks run on, where their
    // pickers open, and what heals a soft pick it cannot run — repaint them for the new engine. The Sets picker too:
    // another engine names set skills as its .agents/skills mount would.
    if (prev !== state.engine) {
      if (state.engine !== 'gemini') state.engineUserMcp = null;
      renderEngineMcpHint();
      void form.renderWorkflowConfig(state.workflowId);
      if (currentView() === 'new') schedulePolicyLine();
    }
  }

  // The environment a run gets when nobody picks one: the saved default, except a saved remote default on a run
  // no remote backend can take (an engine no sandbox runs, a workspace run, a Folder project, a run without a project),
  // which the server runs locally (resolveRunExecEnv).
  function runExecEnvDefault() {
    const saved = state.execEnvDefault || 'local';
    if (saved === 'local') return 'local';
    return remoteRefusesDefault({ engine: state.engine, workspace: state.runTarget === 'workspace', workMode: form.formWorkMode() || 'git' }) ? 'local' : saved;
  }

  // Execution environment (docs/e2b.md): per run, never remembered. Simple shows the row while it is not Local,
  // or while its hint says why a saved remote default runs locally.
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
  /** An untouched picker follows the run's default as the engine, the target or the saved default change. */
  function paintRunExecEnv() { setRunExecEnv(state.execEnvTouched ? state.execEnv : runExecEnvDefault()); }

  // The remote backends' live status (GET /api/exec-envs/status, docs/e2b.md): the chip beside New run's "Runs in" reads
  // the chosen backend (none on Local, none for a backend without a status), the one on Settings › Runs reads E2B with
  // its server. No buttons: the watch polls on its own while either chip is on screen.
  // state.execEnvStatus: the last answer, unset until the first (in `state`: setRunExecEnv may paint before the first answer).
  function execEnvStatusOf(name) { return state.execEnvStatus?.find((e) => e.name === name) || null; }
  function paintExecEnvStatus() {
    const known = Array.isArray(state.execEnvStatus);
    const run = state.execEnv === 'local' ? null : execEnvStatusOf(state.execEnv);
    paintExecEnvStatusChip(el.execEnvStatus, run, { hide: state.execEnv === 'local' || (known && !run) });
    // Settings › Runs › Execution environment: the backend its select shows (none on Local).
    const picked = document.getElementById('e2b-exec-env')?.value || 'local';
    const card = picked === 'local' ? null : execEnvStatusOf(picked);
    paintExecEnvStatusChip(document.getElementById('e2b-status-chip'), card, { hide: picked === 'local' || (known && !card) });
    const server = document.getElementById('e2b-status-server');
    if (server) { server.hidden = !card?.servers?.[0]; server.textContent = card?.servers?.[0] ? `Server: ${card.servers[0].label}` : ''; }
  }

  function runSlotDefaults() { return state.runDefaults?.steps?.[state.engine] || null; }
  /** The run-start notice (session groups, Task 62; 05 §6.6): one line per session of the workflow the form shows, saying
   *  how its steps run on the chosen engine. `next` = { workflowId, wf, portsFn, labelOf } from renderWorkflowConfig (null: none);
   *  the engine, the Mock switch and the Labs flag repaint it with the last one. A mock run counts as verified (C13). */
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
    keepVisible(box, state.engine !== 'claude' && notes.length > 0);   // Simple keeps a non-Claude engine on screen: and why its steps run apart
  }

  function paintEngineHints() {
    if (el.engineHint) {
      // #1450: an engine whose every role is "the tool decides" (another harness, Claude Code signed out) warns here.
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
  // The New run form's PR-when-done fields (pr-auto-view.mjs), built on first use.
  function runPrFields() {
    return (runPrFields.ctl ||= createRunPrFields({ doc: document, onChange: () => notePresetChange(), getTarget: () => ({ kind: state.runTarget === 'workspace' || state.runTarget === 'none' ? state.runTarget : 'project', projectDir: form.selectedProjectPath(), workspaceId: (el.workspaceSelect && el.workspaceSelect.value) || '' }) }));
  }
  async function loadRunDefaults(projectDir) {
    const gen = ++runDefaultsGen;
    void runPrFields().refresh();
    let data = null;
    try { const res = await fetch(projectDir ? `/api/run-defaults?projectDir=${encodeURIComponent(projectDir)}` : '/api/run-defaults'); data = res.ok ? await safeJson(res) : null; } catch {}
    if (gen !== runDefaultsGen) return;
    // Run tags (#718): kept apart from state.runDefaults, which is nulled when the engine is unknown.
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
    // The rows show the slot defaults: repaint them only when those changed (setRunEngine repaints
    // on an engine change itself). An idle repaint re-arms the policy/MCP preview debounce.
    if (JSON.stringify(state.runDefaults?.steps ?? null) !== prevSteps) void form.renderWorkflowConfig(state.workflowId);
    await form.refreshRunTagDims();
  }

  /** The gate's 409 under the form, with the consent when it lifts the refusal; null clears
   *  both. The consent is for one attempt: it never outlives the refusal that offered it. */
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
    // Boot: learn which engines this instance never starts (GET /api/engine-locks runs no preflight), so every picker
    // greys them out before anyone presses Start, and New pipeline moves off one.
    fetch('/api/engine-locks').then((r) => (r.ok ? r.json() : null)).catch(() => null).then((d) => {
      if (!Array.isArray(d?.engines)) return;
      setEngineLocks(d.engines); applyEngineLocks();
      if (engineLock(state.engine) !== null) setRunEngine('claude');
    });
    const execEnvStatusWatch = watchExecEnvStatus({ onStatus: (list) => { state.execEnvStatus = list; paintExecEnvStatus(); } });
    // On screen = the chip has a box in the viewport: hidden (Local), another view or Settings tab, scrolled away, or a
    // hidden browser tab all stop the poll. No IntersectionObserver (jsdom): no poll.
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
    // Boot: the registered execution environments (GET /api/exec-envs) fill every "Runs in" picker.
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
      // An <option> holds text only: a beta engine says so in its label.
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
