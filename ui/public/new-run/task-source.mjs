import { workflowPlanRefusal } from '../../../src/shared/plan-input.mjs';
import { capabilitiesOf, DEFAULT_WORKFLOW_ID } from '../../../src/shared/workflow-capabilities.mjs';
import { failedTitle } from '../action-errors.mjs';
import { notify } from '../feedback.mjs';
import { safeJson } from '../http.mjs';
import { $$, pluginApi } from '../page-util.mjs';
import { renderProfileBar, renderProfileGate, renderSourcePane } from '../source-pane.mjs';
import { createPlanPane } from './plan-pane.mjs';
import { AUTO_WORKFLOW, DEFAULT_WF_TOPOLOGY } from './workflow-picker.mjs';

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

  const planPane = createPlanPane(document, { fetchJson: (u) => fetch(u).then((r) => (r.ok ? r.json() : null)), onListChange: () => form.renderExtrasPills() });

  const planRequestEl = planPane.el.querySelector('[data-plan-request]');

  let planRefusalGen = 0;
  async function refreshPlanRefusal(workflowId = state.workflowId) {
    const my = ++planRefusalGen;
    const src = (el.sourceRadios.find((r) => r.checked) || {}).value || 'prompt';
    let reason = '';
    if (src === 'plan' && !state.activePluginSource) {
      const id = workflowId || DEFAULT_WORKFLOW_ID;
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

  async function loadTaskSources() {
    let sources = [];
    try {
      const res = await fetch('/api/sources');
      const data = await safeJson(res);
      if (res.ok && Array.isArray(data.sources)) sources = data.sources;
    } catch {}
    state.pluginSources = sources.filter((s) => s && s.type === 'plugin');
    $$('#source-seg button[data-plugin-src]').forEach((b) => b.remove());
    for (const src of state.pluginSources) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.pluginSrc = `${src.plugin}/${src.sourceId}`;
      b.setAttribute('aria-pressed', 'false');
      b.textContent = src.displayName || src.sourceId;
      b.addEventListener('click', () => selectPluginSource(src, b));
      el.sourceSeg.appendChild(b);
    }
    const fresh = state.activePluginSource && state.pluginSources.find((s) =>
      s.plugin === state.activePluginSource.plugin && s.sourceId === state.activePluginSource.sourceId);
    if (state.activePluginSource && !fresh) {
      state.activePluginSource = null;
      el.pluginSourcePane.replaceChildren();
      syncSourceToggle();
    } else if (fresh && fresh !== state.activePluginSource
        && JSON.stringify(fresh) !== JSON.stringify(state.activePluginSource)) {
      // Why: Every fetch makes new objects: compared by identity, each visit would drop what is typed here.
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

  async function resolveSourceProfile(src) {
    if (!src.multiProfile) return { profile: undefined };
    const ref = bindingScopeRef();
    if (!ref) return null;
    const qs = new URLSearchParams({ ...ref, plugin: src.plugin, sourceId: src.sourceId });
    const { ok, status, data } = await pluginApi('GET', `/api/source-bindings?${qs.toString()}`);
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

  async function mountPluginSourcePane(src) {
    const host = el.pluginSourcePane;
    // Why: An await can end after the person changed the source: claiming then leaves the new pane stuck.
    if (state.activePluginSource !== src) return;
    // Why: Claim before any await: a late answer for another project, same source, must not set its profile.
    const run = (Number(host.dataset.gateRun) || 0) + 1;
    host.dataset.gateRun = String(run);
    const owns = () => host.isConnected && host.dataset.gateRun === String(run)
      && state.activePluginSource === src;
    state.activePluginProfile = null;
    host.replaceChildren(Object.assign(document.createElement('small'),
      { className: 'hint', textContent: `Checking ${src.displayName}…` }));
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
          deps.requirementsView.importChanged();
          mountPluginSourcePane(src);
        },
      }));
      return;
    }
    state.activePluginProfile = resolved.profile || null;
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
      // Why: A slow check for the project before would paint its pane over this
      // one, and a task picked there would start the run.
      if (!owns()) return;
      if (v && v.ok === true) break;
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
    void bindMarkdownReady();
    show(renderSourcePane(src, { call, renderMarkdown: pageMarkdown }));
  }

  function wireTaskSource() {
    if (el.planPane) el.planPane.appendChild(planPane.el);
    el.sourceRadios.forEach((r) => r.addEventListener('change', syncSourceToggle));
    for (const t of ['change', 'input', 'click']) planPane.el.addEventListener(t, () => form.renderExtrasPills());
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
