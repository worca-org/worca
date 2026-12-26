import { failedTitle } from '../action-errors.mjs';
import { jsonFetch, jsonResult, refusalText } from '../http.mjs';
import { escapeHtml } from '../../../src/shared/html.mjs';
import { CREATE_PR_LABEL } from '../../../src/shared/ship-words.mjs';
import { guardModal } from '../modal-guard.mjs';
import { exportSlugPreview } from '../export-slug.mjs';
import {
  fillMarketplaceSelect, marketplaceDoneView, marketplaceExportBody, marketplaceLoadError, marketplaceNameProblem, marketplacePlanExtras,
  renderMarketplaceSkipped, requestTicket, syncMarketplaceButtons, ticketIsCurrent,
} from '../export-marketplace.mjs';
import { createExportUse } from './export-use.mjs';

function exportSay(text, err = false) {
  const m = document.getElementById('export-msg');
  if (!m) return;
  m.textContent = text || '';
  m.classList.toggle('err', !!err);
}

const exportCall = (id, opts) => jsonFetch('POST', `/api/workflows/${encodeURIComponent(id)}/export`, opts);
async function exportPlan(id, opts) { return exportCall(id, { ...opts, dryRun: true }); }
async function exportApply(id, opts) { return exportCall(id, opts); }
const exportModalHidden = () => { const m = document.getElementById('export-modal'); return !m || m.classList.contains('hidden'); };
function exportNextStep(before, code, after = '') {
  const frag = document.createDocumentFragment();
  frag.appendChild(document.createTextNode(before));
  const c = document.createElement('code'); c.textContent = code;
  frag.appendChild(c);
  if (after) frag.appendChild(document.createTextNode(after));
  return frag;
}
function exportJsonFilename(id) {
  const stem = String(id || '').replace(/^wf_/, '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return `${stem || 'workflow'}.json`;
}
async function exportFetchTargets() {
  const { ok, status, data: j } = await jsonResult('GET', '/api/marketplaces/publish-targets');
  if (!ok) return { error: refusalText(status, j, 'GET') };
  return { targets: j.targets || [], skipped: j.skipped || [] };
}

export function createExportModal({ deps }) {
  const { openFolderBrowser, appendLog, pickFolder } = deps;

  const exportModalState = { item: null, format: 'json', destination: 'global', pluginDest: 'folder', targets: null, skipped: [], targetsLoad: null, busy: false, conflicts: [], planned: false, seq: 0 };
  const exportUse = createExportUse({ doc: document, readVersions: (id) => deps.gvApi.versionsRead(id), modalHidden: exportModalHidden,
    guard: () => exportGuard, syncButtons: () => exportSyncMarketplaceButtons() });
  let exportGuard = null;

  function openExportModal(item) {
    const modal = document.getElementById('export-modal');
    if (!modal) return;
    exportModalState.seq++;
    exportModalState.item = item;
    exportModalState.format = 'json';
    exportModalState.destination = 'global';
    exportModalState.pluginDest = 'folder';
    exportModalState.targets = null;
    exportModalState.targetsLoad = null;
    exportModalState.skipped = [];
    exportModalState.conflicts = [];
    exportModalState.planned = false;
    exportUse.open(item);
    document.getElementById('export-draft').checked = false;
    exportSetBusy(false);
    document.getElementById('export-slug').value = '';
    document.getElementById('export-folder').value = '';
    document.getElementById('export-plugin-name').value = '';
    document.getElementById('export-keep-version').checked = false;
    document.getElementById('export-include-agents').checked = true;
    exportSay('');
    const planEl = document.getElementById('export-plan');
    planEl.textContent = ''; planEl.classList.add('hidden');
    exportSetDone(false);
    exportSyncFormat();
    exportSyncSlugPreview();
    modal.classList.remove('hidden');
    exportGuard?.opened();
    exportUse.opened(item.id);
  }
  function closeExportModal() {
    const modal = document.getElementById('export-modal');
    if (modal) modal.classList.add('hidden');
    exportModalState.seq++;
    exportUse.close();
    exportSetDone(false);
  }
  function exportSetDone(done) {
    const g = (id) => document.getElementById(id);
    g('export-form').classList.toggle('hidden', done);
    g('export-done').classList.toggle('hidden', !done);
    for (const id of ['export-cancel', 'export-plan-btn', 'export-apply-btn']) g(id).classList.toggle('hidden', done);
    if (!done && exportModalState.item && !exportModalHidden()) exportSyncFormat();
    g('export-done-close').classList.toggle('hidden', !done);
    if (done) g('export-done-close').focus();
  }
  function exportShowDone(r) {
    const g = (id) => document.getElementById(id);
    g('export-subtitle').textContent = '';
    g('export-done-title').textContent = r.title;
    const dl = g('export-done-lines');
    dl.replaceChildren();
    for (const [k, v] of r.lines) {
      const dt = document.createElement('dt'); dt.textContent = k;
      const dd = document.createElement('dd');
      if (typeof v === 'string') dd.textContent = v; else dd.appendChild(v);
      dl.append(dt, dd);
    }
    const next = g('export-done-next');
    next.replaceChildren();
    if (typeof r.next === 'string') next.textContent = r.next; else if (r.next) next.appendChild(r.next);
    next.classList.toggle('hidden', !r.next);
    exportSetDone(true);
    exportGuard?.markClean();
  }
  function exportSyncFormat() {
    const { format, destination } = exportModalState;
    const json = format === 'json', skill = format === 'skill', plugin = format === 'plugin';
    const market = plugin && exportModalState.pluginDest === 'marketplace';
    const show = (id, on) => document.getElementById(id).classList.toggle('hidden', !on);
    for (const b of document.querySelectorAll('#export-format .seg-btn')) { const on = b.dataset.format === format; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }
    for (const b of document.querySelectorAll('#export-dest .seg-btn')) { const on = b.dataset.dest === destination; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }
    for (const b of document.querySelectorAll('#export-plugin-dest .seg-btn')) { const on = b.dataset.pdest === exportModalState.pluginDest; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }
    show('export-dest-field', skill);
    show('export-plugin-dest-field', plugin);
    show('export-folder-field', (skill && destination === 'project') || (plugin && !market));
    show('export-marketplace-field', market);
    show('export-keep-version-row', plugin && !market);
    document.getElementById('export-folder-label').textContent = plugin ? 'Plugin folder' : 'Folder';
    document.getElementById('export-folder').placeholder = plugin ? '/path/to/my-plugin' : '/path/to/repo';
    show('export-plugin-field', plugin);
    if (plugin) exportSyncPluginNamePreview();
    show('export-slug-field', skill);
    show('export-agents-field', skill);
    document.getElementById('export-plan-btn').classList.toggle('hidden', json);
    document.getElementById('export-plan-btn').disabled = false;
    const apply = document.getElementById('export-apply-btn');
    apply.textContent = json ? 'Download' : market ? CREATE_PR_LABEL : 'Export';
    apply.disabled = false;
    exportUse.hold();
    const name = exportModalState.item ? exportModalState.item.name : '';
    document.getElementById('export-subtitle').textContent = json
      ? `Download "${name}" as a JSON file another Worca user can import.`
      : market
        ? `Create a PR that adds "${name}" to a team marketplace as a Worca plugin.`
        : plugin
          ? `Export "${name}" as a Worca plugin folder to share with other Worca users.`
          : `Export "${name}" as a runnable /command skill.`;
    document.getElementById('export-format-hint').textContent = json
      ? 'The saved graph only. No agents or skills travel with it. The recipient uses Import… in their saved list.'
      : market
        ? 'Builds the plugin in a fresh copy of the marketplace, lists it in worca-cc-marketplace.json, validates it (lint, script cases, the marketplace\'s own discovery) and creates one PR on worca/plugin/<name>.'
        : plugin
          ? 'Bundles the pipeline, your own agents it uses and the skills they need. Built-in agents are not copied. The recipient runs: worca plugin link <folder>'
          : 'Writes a SKILL.md plus the agents it dispatches under .claude/, so the pipeline runs inside Claude Code without Worca.';
    if (market) void exportLoadTargets();
  }
  const exportIsMarketplace = () => exportModalState.format === 'plugin' && exportModalState.pluginDest === 'marketplace';
  async function exportLoadTargets() {
    const select = document.getElementById('export-marketplace');
    const skippedEl = document.getElementById('export-marketplace-skipped');
    const fill = (targets, o) => {
      let n = 0;
      exportGuard.fill(() => { n = fillMarketplaceSelect(select, targets, { doc: document, ...o }); });
      return n;
    };
    if (exportModalState.targets === null) {
      exportSyncMarketplaceButtons(0);
      fill([], { emptyText: 'Loading marketplaces…' });
      renderMarketplaceSkipped(skippedEl, [], { doc: document });
      if (!exportModalState.targetsLoad) exportModalState.targetsLoad = exportFetchTargets();
      const load = exportModalState.targetsLoad;
      const loaded = await load;
      if (exportModalState.targetsLoad !== load) return;
      exportModalState.targetsLoad = null;
      if (!exportIsMarketplace()) return;
      if (loaded.error !== undefined) {
        fill([], { emptyText: 'Marketplaces could not be loaded' });
        renderMarketplaceSkipped(skippedEl, [], { doc: document });
        exportSyncMarketplaceButtons(0);
        exportSay(marketplaceLoadError(loaded.error), true);
        return;
      }
      exportModalState.targets = loaded.targets;
      exportModalState.skipped = loaded.skipped;
    }
    const n = fill(exportModalState.targets, { keep: select.value });
    renderMarketplaceSkipped(skippedEl, n === 0 ? exportModalState.skipped : [], { doc: document });
    exportSyncMarketplaceButtons(n);
  }
  function exportSyncMarketplaceButtons(n = (exportModalState.targets || []).length) {
    if (!exportIsMarketplace()) { exportUse.hold(); return; }
    syncMarketplaceButtons({ plan: document.getElementById('export-plan-btn'), apply: document.getElementById('export-apply-btn') },
      { busy: exportModalState.busy, targets: n });
    exportUse.hold();
  }
  function exportSetBusy(busy) {
    exportModalState.busy = busy;
    document.getElementById('export-cancel').disabled = busy;
    // Why: Unlock always: the person may have switched destination, and the plugin name would stay locked.
    for (const id of ['export-plugin-name', 'export-marketplace', 'export-draft', 'export-use']) document.getElementById(id).disabled = busy;
    if (busy) {
      if (!exportIsMarketplace()) return;
      document.getElementById('export-plan-btn').disabled = true;
      document.getElementById('export-apply-btn').disabled = true;
      return;
    }
    exportSyncMarketplaceButtons();
  }
  function exportPluginName() {
    const typed = document.getElementById('export-plugin-name').value.trim();
    const market = exportIsMarketplace();
    const folder = document.getElementById('export-folder').value.trim().replace(/[\\/]+$/, '');
    const fallback = market ? (exportModalState.item ? exportModalState.item.name : '') : (folder.split(/[\\/]/).pop() || '');
    const raw = typed || fallback;
    const name = raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
    return { raw, name, fromFolder: !typed && !market, fromPipeline: !typed && market };
  }
  function exportSyncPluginNamePreview() {
    const { raw, name, fromFolder, fromPipeline } = exportPluginName();
    const el = document.getElementById('export-plugin-name-preview');
    if (!raw) { el.textContent = 'Plugin name: (choose a folder first)'; return; }
    if (!name) { el.textContent = 'Plugin name: needs at least one letter or digit'; return; }
    const problem = exportIsMarketplace() ? marketplaceNameProblem({ raw, name }) : '';
    if (problem) { el.textContent = `${problem} Got "${name}".`; return; }
    el.textContent = `Plugin name: ${name}${fromFolder ? ' (from the folder name)' : fromPipeline ? ' (from the pipeline name)' : ''}`
      + (exportIsMarketplace() ? ` · branch worca/plugin/${name}` : '');
  }
  function exportSyncSlugPreview() {
    const raw = document.getElementById('export-slug').value;
    const { preview, valid } = exportSlugPreview(raw, exportModalState.item ? exportModalState.item.name : '');
    const el = document.getElementById('export-slug-preview');
    el.textContent = valid ? `Command: ${preview}` : 'Invalid slug (letters, digits, . _ - only)';
  }
  function exportBuildOpts() { return exportUse.withUse(exportBuildFormatOpts()); }
  function exportBuildFormatOpts() {
    const dest = exportModalState.destination;
    if (exportModalState.format === 'plugin') {
      if (exportModalState.pluginDest === 'marketplace') {
        return marketplaceExportBody({
          marketplaceId: document.getElementById('export-marketplace').value,
          pluginName: exportPluginName().name, draft: document.getElementById('export-draft').checked,
        });
      }
      const opts = {
        destination: 'plugin',
        pluginDir: document.getElementById('export-folder').value.trim(),
        keepVersion: document.getElementById('export-keep-version').checked,
      };
      const { name } = exportPluginName();
      if (name) opts.pluginName = name;
      return opts;
    }
    const rawSlug = document.getElementById('export-slug').value.trim();
    const opts = {
      destination: dest,
      includeAgents: document.getElementById('export-include-agents').checked,
    };
    if (rawSlug) opts.slug = rawSlug;
    if (dest === 'project') opts.projectDir = document.getElementById('export-folder').value.trim();
    return opts;
  }
  function exportRenderPlan(plan) {
    const planEl = document.getElementById('export-plan');
    planEl.textContent = '';
    planEl.classList.remove('hidden');
    const line = (label, path) => {
      const row = document.createElement('div');
      row.className = 'export-row';
      row.innerHTML = `<span class="export-tag export-${label}">${label}</span> <code>${escapeHtml(path)}</code>`;
      planEl.appendChild(row);
    };
    for (const p of plan.created) line('create', p);
    for (const p of plan.updated) line('update', p);
    for (const p of plan.noop) line('no-op', p);
    for (const s of plan.skipped || []) line('skip', typeof s === 'string' ? s : `${s.path}: ${s.reason}`);
    for (const w of plan.warnings || []) {
      const row = document.createElement('div');
      row.className = 'export-row';
      row.innerHTML = `<span class="export-tag export-warn">warn</span> ${escapeHtml(w)}`;
      planEl.appendChild(row);
    }
    for (const o of plan.orphans || []) line('orphan', o);
    exportModalState.conflicts = plan.conflicts || [];
    exportModalState.planned = true;
    for (const cf of exportModalState.conflicts) {
      const row = document.createElement('div');
      row.className = 'export-row export-conflict-row';
      row.innerHTML = `<span class="export-tag export-conflict">conflict</span> <code>${escapeHtml(cf.path)}</code> <span class="hint">${escapeHtml(cf.reason)}</span>`;
      const choices = document.createElement('div');
      choices.className = 'export-choices';
      for (const opt of cf.options || []) {
        const label = document.createElement('label');
        label.className = 'export-choice';
        const radio = document.createElement('input');
        radio.type = 'radio'; radio.name = cf.path; radio.value = opt;
        radio.addEventListener('change', exportUpdateApplyEnabled);
        label.appendChild(radio);
        label.appendChild(document.createTextNode(' ' + opt));
        choices.appendChild(label);
      }
      row.appendChild(choices);
      planEl.appendChild(row);
    }
    exportUpdateApplyEnabled();
  }
  function exportGatherResolutions() {
    const resolutions = {};
    for (const cf of exportModalState.conflicts) {
      const picked = document.querySelector(`#export-plan input[name="${CSS.escape(cf.path)}"]:checked`);
      if (picked) resolutions[cf.path] = picked.value;
    }
    return resolutions;
  }
  function exportUpdateApplyEnabled() {
    const resolutions = exportGatherResolutions();
    const allResolved = exportModalState.conflicts.every((cf) => resolutions[cf.path]);
    document.getElementById('export-apply-btn').disabled = !allResolved;
    exportUse.hold();
  }
  function exportInvalidatePlan() {
    exportModalState.seq++;
    exportModalState.conflicts = [];
    exportModalState.planned = false;
    const planEl = document.getElementById('export-plan');
    if (planEl) { planEl.textContent = ''; planEl.classList.add('hidden'); }
    const applyBtn = document.getElementById('export-apply-btn');
    if (applyBtn) applyBtn.disabled = false;
    exportSyncMarketplaceButtons();
    exportSay('');
  }
  function bindExportModal() {
    const modal = document.getElementById('export-modal');
    if (!modal) return;
    exportGuard = guardModal(modal, { kind: 'form', close: () => closeExportModal(), busy: () => exportModalState.busy });
    for (const b of document.querySelectorAll('#export-format .seg-btn')) {
      b.addEventListener('click', () => { exportModalState.format = b.dataset.format; exportInvalidatePlan(); exportSyncFormat(); });
    }
    for (const b of document.querySelectorAll('#export-dest .seg-btn')) {
      b.addEventListener('click', () => { exportModalState.destination = b.dataset.dest; exportInvalidatePlan(); exportSyncFormat(); });
    }
    for (const b of document.querySelectorAll('#export-plugin-dest .seg-btn')) {
      b.addEventListener('click', () => { exportModalState.pluginDest = b.dataset.pdest; exportInvalidatePlan(); exportSyncFormat(); exportSyncPluginNamePreview(); });
    }
    document.getElementById('export-marketplace').addEventListener('change', exportInvalidatePlan);
    document.getElementById('export-slug').addEventListener('input', () => { exportSyncSlugPreview(); exportInvalidatePlan(); });
    document.getElementById('export-include-agents').addEventListener('change', exportInvalidatePlan);
    document.getElementById('export-folder').addEventListener('input', exportInvalidatePlan);
    document.getElementById('export-plugin-name').addEventListener('input', () => { exportSyncPluginNamePreview(); exportInvalidatePlan(); });
    document.getElementById('export-folder').addEventListener('input', () => { if (exportModalState.format === 'plugin') exportSyncPluginNamePreview(); });
    document.getElementById('export-keep-version').addEventListener('change', exportInvalidatePlan);
    exportUse.bind(exportInvalidatePlan);
    document.getElementById('export-browse').addEventListener('click', async () => {
      const folder = document.getElementById('export-folder');
      const set = (p) => { folder.value = p; exportInvalidatePlan(); };
      const data = await pickFolder(exportModalState.format === 'plugin' ? 'plugin' : 'export');
      if (data && data.status === 'picked' && data.path) { set(data.path); return; }
      if (data && data.status === 'canceled') return;
      if (data && data.status === 'busy') { exportSay('A folder dialog is already open. Finish or cancel it first.'); return; }
      openFolderBrowser(folder.value.trim(), set);
    });
    document.getElementById('export-cancel').addEventListener('click', () => exportGuard.cancel());
    document.getElementById('export-done-close').addEventListener('click', () => exportGuard.cancel());
    document.getElementById('export-plan-btn').addEventListener('click', async () => {
      if (exportUse.loading()) return;
      const market = exportIsMarketplace();
      const nameProblem = market ? marketplaceNameProblem(exportPluginName()) : '';
      if (nameProblem) { exportSay(nameProblem, true); return; }
      exportSay('Previewing…');
      exportSetBusy(true);
      const opts = exportBuildOpts();
      const ticket = requestTicket(exportModalState.seq, opts);
      const current = () => !exportModalHidden() && exportIsMarketplace() === market && ticketIsCurrent(ticket, exportModalState.seq, exportBuildOpts());
      try {
        const plan = await exportPlan(exportModalState.item.id, opts);
        if (!current()) return;
        if (market) {
          exportRenderPlan({ ...plan.files, warnings: plan.warnings, conflicts: [] });
          document.getElementById('export-plan').appendChild(marketplacePlanExtras(plan, { doc: document }));
          exportSay(plan.status === 'unchanged' ? 'No changes. The marketplace already has this export.'
            : `Preview only. Nothing is pushed until you click ${CREATE_PR_LABEL}.`);
          return;
        }
        exportRenderPlan(plan);
        exportSay(plan.conflicts.length ? 'Resolve each conflict below, then Export.' : 'Preview only. Nothing is written until you click Export.');
      } catch (err) {
        if (current()) exportSay(`Preview failed: ${err.message}`, true);
      } finally {
        exportSetBusy(false);
      }
    });
    document.getElementById('export-apply-btn').addEventListener('click', async () => {
      if (exportUse.loading()) return;
      if (exportModalState.format === 'json') {
        const a = document.createElement('a');
        a.href = exportUse.jsonUrl(`/api/workflows/${encodeURIComponent(exportModalState.item.id)}/json`);
        a.setAttribute('download', '');
        document.body.appendChild(a);
        a.click();
        a.remove();
        exportShowDone({
          title: 'JSON file downloaded',
          lines: [['File', exportJsonFilename(exportModalState.item.id)], ['Pipeline', exportModalState.item.name]],
          next: 'Send the file to another Worca user. They pick it up with Import… in their saved pipelines. Agents and skills do not travel with it; share a plugin for those.',
        });
        return;
      }
      if (exportIsMarketplace()) {
        const nameProblem = marketplaceNameProblem(exportPluginName());
        if (nameProblem) { exportSay(nameProblem, true); return; }
        exportSay('Building the plugin in a copy of the marketplace, validating, then creating the PR…');
        // Why: This runs for about a minute: with the button on, a second click would start a second export.
        exportSetBusy(true);
        try {
          const r = await exportApply(exportModalState.item.id, exportBuildOpts());
          appendLog({ source: 'ui', level: 'info', text: `exported ${exportModalState.item.name} to marketplace ${r.marketplace.name}: ${r.status}${r.prUrl ? ` ${r.prUrl}` : ''}` });
          if (exportModalHidden()) return;
          exportShowDone(marketplaceDoneView(r, { doc: document }));
        } catch (err) {
          if (exportModalHidden()) { appendLog({ source: 'ui', level: 'error', text: `marketplace export of ${exportModalState.item.name} failed: ${err.message}` }); return; }
          exportInvalidatePlan();
          exportSay(`${failedTitle(err, 'Export failed', 'It may not have been exported')}: ${err.message}`, true);
        } finally {
          exportSetBusy(false);
        }
        return;
      }
      exportSetBusy(true);
      exportSay('Exporting…');
      // Why: One body for both: an input changed during the dry run would send the write to an unchecked place.
      const opts = exportBuildOpts();
      try {
        if (!exportModalState.planned) {
          const plan = await exportPlan(exportModalState.item.id, opts);
          if ((plan.conflicts || []).length) {
            exportRenderPlan(plan);
            exportSay('Resolve each conflict below, then Export.');
            return;
          }
        }
        const applied = await exportApply(exportModalState.item.id, { ...opts, resolutions: exportGatherResolutions() });
        // Why: A file can change after the dry run: the server then skips it, and this would say all was exported.
        const written = new Set(applied.written || []);
        const unwritten = (applied.conflicts || []).filter((c) => !written.has(c.path));
        if (unwritten.length) {
          exportRenderPlan(applied);
          appendLog({ source: 'ui', level: 'error', text: `export of ${exportModalState.item.name} incomplete: ${applied.written.length} written, ${unwritten.length} conflict(s) left unwritten` });
          exportSay(`${unwritten.length} unresolved conflict(s) were left unwritten. Resolve below and Export again.`, true);
          return;
        }
        if (applied.validation && !applied.validation.ok) {
          exportRenderPlan(applied);
          const problems = applied.validation.problems.filter((p) => p.level === 'error').map((p) => p.message);
          appendLog({ source: 'ui', level: 'error', text: `plugin export of ${exportModalState.item.name} does not validate: ${problems.join('; ')}` });
          exportSay(`Written, but the plugin folder does not validate: ${problems.join('; ')}`, true);
          return;
        }
        appendLog({ source: 'ui', level: 'info', text: `exported ${exportModalState.item.name}: ${applied.written.length} written, ${applied.skipped.length} skipped` });
        const files = `${applied.written.length} written, ${(applied.noop || []).length} unchanged`;
        if (applied.validation) {
          exportShowDone({
            title: `Plugin "${applied.name}" v${applied.version} exported`,
            lines: [['Folder', applied.dir], ['Files', files]],
            next: exportNextStep('Share the folder. The recipient pastes its path into Add marketplace on the Marketplace page, or runs ',
              `worca plugin link ${applied.dir}`, ' once. After a re-export they run worca plugin reimport.'),
          });
        } else {
          const command = (document.getElementById('export-slug-preview').textContent.match(/\/[^\s]+/) || [''])[0];
          const where = exportModalState.destination === 'project'
            ? document.getElementById('export-folder').value.trim() : '~/.claude';
          exportShowDone({
            title: 'Claude Code skill exported',
            lines: [['Skill', command || exportModalState.item.name], ['Location', where], ['Files', files]],
            next: exportNextStep(exportModalState.destination === 'project' ? 'Open the project in Claude Code and run ' : 'In Claude Code, run ',
              command || '/<skill>', '. The pipeline runs there without Worca.'),
          });
        }
      } catch (err) {
        exportInvalidatePlan();
        exportSay(`${failedTitle(err, 'Export failed', 'It may not have been exported')}: ${err.message}`, true);
      } finally {
        exportSetBusy(false);
      }
    });
  }

  function wire() {
    bindExportModal();
  }

  return {
    openExportModal, wire,
  };
}
