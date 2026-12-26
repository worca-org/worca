// ui/public/team-policy/policy-page.mjs — the Team policy page: the scopes, the policy read and edited, and where each home stands.
import { jsonResult, refusalText } from '../http.mjs';
import { fmtUsd } from '../../../src/shared/format.mjs';
import { notify, withButton } from '../feedback.mjs';
import { renderNeedsGit } from '../plugins-view.mjs';
import { renderScopeOptions } from '../team-metrics-view.mjs';
import {
  docFromEditor, editorDirty, renderEffectiveTable, renderPolicyCatalogPanel, renderPolicyEditor, renderPolicyEmptyState, renderPolicyEnableDialogBody,
  renderPolicyHeader, renderPolicyPluginsPanel, renderPolicyStats, renderPolicySyncChip, renderTeamCapsReadout, renderTeamChip,
  renderWsPolicyLine,
} from '../team-policy-view.mjs';
import { renderRouteResults } from '../team-metrics-surfaces.mjs';
import { oneWrite } from '../page-util.mjs';
import { pendingSaves } from '../pending-saves.mjs';

const TP_EMPTY = () => ({ projects: [], workspaces: [], scopes: { projects: [], workspaces: [] }, homes: [], requirements: [], blockedPlugins: [], anyEnabled: false });
const WS_POLICY_STATE_TEXT = {
  home: 'policy home of this workspace', 'is-home': 'carries the policy', 'follows-home': 'follows the home', 'follows-other': 'follows another home',
  own: 'carries its own policy', none: 'no worca-policy branch', 'no-origin': 'no origin remote',
};
const semverGte = (a, b) => { const p = (v) => String(v || '').split('-')[0].split('.').map((x) => parseInt(x, 10) || 0); const x = p(a); const y = p(b); for (let i = 0; i < 3; i++) { if ((x[i] || 0) > (y[i] || 0)) return true; if ((x[i] || 0) < (y[i] || 0)) return false; } return true; };
const TP_TAB_ICONS = {
  policy: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l7 3v6c0 4.4-3 8.2-7 9-4-.8-7-4.6-7-9V6z"></path></svg>',
  plugins: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3h4v3a2 2 0 1 0 4 0h3v4h-3a2 2 0 1 0 0 4h3v4h-4v-3a2 2 0 1 0-4 0v3H6v-4H3v-4h3a2 2 0 1 0 0-4H3V6h3V3z"></path></svg>',
  catalog: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l9 5-9 5-9-5z"></path><path d="M3 13l9 5 9-5"></path></svg>',
};
const tpCatalogCount = (d) => ((d.policy?.doc?.catalogs?.guardrailSets || []).length + (d.policy?.doc?.catalogs?.models || []).length);
const tpPluginAttention = (d) => (d.requirements || []).filter((r) => r.state !== 'ok').length + (d.blockedPlugins || []).length;

export function createPolicyView({ host: el, deps }) {
  const {
    localStorage, state, loadTmScopes, paintProjectCells, pluginModal, cancelPluginModal, closePluginModal,
    initDetailTabs, loadConfig, handlePolicyPluginClick,
  } = deps;

  // ---- Team policy --------------------------------------------------
  // One scopes payload serves the Projects cells, the workspace cards, the Settings readout, the
  // Plugins strip and the page's scope list — the tmCache idiom, on /api/policy/scopes.
  const tpCache = { data: null, at: 0, inflight: null, gen: 0 };
  async function loadTpScopes({ force = false } = {}) {
    if (!force && tpCache.data && Date.now() - tpCache.at < 15_000) return tpCache.data;
    if (!force && tpCache.inflight) return tpCache.inflight;
    const gen = ++tpCache.gen;
    const p = jsonResult('GET', '/api/policy/scopes')
      .then(({ status, data: d }) => {
        if (!status) return tpCache.data || TP_EMPTY();   // no answer: what was read last still stands
        const v = Array.isArray(d.projects) ? d : TP_EMPTY();
        if (gen === tpCache.gen) { tpCache.data = v; tpCache.at = Date.now(); }
        return v;
      })
      .finally(() => { if (tpCache.inflight === p) tpCache.inflight = null; });
    tpCache.inflight = p;
    return p;
  }

  // "Set up team policy…" / "Change…" dialog. Reuses the generic slot modal; the body
  // re-renders when the "Where the policy lives" radio changes.
  async function openPolicyEnableDialog(projectKeyStr, { mode = 'here', change = false } = {}) {
    const data = await loadTpScopes({ force: true });
    const s = data.projects.find((x) => x.key === projectKeyStr);
    if (!s) return;
    const candidates = data.projects
      .filter((x) => x.key !== s.key && x.carries && !x.blocked)
      .map((x) => ({ slug: x.slug, label: `${x.slug}${x.title ? ` · ${x.title}` : ''}${x.fieldCount ? ` · ${x.fieldCount} field${x.fieldCount === 1 ? '' : 's'}` : ''}` }));
    // The metrics delegate, when it carries a policy, is the natural home: preselect it.
    let metricsFollow = null;
    try { const tm = (await loadTmScopes()).projects.find((x) => x.key === s.key); metricsFollow = tm?.delegateTo || null; } catch { /* optional */ }
    const view = { project: { ...s, metricsFollow }, origin: s.origin || s.slug, candidates, mode, change,
      repoInput: !!s.repoInput, needsGit: !!s.needsGit, repo: '' };   // both keys come only without git
    const holder = document.createElement('div');
    const errEl = document.createElement('small'); errEl.className = 'hint err tm-enable-err'; errEl.hidden = true;
    const paint = () => holder.replaceChildren(renderPolicyEnableDialogBody(view, { doc: document }), errEl);
    paint();
    holder.addEventListener('input', (e) => { if (e.target.classList.contains('tp-repo')) view.repo = e.target.value; });   // kept across repaints
    holder.addEventListener('change', (e) => {
      if (e.target.name === 'tp-where') {
        view.mode = e.target.value;
        paint();
        holder.querySelector(`input[name="tp-where"][value="${view.mode}"]`)?.focus();
        const b = document.querySelector('#plugin-modal .tp-enable-submit');
        if (b) b.textContent = view.mode === 'follow' ? 'Create and follow' : 'Create and enable';
      }
    });
    let submitting = false;
    const submit = async () => {
      if (submitting) return false;
      submitting = true;
      const btnEl = document.querySelector('#plugin-modal .tp-enable-submit');
      if (btnEl) btnEl.disabled = true;
      const done = (v) => { submitting = false; if (btnEl) btnEl.disabled = false; return v; };
      const target = holder.querySelector('select.tp-follow-target');
      if (view.mode === 'follow' && !(target && target.value)) {
        errEl.hidden = false; errEl.textContent = 'No project on this machine carries a team policy yet. Set one up first, then follow it.';
        return done(false);
      }
      const body = view.mode === 'follow' ? { mode: 'follow', delegateTo: target.value, change } : { mode: 'here' };
      if (view.repoInput) body.repo = view.repo.trim();
      const { ok, status, data: j } = await jsonResult('POST', `/api/projects/${encodeURIComponent(s.key)}/policy/enable`, body);
      if (!ok) {
        errEl.hidden = false;
        if (status === 409 && j.code === 'GIT_MISSING') { errEl.replaceChildren(renderNeedsGit(document)); return done(false); }   // a typed repository off GitHub, no git here
        errEl.textContent = [j.error, j.stderr && j.stderr.trim(), j.hint].filter(Boolean).join(' · ') || refusalText(status, j);
        return done(false);
      }
      closePluginModal();
      tpCache.at = 0;
      await paintProjectCells('policy', true);
      // A fresh home starts empty: land on its page so the editor is one click away.
      if (j.action === 'created' && view.mode === 'here') location.hash = `team-policy/project:${s.key}`;
      return done(true);
    };
    // As with team metrics: every way out waits for the POST's answer (not a withButton()).
    pluginModal('Set up team policy', holder, [
      ['Cancel', 'btn btn-sm', cancelPluginModal],
      [view.mode === 'follow' ? 'Create and follow' : 'Create and enable', 'btn btn-primary btn-sm tp-enable-submit', submit],
    ], { busy: () => submitting });
    if (view.needsGit) document.querySelector('#plugin-modal .tp-enable-submit').disabled = true;
  }

  // Workspace cards: the policy home line per card + the home sheet + routing.
  const wsPolicyRouteResults = new Map();
  async function paintWsPolicyLines(force = false) {
    const data = await loadTpScopes({ force });
    const byId = new Map(data.workspaces.map((w) => [w.id, w]));
    if (!deps.wsDetail || !deps.wsDetail.screen) return;
    const screen = deps.wsDetail.screen;
    const w = byId.get(deps.wsDetail.id);
    const body = screen.querySelector('.wd-team-policy .pd-team-body');
    if (body) {
      if (!w) body.replaceChildren(Object.assign(document.createElement('small'), { className: 'hint', textContent: 'No member of this workspace carries a team policy yet. Set one up from a project\'s page.' }));
      else {
        const slot = document.createElement('div');
        slot.className = 'ws-policy';
        slot.appendChild(renderWsPolicyLine(w, { doc: document }));
        body.replaceChildren(slot);
        const saved = wsPolicyRouteResults.get(w.id);
        const out = slot.querySelector('.ws-policy-results');
        if (saved && out) {
          out.replaceChildren(saved.error
            ? Object.assign(document.createElement('small'), { className: 'hint err', textContent: saved.error })
            : renderRouteResults(saved, { doc: document }));
        }
      }
    }
    const card = screen.querySelector('.pd-ov-card-policy');
    if (card) {
      const home = (w && w.home) || { state: 'unset' };
      card.querySelector('.pd-ov-value').textContent = home.state === 'unset' ? 'No home' : home.slug;
      const sub = card.querySelector('.pd-ov-sub');
      sub.textContent = home.state === 'unset' ? 'your settings apply to workspace runs'
        : home.state !== 'ok' ? (home.detail || 'the policy home is stale')
          : home.follows ? `via ${home.follows}` : 'governs workspace runs';
      sub.classList.toggle('pd-ov-attn', home.state !== 'unset' && home.state !== 'ok');
    }
  }
  async function openWsPolicyHomeSheet(workspaceId) {
    const w = (await loadTpScopes({ force: true })).workspaces.find((x) => x.id === workspaceId);
    if (!w) return;
    const holder = document.createElement('div');
    const list = document.createElement('div'); list.className = 'wiz-list tm-home-list';
    for (const m of w.members || []) {
      const eligible = m.state !== 'none' && m.state !== 'no-origin';
      const row = document.createElement('div'); row.className = `wiz-row${eligible ? '' : ' off'}`;
      const label = document.createElement('label'); label.className = 'wiz-row-pick';
      const r = document.createElement('input'); r.type = 'radio'; r.name = 'tp-home'; r.value = m.path; r.checked = !!w.home?.path && w.home.path === m.path; r.disabled = !eligible;
      const name = document.createElement('span'); name.className = 'wiz-row-name mono'; name.textContent = m.slug;
      label.append(r, name);
      const status = document.createElement('span'); status.className = 'wiz-row-status';
      status.append(WS_POLICY_STATE_TEXT[m.state] || m.state);
      if (m.policyFrom && m.state !== 'home') status.append(' · ', Object.assign(document.createElement('b'), { className: 'ref mono', textContent: m.policyFrom }));
      row.append(label, status);
      list.append(row);
    }
    const hint = document.createElement('small'); hint.className = 'hint';
    hint.textContent = 'A member that carries a policy or follows one. Workspace runs use that policy\'s values for workspace runs. The choice lives on this machine; teammates pick their own.';
    const errEl = document.createElement('small'); errEl.className = 'hint err tm-enable-err'; errEl.hidden = true;
    holder.append(list, hint, errEl);
    const patch = async (policyProject) => {
      const { ok, status, data } = await jsonResult('PATCH', `/api/workspaces/${encodeURIComponent(workspaceId)}`, { policyProject });
      if (!ok) { errEl.hidden = false; errEl.textContent = status ? data.error || 'could not save the policy home' : refusalText(status); return; }
      closePluginModal();
      tpCache.at = 0;
      await paintWsPolicyLines(true);
    };
    const { busy, run } = oneWrite();
    pluginModal('Choose policy home', holder, [
      ['Cancel', 'btn btn-sm', cancelPluginModal],
      ['Clear home', 'btn btn-sm', run(() => patch(null))],
      ['Use this home', 'btn btn-primary btn-sm', run(async () => { const picked = holder.querySelector('input[name="tp-home"]:checked'); if (picked) await patch(picked.value); })],
    ], { busy });
  }

  // The Team policy page (boards 4–5): read mode by default, the editor behind "Edit policy".
  const tpState = { scopeId: localStorage.getItem('worca.teamPolicy.scope') || '', data: null, loadSeq: 0, editing: false, showAll: false, tab: 'policy', checking: false };
  async function loadTeamPolicyView(param = '') {
    if (!el.tpBody || !el.tpScope) return;
    if (param && /^(project|workspace):/.test(param)) { tpState.scopeId = param; localStorage.setItem('worca.teamPolicy.scope', param); }
    tpState.editing = false;
    const seq = ++tpState.loadSeq;
    el.tpBody.classList.add('is-loading');
    el.tpBody.setAttribute('aria-busy', 'true');
    const scopes = await loadTpScopes({ force: true });
    if (seq !== tpState.loadSeq) return;
    const ids = [...scopes.scopes.projects, ...scopes.scopes.workspaces].map((x) => x.id);
    if (!ids.includes(tpState.scopeId)) tpState.scopeId = ids[0] || '';
    renderScopeOptions(el.tpScope, scopes.scopes, tpState.scopeId, { doc: document });
    const settle = () => { el.tpBody.classList.remove('is-loading'); el.tpBody.removeAttribute('aria-busy'); };
    if (!ids.length) {
      tpState.data = null;
      el.tpSync.hidden = true;
      settle();
      el.tpBody.replaceChildren(renderPolicyEmptyState({ doc: document }));
      return;
    }
    await saves.settled(tpState.scopeId);
    if (seq !== tpState.loadSeq) return;
    const { ok, status, data } = await jsonResult('GET', `/api/policy?scope=${encodeURIComponent(tpState.scopeId)}`);
    if (seq !== tpState.loadSeq) return;
    settle();
    if (!ok) {
      tpState.data = null;
      el.tpSync.hidden = true;
      el.tpBody.replaceChildren(Object.assign(document.createElement('small'), { className: 'hint err', textContent: `Could not load the team policy: ${refusalText(status, data, 'GET')}` }));
      return;
    }
    tpState.data = data;
    renderTeamPolicyRead();
  }
  function paintSyncChip(data) {
    el.tpSync.hidden = false;
    el.tpSync.replaceChildren(renderPolicySyncChip(data, { doc: document, now: Date.now(), busy: tpState.checking }));
  }
  function renderTeamPolicyRead() {
    const data = tpState.data;
    if (!data || !el.tpBody) return;
    tpState.editing = false;
    paintSyncChip(data);
    const parts = [];
    const ver = (data.rows || []).find((r) => r.key === 'worca.minVersion' && r.team);
    if (ver && data.worcaVersion && !semverGte(data.worcaVersion, ver.team.value)) {
      parts.push(Object.assign(document.createElement('div'), { className: 'hint tm-warn', textContent: `Your Worca is ${data.worcaVersion}; this policy expects at least ${ver.team.value}. Some fields may not apply.` }));
    }
    // Two halves, deliberately unlike each other: the published document (the same for the whole
    // team) in a panel, then what THIS machine makes of it in stat cards.
    parts.push(renderPolicyHeader(data, { doc: document, now: Date.now() }));
    const label = document.createElement('div');
    label.className = 'tp-sec-label';
    label.textContent = 'On this machine';
    parts.push(label, renderPolicyStats(data, { doc: document }));
    const tabsHost = document.createElement('div');
    tabsHost.className = 'tp-tabs-host';
    tabsHost.innerHTML = '<div class="tp-tabs" role="tablist"></div><div class="tp-sections"></div>';
    parts.push(tabsHost);
    el.tpBody.replaceChildren(...parts);
    initTpTabs(tabsHost, data);
  }
  const TP_TABS = [
    { key: 'policy', label: 'Policy', visible: () => true,
      badge: (d) => String((d.rows || []).filter((r) => r.shown).length),
      build: (sec, d) => { sec.replaceChildren(renderEffectiveTable(d, { doc: document, showAll: tpState.showAll })); } },
    { key: 'plugins', label: 'Plugins', visible: () => true,
      badge: (d) => (tpPluginAttention(d) ? String(tpPluginAttention(d)) : null),
      build: (sec, d) => { sec.replaceChildren(renderPolicyPluginsPanel(d, { doc: document })); void ensureMarketplacesLoaded(); } },
    { key: 'catalog', label: 'Catalog', visible: (d) => tpCatalogCount(d) > 0,
      badge: (d) => String(tpCatalogCount(d)),
      build: (sec, d) => { sec.replaceChildren(renderPolicyCatalogPanel(d, { doc: document })); } },
  ];
  function initTpTabs(host, data) {
    initDetailTabs(host, TP_TABS.map((t) => ({ ...t, icon: TP_TAB_ICONS[t.key] })), data, {
      tabsSel: '.tp-tabs', secsSel: '.tp-sections',
      tabClass: 'tp-tab', secClass: 'tp-sec', badgeClass: 'tp-tab-badge',
      idPrefix: 'tp',
      initial: () => tpState.tab,
    });
    host.querySelector('.tp-tabs').addEventListener('click', (e) => {
      const btn = e.target.closest && e.target.closest('button[data-sec]');
      if (btn) tpState.tab = btn.dataset.sec;   // per-session, like the Team metrics range
    });
  }
  /** The install flow resolves its consent inventory from the Plugins page's last payload. */
  async function ensureMarketplacesLoaded() {
    if (deps.pluginsViewMarketplaces.length) return;
    const { ok, data: j } = await jsonResult('GET', '/api/marketplaces');
    if (ok) deps.pluginsViewMarketplaces = j.marketplaces || [];   // without it the tab still lists what the policy expects; an install then says it cannot find it
  }
  async function renderTeamPolicyEdit() {
    const data = tpState.data;
    if (!data || !data.canPublish || !el.tpBody) return;
    tpState.editing = true;
    await saves.settled(scopeOf(data));
    const registry = data.registry || [];
    const known = await knownForPolicyEditor();
    // Why: Compare the policy too: a late answer for the scope left behind would replace the editor open now.
    if (!tpState.editing || tpState.data !== data) return;   // the page moved on while the lists loaded
    const editor = renderPolicyEditor(data.policy?.doc || null, { registry, doc: document, known });
    editor.querySelector('.tp-copy-json').addEventListener('click', async () => {
      const json = JSON.stringify(docFromEditor(editor, { registry }), null, 2);
      const msgEl = editor.querySelector('.tp-msg');
      try { await navigator.clipboard.writeText(json); msgEl.className = 'form-msg tp-msg ok'; msgEl.textContent = 'Copied. Paste it into .worca-policy/policy.json on a pull request against the worca-policy branch.'; }
      catch { const pre = editor.querySelector('.tp-json'); pre.hidden = false; pre.textContent = json; msgEl.className = 'form-msg tp-msg'; msgEl.textContent = 'Copy the JSON above into .worca-policy/policy.json on a pull request against the worca-policy branch.'; }
    });
    editor.querySelector('.tp-publish').addEventListener('click', () => { void publishFromEditor(editor, registry, data); });
    // The controls live on the header, next to Cancel editing: Publish beside it, the change count
    // and the JSON links under them. The editor's bar is dismantled — nothing floats over the form.
    const head = renderPolicyHeader(data, { doc: document, now: Date.now(), editing: true });
    const actions = head.querySelector('.tp-head-actions');
    const bar = editor.querySelector('.tp-publish-bar');
    const btns = document.createElement('div');
    btns.className = 'tp-head-btns';
    btns.append(actions.querySelector('.tp-edit'), bar.querySelector('.tp-publish'));
    const status = bar.querySelector('.grow');
    status.classList.add('tp-head-status');
    bar.remove();
    actions.replaceChildren(btns, status);
    el.tpBody.replaceChildren(head, editor);
  }
  // What this machine can offer the editor as choices (docs/team-policy.md "Editing"): the models the
  // New pipeline picker shows, the plugins its marketplaces list and the ones installed, the
  // marketplaces, the guardrail sets and the workflows. Every list is optional — a failed call leaves
  // the input free-text, which it stays anyway.
  async function knownForPolicyEditor() {
    const out = { models: [], plugins: [], marketplaces: [], guardrails: [], workflows: [] };
    try { if (!state.models.length) await loadConfig(); } catch { /* the picker's list may already be there */ }
    out.models = (state.models || []).map((m) => ({ id: m.id, label: m.label || m.id }));
    await ensureMarketplacesLoaded();
    for (const m of deps.pluginsViewMarketplaces || []) {
      if (m && m.id) out.marketplaces.push(m.id);
      for (const p of (m && m.plugins) || []) if (p && p.name) out.plugins.push({ name: p.name, marketplace: m.id || '' });
    }
    const listOf = async (url, ...keys) => {
      const { ok, data } = await jsonResult('GET', url);
      return (ok && keys.map((k) => data[k]).find(Array.isArray)) || [];
    };
    for (const p of await listOf('/api/plugins', 'plugins')) if (p && p.name && !out.plugins.some((x) => x.name === p.name)) out.plugins.push({ name: p.name, marketplace: p.marketplace || '' });
    out.guardrails = (await listOf('/api/guardrails', 'guardrails', 'sets')).map((g) => ({ id: g.id, name: g.name || g.id }));   // the endpoint says `guardrails`
    out.workflows = (await listOf('/api/workflows', 'workflows')).map((w) => ({ id: w.id, name: w.name || w.id }));
    return out;
  }
  const saves = pendingSaves();
  const scopeOf = (data) => `${data.scope.kind}:${data.scope.id}`;
  /** `data`: the policy the editor was opened on. Its scope is not the picker's: another one may be picked and still loading. */
  async function publishFromEditor(editor, registry, data) {
    const doc = docFromEditor(editor, { registry });
    const sent = JSON.stringify(doc);
    const msgEl = editor.querySelector('.tp-msg');
    const btn = el.tpBody.querySelector('.tp-publish');   // on the header, beside Cancel editing
    msgEl.className = 'form-msg tp-msg'; msgEl.textContent = '';
    const fail = (text) => { msgEl.className = 'form-msg tp-msg err'; msgEl.textContent = text; return { ok: false }; };
    // The header button carries the progress; a rejection stays verbatim at the top of the form.
    // The check belongs to the save: an editor opened again meanwhile waits for both.
    const r = await withButton(btn, () => saves.save(scopeOf(data), async () => {
      const { status: checked, data: v } = await jsonResult('POST', '/api/policy/validate', { doc });
      if (!checked) return fail(refusalText(0, null, 'GET'));   // a check stores nothing
      if (!v.ok) return fail((v.warnings || []).join('\n') || 'invalid policy document');
      const { ok, status, data: j } = await jsonResult('PUT', '/api/policy', { scope: scopeOf(data), doc });
      if (status === 409 && j.code === 'GIT_MISSING') { msgEl.replaceChildren(renderNeedsGit(document)); return { ok: false }; }   // a home off GitHub, no git here
      if (!ok) return fail([j.error, j.stderr && String(j.stderr).trim(), j.hint, ...(Array.isArray(j.warnings) ? j.warnings : [])].filter(Boolean).join(' · ') || refusalText(status, j));
      // An editor opened from the same read starts from what was published; Cancel editing reads the page anew.
      Object.assign(data, { policy: { ...data.policy, doc: j.doc || doc }, outdated: true });
      return { ok: true, j };
    }), { busy: 'Publishing…', done: 'Published' });
    if (r.skipped) return;
    if (!r.ok) {
      if (r.error) fail(r.error);
      if (!editor.isConnected || tpSection.classList.contains('hidden')) notify({ tone: 'err', title: 'Policy not published', detail: msgEl.textContent });   // its form is out of sight: another scope or another page shows
      return;
    }
    tpCache.at = 0;
    notify(r.j.unchanged
      ? { tone: 'ok', title: 'Nothing to publish', detail: 'The branch already holds this document.' }
      : { tone: 'ok', title: 'Policy published', detail: `Commit ${String(r.j.sha || '').slice(0, 7)}` });
    // Another editor is open by now, or this one holds what was typed since: a reload would drop it.
    if (editor.isConnected ? JSON.stringify(docFromEditor(editor, { registry })) !== sent : tpState.editing) return;
    editor.inert = true;   // the page on its way takes it along: nothing is typed into it any more
    await loadTeamPolicyView();
  }
  const tpSection = document.querySelector('section[data-view="team-policy"]');

  // Settings › Runs › Budget: each home's caps as a readout, the tightest as a chip on the labels.
  async function paintTeamCapsReadout(force = false) {
    if (!el.teamCapsReadout) return;
    const data = await loadTpScopes({ force });
    const node = renderTeamCapsReadout(data.homes || [], { doc: document });
    el.teamCapsReadout.replaceChildren(node || '');
    const tightest = (pick) => { let best = null; for (const home of data.homes || []) { const c = home.caps && pick(home.caps); if (c && (best == null || c.value < best.value)) best = c; } return best; };
    const setChip = (labelFor, cap, fmt) => {
      const lab = document.querySelector(`label[for="${labelFor}"]`);
      const row = lab && lab.closest('.label-row');
      if (!row) return;
      row.querySelectorAll('.team-chip').forEach((x) => x.remove());
      if (cap) row.append(renderTeamChip({ kind: cap.kind, display: fmt(cap) }, { doc: document }));
    };
    setChip('budgetPerPipeline', tightest((c) => c.pipeline), (c) => fmtUsd(c.value));
    setChip('budgetTotal', tightest((c) => c.total), (c) => fmtUsd(c.value));
    const periods = (data.homes || []).map((home) => home.caps?.resetPeriod).filter(Boolean);
    setChip('budgetResetPeriod', periods.length ? { kind: 'default', value: periods[0] } : null, (c) => c.value);
  }

  /** The listeners of the page, put on once by app.js. */
  function wire() {
    if (el.tpScope) el.tpScope.addEventListener('change', () => {
      tpState.scopeId = el.tpScope.value;
      localStorage.setItem('worca.teamPolicy.scope', tpState.scopeId);
      loadTeamPolicyView();
    });
    if (tpSection) tpSection.addEventListener('click', async (e) => {
      if (e.target.closest && e.target.closest('.tp-edit')) {
        if (el.tpBody.classList.contains('is-loading')) return;   // the page on its way would replace an editor opened now
        if (!tpState.editing) void renderTeamPolicyEdit();
        else if (tpState.data?.outdated) void loadTeamPolicyView();
        else renderTeamPolicyRead();
        return;
      }
      const checkBtn = e.target.closest && e.target.closest('.tp-check-now');
      if (checkBtn) {
        tpState.checking = true;
        if (tpState.data && !tpState.editing) renderTeamPolicyRead();
        // A failed check says so (the chip repaint alone looked like success); Retry re-clicks
        // whichever Check now the repaint left on the page.
        const checkFailed = (detail) => notify({ tone: 'err', title: 'Check failed', detail, key: 'tp-check',
          action: { label: 'Retry', run: () => (document.querySelector('#tp-sync .tp-check-now, #tp-body .tp-check-now') || checkBtn)?.click() } });
        const asked = await jsonResult('POST', '/api/policy/discover');
        if (!asked.ok) checkFailed(refusalText(asked.status, asked.data, 'GET'));   // a check changes nothing: Retry is safe
        tpCache.at = 0;
        tpState.checking = false;
        const [data, editor] = [tpState.data, el.tpBody.querySelector('.tp-editor')];
        if (editor && editorDirty(editor, data.policy?.doc, { registry: data.registry || [] })) {
          data.outdated = true;   // what is typed stays; Cancel editing reads the page anew
          paintSyncChip(data);
          return;
        }
        if (editor) editor.inert = true;   // as after Publish
        loadTeamPolicyView();
        return;
      }
      await handlePolicyPluginClick(e);
    });
  }

  /** The page holds no timer and no listener outside itself: only a load still on its way must not paint. */
  function destroy() { tpState.loadSeq++; }

  return {
    tpCache, loadTpScopes, openPolicyEnableDialog, wsPolicyRouteResults, paintWsPolicyLines, openWsPolicyHomeSheet,
    tpState, loadTeamPolicyView, paintTeamCapsReadout, wire, load: loadTeamPolicyView, paint: renderTeamPolicyRead, destroy,
  };
}
