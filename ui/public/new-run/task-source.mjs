// ui/public/new-run/task-source.mjs — where the task of the New run form comes from: the prompt, a Markdown file, a plan, or a
// plugin's pane with its profile.
import { workflowPlanRefusal } from '../../../src/shared/plan-input.mjs';
import { capabilitiesOf, DEFAULT_WORKFLOW_ID } from '../../../src/shared/workflow-capabilities.mjs';
import { failedTitle } from '../action-errors.mjs';
import { notify } from '../feedback.mjs';
import { safeJson } from '../http.mjs';
import { $$, pluginApi } from '../page-util.mjs';
import { renderProfileBar, renderProfileGate, renderSourcePane } from '../source-pane.mjs';
import { createPlanPane } from './plan-pane.mjs';
import { AUTO_WORKFLOW, DEFAULT_WF_TOPOLOGY } from './workflow-picker.mjs';

// The pane's injected `call`: one connector op via POST /api/sources/call.
// `profile` is the project's binding for a multi-profile source (undefined
// otherwise) — without it the connector would run against whichever instance
// the server defaulted to.
function sourceCall(src, profile) {
  return async (op, args) => {
    const res = await fetch('/api/sources/call', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ plugin: src.plugin, sourceId: src.sourceId, op, args: args || {}, profile }),
    });
    const data = await safeJson(res);
    if (!res.ok || data.ok === false) {
      throw new Error((data.error && data.error.message) || data.error || `HTTP ${res.status}`);
    }
    return data.result;
  };
}

export function createTaskSource({ host: el, deps, form }) {
  const { state, bindMarkdownReady, pageMarkdown } = deps;

  // The Plan source (plan 03 C11, docs/runs.md "Build from a plan"): where the plan is, and the request beside it.
  const planPane = createPlanPane(document, { fetchJson: (u) => fetch(u).then((r) => (r.ok ? r.json() : null)), onListChange: () => form.renderExtrasPills() });

  const planRequestEl = planPane.el.querySelector('[data-plan-request]');

  /** The workflow refusal while the Plan source is on (workflowPlanRefusal): shown under the picker, and Start is off. */
  let planRefusalGen = 0;
  async function refreshPlanRefusal(workflowId = state.workflowId) {
    const my = ++planRefusalGen;
    const src = (el.sourceRadios.find((r) => r.checked) || {}).value || 'prompt';
    let reason = '';
    if (src === 'plan' && !state.activePluginSource) {
      const id = workflowId || DEFAULT_WORKFLOW_ID;
      // Auto has no row to fetch; its stub carries `auto`. A workflow that cannot be read is left to the server's check.
      const tpl = capabilitiesOf(id).decidesTopology ? AUTO_WORKFLOW : (await form.getWorkflowApi(id)) || (id === DEFAULT_WORKFLOW_ID ? DEFAULT_WF_TOPOLOGY : null);
      if (my !== planRefusalGen) return;
      reason = tpl ? workflowPlanRefusal(tpl) || '' : '';
    }
    state.planRefusal = reason;
    if (el.planWorkflowNote) {
      el.planWorkflowNote.textContent = reason;
      el.planWorkflowNote.hidden = !reason;
    }
    form.applyBudgetToNewView();
  }

  function syncSourceToggle() {
    const val = (el.sourceRadios.find((r) => r.checked) || {}).value || 'prompt';
    const plugin = !!state.activePluginSource;
    el.promptPane.classList.toggle('hidden', plugin || val !== 'prompt');
    el.markdownPane.classList.toggle('hidden', plugin || val !== 'markdown');
    if (el.planPane) el.planPane.classList.toggle('hidden', plugin || val !== 'plan');
    if (el.pluginSourcePane) el.pluginSourcePane.classList.toggle('hidden', !plugin);
    form.renderExtrasPills();
    void refreshPlanRefusal();
  }

  // --- Pluggable task sources (plugins). /api/sources is fetched on every
  // New-Pipeline open (self-heals after install/enable — no cache invalidation
  // seam needed); plugin sources append segment buttons after Prompt/Markdown.
  // FEATURE-OFF: with zero plugins the endpoint lists only prompt+markdown, this
  // renders NOTHING, and the segment + submit body are byte-identical to today.
  async function loadTaskSources() {
    let sources = [];
    try {
      const res = await fetch('/api/sources');
      const data = await safeJson(res);
      if (res.ok && Array.isArray(data.sources)) sources = data.sources;
    } catch { /* endpoint absent/down -> legacy-only */ }
    state.pluginSources = sources.filter((s) => s && s.type === 'plugin');
    $$('#source-seg button[data-plugin-src]').forEach((b) => b.remove());   // idempotent rebuild
    for (const src of state.pluginSources) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.pluginSrc = `${src.plugin}/${src.sourceId}`;
      b.setAttribute('aria-pressed', 'false');
      b.textContent = src.displayName || src.sourceId;
      b.addEventListener('click', () => selectPluginSource(src, b));
      el.sourceSeg.appendChild(b);
    }
    // Active source vanished (uninstalled/disabled)? Fall back to the radios.
    const fresh = state.activePluginSource && state.pluginSources.find((s) =>
      s.plugin === state.activePluginSource.plugin && s.sourceId === state.activePluginSource.sourceId);
    if (state.activePluginSource && !fresh) {
      state.activePluginSource = null;
      el.pluginSourcePane.replaceChildren();
      syncSourceToggle();
    } else if (fresh && fresh !== state.activePluginSource
        && JSON.stringify(fresh) !== JSON.stringify(state.activePluginSource)) {
      // Same source, CHANGED payload — its `profiles` roster is the usual thing
      // that moves behind the pane's back (added/removed in Plugins settings).
      // Re-point and re-mount, or the profile bar keeps offering a stale list.
      // `fresh` is a new object on EVERY fetch, so equality is by value: an
      // unchanged source keeps the mounted pane (and the user's search, results
      // and picked task) instead of rebuilding it on each return to this view.
      state.activePluginSource = fresh;
      mountPluginSourcePane(fresh);
    }
  }

  function selectPluginSource(src, btn) {
    state.activePluginSource = src;
    $$('#source-seg button').forEach((b) => {
      const on = b === btn;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    });
    syncSourceToggle();
    mountPluginSourcePane(src);
  }

  // Which project/workspace a binding hangs off, in the shape both binding routes
  // accept. null when nothing is selected yet.
  function bindingScopeRef() {
    if (state.runTarget === 'workspace') {
      const id = (el.workspaceSelect && el.workspaceSelect.value) || '';
      return id ? { workspaceId: id } : null;
    }
    const dir = form.selectedProjectPath();
    return dir ? { projectDir: dir } : null;
  }

  function bindingScopeLabel() {
    if (state.runTarget === 'workspace') {
      const ws = state.workspaces.find((w) => w && w.id === (el.workspaceSelect && el.workspaceSelect.value));
      return (ws && ws.name) || 'this workspace';
    }
    return form.selectedProjectName() || 'this project';
  }

  /**
   * The profile this project/workspace pulls from, or null when the user still
   * has to say. Only multi-profile sources ask; everything else resolves to
   * undefined and behaves exactly as it did before profiles existed.
   * @returns {Promise<{profile?:string, gate?:object}|null>} null = no scope yet
   */
  async function resolveSourceProfile(src) {
    if (!src.multiProfile) return { profile: undefined };
    const ref = bindingScopeRef();
    if (!ref) return null;
    const qs = new URLSearchParams({ ...ref, plugin: src.plugin, sourceId: src.sourceId });
    const { ok, status, data } = await pluginApi('GET', `/api/source-bindings?${qs.toString()}`);
    // An HTTP failure is NOT "no binding": rendering the first-time gate on a
    // transient 500 invites the user to overwrite a correct standing binding.
    // Throw so the caller's retry branch handles it like a network error.
    if (!ok) throw new Error((data && data.error) || `HTTP ${status}`);
    if (data.profile) return { profile: data.profile, via: data.via };
    return {
      gate: {
        source: src,
        profiles: src.profiles || [],
        via: data.via || 'none',
        candidates: data.candidates || [],
        scopeLabel: bindingScopeLabel(),
      },
      ref,
    };
  }

  // validateConfig gate first (= "Test connection"); then the declarative pane.
  async function mountPluginSourcePane(src) {
    const host = el.pluginSourcePane;
    // A caller that lost the pane while it awaited (an onPick/retry resolving
    // after the user switched sources) must not claim it back and orphan the
    // current owner's loop. Synchronous, so it cannot race the claim below.
    if (state.activePluginSource !== src) return;
    // Claim the pane BEFORE the first await. Every mount takes a run id, and any
    // older mount still in flight (a slow binding fetch, the SSO poll loop) stands
    // down at its next owns() check. Source identity alone is NOT enough: the
    // same src object is remounted when the project changes, and the binding is
    // per-project — an old project's late resolve must never paint (or pin a
    // profile for) the newly selected project's pane.
    const run = (Number(host.dataset.gateRun) || 0) + 1;
    host.dataset.gateRun = String(run);
    const owns = () => host.isConnected && host.dataset.gateRun === String(run)
      && state.activePluginSource === src;
    // Tear the previous pane down BEFORE the first await, not after it resolves:
    // while the binding fetch is in flight the old scope's task list, picked
    // task and resolved profile would otherwise stay live and SUBMITTABLE — a
    // Start in that window runs the new project against the old project's
    // tracker, the exact silent-wrong-tracker mistake bindings exist to prevent.
    state.activePluginProfile = null;
    host.replaceChildren(Object.assign(document.createElement('small'),
      { className: 'hint', textContent: `Checking ${src.displayName}…` }));
    // A multi-profile source cannot be asked anything until it is known WHICH
    // instance to ask, so the binding is resolved before the connection check.
    // A FAILED resolve (server briefly unreachable mid project switch) must not
    // resurrect the previous scope's pane either — error box with retry.
    let resolved;
    try {
      resolved = await resolveSourceProfile(src);
    } catch (err) {
      if (!owns()) return;
      state.activePluginProfile = null;
      const box = document.createElement('div');
      box.className = 'sp-config-missing';
      box.appendChild(Object.assign(document.createElement('p'),
        { className: 'hint err', textContent: `Could not resolve the source profile: ${err.message}` }));
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'btn btn-sm';
      retry.textContent = 'Retry';
      retry.addEventListener('click', () => mountPluginSourcePane(src));
      box.appendChild(retry);
      host.replaceChildren(box);
      return;
    }
    if (!owns()) return;
    if (!resolved) {
      host.replaceChildren(Object.assign(document.createElement('small'),
        { className: 'hint', textContent: 'Select a project first. The source profile is bound to it.' }));
      return;
    }
    if (resolved.gate) {
      host.replaceChildren(renderProfileGate(resolved.gate, {
        onPick: async (profile) => {
          const r = await pluginApi('PUT', '/api/source-bindings',
            { ...resolved.ref, plugin: src.plugin, sourceId: src.sourceId, profile });
          if (!r.ok) return notify({ tone: 'err', title: failedTitle(r.status, 'Could not save the profile binding', 'The profile binding may not have been saved'), detail: r.data.error || '', key: 'profile-binding' });
          deps.requirementsView.importChanged();   // a binding moves the default connection of an import; no frame is sent for it
          mountPluginSourcePane(src);
        },
      }));
      return;
    }
    state.activePluginProfile = resolved.profile || null;
    // The resolved profile stays on screen above the pane: "which tracker am I
    // about to read from" has to be answerable at a glance, not only on the run
    // that first bound it. Switching it rebinds the scope, same as the gate.
    const bar = src.multiProfile ? renderProfileBar({
      source: src,
      profiles: src.profiles || [],
      profile: resolved.profile,
      via: resolved.via,
      scopeLabel: bindingScopeLabel(),
    }, {
      onChange: async (profile) => {
        const ref = bindingScopeRef();
        if (!ref) return;
        const r = await pluginApi('PUT', '/api/source-bindings',
          { ...ref, plugin: src.plugin, sourceId: src.sourceId, profile });
        if (!r.ok) return notify({ tone: 'err', title: failedTitle(r.status, 'Could not save the profile binding', 'The profile binding may not have been saved'), detail: r.data.error || '', key: 'profile-binding' });
        deps.requirementsView.importChanged();
        mountPluginSourcePane(src);
      },
    }) : null;
    const call = sourceCall(src, resolved.profile);
    // Above EVERY outcome: a failed connection check is one of the likeliest
    // moments to discover the wrong profile is bound, so the switcher has to be
    // reachable from the error and waiting states too.
    const show = (...nodes) => { host.replaceChildren(); if (bar) host.appendChild(bar); host.append(...nodes); };
    const hint = (text, cls = 'hint') => Object.assign(document.createElement('small'), { className: cls, textContent: text });
    const failBox = (message) => {
      const box = document.createElement('div');
      box.className = 'sp-config-missing';
      const msg = document.createElement('p');
      msg.className = 'hint err';
      msg.textContent = message;
      const link = document.createElement('a');
      link.href = '#marketplace';
      link.textContent = 'Open the Marketplace page';
      link.addEventListener('click', (e) => { e.preventDefault(); location.hash = 'marketplace'; });
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'btn btn-sm';
      retry.textContent = 'Test connection';
      retry.addEventListener('click', () => mountPluginSourcePane(src));
      box.append(msg, link, retry);
      return box;
    };
    host.replaceChildren(hint(`Checking ${src.displayName} configuration…`));
    const started = Date.now();
    for (;;) {
      let v;
      try { v = await call('validateConfig', {}); }
      catch (e) { v = { ok: false, errors: [{ message: e.message }] }; }
      if (!owns()) return;   // user switched away / remounted meanwhile
      if (v && v.ok === true) break;
      // { pending } is setup legitimately mid-flight (an SSO sign-in the
      // connector just launched in a browser) — NOT a failure. Show the
      // connector's own message neutrally and keep polling, exactly like the
      // settings pane's Connect, so the pane flips to the inputs by itself
      // once the sign-in completes.
      if (v && v.pending && Date.now() - started <= deps.CONNECT_MAX_MS) {
        show(hint(v.message || `Waiting for ${src.displayName} to connect…`));
        await new Promise((r) => setTimeout(r, deps.CONNECT_POLL_MS));
        if (!owns()) return;
        continue;
      }
      const detail = v && v.pending
        ? 'timed out waiting for the sign-in. Press Test connection to try again'
        : ((v && v.errors) || []).map((x) => x.message).join('; ') || 'connection check failed';
      show(failBox(`${src.displayName} is not connected: ${detail}`));
      return;
    }
    void bindMarkdownReady();                    // a task body is markdown; have the bundle ready for the preview
    show(renderSourcePane(src, { call, renderMarkdown: pageMarkdown }));
  }

  function wireTaskSource() {
    if (el.planPane) el.planPane.appendChild(planPane.el);
    el.sourceRadios.forEach((r) => r.addEventListener('change', syncSourceToggle));
    for (const t of ['change', 'input', 'click']) planPane.el.addEventListener(t, () => form.renderExtrasPills());
    // Segmented Task-source toggle. The .seg buttons are the visible control; the
    // hidden radios (input[name="source"]) remain the source of truth read at submit.
    $$('#source-seg button[data-src]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const src = btn.dataset.src;
        state.activePluginSource = null;
        $$('#source-seg button[data-plugin-src]').forEach((b) => { b.classList.remove('on'); b.setAttribute('aria-pressed', 'false'); });
        $$('#source-seg button[data-src]').forEach((b) => {
          const on = b === btn;
          b.classList.toggle('on', on);
          b.setAttribute('aria-pressed', String(on));
        });
        const radio = el.sourceRadios.find((r) => r.value === src);
        if (radio) radio.checked = true;
        syncSourceToggle();
      });
    });
  }

  return { planPane, planRequestEl, refreshPlanRefusal, syncSourceToggle, loadTaskSources, mountPluginSourcePane, wireTaskSource };
}
