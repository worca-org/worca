// ui/public/workspace-map/rescan.mjs — changing a workspace: reading it again, its members, and its description.
import { icon } from '../icons.mjs';
import { jsonFetch, jsonResult, refusalText } from '../http.mjs';
import { dotState } from '../run-glance.mjs';
import { kindChip, projectKind } from '../run-kind.mjs';
import { NO_ANSWER, postJson, postWithAsks } from '../runs/refusal-retry.mjs';
import { basenameOf } from '../projects/projects-page.mjs';
import { oneWrite } from '../page-util.mjs';

export const WS_RESCAN_ENDED = new Set(['done', 'failed', 'stopped', 'skipped', 'pruned']);
export const WS_RESCAN_ENDS = {
  description: 'done', 'rescan-failed': 'failed', 'rescan-stopped': 'stopped', 'rescan-paused': 'paused',
};

// Remove: ask worca what the removal invalidates (GET …/members/remove-impact), confirm with its
// recommended re-scan preselected among none / partial / full (naming a home it clears), then post the
// choice; an error lands on the page header. A failed lookup still offers the three, full preselected.
const WS_RESCAN_OPTIONS = [
  { value: 'none', title: 'No re-scan', hint: 'Keep the pruned map. Instant, no agent runs; the overview and notes stay as the last scan wrote them.' },
  { value: 'partial', title: 'Partial re-scan', hint: 'One agent rewrites the overview and coordination notes from the pruned map. A few minutes; no member is scanned again.' },
  { value: 'full', title: 'Full re-scan', hint: 'Scan every member left again: graphs, edges, map and description. The slowest; runs in the background.' },
];

async function fetchRemoveImpact(id, path) {
  const { ok, status, data } = await jsonResult('GET', `/api/workspaces/${encodeURIComponent(id)}/members/remove-impact?path=${encodeURIComponent(path)}`);
  if (ok) return data.recommendation ? { rec: data.recommendation } : { error: data.error || 'no answer' };
  return { error: refusalText(status, data, 'GET') };
}

export function closeWsEdit(screen) {
  const pane = screen && screen.querySelector('.ws-desc-edit');
  if (pane) pane.hidden = true;
}
// The page's own error line, on the header (the project page's .pd-error idiom).
export function setWdError(screen, text) {
  const e = screen && screen.querySelector('.pd-error');
  if (!e) return;
  e.textContent = text || '';
  e.hidden = !text;
}

export function createWorkspaceRescan({ host: el, deps }) {
  const {
    state, scanEngineAsk, scanModelPrompt, putWorkspaceScanModels, paintWsPolicyLines, paintWsMetricsRows,
    workspaceById, refreshWdOverview, addProjectFlow, pluginModal, cancelPluginModal, closePluginModal, confirmModal,
    bindMarkdown, bindMarkdownReady, refreshWdMap, beginScanRun,
  } = deps;

  // ---- member changes: POST /api/workspaces/:id/members {add:[paths]} | {remove:path} ----
  // The id never changes; runs already started keep their own members. 409 while a run or scan
  // of the workspace is live. After a change the page says what to check next.
  // The automatic re-scan after a member change (server afterMembersChanged): a Workspace scan run
  // of the new set — graphs, the map and a new description — followed on the Projects card with the
  // wizard's loader look (spinner, status, a stage track) and a link to the run.
  // id -> { runId, state: running|done|failed|stopped|paused|skipped|pruned, reason, cleared, partial, note, seen }
  // An ended entry the page has shown (seen) is dropped when the page is next opened.
  const wsRescans = new Map();

  function subscribeRescan(runId) {
    const ws = state.ws;
    if (ws && ws.readyState === 1) { try { ws.send(JSON.stringify({ type: 'subscribe', runId })); } catch { /* ignore */ } }
  }

  /** Start (or keep) following a workspace's re-scan: {runId, paused?, partial?|mode, note?}, {skipped: reason}
   *  or {mode: 'none'} (a removal that kept the pruned map). A run already followed keeps its own state. */
  function trackWsRescan(id, rescan, cleared = null) {
    const cur = wsRescans.get(id);
    if (rescan.runId && cur && cur.runId === rescan.runId) { if (cleared) cur.cleared = cleared; return; }
    const partial = rescan.mode === 'partial' || rescan.partial === true;
    const base = { cleared: cleared || [], partial, note: String(rescan.note || '') };
    wsRescans.set(id, rescan.runId
      ? { ...base, runId: rescan.runId, state: rescan.paused ? 'paused' : 'running', reason: '' }
      : rescan.mode === 'none'
        ? { ...base, runId: null, state: 'pruned', reason: '', partial: false }
        : { ...base, runId: null, state: 'skipped', lost: rescan.lost === true, reason: String(rescan.skipped || '') });
    if (rescan.runId && !rescan.paused) subscribeRescan(rescan.runId);
  }

  /** A run frame landed: repaint the loader following that run (after the frame is applied). */
  function pokeWsRescanRun(runId) {
    for (const [id, r] of wsRescans) if (r.runId === runId && r.state === 'running') setTimeout(() => paintWsRescan(id), 0);
  }

  /** The paused re-scan this page follows was resumed (a new entry, a new runId). */
  function resumeWsRescan(id, runId) {
    const r = wsRescans.get(id);
    if (!r || r.state !== 'paused') return;
    Object.assign(r, { runId, state: 'running', seen: false });
    subscribeRescan(runId);
    paintWsRescan(id);
  }

  function endWsRescan(id, how, runId = null) {
    const r = wsRescans.get(id);
    if (!r || (runId && r.runId && r.runId !== runId)) return;
    if (!r.runId && runId) return;   // a box that follows no run (pruned / skipped) is not ended by some other run's frame
    r.state = how;
    r.seen = false;   // an end the page has not shown yet
    paintWsRescan(id);
  }

  /** The scan run's stages from its own stepper, each with done / active from its ledger rows ('start'
   *  while one runs: dotState). Bookends are left out: the preflight and done steps, and the graph's
   *  Task and End nodes. */
  function wsRescanStages(runId) {
    const run = runId ? deps.runs.get(runId) : null;
    const steps = run && run.stepper && Array.isArray(run.stepper.steps) ? run.stepper.steps : [];
    const records = run && Array.isArray(run.steps) ? run.steps : [];
    const out = [];
    for (const step of steps) {
      if (!step || step.kind === 'preflight' || step.kind === 'done') continue;
      for (const n of step.nodes || []) {
        if (n.uiPhase === 'task' || n.uiPhase === 'end') continue;
        const mine = records.filter((x) => x && x.nodeId === n.id);
        out.push({ id: n.id, label: n.label || n.id,
          active: mine.some((x) => dotState(x) === 'act'), done: mine.length > 0 && mine.every((x) => dotState(x) === 'done') });
      }
    }
    return out;
  }

  function renderWsRescan(r) {
    if (WS_RESCAN_ENDED.has(r.state)) r.seen = true;
    const box = document.createElement('div');
    box.className = `wd-rescan is-${r.state}`;
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');
    const lead = document.createElement('div');
    lead.className = 'wd-rescan-lead';
    if (r.state === 'running') {
      lead.appendChild(Object.assign(document.createElement('div'), { className: 'spinner wd-rescan-spinner' }));
    } else {
      const mark = Object.assign(document.createElement('span'), { className: 'wd-rescan-mark' });
      if (r.state === 'done' || r.state === 'pruned') mark.append(icon(document, 'check', 12)); else mark.textContent = '!';
      lead.appendChild(mark);
    }
    const body = document.createElement('div');
    body.className = 'wd-rescan-body';
    const LABEL = {
      running: r.partial ? 'Member removed: partial re-scan' : 'Members changed: re-scanning the workspace',
      done: r.partial ? 'Partial re-scan done' : 'Workspace re-scanned',
      failed: 'Re-scan failed', stopped: 'Re-scan stopped', paused: 'Re-scan paused',
      skipped: r.lost ? 'Members changed: the re-scan may not have started' : 'Members changed: not re-scanned',
      pruned: 'Member removed: map pruned, not re-scanned',
    };
    const SUB = {
      running: (r.note ? `${r.note} ` : '') + (r.partial
        ? 'One agent rewrites the overview and coordination notes from the pruned map; no member is scanned again.'
        : 'A Workspace scan run rebuilds the graphs, the map and the description.'),
      done: r.partial ? 'The overview and coordination notes were rewritten for the members left. Use Re-scan for a full scan.'
        : 'The map and the description were refreshed from the new member set.',
      failed: 'Use Re-scan to refresh the map and the description.',
      stopped: 'Use Re-scan to refresh the map and the description.',
      paused: 'Resume it under Running, or use Re-scan.',
      skipped: r.lost ? r.reason : `${String(r.reason || 'The scan could not start').replace(/\.?$/, '.')} Use Re-scan once that is fixed.`,
      pruned: (r.note ? `${r.note} ` : '') + 'Its edges and reviews left the map. The overview and notes are as the last scan wrote them. Use Re-scan any time.',
    };
    const label = document.createElement('div');
    label.className = 'status-label';
    label.textContent = LABEL[r.state] || LABEL.running;
    const sub = document.createElement('div');
    sub.className = 'status-sub';
    sub.textContent = SUB[r.state] || '';
    body.append(label, sub);
    if (r.state === 'running') {
      const stages = wsRescanStages(r.runId);
      if (stages.length) {
        const track = document.createElement('div');
        track.className = 'wiz-phase-track wd-rescan-phases';
        for (const st of stages) {
          const span = document.createElement('span');
          span.dataset.phase = st.id; span.textContent = st.label;
          if (st.active) span.classList.add('active');
          else if (st.done) span.classList.add('done');
          track.appendChild(span);
        }
        body.appendChild(track);
      }
    }
    if (r.runId && r.state !== 'done') {
      const open = document.createElement('a');
      open.className = 'wd-rescan-open';
      open.href = `#running/${r.runId}`;
      open.textContent = 'Open the scan run';
      body.appendChild(open);
    }
    const hint = document.createElement('small');
    hint.className = 'hint wd-rescan-hint';
    hint.textContent = 'Check the Team tab for members off the metrics or policy home.'
      + (r.cleared && r.cleared.length ? ` The ${r.cleared.join(' and ')} home was cleared. Choose a new one there.` : '');
    body.appendChild(hint);
    box.append(lead, body);
    return box;
  }

  /** Repaint just the loader (the rest of the page, and an open description editor, are left alone). */
  function paintWsRescan(id) {
    if (!deps.wsDetail || deps.wsDetail.id !== id || !deps.wsDetail.screen) return;
    const card = deps.wsDetail.screen.querySelector('.wd-members');
    const r = wsRescans.get(id);
    if (!card || !r) return;
    const next = renderWsRescan(r);
    const cur = card.querySelector('.wd-rescan');
    if (cur) cur.replaceWith(next); else card.appendChild(next);
  }

  /** The re-scan a member change starts, for trackWsRescan: tagged autoRescan, so a next member change supersedes it
   *  exactly like a server-started one. `refusal`: the server already tried and the engine refused; null when the person
   *  leaves it at that. */
  async function postAutoRescan(id, body, engine, refusal = null) {
    const out = await postWithAsks({
      post: (b) => postJson(`/api/workspaces/${encodeURIComponent(id)}/scan`, b),
      body: { ...body, autoRescan: true }, handlers: [scanEngineAsk(() => engine)], refusal,
    });
    if (out.lost) return { lost: true, skipped: NO_ANSWER.detail };
    if (refusal && out.data === refusal.data) return null;
    return out.ok && out.data.runId ? { runId: out.data.runId } : { skipped: refusalText(out.status, out.data) };
  }

  async function postWsMembers(id, body) {
    const { ok, status, data } = await jsonResult('POST', `/api/workspaces/${encodeURIComponent(id)}/members`, body);
    if (!ok) return { error: refusalText(status, data) };
    const i = state.workspaces.findIndex((x) => x && x.id === id);
    if (i >= 0 && data.workspace) state.workspaces[i] = data.workspace;
    const cleared = Array.isArray(data.clearedHomes) ? data.clearedHomes : [];
    if (data.rescan && data.rescan.needsModel) {
      // The auto re-scan needs a model this workspace has not saved (or the saved one left the
      // catalog — the reported 403 loop). Ask, persist, then start the re-scan with the pick.
      // A dismiss skips the re-scan with the reason on its card.
      const pick = await scanModelPrompt({
        title: 'Choose a scan model', okLabel: 'Re-scan',
        message: 'Members changed, but no scan model is saved for this workspace (or the saved one is no longer available). Pick the model to re-scan with; it is saved and reused.',
        pick: (workspaceById(id) || {}).scanModels || null,
      });
      if (pick) {
        const saved = await putWorkspaceScanModels(id, pick);
        trackWsRescan(id, saved.error ? { skipped: saved.error } : await postAutoRescan(id, { models: pick }, pick.engine), cleared);
      } else {
        trackWsRescan(id, { skipped: 'choose a scan model to re-scan the workspace' }, cleared);
      }
    } else if (data.rescan && data.rescan.engineRefused && data.rescan.engineRefused.overridable === true) {
      // The engine's guardrail refusal of the automatic re-scan: the same consent the wizard offers. Ticked, the
      // re-scan is posted again with it (the server keeps it on the stored pick); declined, the skip line reads as before.
      const { engines } = data.rescan.engineRefused;
      const refusal = { status: 409, data: { code: 'engine-refused', overridable: true, error: data.rescan.skipped, engines } };
      trackWsRescan(id, (await postAutoRescan(id, {}, engines && engines[0], refusal)) || data.rescan, cleared);
    } else if (data.rescan && (data.rescan.runId || data.rescan.skipped || data.rescan.mode === 'none')) trackWsRescan(id, data.rescan, cleared);
    if (deps.wsDetail && deps.wsDetail.id === id) { setWdError(deps.wsDetail.screen, ''); refreshWdOverview(); }
    deps.tpCache.at = 0;
    void paintWsMetricsRows(true);
    void paintWsPolicyLines(true);
    return { ok: true };
  }

  // Add: the registered projects that are not members yet, as checkboxes.
  function openWsAddMembers(id) {
    const w = workspaceById(id);
    if (!w) return;
    const have = new Set(w.projectPaths || []);
    const candidates = state.projects.filter((p) => p && p.path && !have.has(p.path) && p.exists !== false);
    const body = document.createElement('div');
    body.className = 'wd-add-list';
    const chosen = new Set();
    if (!candidates.length) {
      body.appendChild(Object.assign(document.createElement('small'), { className: 'hint', textContent: 'Every registered project is already a member. Add a project to Worca first, then add it here.' }));
    }
    for (const p of candidates) {
      const row = document.createElement('label');
      row.className = 'wd-add-row';
      const box = document.createElement('input');
      box.type = 'checkbox'; box.value = p.path;
      const name = document.createElement('span'); name.className = 'wd-member-name'; name.textContent = p.name || basenameOf(p.path);
      const path = document.createElement('span'); path.className = 'proj-path'; path.textContent = p.path;
      const kc = kindChip(document, projectKind(p));   // a Folder project can be a member
      row.append(...(kc ? [box, name, kc, path] : [box, name, path]));
      body.appendChild(row);
    }
    // Cancel (or the header's Close) is the way out; the one action adds the picks, or — with nothing to pick —
    // leads to the Projects page and opens its Add project dialog (New, a folder or a clone).
    const { busy, run } = oneWrite();
    const actions = candidates.length ? [['Cancel', 'btn btn-sm', cancelPluginModal], ['Add', 'btn btn-primary btn-sm', run(async () => {
      if (!chosen.size) return;
      const r = await postWsMembers(id, { add: [...chosen] });
      if (r.ok) { closePluginModal(); return; }
      body.querySelector('.wd-add-err')?.remove();
      body.appendChild(Object.assign(document.createElement('small'), { className: 'hint err wd-add-err', textContent: r.error }));
    })]] : [['Add project', 'btn btn-primary btn-sm', () => {
      closePluginModal();
      location.hash = 'projects';
      void addProjectFlow();
    }]];
    pluginModal('Add projects', body, actions, { busy });
    const addBtn = [...el.pluginModalActions.querySelectorAll('button')].find((b) => b.textContent === 'Add');
    if (addBtn) addBtn.disabled = true;
    body.addEventListener('change', (e) => {
      if (e.target.type !== 'checkbox') return;
      if (e.target.checked) chosen.add(e.target.value); else chosen.delete(e.target.value);
      if (addBtn) addBtn.disabled = !chosen.size;
    });
  }

  async function removeWsMember(id, path) {
    const w = workspaceById(id);
    if (!w || !path) return;
    const proj = state.projects.find((p) => p.path === path);
    const name = (proj && proj.name) || basenameOf(path);
    const homes = [w.metricsProject === path ? 'metrics' : '', w.policyProject === path ? 'policy' : ''].filter(Boolean);
    // The advice waits for a change of this workspace that is still under way: no second Remove meanwhile, its question would
    // take the place of this one. Leaving the page drops the question.
    const page = deps.wsDetail;
    if (page?.id !== id) return;
    const live = [...page.screen.querySelectorAll('.wd-member-remove:not(:disabled)')];
    for (const b of live) b.disabled = true;
    const { rec, error } = await fetchRemoveImpact(id, path);
    for (const b of live) b.disabled = false;
    if (deps.wsDetail !== page) return;
    const recommended = rec ? rec.level : 'full';
    const res = await confirmModal({
      title: 'Remove project', danger: true, confirmLabel: 'Remove',
      message: `Remove ${name} from "${w.name || w.id}"?\n\nThe project itself is untouched, and runs already started keep their members.`
        + (homes.length ? `\n\n${name} is the ${homes.join(' and ')} home, so it is cleared.` : '')
        + `\n\n${rec ? rec.reason : `worca could not work out a recommendation (${error}); a full re-scan is preselected.`}`,
      choices: {
        name: 'ws-rescan', label: 'Re-scan after the removal', value: recommended,
        options: WS_RESCAN_OPTIONS.map((o) => ({
          ...o,
          title: o.value === recommended && rec ? `${o.title} (recommended)` : o.title,
          disabled: o.value === 'partial' && rec ? !rec.partialAvailable : false,
        })),
      },
    });
    if (!res || !res.ok || !res.choice) return;
    const r = await postWsMembers(id, { remove: path, rescan: res.choice });
    if (r.error && deps.wsDetail && deps.wsDetail.id === id) setWdError(deps.wsDetail.screen, r.error);
  }

  function openWsEdit(screen, w) {
    if (!screen || !w) return;
    const pane = screen.querySelector('.ws-desc-edit');
    const input = screen.querySelector('.ws-desc-input');
    if (input) input.value = w.description || '';
    // What the draft started from: refreshWdOverview compares it when the list refreshes underneath.
    if (deps.wsDetail) deps.wsDetail.editBase = w.description || '';
    if (pane) { pane.hidden = false; setMdEditMode(pane, false); }
    if (input) input.focus();
  }

  // Text / Preview for a markdown editor (`host` holds the tabs, a textarea and a
  // .md-preview). Preview renders the CURRENT draft through the same sanitized pipeline
  // as the saved body; the textarea keeps the raw markdown, so Text loses nothing. The
  // comment composer (buildHdComposer) is the same idiom, with its own classes.
  function setMdEditMode(host, preview) {
    if (!host) return;
    const ta = host.querySelector('textarea');
    const pv = host.querySelector('.md-preview');
    for (const b of host.querySelectorAll('.md-tab')) b.setAttribute('aria-selected', String((b.dataset.mode === 'preview') === preview));
    if (ta) ta.hidden = preview;
    if (pv) pv.hidden = !preview;
    if (!preview) { if (ta) { try { ta.focus(); } catch { /* detached */ } } return; }
    if (pv) {
      const text = ta ? ta.value.trim() : '';
      bindMarkdown(pv, text);            // '' leaves it :empty → the CSS "Nothing to preview yet" hint
      void bindMarkdownReady().then((ok) => { if (ok && !pv.hidden && !pv.classList.contains('artifact-markdown') && text) bindMarkdown(pv, text); });
    }
  }

  // Save an edited description: PATCH /api/workspaces/:id { description }. JSON-safe
  // (JSON.stringify); the textarea value is read via .value, written via .textContent.
  async function saveWsDescription(screen, w) {
    if (!screen || !w) return;
    const input = screen.querySelector('.ws-desc-input');
    const description = input ? input.value : '';
    const saveBtn = screen.querySelector('.ws-desc-save');
    if (saveBtn) saveBtn.disabled = true;
    try {
      const data = await jsonFetch('PATCH', `/api/workspaces/${encodeURIComponent(w.id)}`, { description });
      const updated = data.workspace || { ...w, description };
      const i = state.workspaces.findIndex((x) => x && x.id === w.id);
      if (i >= 0) state.workspaces[i] = updated;
      setWdError(screen, '');
      closeWsEdit(screen);
      refreshWdOverview();
      void refreshWdMap();              // the description is 'edited' now: the Map tab offers Regenerate
    } catch (err) {
      setWdError(screen, err.message);
    } finally {
      if (saveBtn) saveBtn.disabled = false;
    }
  }

  // Re-scan: start the Workspace scan run over the saved workspace and follow it on Running; the
  // run replaces the description when it finishes. 409 (a live run) stays on the page. A 428
  // SCAN_MODEL_REQUIRED (no saved scan model, or the saved one left the catalog) opens the
  // choose-a-scan-model window; the picked model is saved and the scan runs with it. Dismissing
  // keeps the page and says why the scan did not run.
  async function rescanWorkspace(w) {
    if (!w || !deps.wsDetail) return;
    const screen = deps.wsDetail.screen;
    const btn = screen.querySelector('.ws-rescan');
    if (btn) btn.disabled = true;
    // Re-scan also refreshes member discovery — the home is changed from the page.
    await jsonResult('POST', '/api/workspaces/metrics-scan', { projectPaths: w.projectPaths || [] });   // whatever it says, the scan goes on
    const modelAsk = {
      when: (data) => data.code === 'SCAN_MODEL_REQUIRED',
      ask: async (data) => {
        const pick = await scanModelPrompt({
          title: 'Choose a scan model', okLabel: 'Scan',
          message: 'No scan model is saved for this workspace (or the saved one is no longer available). Pick the model to scan with; it is saved and reused for later re-scans.',
          pick: w.scanModels || null, engine: data.engine,
        });
        if (!pick) return { stop: 'Scan cancelled. Choose a scan model to run the scan.' };
        const saved = await putWorkspaceScanModels(w.id, pick);
        if (saved.error) return { stop: saved.error };
        return { patch: { models: pick, allowUnguardedEngine: undefined } };   // a consent was given for the engine before this pick
      },
    };
    try {
      const out = await postWithAsks({
        post: (body) => postJson(`/api/workspaces/${encodeURIComponent(w.id)}/scan`, body), body: {},
        handlers: [modelAsk, scanEngineAsk((sent) => (sent.models && sent.models.engine) || (w.scanModels && w.scanModels.engine))],
      });
      if (out.lost) throw new Error(NO_ANSWER.detail, { cause: out.lost });
      if (out.stopped) setWdError(screen, out.value);
      else if (!out.ok || !out.data.runId) setWdError(screen, out.data.error || `HTTP ${out.status}`);
      else beginScanRun(out.data, w.name || w.id);
    } catch (err) {
      setWdError(screen, err.message);
    } finally {
      if (btn && btn.isConnected) btn.disabled = false;
    }
  }

  return {
    wsRescans, subscribeRescan, trackWsRescan, pokeWsRescanRun, resumeWsRescan, endWsRescan, renderWsRescan,
    openWsAddMembers, removeWsMember, openWsEdit, setMdEditMode, saveWsDescription, rescanWorkspace,
  };
}
