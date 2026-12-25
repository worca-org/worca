// ui/public/chat/home-app.mjs — the Chat home in the app (home.mjs builds it): the runs, workflows, presets and switches it reads, and
// the composer's intent and design-format chips its cards arm.
import { startDesign } from '../design/library.mjs';
import { createDesignStartSettings } from '../design/start-settings.mjs';
import { flagOn, onFlagChange } from '../flags.mjs';
import { safeJson } from '../http.mjs';
import { isNoProjectRun } from '../run-kind.mjs';
import { histGroupName } from '../runs/run-items.mjs';
import { isPipelineRun } from '../runs/step-model.mjs';
import { currentLevel } from '../ui-level.mjs';
import { installDesignFormatAddon } from './design-format.mjs';
import { createChatHome } from './home.mjs';
import { installIntentAddon } from './intent.mjs';

export function createHomeApp({ deps, page, loadHomePins, setChatSummariesPref, scopeChatTo }) {
  const {
    state, runs, goRunsList, addProjectFlow, usePresetOnNewRun, designNavigate, openReadinessSettings, loadPresets, presetTargetNow,
    liveRuns, cmpTabRuns, runsGroupFor, listWorkflows,
  } = deps;
  let chatIntent = null;         // the two chips: made by registerChips, before the chat mounts
  let chatDesignFormat = null;
  // worca Chat P6 (CONTRACT §2/§8): the composer's intent chip — a composer add-on, registered before the chat mounts.
  // A send from the home arms the hero → dock glide (chatHome.armFlip). The home itself mounts right after the page
  // (mountChatHome).
  let chatHome = null;
  // The home's, the intent chip's and the Guide check's timers: this file's own setInterval / setTimeout — the page's in a browser; Node's under
  // the jsdom tests, unref'd like _timerTick, since a jsdom window's interval would keep a test process alive for ever.
  const chatHomeTimers = {
    setInterval: (fn, ms) => { const t = setInterval(fn, ms); if (t && typeof t.unref === 'function') t.unref(); return t; },
    clearInterval: (t) => clearInterval(t),
    setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); if (t && typeof t.unref === 'function') t.unref(); return t; },
    clearTimeout: (t) => clearTimeout(t),
  };
  function registerChips() {
    chatIntent = installIntentAddon({ onSend: () => { chatHome?.armFlip(); } });
    // The Design cards' format chip (chat/design-format.mjs): registered right after the intent chip, before the chat mounts.
    // A design send starts a design through library.mjs startDesign, never a chat message.
    chatDesignFormat = installDesignFormatAddon({
      enabled: () => flagOn('design'),
      start: ({ kind, text, projectKey, files, fast, models, pictures, engine }) => startDesign({ doc: document, fetch: (...a) => fetch(...a), navigate: (h) => { location.hash = h; },
        kind, text, projectKey, files, ...(fast === undefined ? {} : { fast, models, pictures, engine }) }),
      // The gear beside the model while a format is armed (the composer's end slot): Build fast, the models and Pictures
      // (design/start-settings.mjs, one session state); its panel opens up, end-aligned.
      settings: (doc, { projectKey }) => createDesignStartSettings({ doc, win: window, fetch: (...a) => fetch(...a), projectKey, mode: 'up-end' }),
    });
    // One chip at a time: a format clears the intent and the reverse; the hero names the format's verb.
    chatDesignFormat.onChange(() => { if (chatDesignFormat.current()) chatIntent.clear(); chatHome?.setDesignVerb(!!chatDesignFormat.current()); });
    chatIntent.onChange(() => { if (chatIntent.current()) chatDesignFormat.clear(); });
  }

  // ── Chat home (worca Chat P6) ──────────────────────────────────────────────────────────────────────────────
  // The hero, quick actions, Needs you / Running / Recent chats / Workflows and the promos, inside the Chat page's
  // [data-chat-home] (P1). Run tiles read the SAME run models the Running list paints (askRunSnapshot + the Runs
  // badge's needsYouItems rule); the home re-reads them on every per-run frame (coalesced) and once a second while it
  // shows. It does nothing while the Chat section is hidden: a visit starts when Chat shows a new chat.
  function mountChatHome() {
    if (chatHome || !page.askPanel || !page.askPanel.root) return;
    const host = page.askPanel.root.querySelector('[data-chat-home]');
    if (!host) return;
    chatHome = createChatHome({
      doc: document,
      host,
      heroSlot: host.querySelector('[data-chat-hero-slot]'),
      timers: chatHomeTimers,
      storage: (() => { try { return window.localStorage; } catch { return null; } })(),
      deps: {
        runs: chatHomeRuns,
        workflows: chatHomeWorkflowList,
        flags: chatHomeFlags,
        setIntent: (id, opts) => chatIntent.set(id, opts),
        prefill: chatPrefill,
        focusComposer,
        setDesignFormat: (k) => chatDesignFormat.set(k),
        designOn: () => flagOn('design'),
        // "N more" asks for the Runs LIST: a bare #runs from another page reopens the remembered run (D6), so go
        // through goRunsList (runsUi.skipRestore), as "Show in Runs" does.
        navigate: (hash) => { const to = String(hash || '').replace(/^#/, ''); if (to === 'runs') goRunsList(); else location.hash = to; },
        level: () => currentLevel(),
        addProject: () => { void addProjectFlow({ mode: 'new', onAdded: scopeChatTo }); },
        readinessCheck,
        project: () => chatHomeHistory().project,
        presets: chatHomePresets,
        usePreset: (id) => void usePresetOnNewRun(id),   // Settings › Presets' Use path (D14)
        pins: loadHomePins,
        fetch: (...a) => fetch(...a),   // Your designs: the designs list (GET /api/design)
        openDesign: designNavigate,     // a design tile opens its design's chat
      },
    });
  }
  /** The composer's field takes the focus (a starter prompt just filled it). */
  function focusComposer() {
    page.askPanel?.root?.querySelector('.ask-input')?.focus({ preventScroll: true });
  }
  /** Readiness check (the More menu): the chat scope pill's project, else the most recent project; none opens Projects. */
  function readinessCheck() {
    const key = page.askPanel?.scope?.()?.projectKey || chatHomeHistory().projectKey || '';
    if (key) openReadinessSettings(key); else location.hash = 'projects';
  }

  /** The Chat home's presets (#712 slice 2): the viewer's list, fresh per visit, and New run's current target. */
  async function chatHomePresets() {
    await loadPresets();
    return { presets: state.presets, target: presetTargetNow(), workflowNames: state.presetWorkflowNames };
  }
  /** The home's runs for the Track a run / Explain a diff pickers: the live pipeline runs, the finished runs, and the
   *  project the Tidy memory prefill names (the newest History row's). The History part is kept per historyAll array. */
  function chatHomeRuns() {
    const hist = chatHomeHistory();
    return {
      live: liveRuns().filter((r) => isPipelineRun(r)).sort(cmpTabRuns).map((r) => ({
        title: r.title || r.pipelineId || 'Run', runId: r.runId, pipelineId: r.pipelineId || '',
        project: runsGroupFor({ pipelineId: r.pipelineId || '', projectDir: r.projectDir || '', workspaceId: r.kind === 'workspace-run' ? (r.workspaceId || '') : '' }).name || '',
      })),
      finished: [...chatHomeFinishedHere(hist), ...hist.finished].slice(0, 8),
      project: hist.project,
    };
  }
  let chatHomeHistMemo = null;    // { src, doneIds, finished, project } for one historyAll array
  function chatHomeHistory() {
    const src = Array.isArray(deps.historyCache.historyAll) ? deps.historyCache.historyAll : [];
    if (chatHomeHistMemo && chatHomeHistMemo.src === src) return chatHomeHistMemo;
    const done = new Set(['done', 'complete', 'completed']);
    const ms = (v) => (typeof v === 'number' ? v : (Date.parse(v || '') || 0));
    const sorted = src.filter(Boolean).sort((a, b) => ms(b.startedAt || b.mtime) - ms(a.startedAt || a.mtime));
    // P3: a run without a project is never "the recent project" (its nightly Memory defragment promo would be refused, L7)
    const recent = sorted.find((p) => p.target !== 'workspace' && !isNoProjectRun(p) && (p.projectName || p.projectKey));
    const doneRows = sorted.filter((p) => !p.archived && done.has(String(p.status || '').toLowerCase()));
    chatHomeHistMemo = {
      src,
      doneIds: new Set(doneRows.map((p) => p.id)),
      finished: doneRows.slice(0, 8)
        .map((p) => ({ key: `hist:${p.projectKey}/${p.id}`, title: p.title || p.id, pipelineId: p.id, runId: null, project: histGroupName(p) })),
      project: recent ? (recent.projectName || recent.projectKey) : '',
      projectKey: recent ? (recent.projectKey || '') : '',
    };
    return chatHomeHistMemo;
  }
  /** Runs that finished in THIS tab and History does not list as done yet: History reloads only on the Runs page
   *  (finishRun, pipelines-changed), so the run the user just watched finish on the home would be missing
   *  from the Explain-a-diff picker until then. Newest first. */
  function chatHomeFinishedHere(hist) {
    const out = [];
    for (const r of runs.values()) {
      if (!isPipelineRun(r) || !r.pipelineId || String(r.status || '').toLowerCase() !== 'done' || hist.doneIds.has(r.pipelineId)) continue;
      out.push(r);
    }
    return out.sort((a, b) => (b.orderKey || 0) - (a.orderKey || 0)).map((r) => ({
      key: `live:${r.runId}`, title: r.title || r.pipelineId, pipelineId: r.pipelineId, runId: r.runId,
      project: runsGroupFor({ pipelineId: r.pipelineId, projectDir: r.projectDir || '', workspaceId: r.kind === 'workspace-run' ? (r.workspaceId || '') : '' }).name || '',
    }));
  }
  /** The workflow list the More menu's Pinned section names. */
  async function chatHomeWorkflowList() {
    return { list: await listWorkflows() };
  }
  /** The switches the quick actions read: Ask's script tools (Settings › Ask Worca) and an installed task source. */
  async function chatHomeFlags() {
    const out = { scripts: true, tasks: false };
    try {
      const res = await fetch('/api/settings');
      const data = await safeJson(res);
      if (res.ok && data && data.chat && typeof data.chat === 'object') {
        out.scripts = data.chat.scriptTools !== false;
        setChatSummariesPref(data.chat);
      }
    } catch { /* keep the default: on */ }
    try {
      const res = await fetch('/api/sources');
      const data = await safeJson(res);
      if (res.ok && data && Array.isArray(data.sources)) out.tasks = data.sources.some((s) => s && s.type === 'plugin');
    } catch { /* none known */ }
    return out;
  }
  /** A quick action's prefill: an empty composer takes the text as is (a trailing space kept, the caret at the end);
   *  a composer with a draft gets it on a new line (appendToComposer). */
  function chatPrefill(text) {
    const value = String(text ?? '');
    if (!value || !page.askPanel || !page.askPanel.root) return;
    const input = page.askPanel.root.querySelector('.ask-input');
    if (!input || input.value.trim()) { page.askPanel.appendToComposer(value); return; }
    input.value = value;
    input.dispatchEvent(new window.Event('input', { bubbles: true }));   // ask-panel's autosize + send state
    try { input.focus({ preventScroll: true }); input.selectionStart = input.selectionEnd = value.length; } catch { /* detached */ }
  }

  function mount() {
    // The Chat home (worca Chat P6) inside the page's [data-chat-home], mounted before the boot route so the first Chat
    // render already has it (the section is still hidden here: the visit starts when the route shows it).
    mountChatHome();
    // The design flag turns the Design tab and the format chip on and off.
    onFlagChange('design', () => { if (!flagOn('design')) chatDesignFormat.clear(); chatHome?.update({}); });
  }

  return {
    registerChips, mount,
    get chatHome() { return chatHome; }, get chatIntent() { return chatIntent; }, get chatDesignFormat() { return chatDesignFormat; },
  };
}
