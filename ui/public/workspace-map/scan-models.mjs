// ui/public/workspace-map/scan-models.mjs — which models read a workspace: the pickers on the Settings page, in the wizard and in the
// dialog on the workspace's page.
import { subagentAliasLabel, subagentAliasTitle } from '../../../src/shared/model-roles.mjs';
import { jsonResult, refusalText } from '../http.mjs';
import { lockEngineOptions } from '../engine-locks.mjs';
import { scanEngineOptions, scanEngineShown, scanListEmpty, scanModelsOn, scanNoteText, scanPickToSend, scanStartModel } from '../scan-engine-picks.mjs';
import { guardModal } from '../modal-guard.mjs';
import { engineLabel, pinsSubagentModel } from '../../../src/shared/engine-switch.mjs';
import { effortsOn, HARNESS_EFFORTS } from '../../../src/shared/connections.mjs';
import { setHintMsg } from '../settings/cards.mjs';
import { AUTO_MODEL_DEFAULT_LABEL, buildAutoModelOptions, fetchTitleModelCatalog } from '../models/model-lists.mjs';
import { option } from '../page-util.mjs';

// ---- Workspace scan models: the scan agent (a catalog model + effort) and its project
// agents (a sub-agent alias + effort). One painter for Create workspace and Settings › General.
const SCAN_AGENT_ALIASES = ['sonnet', 'opus', 'fable'];
const SCAN_MODELS_FALLBACK = { scanModel: 'claude-sonnet-5', scanEffort: 'medium', agentModel: 'sonnet', agentEffort: 'medium' };
export const WS_SCAN_SETTINGS_IDS = { engine: 'wsScanEngine', scanModel: 'wsScanModel', scanEffort: 'wsScanEffort', agentModel: 'wsAgentModel', agentEffort: 'wsAgentEffort', note: 'wsScanModelsNote' };
// The five selects of an id map (its `note` is a hint line).
export const SCAN_PICKER_KEYS = ['engine', 'scanModel', 'scanEffort', 'agentModel', 'agentEffort'];

/** The pick a surface starts from: the stored one over the server's default (else Sonnet · medium). */
export function scanModelsFrom(data) {
  const def = data && data.workspaceScanDefault && typeof data.workspaceScanDefault === 'object' ? data.workspaceScanDefault : SCAN_MODELS_FALLBACK;
  const stored = data && data.workspaceScan && typeof data.workspaceScan === 'object' ? data.workspaceScan : null;
  return { ...def, ...(stored || {}), scanEffort: (stored ? stored.scanEffort : def.scanEffort) || '' };
}

/** The scan agent's effort list is its model's own (the pair rule) — on another engine than Claude, the efforts that
 *  engine runs it with; a model the catalog does not know (a failed GET) keeps the value it had. '' = the model's default. */
export function paintScanEffort(ids, keep, catalog, engine = 'claude') {
  const sm = document.getElementById(ids.scanModel);
  const se = document.getElementById(ids.scanEffort);
  if (!sm || !se) return;
  const m = catalog.find((x) => x && x.id === sm.value);
  const efforts = m ? (engine === 'claude' ? (Array.isArray(m.efforts) ? m.efforts : []) : effortsOn(m, engine)) : (keep ? [keep] : []);
  se.innerHTML = '';
  if (!efforts.length) se.appendChild(option('', '(model default)'));
  for (const e of efforts) se.appendChild(option(e, e));
  se.value = efforts.includes(keep) ? keep : (efforts.includes('medium') ? 'medium' : (efforts[0] || ''));
}

/** Paint the engine select and the four model selects for `engine`. The scan model list is the Auto card's
 *  (buildAutoModelOptions) for that engine, without its "(default)" row — a scan always names its model. A stored
 *  model the catalog has but the engine does not run gives way to the engine's start model (scanStartModel); one the
 *  catalog lacks stays as "(not installed)". The project-agent rows show only on an engine that pins them (Claude).
 *  Answers { listEmpty, note }; the note is written to `ids.note` unless `writeNote` is false (the caller writes it).
 *  `untouched`: nothing was changed yet (the note then names the order the server resolves an unsent pick in). */
export function paintScanModelPickers(ids, pick, catalog, { engine = 'claude', data = {}, writeNote = true, untouched = true } = {}) {
  const sm = document.getElementById(ids.scanModel);
  const am = document.getElementById(ids.agentModel);
  const ae = document.getElementById(ids.agentEffort);
  if (!sm || !am || !ae) return { listEmpty: false, note: '' };
  const es = ids.engine ? document.getElementById(ids.engine) : null;
  if (es) {
    es.innerHTML = '';
    for (const o of scanEngineOptions()) es.appendChild(option(o.value, o.label));
    es.value = engine;
    lockEngineOptions(es);
  }
  const list = scanModelsOn(catalog, engine, pick.scanModel || null);
  let model = pick.scanModel || '';
  if (model && catalog.some((m) => m && m.id === model) && !list.some((m) => m.id === model)) model = scanStartModel(engine, data, list) || '';
  const stale = !!model && catalog.length > 0 && !catalog.some((m) => m && m.id === model);
  buildAutoModelOptions(sm, model, catalog, stale, AUTO_MODEL_DEFAULT_LABEL, { engine });
  if (sm.options[0] && sm.options[0].value === '') sm.remove(0);
  sm.value = model;
  paintScanEffort(ids, pick.scanEffort || '', catalog, engine);
  am.innerHTML = '';
  for (const v of SCAN_AGENT_ALIASES) { const o = option(v, subagentAliasLabel(v)); const t = subagentAliasTitle(v); if (t) o.title = t; am.appendChild(o); }
  am.value = pick.agentModel || SCAN_MODELS_FALLBACK.agentModel;
  ae.innerHTML = '';
  for (const e of HARNESS_EFFORTS.claude) ae.appendChild(option(e, e));
  ae.value = pick.agentEffort || SCAN_MODELS_FALLBACK.agentEffort;
  const agents = pinsSubagentModel(engine);
  for (const id of [ids.agentModel, ids.agentEffort]) { const f = document.getElementById(id)?.closest('.field'); if (f) f.hidden = !agents; }
  const listEmpty = scanListEmpty(catalog, list);
  const note = scanNoteText({ engine, listEmpty, untouched, hasPickForEngine: !!(pick && pick.engine === engine) });
  if (writeNote && ids.note) setHintMsg(ids.note, note, listEmpty ? 'warn' : '');
  return { listEmpty, note };
}

/** The five selects as strings ('' when empty). A hidden project-agent row reads ''. */
export function readScanModelPickers(ids) {
  const v = (k) => document.getElementById(ids[k])?.value || '';
  const shown = (k) => !document.getElementById(ids[k])?.closest('.field')?.hidden;
  return { engine: v('engine'), scanModel: v('scanModel'), scanEffort: v('scanEffort'),
    agentModel: shown('agentModel') ? v('agentModel') : '', agentEffort: shown('agentEffort') ? v('agentEffort') : '' };
}

/** A change of the engine select repaints the pickers for the new engine (the model stays when that engine runs it,
 *  the efforts follow it, the agent rows show or hide) and tells the surface the engine was touched.
 *  ctx: { catalog(), data(), touched(), after?(painted), writeNote? }. Answers the listener's remover. */
export function wireScanEngineChange(ids, ctx) {
  const es = document.getElementById(ids.engine);
  if (!es) return () => {};
  const onChange = () => {
    ctx.touched();
    const raw = (k) => document.getElementById(ids[k])?.value || '';
    const pick = { scanModel: raw('scanModel'), scanEffort: raw('scanEffort'), agentModel: raw('agentModel') || null, agentEffort: raw('agentEffort') || null, engine: es.value };
    const painted = paintScanModelPickers(ids, pick, ctx.catalog(), { engine: es.value, data: ctx.data() || {}, writeNote: ctx.writeNote !== false, untouched: false });
    if (ctx.after) ctx.after(painted);
  };
  es.addEventListener('change', onChange);
  return () => es.removeEventListener('change', onChange);
}

// ---- The choose-a-scan-model window --------------------------------------------

// The modal's own ids (the wizard's painters take an id map). A re-scan with no usable saved
// model, or the header's "Scan model" control, opens the window; Save resolves to the 4-field
// pick, Clear to { __clear: true }, Cancel to null.
const SCAN_MODEL_MODAL_IDS = {
  engine: 'sm-scan-engine', scanModel: 'sm-scan-model', scanEffort: 'sm-scan-effort', agentModel: 'sm-agent-model', agentEffort: 'sm-agent-effort',
  note: 'sm-scan-note',
};
const SCAN_MODEL_CLEARED = { __clear: true };

export function createScanModels({ host: el, deps }) {
  const { state, workspaceById, paintWsHeader, setWdError } = deps;

  const scanModelGuard = el.scanModelModal ? guardModal(el.scanModelModal, { kind: 'form' }) : null;

  /**
   * The choose-a-scan-model window (#scan-model-modal). Resolves to the 4-field pick on Save,
   * SCAN_MODEL_CLEARED on "Clear saved model" (when offered), null on Cancel or Escape.
   * @param {{title?:string, message?:string, pick?:object|null, okLabel?:string, canClear?:boolean}} opts
   *   pick: where the selects start — a workspace's saved pick, or Settings › Runs › Workspaces
   *   (else the deployment default). A scan model that left the catalog is never offered (the
   *   wizard's stale rule): a SENT pick is checked strictly (400), so it would refuse every
   *   scan.
   *   canClear: show the "Clear saved model" action. Only the header control does — a required
   *   model window (a re-scan answered SCAN_MODEL_REQUIRED) must not offer to clear what it asks
   *   for.
   *   engine: the engine the window opens on (a 428 names it), else the pick's, Settings', the default run engine.
   *   Save is off until the pickers have painted, and while no catalog model runs on the shown engine.
   */
  function scanModelPrompt({ title = 'Choose a scan model', message = '', pick = null, okLabel = 'Save', canClear = false, engine = null } = {}) {
    return new Promise((resolve) => {
      const m = el.scanModelModal;
      let modalCatalog = [];   // filled by paint; the effort cascade reads it (the pair rule)
      let modalData = {};
      let painted = false;
      let engineTouched = false;
      const okState = (listEmpty) => { el.scanModelOk.disabled = !painted || listEmpty; };
      const paint = async () => {
        const [catalog, settings] = await Promise.all([fetchTitleModelCatalog(), jsonResult('GET', '/api/settings')]);
        const data = settings.ok ? settings.data : {};   // without them: the fallback pick below
        modalCatalog = catalog;
        modalData = data;
        let start = pick || scanModelsFrom(data);
        if (catalog.length && (!start.scanModel || !catalog.some((x) => x && x.id === start.scanModel))) {
          const def = scanModelsFrom({ workspaceScanDefault: data.workspaceScanDefault });
          start = { ...start, scanModel: def.scanModel, scanEffort: def.scanEffort };
        }
        const shown = engine || scanEngineShown({ pick, settingsPick: data.workspaceScan, runEngine: data.runEngine });
        const res = paintScanModelPickers(SCAN_MODEL_MODAL_IDS, start, catalog, { engine: shown, data });
        painted = true;
        okState(res.listEmpty);
        scanModelGuard.markClean();   // the loaded pick is where a change starts
      };
      el.scanModelTitle.textContent = title;
      el.scanModelMessage.textContent = message;
      el.scanModelMessage.classList.toggle('err', false);
      el.scanModelMessage.hidden = !message;
      el.scanModelClear.classList.toggle('hidden', !canClear);
      el.scanModelOk.textContent = okLabel;
      okState(false);
      m.classList.remove('hidden');
      void paint().catch(() => { /* keeps the window up; the empty selects still Cancel */ });
      const sm = document.getElementById(SCAN_MODEL_MODAL_IDS.scanModel);
      const onCascade = () => paintScanEffort(SCAN_MODEL_MODAL_IDS, document.getElementById(SCAN_MODEL_MODAL_IDS.scanEffort)?.value || '', modalCatalog,
        document.getElementById(SCAN_MODEL_MODAL_IDS.engine)?.value || 'claude');
      if (sm) sm.addEventListener('change', onCascade);
      const unwireEngine = wireScanEngineChange(SCAN_MODEL_MODAL_IDS, {
        catalog: () => modalCatalog, data: () => modalData, touched: () => { engineTouched = true; }, after: (res) => okState(res.listEmpty),
      });
      const done = (value) => {
        m.classList.add('hidden');
        if (sm) sm.removeEventListener('change', onCascade);
        unwireEngine();
        el.scanModelOk.removeEventListener('click', onOk);
        el.scanModelCancel.removeEventListener('click', onCancel);
        el.scanModelClear.removeEventListener('click', onClear);
        resolve(value);
      };
      const onOk = () => {
        if (el.scanModelOk.disabled) return;   // not painted yet (the empty selects would post engine '')
        done(scanPickToSend({ read: readScanModelPickers(SCAN_MODEL_MODAL_IDS), engineTouched, storedPick: pick }));
      };
      const onCancel = () => done(null);
      const onClear = () => done(SCAN_MODEL_CLEARED);
      el.scanModelOk.addEventListener('click', onOk);
      el.scanModelCancel.addEventListener('click', onCancel);
      el.scanModelClear.addEventListener('click', onClear);
      scanModelGuard.opened({ close: onCancel });
      el.scanModelOk.focus();
    });
  }

  /** PUT a workspace's own scan-model pick (null clears). Answers the updated workspace. */
  async function putWorkspaceScanModels(id, pick) {
    const { ok, status, data } = await jsonResult('PUT', `/api/workspaces/${encodeURIComponent(id)}/scan-models`, { workspaceScan: pick || null });
    if (ok && data.workspace) {
      const i = state.workspaces.findIndex((x) => x && x.id === id);
      if (i >= 0) state.workspaces[i] = data.workspace;
    }
    return ok ? { ok: true } : { error: refusalText(status, data) };
  }

  /** The header control: open the window from the workspace's current saved pick. */
  async function changeWsScanModel(w) {
    if (!w) return;
    const p = w.scanModels;
    const agents = p && p.agentModel ? `${p.agentModel} · ${p.agentEffort}` : 'project agents on the scan model';
    const on = p && p.engine && p.engine !== 'claude' ? ` on ${engineLabel(p.engine)}` : '';
    const pick = await scanModelPrompt({
      title: 'Scan model', canClear: true, okLabel: 'Save',
      message: p
        ? `This workspace re-scans with ${p.scanModel} (${agents})${on}.`
        : 'No scan model is saved: a re-scan would ask you to pick one. Choose one to reuse, or clear to keep asking.',
      pick: w.scanModels || null,
    });
    if (!pick || pick === SCAN_MODEL_CLEARED) {
      if (pick === SCAN_MODEL_CLEARED) {
        const r = await putWorkspaceScanModels(w.id, null);
        if (r.error && deps.wsDetail && deps.wsDetail.id === w.id) setWdError(deps.wsDetail.screen, r.error);
      }
    } else {
      const r = await putWorkspaceScanModels(w.id, pick);
      if (r.error) { if (deps.wsDetail && deps.wsDetail.id === w.id) setWdError(deps.wsDetail.screen, r.error); return; }
    }
    if (deps.wsDetail && deps.wsDetail.id === w.id) { setWdError(deps.wsDetail.screen, ''); paintWsHeader(deps.wsDetail.screen, workspaceById(w.id) || w); }
  }

  return {
    scanModelPrompt, putWorkspaceScanModels, changeWsScanModel,
  };
}
