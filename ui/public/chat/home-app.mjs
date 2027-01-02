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
import { greetingName, onShownName } from '../display-name.mjs';
import { installIntentAddon } from './intent.mjs';

export function createHomeApp({ deps, page, loadHomePins, setChatSummariesPref, scopeChatTo }) {
  const {
    state, runs, goRunsList, addProjectFlow, usePresetOnNewRun, designNavigate, openReadinessSettings, loadPresets, presetTargetNow,
    liveRuns, cmpTabRuns, runsGroupFor, listWorkflows,
  } = deps;
  let chatIntent = null;
  let chatDesignFormat = null;
  let chatHome = null;
  const chatHomeTimers = {
    setInterval: (fn, ms) => { const t = setInterval(fn, ms); if (t && typeof t.unref === 'function') t.unref(); return t; },
    clearInterval: (t) => clearInterval(t),
    setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); if (t && typeof t.unref === 'function') t.unref(); return t; },
    clearTimeout: (t) => clearTimeout(t),
  };
  function registerChips() {
    chatIntent = installIntentAddon({ onSend: () => { chatHome?.armFlip(); } });
    chatDesignFormat = installDesignFormatAddon({
      enabled: () => flagOn('design'),
      start: ({ kind, text, projectKey, files, fast, models, pictures, engine }) => startDesign({ doc: document, fetch: (...a) => fetch(...a), navigate: (h) => { location.hash = h; },
        kind, text, projectKey, files, ...(fast === undefined ? {} : { fast, models, pictures, engine }) }),
      settings: (doc, { projectKey }) => createDesignStartSettings({ doc, win: window, fetch: (...a) => fetch(...a), projectKey, mode: 'up-end' }),
    });
    chatDesignFormat.onChange(() => { if (chatDesignFormat.current()) chatIntent.clear(); chatHome?.setDesignVerb(!!chatDesignFormat.current()); });
    chatIntent.onChange(() => { if (chatIntent.current()) chatDesignFormat.clear(); });
  }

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
        greetingName,
        runs: chatHomeRuns,
        workflows: chatHomeWorkflowList,
        flags: chatHomeFlags,
        setIntent: (id, opts) => chatIntent.set(id, opts),
        prefill: chatPrefill,
        focusComposer,
        setDesignFormat: (k) => chatDesignFormat.set(k),
        designOn: () => flagOn('design'),
        navigate: (hash) => { const to = String(hash || '').replace(/^#/, ''); if (to === 'runs') goRunsList(); else location.hash = to; },
        level: () => currentLevel(),
        addProject: () => { void addProjectFlow({ mode: 'new', onAdded: scopeChatTo }); },
        readinessCheck,
        presets: chatHomePresets,
        usePreset: (id) => void usePresetOnNewRun(id),
        pins: loadHomePins,
        fetch: (...a) => fetch(...a),
        openDesign: designNavigate,
      },
    });
  }
  function focusComposer() {
    page.askPanel?.root?.querySelector('.ask-input')?.focus({ preventScroll: true });
  }
  function readinessCheck() {
    const key = page.askPanel?.scope?.()?.projectKey || chatHomeHistory().projectKey || '';
    if (key) openReadinessSettings(key); else location.hash = 'projects';
  }

  async function chatHomePresets() {
    await loadPresets();
    return { presets: state.presets, target: presetTargetNow(), workflowNames: state.presetWorkflowNames };
  }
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
  let chatHomeHistMemo = null;
  function chatHomeHistory() {
    const src = Array.isArray(deps.historyCache.historyAll) ? deps.historyCache.historyAll : [];
    if (chatHomeHistMemo && chatHomeHistMemo.src === src) return chatHomeHistMemo;
    const done = new Set(['done', 'complete', 'completed']);
    const ms = (v) => (typeof v === 'number' ? v : (Date.parse(v || '') || 0));
    const sorted = src.filter(Boolean).sort((a, b) => ms(b.startedAt || b.mtime) - ms(a.startedAt || a.mtime));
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
  async function chatHomeWorkflowList() {
    return { list: await listWorkflows() };
  }
  async function chatHomeFlags() {
    const out = { scripts: true, tasks: false };
    try {
      const res = await fetch('/api/settings');
      const data = await safeJson(res);
      if (res.ok && data && data.chat && typeof data.chat === 'object') {
        out.scripts = data.chat.scriptTools !== false;
        setChatSummariesPref(data.chat);
      }
    } catch {}
    try {
      const res = await fetch('/api/sources');
      const data = await safeJson(res);
      if (res.ok && data && Array.isArray(data.sources)) out.tasks = data.sources.some((s) => s && s.type === 'plugin');
    } catch {}
    return out;
  }
  function chatPrefill(text) {
    const value = String(text ?? '');
    if (!value || !page.askPanel || !page.askPanel.root) return;
    const input = page.askPanel.root.querySelector('.ask-input');
    if (!input || input.value.trim()) { page.askPanel.appendToComposer(value); return; }
    input.value = value;
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    try { input.focus({ preventScroll: true }); input.selectionStart = input.selectionEnd = value.length; } catch {}
  }

  function mount() {
    mountChatHome();
    onShownName(() => chatHome?.setName(greetingName()));
    onFlagChange('design', () => { if (!flagOn('design')) chatDesignFormat.clear(); chatHome?.update({}); });
  }

  return {
    registerChips, mount,
    get chatHome() { return chatHome; }, get chatIntent() { return chatIntent; }, get chatDesignFormat() { return chatDesignFormat; },
  };
}
