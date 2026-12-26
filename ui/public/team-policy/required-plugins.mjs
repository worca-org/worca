// ui/public/team-policy/required-plugins.mjs — what a team asks each person to have: its plugins, MCP servers and skills, installed
// from here with the person's consent.
import { setMcpStripRenderer } from '../mcp-view.mjs';
import { withButton } from '../feedback.mjs';
import { typedSince } from '../modal-guard.mjs';
import { renderUpdatePreview } from '../plugins-view.mjs';
import { handleTeamSkillClick } from './required-skills.mjs';
import { renderMcpConsent, renderMcpStrip, renderSetupChecklist } from '../team-policy-view.mjs';
import { mcpApi, pluginApi } from '../page-util.mjs';

// Plugins page (boards 10–11): installs through the SAME consent flow as Available, the setup
// checklist, and the per-home trust switch.
const TP_TRUST_PREFIX = 'worca.policy.trust.';
// MCP requirements: Install / Turn on / Update post only { expectHash } — the
// hash the dialog showed; the server reads the definition from the cached policy. Trust never reaches here.
const MCP_TEAM_TITLE = { install: 'Install MCP server', 'turn-on': 'Turn on MCP server', update: 'Update MCP server' };
const MCP_TEAM_VERB = { install: 'Install', 'turn-on': 'Turn on', update: 'Update' };

export function createRequiredPlugins({ host: el, deps }) {
  const {
    localStorage, currentView, parseHash, loadTpScopes, invalidateAgentCaches, setPluginsMsg, loadPluginsView,
    openInstallConsent, loadTeamPolicyView, closePluginModal, openPluginSettings, pluginModal, isGitMissing,
    needsGitModal, mcpTab,
  } = deps;

  const policyHomeTrusted = (home) => { try { return localStorage.getItem(TP_TRUST_PREFIX + home) === '1'; } catch { return false; } };
  let pluginsPolicyAutoBusy = false;
  async function paintPluginsPolicy(force = false) {
    const data = await loadTpScopes({ force });
    // A trusted home (the developer's own switch, per machine) installs its missing plugins here; the Installed
    // tab's Team policy card reads the same scopes from the page state.
    const missing = (data.requirements || []).filter((r) => r.state === 'missing' && (r.homes || []).some(policyHomeTrusted));
    if (missing.length && !pluginsPolicyAutoBusy) {
      pluginsPolicyAutoBusy = true;
      try { for (const r of missing) await installRequiredPlugin(r.name, { marketplace: r.marketplace || '', silent: true }); }
      finally { pluginsPolicyAutoBusy = false; }
    }
  }
  function marketplaceEntryFor(name, marketplaceHint) {
    const synced = deps.pluginsViewMarketplaces.filter((m) => m && m.lastSync);
    const pick = (ms) => { for (const m of ms) { const p = (m.plugins || []).find((x) => x.name === name); if (p) return { m, p }; } return null; };
    if (marketplaceHint) { const hit = pick(synced.filter((m) => m.id === marketplaceHint || m.name === marketplaceHint || m.url === marketplaceHint)); if (hit) return hit; }
    return pick(synced);
  }
  async function installRequiredPlugin(name, { marketplace = '', silent = false } = {}) {
    const hit = marketplaceEntryFor(name, marketplace);
    if (!hit) { setPluginsMsg(`${name}: not found in a synced marketplace. Refresh marketplaces${marketplace ? ` (the policy names ${marketplace})` : ''}.`, silent ? 'err-inline' : 'err'); return false; }
    const entry = { name: hit.p.name, subdir: hit.p.subdir, repoUrl: hit.m.url, sha: hit.m.lastSync.sha, inventory: hit.p.inventory || {}, marketplace: hit.m.id };
    // The dialog only opens here: the result is reported by the consent handler, not by this button.
    if (!silent) { openInstallConsent(entry, { onInstalled: () => { deps.tpCache.at = 0; if (currentView() === 'team-policy') loadTeamPolicyView(); } }); return true; }
    setPluginsMsg(`Installing ${name} (trusted policy home)…`);
    const { ok, data } = await pluginApi('POST', '/api/plugins/install', { repoUrl: entry.repoUrl, subdir: entry.subdir, name: entry.name, sha: entry.sha, marketplace: entry.marketplace });
    if (!ok) { setPluginsMsg(`${name}: ${data.error || 'install failed'}`, 'err-inline'); return false; }
    setPluginsMsg(`Installed ${name} (trusted policy home).`, 'ok');
    invalidateAgentCaches();
    deps.tpCache.at = 0;
    loadPluginsView();
    return true;
  }
  async function handlePolicyPluginClick(e) {
    const t = e.target && typeof e.target.closest === 'function' ? e.target.closest('.pl-policy-install,.pl-policy-update,.pl-policy-setup,.pl-policy-configure,.pl-policy-all') : null;
    if (!t) return false;
    e.stopPropagation();
    const name = t.dataset.name || '';
    if (t.classList.contains('pl-policy-install')) { await installRequiredPlugin(name, { marketplace: t.dataset.marketplace || '' }); return true; }
    if (t.classList.contains('pl-policy-update')) { await updateRequiredPlugin(name); return true; }
    // Configure…: the plugin's own settings pane (its config schema, the policy's seeds filled in,
    // secrets blank) — the same pane the Plugins page opens from the card.
    if (t.classList.contains('pl-policy-configure')) {
      closePluginModal();
      if (currentView() !== 'marketplace') location.hash = 'marketplace/installed';
      const req = ((deps.tpCache.data && deps.tpCache.data.requirements) || []).find((r) => r.name === name);
      await openPluginSettings(name, undefined, { seeds: req && req.config ? req.config : null });
      return true;
    }
    if (t.classList.contains('pl-policy-setup')) { await openSetupChecklist(); return true; }
    // "Install all…" / "Update all…" / "Install & update all…": the same chain the checklist runs.
    if (t.classList.contains('pl-policy-all')) {
      const typed = typedSince(document);
      const data = await loadTpScopes({ force: true });
      await installAllRequired(data.requirements || [], typed);
      return true;
    }
    return true;
  }
  // The update preview for one required plugin (commits, diffstat, manifest changes), confirmed by a
  // click. Returns true when a dialog opened, so a chain can wait for it to close; null when it stayed
  // away because the person typed in another dialog meanwhile.
  async function updateRequiredPlugin(name) {
    const typed = typedSince(document);
    const { ok, status, data } = await pluginApi('POST', `/api/plugins/${encodeURIComponent(name)}/update`, {}, { asks: true });
    if (isGitMissing({ ok, status, data }) && !typed()) { needsGitModal(`Update ${name}`); return true; }   // a dialog is up: a chain waits for it
    if (!ok) { setPluginsMsg(data.error || 'update preview failed', 'err'); return false; }
    if (typed()) return null;
    const body = renderUpdatePreview(data);
    pluginModal(`Update ${name}`, body);
    const confirmBtn = body.querySelector('.pl-confirm-update');
    // The dialog's own button carries the progress; the result is a toast after it closes.
    if (confirmBtn) confirmBtn.addEventListener('click', async () => {
      const r2 = await withButton(confirmBtn, async () => {
        const r = await pluginApi('POST', `/api/plugins/${encodeURIComponent(name)}/update`, { confirm: true, candidateSha: data.preview.candidateSha });
        return r.ok ? r : { ...r, ok: false };
      }, { busy: 'Updating…', done: 'Updated' });
      if (r2.skipped) return;
      closePluginModal();
      if (!r2.ok) return setPluginsMsg((r2.data && r2.data.error) || r2.error || 'update failed', 'err');
      setPluginsMsg(`Updated ${name}.`, 'ok');
      invalidateAgentCaches();
      deps.tpCache.at = 0;
      loadPluginsView();
      if (currentView() === 'team-policy') loadTeamPolicyView();
    });
    return true;
  }
  async function openSetupChecklist(typed = typedSince(document)) {
    const data = await loadTpScopes({ force: true });
    if (typed()) return;
    const reqs = data.requirements || [];
    const mcp = data.mcpRequirements || [];
    const skills = data.skillRequirements || [];
    const homes = [...new Set([...reqs.flatMap((r) => r.homes || []), ...mcp.map((r) => r.home), ...skills.map((r) => r.home)])];
    const home = homes[0] || (data.homes[0] && data.homes[0].slug) || '';
    const body = renderSetupChecklist({ home, requirements: reqs, seeds: [], trusted: policyHomeTrusted(home), mcp, skills }, { doc: document });
    body.addEventListener('click', (e) => {
      if (e.target.closest('.tp-install-all')) { closePluginModal(); void installAllRequired(reqs); return; }
      if (e.target.closest('.tp-mcp-act')) { void handleMcpTeamClick(e); return; }
      if (e.target.closest('.tp-skill-act')) { void handleTeamSkillClick(e, skillTeamDeps()); return; }
      void handlePolicyPluginClick(e);
    });
    body.addEventListener('change', (e) => {
      const cb = e.target.closest && e.target.closest('.tp-trust');
      if (cb) { try { localStorage.setItem(TP_TRUST_PREFIX + cb.dataset.home, cb.checked ? '1' : '0'); } catch { /* private mode */ } }
    });
    pluginModal(`Set up for ${home || 'the team policy'}`, body);
  }
  async function paintMcpStrip(host) {
    if (!host.dataset.wired) {
      host.dataset.wired = '1';
      host.addEventListener('click', (e) => {
        if (e.target.closest('.tp-mcp-act')) void handleMcpTeamClick(e);
        else if (e.target.closest('.tp-skill-act')) void handleTeamSkillClick(e, skillTeamDeps());
        else if (e.target.closest('.pl-policy-setup')) void openSetupChecklist();
      });
    }
    const fill = (data) => { const strip = renderMcpStrip(data.mcpRequirements || [], { doc: document, skills: data.skillRequirements || [] }); host.replaceChildren(strip || ''); host.hidden = !strip; };
    // The pane hands a fresh, hidden host on every paint of the pane: paint the last state at once (no flicker; a button painted
    // from it that has moved on repaints instead of acting), then read fresh — the pane repaints after each write on it
    // (a token set, a switch), and the strip must show that state.
    if (deps.tpCache.data) fill(deps.tpCache.data);
    fill(await loadTpScopes({ force: true }));
  }
  /** After a Team action, every surface that shows Team state reads it again: `openSetId` (Install, Set <field>) opens
   *  that Team set; on the Connectors page the view reloads (its paint repaints the strip), so a card never contradicts the
   *  strip; the Team policy page reloads ("Yours", deviations). */
  function refreshMcpSurfaces(openSetId = null) {
    const to = openSetId ? `connectors/sets/${encodeURIComponent(openSetId)}` : null;
    if (to && location.hash.slice(1) !== to) { location.hash = to; return; }
    if (currentView() === 'connectors') { void mcpTab().show(parseHash()[1]); return; }
    if (currentView() === 'team-policy' && !deps.tpState.editing) loadTeamPolicyView();
  }
  async function runMcpTeamAction(r, action, { owner = null, typed }) {
    const at = location.hash;
    // mcpApi never rejects: offline or a restarting server is an answer the error modal shows.
    // Why: Post the hash the dialog showed: a freshly read one would accept a definition nobody approved.
    const res = await mcpApi('POST', `/api/mcp/teams/${encodeURIComponent(r.home)}/members/${encodeURIComponent(r.serverId)}/${action}`, { expectHash: r.hash });
    await loadTpScopes({ force: true });   // the checklist, the strip and the Projects cells read the new state; an older in-flight read never lands
    if (!res.ok) {
      const title = `${MCP_TEAM_TITLE[action]}: ${r.name}`;
      const why = res.data?.error || `${action} failed`;
      if (typed()) setPluginsMsg(`${title}: ${why}`, 'err');
      else pluginModal(title, Object.assign(document.createElement('p'), { className: 'form-msg err', textContent: why }));
      refreshMcpSurfaces();   // a 409 means the row moved on: show where it is now
      return;
    }
    // The dialog the action came from (the checklist, the consent dialog) closes, only while it is still the one shown: an
    // action from the strip opened none, and no action closes a dialog the user opened while its POST was out.
    if (owner && el.pluginModalBody.contains(owner)) closePluginModal();
    refreshMcpSurfaces(action === 'install' && location.hash === at ? res.data.setId : null);   // Install opens its Team set, unless the person went elsewhere
  }
  async function handleMcpTeamClick(e) {
    const t = e.target.closest('.tp-mcp-act');
    e.stopPropagation();
    if (t.dataset.busy === '1') return;   // a double click acts once: one POST, one dialog
    t.dataset.busy = '1';
    const typed = typedSince(document);
    const at = location.hash;
    try {
      // The dialog the click came from (read before the await: a repaint meanwhile detaches `t`).
      const owner = t.closest('#plugin-modal') ? el.pluginModalBody.firstElementChild : null;
      const r = ((await loadTpScopes({ force: true })).mcpRequirements || []).find((x) => x.home === t.dataset.home && x.serverId === t.dataset.server);
      // The button was painted for one state. When the row has moved on (a new team definition, another tab), repaint instead
      // of acting: a Turn on painted without the consent dialog must never post for a member that now needs one.
      if (!r || r.state !== t.dataset.state) {
        if (owner) void openSetupChecklist(typed); else refreshMcpSurfaces();
        return;
      }
      const action = t.dataset.action;
      if (action === 'set') { if (owner && el.pluginModalBody.contains(owner)) closePluginModal(); refreshMcpSurfaces(location.hash === at ? r.setId : null); return; }
      if (t.dataset.consent !== '1') { await runMcpTeamAction(r, action, { owner, typed }); return; }
      if (typed()) return;
      const body = renderMcpConsent(r, action, { doc: document });
      let sent = false;   // a double click posts once (a second Install would answer 409 "already installed")
      pluginModal(MCP_TEAM_TITLE[action], body, [
        ['Cancel', 'btn btn-sm', closePluginModal],
        [MCP_TEAM_VERB[action], 'btn btn-primary btn-sm', () => { if (sent) return; sent = true; void runMcpTeamAction(r, action, { owner: body, typed }); }],
      ]);
    } finally { delete t.dataset.busy; }
  }
  // Required skills: the Turn on flow lives in required-skills.mjs (handleTeamSkillClick);
  // these are its app hooks — the same modal, scopes cache and surfaces the MCP Team actions use.
  const skillTeamDeps = () => ({
    doc: document,
    scopes: () => loadTpScopes({ force: true }),
    api: mcpApi,
    dialog: pluginModal,
    say: (text) => setPluginsMsg(text, 'err'),
    close: closePluginModal,
    owner: (t) => (t.closest('#plugin-modal') ? el.pluginModalBody.firstElementChild : null),
    isOpen: (node) => el.pluginModalBody.contains(node),
    repaint: async ({ checklist }) => {
      const typed = typedSince(document);
      await loadTpScopes({ force: true });   // the checklist, the strip and the Projects cells read the new state
      if (checklist) void openSetupChecklist(typed); else refreshMcpSurfaces();
    },
  });
  // Why: Waits for typed text too: the next dialog would open over the one the person is typing in.
  function dialogsFree(typed) {
    return new Promise((res) => { const iv = setInterval(() => { if ((!el.pluginModal || el.pluginModal.classList.contains('hidden')) && !typed()) { clearInterval(iv); res(); } }, 200); });
  }
  // One dialog after another — a consent dialog for each missing plugin, an update preview for each
  // one below the floor — the next opens when the previous closes (done or cancelled). Nothing runs
  // without its own click; cancelling one moves on to the next.
  async function installAllRequired(reqs, typed = typedSince(document)) {
    for (const r of reqs) {
      if (r.state !== 'missing' && r.state !== 'outdated') continue;
      if (typed()) await dialogsFree(typed);
      let opened;
      if (r.state === 'missing') opened = await installRequiredPlugin(r.name, { marketplace: r.marketplace || '' });
      else while ((opened = await updateRequiredPlugin(r.name)) === null) await dialogsFree(typed);
      if (opened) await dialogsFree(typed);
    }
  }

  /** The listeners of the page, put on once by app.js. */
  function wire() {
    setMcpStripRenderer((host) => { void paintMcpStrip(host); });
  }

  return {
    paintPluginsPolicy, handlePolicyPluginClick, openSetupChecklist, refreshMcpSurfaces, wire,
  };
}
