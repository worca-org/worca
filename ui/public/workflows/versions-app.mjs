import { failedTitle } from '../action-errors.mjs';
import { notify } from '../feedback.mjs';
import { flagOn, onFlagChange } from '../flags.mjs';
import { jsonResult, refusalText } from '../http.mjs';
import { isReservedWorkflowId, pluginOriginName } from '../graph/composer.mjs';
import { openSaveVersionDialog, openUseVersionDialog, statusText } from './version-dialogs.mjs';
import { renderVersionsPage } from './versions-view.mjs';

export const RESTORE_UNDO = 'The draft it replaced is kept under Every save: restore it from there to undo.';

export function workflowCanHaveVersions(w) {
  return !!w && Number(w.version) === 2 && !isReservedWorkflowId(w.id) && !String(w.origin || '').startsWith('plugin:');
}

export function workflowVersionsApi({ fetch }) {
  const ask = (method, id, tail, body) => jsonResult(method, `/api/workflows/${encodeURIComponent(id)}/${tail}`, body, { fetch });
  const overviewOf = ({ ok, status, data }, method) => (ok ? { ok, overview: data } : { ok, status, error: refusalText(status, data, method) });
  const api = {
    versionsRead: async (id) => overviewOf(await ask('GET', id, 'versions'), 'GET'),
    versions: async (id) => { const r = await api.versionsRead(id); return r.ok ? r.overview : null; },
    saveVersion: async (id, body) => overviewOf(await ask('POST', id, 'versions', body || {})),
    useVersion: async (id, no) => overviewOf(await ask('POST', id, `versions/${no}/use`)),
    restoreRevision: async (id, rev) => {
      const { ok, status, data } = await ask('POST', id, `history/${rev}/restore`);
      return ok ? { ok, ...data } : { ok, status, error: status ? data.error : refusalText(0), errors: data.errors };
    },
  };
  return api;
}

export const hasVersionInUse = (row) => Boolean(row && Number.isInteger(row.versionNo));

export async function keepPicksForVersionInUse(repaint) {
  notify({ tone: 'ok', title: 'Saved to your draft. New runs keep these picks until you use a new version.' });
  await repaint();
}

export function createWorkflowVersions(deps) {
  const { doc, win, api: gvApi, confirmModal } = deps;
  const composer = () => deps.composer();
  const wfvEls = () => {
    const g = (id) => doc.getElementById(id);
    return { pages: g('wfv-pages'), vstatus: g('wfv-vstatus'), saveVersion: g('wfv-saveversion'), versions: g('wfv-versions'), tests: g('wfv-tests') };
  };
  const tests = () => deps.tests();
  let wfvVersionsOverview = null;
  let wfvVersionsError = null;
  async function wfvRefreshVersions() {
    const els = wfvEls();
    const paintPage = () => { if (els.versions && !els.versions.hidden) wfvRenderVersionsPage(); };
    const t = composer() && composer().template();
    if (!flagOn('workflowTests') || !t || !t.id) {
      wfvVersionsOverview = null; wfvVersionsError = null;
      if (els.vstatus) els.vstatus.hidden = true;
      paintPage();
      if (els.tests && !els.tests.hidden) void tests().refresh();
      return null;
    }
    if (!wfvVersionsOverview || wfvVersionsOverview.workflowId !== t.id) paintPage();
    const r = await gvApi.versionsRead(t.id);
    // Why: A late answer for the workflow that left would leave this page stuck on "Reading the versions…".
    const now = composer().template();
    if (!now || now.id !== t.id) return null;
    wfvVersionsOverview = r.ok ? r.overview : null;
    wfvVersionsError = r.ok ? null : { status: r.status, error: r.error, workflowId: t.id };
    const text = statusText(wfvVersionsOverview);
    if (els.vstatus) { if (els.vstatus.textContent !== text) els.vstatus.textContent = text; els.vstatus.hidden = !text; }
    paintPage();
    if (els.tests && !els.tests.hidden) void tests().refresh();
    return wfvVersionsOverview;
  }
  function wfvShowPage(page) {
    const els = wfvEls();
    for (const b of els.pages ? els.pages.querySelectorAll('button[data-page]') : []) {
      const on = b.dataset.page === page;
      b.classList.toggle('on', on); b.setAttribute('aria-selected', on ? 'true' : 'false');
    }
    if (els.versions) els.versions.hidden = page !== 'versions';
    if (els.tests) els.tests.hidden = page !== 'tests';
    doc.getElementById('wfv-canvas')?.toggleAttribute('inert', page === 'versions' || page === 'tests');
    // Why: With focus on the page body, Delete still removes a node left selected on the hidden canvas.
    if (page === 'tests') {
      composer()?.select(null);
      els.tests?.focus();
      tests().enterList();
      return;
    }
    tests().syncHash();
    if (page !== 'versions') return;
    composer()?.select(null);
    els.versions?.focus();
    void wfvRefreshVersions();
  }
  async function wfvSaveVersion({ afterSave = false } = {}) {
    const t = composer().template();
    const copyFirst = !t || !t.id || isReservedWorkflowId(t.id) || Boolean(pluginOriginName(composer().origin()));
    const stop = () => notify({ tone: 'err', title: 'Save version did not start', detail: 'Save the pipeline, then press Save version again.' });
    if (composer().isDirty() || copyFirst) {
      if (afterSave) { stop(); return; }
      composer().openSaveDialog({ then: () => void wfvSaveVersion({ afterSave: true }) });
      return;
    }
    const o = await wfvRefreshVersions();
    if (composer().template().id !== t.id) return;
    if (!o && wfvVersionsError && wfvVersionsError.status === 400) {
      if (afterSave) { notify({ tone: 'err', title: 'Save version did not start', detail: wfvVersionsError.error }); return; }
      composer().openSaveDialog({ then: () => void wfvSaveVersion({ afterSave: true }) });
      return;
    }
    if (!o) {
      notify({ tone: 'err', title: 'Versions are not available', detail: (wfvVersionsError && wfvVersionsError.error) || 'Worca did not answer.' });
      return;
    }
    const since = o.sinceLatest || null;
    openSaveVersionDialog({ doc, win, nextNo: (since ? since.versionNo : 0) + 1,
      sinceNo: since ? since.versionNo : null, changes: since ? since.changes : [], unchanged: !!since && since.changed === false,
      onSubmit: async (body) => { const r = await gvApi.saveVersion(t.id, body); if (r.ok) await wfvRefreshVersions(); return r; } });
  }
  function wfvRenderVersionsPage() {
    const els = wfvEls();
    if (!els.versions || !composer()) return;
    const t = composer().template();
    const id = t && t.id;
    const o = id && wfvVersionsOverview && wfvVersionsOverview.workflowId === id ? wfvVersionsOverview : null;
    const focused = doc.activeElement;
    const hadKey = focused && focused !== els.versions && els.versions.contains(focused) ? (focused.dataset.focusKey || '') : null;
    try { wfvPaintVersions(els, id, o); } finally {
      if (hadKey !== null && !els.versions.contains(doc.activeElement)) {
        const again = hadKey ? [...els.versions.querySelectorAll('[data-focus-key]')].find((n) => n.dataset.focusKey === hadKey) : null;
        (again || els.versions).focus();
      }
    }
  }
  function wfvPaintVersions(els, id, o) {
    const err = wfvVersionsError && wfvVersionsError.workflowId === id ? wfvVersionsError : null;
    renderVersionsPage(els.versions, o, {
      saveVersion: () => void wfvSaveVersion(),
      useVersion: (no) => {
        if (!o) return;
        const target = o.versions.find((v) => v.versionNo === no);
        const inUse = o.versions.find((v) => v.inUse);
        openUseVersionDialog({ doc, win, versionNo: no,
          changes: target && Array.isArray(target.changesFromInUse) ? target.changesFromInUse : null,
          libraryEdited: Boolean((target && target.libraryEdited) || (inUse && inUse.libraryEdited)),
          onConfirm: async () => {
            const r = await gvApi.useVersion(id, no);
            if (r.ok && composer().template().id === id) { wfvVersionsOverview = r.overview; await wfvRefreshVersions(); }
            return r;
          } });
      },
      restore: async (rev, label) => {
        if (composer().isDirty()) {
          const ok = await confirmModal({ title: 'Restore into your draft?', confirmLabel: 'Restore',
            message: 'Your canvas has unsaved changes. Restoring replaces them with the saved state.' });
          if (!ok) return;
        }
        const asked = JSON.stringify(composer().template());
        const r = await gvApi.restoreRevision(id, rev);
        if (!r.ok) { notify({ tone: 'err', title: failedTitle(r.status, 'Not restored', 'It may not have been restored'), detail: wfvRestoreRefusal(r) }); return; }
        const edited = composer().template().id === id && JSON.stringify(composer().template()) !== asked;
        if (composer().template().id !== id || (edited && !(await composer().guardDiscard()))) {
          notify({ tone: 'ok', title: `Restored ${label} into the draft of "${(o && o.name) || id}"`, detail: RESTORE_UNDO });
          return;
        }
        composer().loadTemplate(r.workflow);
        wfvVersionsOverview = r.overview || wfvVersionsOverview;
        wfvRenderVersionsPage();
        notify({ tone: 'ok', title: `Restored ${label} into your draft`, detail: RESTORE_UNDO });
      },
      openCanvas: () => wfvShowPage('canvas'),
    }, { doc, error: id && !o && err ? err.error : null, loading: Boolean(id && !o && !err) });
  }
  function wfvRestoreRefusal(r) {
    const errors = Array.isArray(r.errors) ? r.errors : [];
    if (!errors.length && r.error && r.error !== 'invalid graph') return r.error;
    const agents = (composer().getAgents && composer().getAgents()) || {};
    const scripts = (composer().getScripts && composer().getScripts()) || {};
    const names = [];
    for (const e of errors) {
      const m = /\b(?:agent|script) "([^"]+)"/.exec(String((e && e.message) || ''));
      if (!m) continue;
      const meta = agents[m[1]] || scripts[m[1]];
      const name = (meta && meta.displayName) || m[1];
      if (!names.includes(name)) names.push(name);
    }
    if (!names.length) return 'This saved state no longer fits the agents and steps it uses.';
    const list = names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ');
    return `This saved state no longer fits the agents it uses: ${list}.`;
  }
  function mount() {
    const e = wfvEls();
    // Why: Leaving the Tests page drops the unsaved changes of an open example, so the switch asks first.
    e.pages?.addEventListener('click', (ev) => {
      const b = ev.target.closest('button[data-page]');
      if (!b) return;
      const t = tests();
      if (t.editorChanged && t.editorChanged()) { void t.guardLeave().then((go) => { if (go) wfvShowPage(b.dataset.page); }); return; }
      wfvShowPage(b.dataset.page);
    });
    e.saveVersion?.addEventListener('click', () => void wfvSaveVersion());
    composer().hooks.onDocChange = () => { void wfvRefreshVersions(); };
  }
  function libraryActions(openSaved) {
    return {
      openVersions: async (id) => {
        if (await openSaved(id) && await tests().guardLeave()) wfvShowPage('versions');
      },
      versionsEnabled: (w) => flagOn('workflowTests') && workflowCanHaveVersions(w),
    };
  }
  // Why: Undo ignores the key fence: here it would change a canvas that nobody sees.
  doc.addEventListener('keydown', (ev) => {
    if (!(ev.metaKey || ev.ctrlKey) || (ev.key !== 'z' && ev.key !== 'Z')) return;
    const page = ['wfv-versions', 'wfv-tests'].map((x) => doc.getElementById(x)).find((p) => p && !p.hidden && !p.closest('.view.hidden'));
    if (!page) return;
    const t = ev.target;
    if (t && ((t.matches && t.matches('input, textarea, select')) || t.isContentEditable)) return;
    ev.preventDefault();
  }, true);
  // Why: With the flag off the open page is hidden, but the canvas under it would stay inert and dead.
  onFlagChange('workflowTests', (on) => { if (!on) wfvShowPage('canvas'); void wfvRefreshVersions(); });
  return { refresh: wfvRefreshVersions, showPage: wfvShowPage, mount, libraryActions };
}
