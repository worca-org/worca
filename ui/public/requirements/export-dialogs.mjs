// ui/public/requirements/export-dialogs.mjs — export to a tracker: the ⋯ menu's items, the setup, Not Ready, the preview, Export again
// and the comment dialogs, and what the page shows of an export (the ticket chip, the line after it, the History card, Report back).
import { makeSwitch } from '../switch.mjs';
import { icon as sharedIcon } from '../icons.mjs';
import { andList } from '../../../src/shared/text.mjs';
import { api, failingChecks, h, icon, ICONS, linkOf, menuItem, REASON_MAX, sentence, webHref, xOf } from './parts.mjs';
import { connFrom, connValue, createTrackerForm, exportField, focusLost, labelDraft, labelsField, mdBlocks, stateBox } from './tracker-form.mjs';

// An export link a ticket import made. A backtick literal, because the specifier scan in
// test/shared-graph-purity reads the word in quotes followed by a quote as a dynamic import.
const IMPORT_ORIGIN = `import`;

/** Every dialog is the page's modal with the page behind inert (openModal's `page`); `dialogGen` drops an answer for one that is gone.
 *  The page gives:
 *    openModal, closeDialog, dialogGen(), shownDialog()   its one dialog layer
 *    seqShown()                  the feature on screen, or null
 *    onScreen(seq)               whether the host still shows that feature's page
 *    showAnswer({ feature, turns })   paints the answer, over any fetch under way
 *    repaint()                   fetches and paints the page again
 *    errText(err), targetName(f), importChanged()   a refusal in words; the project's name; a saved setup changes the import dialog too */
export function createExportDialogs({ host, openModal, closeDialog, dialogGen, shownDialog, seqShown, onScreen, showAnswer, repaint, errText, targetName, importChanged }) {
  const { live, syncSelect, exportSelect } = createTrackerForm({ dialogGen, shownDialog });
  let exportDone = null;     // { seq, text } — "Created SHOP-123" after an export
  let exportDoneEl = null;   // its role=status line, kept across paints
  const reportBack = new Map();   // seq → the Report back switch (on unless switched off)

  /** The menu's tracker name: "Jira", "a tracker" (several, none bound), or null (none can export). */
  const trackerName = (f) => { const x = xOf(f); return x && x.tracker ? (x.tracker.name || 'a tracker') : null; };
  const exportUrl = (f, path = '') => `/api/requirements/${f.seq}/export${path}`;
  const setupUrl = (f, path = '') => `/api/requirements/export-setup/${f.scopeType}/${encodeURIComponent(f.scopeKey)}${path}`;
  const exportTrigger = () => host.querySelector('[data-ui="menu-export"]');

  const ARCHIVED_NOTE = 'Restore the feature to export it.';
  /** A separator, then Export to <tracker>… and Export setup…, or Connect a tracker…; archived: aria-disabled (still
   *  focusable and announced; activating it does nothing), with why (its title, and the visible line under the open menu:
   *  exportArchNote). */
  function exportItems(f) {
    const x = xOf(f);
    if (!x) return [];
    const sep = h('div', { class: 'menu-sep', role: 'separator' });
    if (!x.tracker) return [sep, menuItem('Connect a tracker…', () => openConnect(exportTrigger()), { ui: 'mi-connect' })];
    const archived = f.status === 'archived';
    const go = menuItem(`Export to ${trackerName(f)}…`, () => { if (!archived) startExport(f, exportTrigger()); }, { disabled: x.exporting, ui: 'mi-export' });
    if (archived) { go.setAttribute('aria-disabled', 'true'); go.setAttribute('aria-describedby', 'req-export-arch'); go.title = ARCHIVED_NOTE; }
    return [sep, go, menuItem('Export setup…', () => { void openSetup(f, { trigger: exportTrigger() }); }, { ui: 'mi-export-setup' })];
  }
  /** The archived item's description: a visible line under the open menu, outside role="menu" (which holds
   *  only items and separators). */
  const exportArchNote = (f) => (f.status === 'archived' && xOf(f) && xOf(f).tracker
    ? h('p', { class: 'hint req-export-archnote', id: 'req-export-arch', text: ARCHIVED_NOTE }) : null);

  /** Where trackers are connected. The Marketplace button only at the Advanced level (docs/ui-levels.md). */
  function openConnect(trigger) {
    closeDialog(false);
    const close = h('button', { type: 'button', class: 'btn btn-primary', 'data-ui': 'connect-close', onclick: () => closeDialog(true) }, 'Close');
    const card = h('section', { class: 'card req-dialog req-export req-export-connect', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'req-connect-title' },
      h('h2', { id: 'req-connect-title', text: 'Connect a tracker' }),
      h('p', { class: 'req-dlg-lead', text: 'Trackers are connected on the Marketplace page (Advanced mode), or by whoever set up Worca.' }),
      h('div', { class: 'req-dlg-btns' },
        h('button', { type: 'button', class: 'btn', 'data-ui': 'connect-market', 'data-min-level': 'advanced',
          onclick: () => { closeDialog(false); location.hash = '#marketplace'; } }, 'Open the Marketplace page'),
        close));
    openModal(card, { kind: 'viewer', trigger, first: close, page: true });
  }

  /** A sheet's way back to the feature (shown at phone width only, by CSS). */
  const backButton = (f) => h('button', { type: 'button', class: 'link-btn req-export-back', 'data-ui': 'export-back', 'aria-label': `Back to ${f.id}`,
    onclick: () => { if (shownDialog()?.canClose()) closeDialog(true); } }, `← ${f.id}`);

  const CHOOSE_CONNECTION = 'Choose a connection';
  /** Set up export for <name>, per project or workspace. Each select loads through …/options as the one
   *  before it changes; a later change supersedes an answer still on its way. The controls are built once, after the setup
   *  loaded, and every answer updates them in place (an open dropdown, the focus and typed labels stay). `then` goes on with
   *  the export after Save. */
  async function openSetup(f, { trigger = null, then = null } = {}) {
    closeDialog(false);
    const scopeName = targetName(f);
    const st = { trackers: [], conn: null, projects: [], project: null, types: [], type: null, prios: [], prio: null, fields: [],
      crit: { target: 'description' }, labels: ['worca'], labDraft: labelDraft(), ready: false, tooOld: false, busy: false, loads: 0 };
    const body = h('div', { class: 'req-export-body' });
    const alertEl = h('p', { class: 'form-msg err req-export-alert', role: 'alert' });
    const save = h('button', { type: 'button', class: 'btn btn-primary', 'data-ui': 'setup-save', disabled: true }, then ? 'Save and continue' : 'Save');
    // the focus starts on the title, so it is inside the dialog even when the load below fails
    const title = h('h2', { id: 'req-setup-title', tabindex: '-1', text: `Set up export for ${scopeName}` });
    const card = h('section', { class: 'card req-dialog req-export req-export-setup', role: 'dialog', 'aria-modal': 'true',
      'aria-labelledby': 'req-setup-title', 'aria-describedby': 'req-setup-desc' },
      backButton(f),
      title,
      h('p', { class: 'req-dlg-lead', id: 'req-setup-desc',
        text: `Worca uses these for every export from ${scopeName}. You can change them for one export in the preview, or for good in Export ▾ › Export setup…` }),
      body, alertEl,
      h('div', { class: 'req-dlg-btns' },
        h('button', { type: 'button', class: 'btn', 'data-ui': 'setup-cancel', onclick: () => { if (!st.busy) closeDialog(true); } }, 'Cancel'), save));
    const dlg = openModal(card, { trigger, first: title, canClose: () => !st.busy, page: true, state: () => JSON.stringify(st.labels) });
    const g = dialogGen();
    const nameIn = (list, v) => (list.find((x) => x.value === v) || {}).label || v;
    const trackerNow = () => st.trackers.find((t) => st.conn && t.plugin === st.conn.plugin && t.sourceId === st.conn.sourceId) || null;
    const conns = () => {
      const several = st.trackers.length > 1;
      return st.trackers.flatMap((t) => (t.profiles || []).map((p) => ({ value: connValue({ plugin: t.plugin, sourceId: t.sourceId, profile: p.id }),
        label: `${several ? `${t.name} · ` : ''}${p.label}` })));
    };
    // a saved connection that is gone (or none at all): the list leads with "Choose a connection", so picking any one loads
    const connKnown = () => !!st.conn && conns().some((x) => x.value === connValue(st.conn));
    const selOf = (wrap) => wrap.querySelector('select');

    let c = null;   // the controls, once built
    function build() {
      const radio = (ui, onpick) => h('input', { type: 'radio', name: 'req-setup-crit', 'data-ui': ui, onchange: onpick });
      c = {
        conn: exportSelect({ id: 'req-setup-conn', ui: 'setup-conn', list: [], value: '', describedBy: 'req-setup-conn-h', onchange: (e) => {
          const v = e.currentTarget.value;
          st.conn = v ? connFrom(v) : null;
          if (st.conn) { void load('projects'); return; }
          st.loads += 1; st.ready = false; sync();   // back on "Choose a connection": an answer on its way is dropped
        } }),
        proj: exportSelect({ id: 'req-setup-proj', ui: 'setup-project', list: [], value: null,
          onchange: (e) => { st.project = e.currentTarget.value; void load('types'); } }),
        type: exportSelect({ id: 'req-setup-type', ui: 'setup-type', list: [], value: null,
          onchange: (e) => { st.type = e.currentTarget.value; void load('fields'); } }),
        prio: exportSelect({ id: 'req-setup-prio', ui: 'setup-prio', list: [], value: '', onchange: (e) => { st.prio = e.currentTarget.value || null; } }),
        critDesc: radio('setup-crit-desc', () => { st.crit = { target: 'description' }; sync(); }),
        critField: radio('setup-crit-field', () => {
          const ff = st.fields[0];
          if (ff) { st.crit = { target: 'field', field: ff.value, name: ff.label }; sync(); }
        }),
        critFieldText: h('span'),
        crit: exportSelect({ ui: 'setup-crit-select', list: [], value: null, disabled: true,
          onchange: (e) => { st.crit = { target: 'field', field: e.currentTarget.value, name: nameIn(st.fields, e.currentTarget.value) }; } }),
        critHint: h('p', { class: 'hint' }),
      };
      c.connFld = exportField('req-setup-conn', 'Connection', c.conn, ' ', 'req-setup-conn-h');
      c.projFld = exportField('req-setup-proj', 'Project', c.proj);
      body.replaceChildren(
        c.connFld,
        h('div', { class: 'req-export-pair' }, c.projFld, exportField('req-setup-type', 'Issue type', c.type)),
        h('div', { class: 'req-export-pair' },
          labelsField({ id: 'req-setup-lab', ui: 'setup-lab', labels: st.labels, draft: st.labDraft, onChange: (next) => { st.labels = next; } }),
          exportField('req-setup-prio', ['Priority ', h('span', { class: 'opt', text: 'optional' })], c.prio)),
        h('div', { class: 'field req-export-fld req-export-crit', role: 'radiogroup', 'aria-labelledby': 'req-setup-crit-l' },
          h('span', { class: 'req-export-fl', id: 'req-setup-crit-l', text: 'Acceptance criteria go to' }),
          h('label', { class: 'req-export-rad' }, c.critDesc, 'A section of the description'),
          h('div', { class: 'req-export-radrow' }, h('label', { class: 'req-export-rad' }, c.critField, c.critFieldText), c.crit),
          c.critHint));
    }

    /** Brings the built controls up to date with `st`, in place. */
    function sync(focusUi = null) {
      if (c) {
        const tn = (trackerNow() || {}).name || 'the tracker';
        const known = connKnown();
        syncSelect(selOf(c.conn), known ? conns() : [{ value: '', label: CHOOSE_CONNECTION }, ...conns()], known ? connValue(st.conn) : '');
        c.connFld.querySelector('.hint').textContent = `Connections are added on the Marketplace page: Installed › ${tn} (Advanced mode).`;
        c.projFld.querySelector('label').textContent = `${tn} project`;
        syncSelect(selOf(c.proj), st.projects, st.project);
        syncSelect(selOf(c.type), st.types, st.type);
        syncSelect(selOf(c.prio), [{ value: '', label: 'None' }, ...st.prios], st.prio || '');
        const toField = st.crit.target === 'field';
        const firstField = st.fields[0] || null;
        c.critDesc.checked = !toField;
        c.critField.checked = toField;
        c.critField.disabled = !firstField;
        c.critFieldText.textContent = `A ${tn} field`;
        // said as "Acceptance Criteria (custom field)"; the saved name stays the field's own
        const critSel = selOf(c.crit);
        syncSelect(critSel, st.fields.map((x) => ({ value: x.value, label: `${x.label} (custom field)` })), toField ? st.crit.field : (firstField || {}).value);
        critSel.disabled = !toField;
        critSel.setAttribute('aria-label', `${tn} field for acceptance criteria`);
        c.critHint.textContent = `The list shows the text fields of ${st.project || tn} that can hold the criteria.`;
      }
      save.disabled = st.busy || !st.ready;
      if (focusUi) { const el = card.querySelector(`[data-ui="${focusUi}"]`); if (el && !el.disabled) el.focus(); }
    }

    /** `draw`: a load that the person's own pick asked for draws a change of theirs; the first one does not (openSetup's end). */
    // Why: Check after every answer: a late one for an old pick would be saved with the new connection.
    async function load(from, draw = sync) {
      const n = ++st.loads;
      st.ready = false;
      alertEl.textContent = '';
      sync();
      const ask = (args) => api('POST', setupUrl(f, '/options'), { ...st.conn, ...args });
      try {
        if (from === 'projects') {
          const r = await ask({});
          if (!live(g) || n !== st.loads) return;
          st.projects = r.projects || [];
          if (!st.projects.some((p) => p.value === st.project)) st.project = (st.projects[0] || {}).value || null;
        }
        if (from !== 'fields' && st.project) {
          const r = await ask({ project: st.project });
          if (!live(g) || n !== st.loads) return;
          st.tooOld = r.tooOld === true;
          st.types = r.issueTypes || [];
          if (!st.types.some((t) => t.value === st.type)) st.type = (st.types.find((t) => t.label === 'Story') || st.types[0] || {}).value || null;
        }
        if (st.project && st.type && !st.tooOld) {
          const r = await ask({ project: st.project, issueType: st.type });
          if (!live(g) || n !== st.loads) return;
          st.prios = r.priorities || [];
          st.fields = r.criteriaFields || [];
          if (st.prio && !st.prios.some((p) => p.value === st.prio)) st.prio = null;
          if (st.crit.target === 'field' && !st.fields.some((x) => x.value === st.crit.field)) st.crit = { target: 'description' };
        }
        if (st.tooOld) alertEl.textContent = `This ${(trackerNow() || {}).name || 'tracker'} is too old for export setup.`;
        st.ready = !!(st.project && st.type) && !st.tooOld;
        draw();
      } catch (err) {
        if (!live(g) || n !== st.loads) return;
        alertEl.textContent = errText(err, { asks: true });
        draw();
      }
    }

    save.addEventListener('click', async () => {
      if (st.busy || !st.ready) return;
      st.busy = true;
      sync();
      try {
        await api('PUT', setupUrl(f), { ...st.conn, project: st.project, projectName: nameIn(st.projects, st.project), issueType: st.type,
          issueTypeName: nameIn(st.types, st.type), labels: st.labels, priority: st.prio, priorityName: st.prio ? nameIn(st.prios, st.prio) : null,
          criteria: st.crit });
        importChanged();   // the saved setup is where the import dialog starts (its connection and project)
        if (!live(g)) return;
        st.busy = false;
        if (then) { then(); return; }   // the next dialog takes over (it closes this one)
        closeDialog(true);
        void repaint();
      } catch (err) {
        if (!live(g)) return;
        st.busy = false;
        alertEl.textContent = errText(err);
        sync();
      }
    });

    try {
      const r = await api('GET', setupUrl(f));
      if (!live(g)) return;
      st.trackers = r.trackers || [];
      const s = r.setup;
      st.conn = s ? { plugin: s.plugin, sourceId: s.sourceId, profile: s.profile } : (r.defaultProfile || null);
      dlg.refill(() => {
        // in here, as `state` reads the labels: what was saved is where the dialog starts, not a change of the person's
        if (s) Object.assign(st, { project: s.trackerProject, type: s.issueType, prio: s.priority, labels: s.labels || [], crit: s.criteria || { target: 'description' } });
        build();
        // the focus goes on to the Connection only while it is still where the dialog put it (never taken from the user)
        sync(document.activeElement === title ? 'setup-conn' : null);
      });
      if (connKnown()) await load('projects', () => dlg.refill(sync));
    } catch (err) {
      if (live(g)) { alertEl.textContent = errText(err, { asks: true }); sync(); }
    }
  }

  /** Export to <tracker>…: the setup first when the scope has none, then the export goes on. */
  function startExport(f, trigger) {
    const x = xOf(f);
    if (!x || !x.tracker || f.status === 'archived' || x.exporting) return;
    // a linked feature updates or comments without a setup; only a new ticket needs one
    if (!x.hasSetup && !linkOf(f)) { void openSetup(f, { trigger, then: () => continueExport(f, trigger) }); return; }
    continueExport(f, trigger);
  }
  /** After the setup (or with one): Not Ready asks for a reason first; a feature with a ticket chooses what happens;
   *  else the preview of a create. */
  function continueExport(f, trigger) {
    const next = (reason) => (linkOf(f) ? openAgain(f, { reason, trigger }) : openPreview(f, { mode: 'create', reason, trigger }));
    if (f.readiness && f.readiness.ok) next(null);
    else openExportNotReady(f, trigger, next);
  }

  /** A new ticket for a feature, the export setup first when it has none (one place for the again dialog's Continue and the gone
   *  state's New ticket). */
  function newTicket(f, { reason = null, trigger = null } = {}) {
    const go = () => openPreview(f, { mode: 'new', reason, trigger });
    if (!(xOf(f) || {}).hasSetup) void openSetup(f, { trigger, then: go });
    else go();
  }
  /** A ticket gone from the tracker, as the server says it. */
  const goneError = (key, name) => ({ status: 409, data: { gone: true, error: `${key} no longer exists in ${name}.` } });
  /** What went wrong, as a state: a tracker that cannot be reached (nothing recorded; the main button tries again), a field it
   *  refuses (Change the export setup, then back here), a ticket that is gone (Forget the link, New ticket), a spec that
   *  changed under the preview (a fresh one). Anything else: the server's sentence. A state that hides the main button
   *  while it has the focus hands the focus to the state's first button; a failed send (its buttons waited, disabled, so the
   *  focus fell to <body>) hands it back to the main button. `focus: false`: the caller places the focus itself. */
  function showFailure(box, err, ctx, { focus = true, asks = false } = {}) {
    const dd = (err && err.data) || {};
    const { f, name, reason, trigger } = ctx;
    const toMain = () => { const m = focus && ctx.main ? ctx.main() : null; if (m && !m.hidden && !m.disabled) focusLost(m); };
    const lost = focus ? focusLost : () => {};
    if (err && err.status === 502) {
      // the note speaks of the preview on screen: a preview that never loaded shows the sentence and Try again alone
      const shown = ctx.hasPreview ? ctx.hasPreview() : true;
      box.show(errText(err), { note: shown
        ? `Nothing was recorded. The preview stays open, so you can try again once the connection is fixed on the Marketplace page (Installed › ${name}).` : null });
      ctx.retryLabel('Try again');
      toMain();
    } else if (dd.refused) {
      // Cancel and Change the export setup; sending the same ticket again would be refused again
      ctx.hideGo(true);
      const change = h('button', { type: 'button', class: 'btn', 'data-ui': 'export-change-setup',
        onclick: () => { void openSetup(f, { trigger, then: ctx.reopen }); } }, 'Change the export setup');
      box.show(errText(err), { buttons: [change] });
      lost(change);
    } else if (dd.gone) {
      const key = ctx.key();
      ctx.hideGo(true);
      let forgetting = false;
      const note = `It was deleted or moved where this connection cannot see it. Forget the link removes the ${key} chip; the history keeps the export.`;
      const forget = h('button', { type: 'button', class: 'btn', 'data-ui': 'export-forget', onclick: async () => {
        if (forgetting) return;   // no double DELETE
        forgetting = true;
        ctx.setBusy(true);
        try {
          const data = await api('DELETE', exportUrl(f, '/link'));
          ctx.setBusy(false);
          const here = live(ctx.g);
          if (here) closeDialog(false);
          forgotten(f, data, here);
        } catch (e) {
          ctx.setBusy(false);
          forgetting = false;
          if (live(ctx.g)) box.show(errText(e), { note, buttons });
        }
      } }, 'Forget the link');
      const fresh = h('button', { type: 'button', class: 'btn btn-primary', 'data-ui': 'export-new',
        onclick: () => { if (!forgetting) newTicket(f, { reason, trigger }); } }, 'New ticket');
      const buttons = [forget, fresh];
      box.show(dd.error || `${key} no longer exists in ${name}.`, { note, buttons });
      lost(forget);
    } else if (dd.stale) {
      box.show(errText(err));
      ctx.reload();
    } else { box.show(errText(err, { asks })); toMain(); }
  }
  /** After Forget the link: the page without the chip (the History card keeps the export); the focus on Export ▾ when
   *  the dialog was still open (`focus`). */
  function forgotten(f, data, focus = true) {
    exportDone = null;
    reportBack.delete(f.seq);   // the next ticket starts with Report back on
    if (seqShown() !== f.seq) return;
    showAnswer(data);   // a fetch already under way would paint the chip back
    const t = exportTrigger();
    if (focus && t) t.focus();
  }

  /** Report back to SHOP-123, on by default once the feature has a ticket; the ticket moves only to the status
   *  its connection names. The shared switch (switch.mjs). `where` keeps the ids apart: card, dialog, runs. */
  function reportRow(f, where) {
    const l = linkOf(f);
    if (!l) return null;
    const hintId = `req-report-hint-${where}`;
    const done = xOf(f).doneStatus;
    // Ticket updates: the rule's move when the link's connection has one; else what the connection names
    const mv = xOf(f).move;
    const lead = 'When the run ends, Worca comments with the result and the pull request link';
    const name = l.tracker || trackerName(f) || 'the tracker';
    const { row, input } = makeSwitch(document, { label: `Report back to ${l.key}`, checked: reportBack.get(f.seq) !== false,
      rowClass: 'req-report-row', data: { ui: `report-${where}` } });
    input.setAttribute('aria-describedby', hintId);
    input.addEventListener('change', () => {
      reportBack.set(f.seq, input.checked);
      for (const o of document.querySelectorAll('[data-ui="report-card"],[data-ui="report-dialog"],[data-ui="report-runs"]')) if (o !== input) o.checked = input.checked;
    });
    const hintText = mv && mv.label && mv.kind === 'none'
      ? `${lead}. Ticket updates in the ${name} connection leave ${mv.label} tickets where they are.`
      : mv && mv.label && (mv.kind === 'category' || mv.kind === 'status')
        ? `${lead}, and moves the ticket to ${mv.label} (Ticket updates in the ${name} connection).`
        : done
          ? `${lead}, and moves the ticket to ${done} (the status named in the ${name} connection; without one, it only comments).`
          : `${lead}. The ${name} connection names no status to move the ticket to, so it only comments.`;
    // the switch is kept on the feature as it moves: a dialog holding it has nothing to lose with it
    return h('div', { class: 'req-report', 'data-dirty-ignore': '' }, row,
      h('p', { class: 'hint req-report-hint', id: hintId, text: hintText }));
  }
  /** A send that failed: the edited race (`onEdited`, the preview's), a ticket an earlier export made that was found
   *  and linked (relinked), else showFailure. */
  function sendFailed(box, err, ctx, g, onEdited = null) {
    const dd = (err && err.data) || {};
    if (dd.linked) void relinked(box, err, ctx, g);
    else if (dd.edited && onEdited) onEdited();
    else failed(box, err, ctx);
  }
  /** A preview or send refused NOT_READY { failing } (the feature stopped being Ready while the dialog was open): the
   *  feature is fetched again (the dialog's copy is from before the change), then the Not Ready dialog for those checks, and
   *  `ctx.notReady(reason, now)` goes on in the same mode. Anything else: showFailure. Answers true when Not Ready takes over
   *  (the caller leaves its dialog alone). While "Discard changes?" is up over the dialog nothing replaces what the
   *  question asks about: the dialog says it, and its Try again asks for the reason. */
  function failed(box, err, ctx, opts) {
    const failing = err && err.data && Array.isArray(err.data.failing) ? err.data.failing : null;
    if (!failing || !ctx.notReady || (shownDialog() && !shownDialog().guard.isTop())) { showFailure(box, err, ctx, opts); return false; }
    void (async () => {
      ctx.setBusy(true);
      if (ctx.wait) ctx.wait(true);   // the buttons wait (a send re-enabled them) until Not Ready opens
      let now = null;
      // Why: If this read throws, the dialog stays busy and neither Cancel nor Escape can close it.
      try { const data = await api('GET', `/api/requirements/${ctx.f.seq}`); now = data && data.feature; } catch { /* the dialog's copy */ }
      ctx.setBusy(false);
      if (!live(ctx.g)) return;
      const nf = now && now.seq === ctx.f.seq ? now : ctx.f;
      openExportNotReady(nf, ctx.trigger, (why) => ctx.notReady(why, nf), failing);
    })();
    return true;
  }
  /** CONFLICT { stale, linked }: a ticket an earlier export made was found and linked; nothing was sent. The page shows
   *  the link, and Export again opens for that ticket saying so, as the History line does (never a second create preview). */
  async function relinked(box, err, ctx, g) {
    const { f } = ctx;
    ctx.setBusy(true);
    let data = null;
    // Why: Nobody catches a throw here: the dialog would stay busy, with no way to close it.
    try { data = await api('GET', `/api/requirements/${f.seq}`); } catch { /* the sentence below */ }
    ctx.setBusy(false);
    if (!live(g)) return;
    const now = data && data.feature;
    if (!now || !linkOf(now)) { box.show(errText(err)); return; }
    if (seqShown() === now.seq) showAnswer(data);
    openAgain(now, { reason: ctx.reason, trigger: ctx.trigger, notice: `Linked ${err.data.linked}, which an earlier export made. Nothing was sent.` });
  }
  /** The description was edited in the tracker since the last export. */
  function editedState(box, key, name, { onUpdate, onComment }) {
    box.show([h('b', { text: `${key} was edited in ${name} since your last export.` }), ' Updating replaces its description.'], { warn: true, buttons: [
      h('button', { type: 'button', class: 'btn btn-sm', 'data-ui': 'export-update-anyway', onclick: onUpdate }, 'Update anyway'),
      h('button', { type: 'button', class: 'btn btn-sm', 'data-ui': 'export-comment-instead', onclick: onComment }, 'Add a comment instead'),
      h('button', { type: 'button', class: 'btn btn-sm', 'data-ui': 'export-edited-cancel', onclick: () => closeDialog(true) }, 'Cancel'),
    ] });
  }

  /** Send what the dialog previewed: "Exporting to <tracker>…" on its status line and its buttons wait; on success
   *  the dialog closes and the page says what happened. A late answer for a dialog that is gone only repaints the feature
   *  when the host still shows it (onScreen; the frame does that too). */
  async function sendExport(f, g, { name, body, statusEl, buttons, setBusy, onFail }) {
    setBusy(true);
    for (const b of buttons) b.disabled = true;
    statusEl.replaceChildren(h('span', { class: 'badge blue', text: `Exporting to ${name}…` }));
    try {
      const res = await api('POST', exportUrl(f), body);
      setBusy(false);
      statusEl.replaceChildren();
      // Why: Else a late answer closes the dialog opened since, with what was typed in it.
      if (!live(g)) { if (onScreen(f.seq)) void repaint(); return; }
      closeDialog(false);
      exported(f, res);
    } catch (err) {
      setBusy(false);
      statusEl.replaceChildren();
      for (const b of buttons) b.disabled = false;
      if (live(g)) onFail(err);
    }
  }
  /** After an export: "Created SHOP-123" (or Updated, Commented on) on the header's status line, the page from the answer,
   *  the focus on the chip (else on Export ▾). Another feature on screen keeps its paint. */
  function exported(f, res) {
    const verb = { created: 'Created', new: 'Created', updated: 'Updated', commented: 'Commented on' }[res.action] || 'Exported';
    exportDone = { seq: f.seq, text: `${verb} ${res.key}` };
    if (seqShown() !== f.seq) return;
    showAnswer(res);   // a fetch already under way would paint the feature as it was before the export
    const to = host.querySelector('[data-ui="export-chip"]') || exportTrigger();
    if (to) to.focus();
  }

  /** Before Ready, a reason: the failing checks as the Start dialog lists them, with words of their own for open questions
   *  and undecided assumptions; a required reason (1–500) that the preview puts at the top of the description. */
  function openExportNotReady(f, trigger, then, keys = null) {
    closeDialog(false);
    const failing = failingChecks(f, keys);   // `keys`: the server's NOT_READY failing checks
    const spec = f.spec || {};
    const openQ = spec.openQuestions || [];
    const openA = (spec.assumptions || []).filter((a) => a.status === 'open').map((a) => a.id);
    const line = (c) => {
      if (c.key === 'openQuestions' && openQ.length) return [h('b', { text: `${openQ.length} open question${openQ.length === 1 ? '' : 's'}.` }), ` ${openQ[0]}`];
      if (c.key === 'assumptions' && openA.length) {
        return [h('b', { text: `${andList(openA)} ${openA.length === 1 ? 'is' : 'are'} not decided.` }), ' The ticket lists confirmed assumptions only.'];
      }
      return [h('b', { text: c.label || sentence(c.key) }), c.hint ? `: ${c.hint}` : ''];
    };
    const area = h('textarea', { id: 'req-exp-reason', rows: '3', maxlength: String(REASON_MAX), 'aria-required': 'true',
      'aria-describedby': 'req-exp-count req-exp-reason-h', 'data-ui': 'export-reason' });
    const count = h('span', { class: 'hint req-dlg-count', id: 'req-exp-count', text: `0 / ${REASON_MAX}` });
    const go = h('button', { type: 'button', class: 'btn btn-primary', 'data-ui': 'export-anyway', disabled: true }, 'Export anyway');
    area.addEventListener('input', () => { count.textContent = `${area.value.length} / ${REASON_MAX}`; go.disabled = !area.value.trim(); });
    go.addEventListener('click', () => { const why = area.value.trim(); if (why) then(why); });
    const card = h('section', { class: 'card req-dialog req-export req-export-notready', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'req-exp-nr-title' },
      backButton(f),
      h('h2', { id: 'req-exp-nr-title', text: `Export ${f.id} before it’s Ready?` }),
      h('p', { class: 'req-dlg-lead', text: failing.length === 1 ? 'One check does not pass yet:' : `${failing.length} checks do not pass yet:` }),
      h('div', { class: 'req-dlg-fail' }, h('ul', {}, ...failing.map((c) => h('li', {}, icon(ICONS.circle, { label: 'Not passed' }), h('span', {}, ...line(c)))))),
      h('div', { class: 'field req-dlg-field' },
        h('label', { for: 'req-exp-reason' }, 'Why export before it is Ready? ', h('span', { class: 'opt', text: 'required, kept on the feature with your name' })),
        area, count),
      h('p', { class: 'hint', id: 'req-exp-reason-h',
        text: 'Your reason is recorded on the feature. The preview then adds it at the top of the description: “Exported before Ready: <your reason>”.' }),
      h('div', { class: 'req-dlg-btns' }, h('button', { type: 'button', class: 'btn', 'data-ui': 'export-keep', onclick: () => closeDialog(true) }, 'Keep deciding'), go));
    openModal(card, { trigger, first: area, page: true });
  }

  /** The ticket as the tracker will show it; only this is sent. Issue type, labels and priority change for this
   *  export only, and each change asks for a fresh preview (and hash). `mode`: create, update or new. The fields are built
   *  with the first preview and updated in place after (an open dropdown, the focus and a label being typed stay). */
  function openPreview(f, { mode, reason = null, force = false, trigger = null } = {}) {
    closeDialog(false);
    // the tracker's name: the feature's view until the preview answers with the one it exports to (several trackers, none bound)
    let name = (mode === 'update' && (linkOf(f) || {}).tracker) || trackerName(f) || 'the tracker';
    // this export's own choices (undefined / null: the preview's base); the issue types and priorities as …/options answered
    const st = { issueType: undefined, issueTypeName: null, labels: null, priority: undefined, priorityName: null,
      types: null, prios: null, choicesFor: null, labDraft: labelDraft() };
    let data = null; let busy = false; let n = 0; let choicesN = 0; let forceNow = force;
    let ownLabels = [];   // the preview's labels without Worca's own, which stays
    const lead = h('p', { class: 'req-dlg-lead' });
    const fieldsEl = h('div', { class: 'req-export-fields' });
    const desc = h('div', { class: 'req-export-desc folded', id: 'req-exp-desc', tabindex: '0', role: 'region', 'aria-label': 'Description preview' });
    const more = h('button', { type: 'button', class: 'btn req-export-more', 'data-ui': 'export-more', 'aria-expanded': 'false', 'aria-controls': 'req-exp-desc',
      onclick: () => { desc.classList.remove('folded'); more.setAttribute('aria-expanded', 'true'); more.hidden = true; desc.focus(); } }, 'Show all');
    // Fields and the description: hidden until the first preview arrives (a first load that fails shows no empty boxes)
    const descHead = h('h3', { id: 'req-exp-desc-h', text: `Description, as ${name} will show it` });
    const titleTo = document.createTextNode(`to ${name}`);
    const onlyHint = h('span', { class: 'hint', text: `Only what you see here is sent to ${name}.` });
    const grid = h('div', { class: 'req-export-grid', hidden: true },
      h('div', { class: 'req-export-col', role: 'group', 'aria-labelledby': 'req-exp-fields-h' }, h('h3', { id: 'req-exp-fields-h', text: 'Fields' }), fieldsEl),
      h('div', { class: 'req-export-col', role: 'group', 'aria-labelledby': 'req-exp-desc-h' },
        descHead, desc, more));
    const box = stateBox();
    const statusEl = h('p', { class: 'req-export-status', role: 'status' });
    const cancel = h('button', { type: 'button', class: 'btn', 'data-ui': 'export-cancel', onclick: () => { if (!busy) closeDialog(true); } }, 'Cancel');
    const go = h('button', { type: 'button', class: 'btn btn-primary', 'data-ui': 'export-go', disabled: true });
    // At 900 px and narrower CSS hides the title's "FEAT-7 " ("Export to Jira") and shows
    // "FEAT-7 · <title>" under it; one h2 still labels the dialog, and takes the focus on open.
    const title = h('h2', { id: 'req-exp-title', class: 'req-export-title', tabindex: '-1' },
      'Export ', h('span', { class: 'req-export-tid', text: `${f.id} ` }), titleTo);
    const card = h('section', { class: 'card req-dialog req-export req-export-preview', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'req-exp-title' },
      backButton(f),
      title,
      h('p', { class: 'hint req-export-sub', text: `${f.id} · ${f.title}` }),
      lead,
      grid,
      ...box.top,
      h('div', { class: 'req-export-foot' }, onlyHint, statusEl,
        h('div', { class: 'req-dlg-btns' }, cancel, go), box.hint));   // the note under Cancel and Try again
    const dlg = openModal(card, { trigger, first: title, canClose: () => !busy, page: true, state: () => JSON.stringify(st.labels || ownLabels) });
    const g = dialogGen();
    const key = () => (data && data.key) || (linkOf(f) || {}).key || '';
    const goLabel = () => (mode === 'update' ? `Update ${key()}` : `Create in ${name}`);
    go.textContent = goLabel();
    go.addEventListener('click', () => { if (busy) return; if (data) void run(); else void load(); });
    const bodyOf = () => ({ mode, ...(reason ? { reason } : {}),
      ...(st.issueType !== undefined ? { issueType: st.issueType, issueTypeName: st.issueTypeName } : {}),
      ...(st.labels ? { labels: st.labels } : {}),
      ...(st.priority !== undefined ? { priority: st.priority, priorityName: st.priorityName } : {}) });
    const ctx = { f, g, name, key, reason, trigger, setBusy: (b) => { busy = b; },
      hideGo: (b) => { go.hidden = b; }, retryLabel: (t) => { go.textContent = t; go.disabled = false; },
      main: () => go, wait: (b) => { go.disabled = b; cancel.disabled = b; },
      hasPreview: () => descMd !== null,   // a preview was drawn (it stays on screen when a later one fails)
      reload: () => load({ keep: true }), reopen: () => openPreview(f, { mode, reason, force: forceNow, trigger }),
      notReady: (why, nf = f) => openPreview(nf, { mode, reason: why, trigger }) };
    const setName = (next) => {
      if (typeof next !== 'string' || !next || next === name) return;
      name = next; ctx.name = next;
      titleTo.textContent = `to ${name}`;
      descHead.textContent = `Description, as ${name} will show it`;
      onlyHint.textContent = `Only what you see here is sent to ${name}.`;
    };
    const showEdited = () => {
      go.hidden = true;
      editedState(box, key(), name, { onUpdate: () => { if (busy) return; forceNow = true; go.hidden = false; void run(); },
        onComment: () => { if (!busy) openComment(f, { reason, trigger }); } });
    };

    async function load({ keep = false } = {}) {
      const k = ++n;
      go.disabled = true;
      try {
        const d = await api('POST', exportUrl(f, '/preview'), bodyOf());
        if (!live(g) || k !== n) return;
        data = d;
        setName(d.tracker);
        if (!keep) box.clear();
        grid.hidden = false;
        go.hidden = false;
        go.textContent = goLabel();
        go.disabled = busy;
        dlg.refill(fill);
        if (d.gone) { go.hidden = true; showFailure(box, goneError(key(), name), ctx); }
        else if (d.edited && mode === 'update' && !forceNow) showEdited();
        void loadChoices();
      } catch (err) {
        if (!live(g) || k !== n) return;
        data = null;
        if (failed(box, err, ctx, { asks: true }) || !live(g)) return;   // the Not Ready dialog takes over
        if (!go.hidden) { go.textContent = 'Try again'; go.disabled = false; }
      }
    }
    /** The issue types of the project and the priorities of the issue type, once per issue type the preview shows. */
    async function loadChoices() {
      const fl = data && data.fields;
      if (!fl || st.choicesFor === fl.issueType.value) return;
      st.choicesFor = fl.issueType.value;
      const k = ++choicesN;
      try {
        const r = await api('POST', setupUrl(f, '/options'), { ...fl.conn, project: fl.project.value, issueType: fl.issueType.value });
        if (!live(g) || k !== choicesN || !data) return;
        st.types = r.issueTypes || [];
        st.prios = r.priorities || [];
        fill();
      } catch {
        if (k === choicesN) st.choicesFor = null;   // the selects keep the current value alone; the next preview asks again
      }
    }

    let c = null;        // the field controls, built with the first preview
    let labSig = null;   // the labels the Labels field was last built from (the server's, normalised)
    let descMd = null;
    const selOf = (wrap) => wrap.querySelector('select');
    const val = (t = '') => h('p', { class: 'req-export-val', text: t });
    // a list that lacks the current value (choices not loaded yet, or failed) still shows it
    const withNow = (list, now) => (now && !list.some((x) => x.value === now.value) ? [now, ...list] : list);
    function build() {
      c = { proj: val(), summary: val(), types: [], prios: [], lab: h('div'), crit: h('div'),
        type: exportSelect({ id: 'req-exp-type', ui: 'export-type', list: [], value: null, onchange: (e) => {
          const o = c.types.find((x) => x.value === e.currentTarget.value);
          if (!o) return;
          st.issueType = o.value; st.issueTypeName = o.label;
          void load();
        } }),
        prio: exportSelect({ id: 'req-exp-prio', ui: 'export-prio', list: [], value: '', onchange: (e) => {
          const o = c.prios.find((x) => x.value === e.currentTarget.value);
          if (!o) return;
          st.priority = o.value || null; st.priorityName = o.value ? o.label : null;
          void load();
        } }) };
      c.projFld = exportField(null, 'Project', c.proj, ' ');
      fieldsEl.replaceChildren(c.projFld, exportField('req-exp-type', 'Issue type', c.type), exportField(null, 'Summary', c.summary, "The feature's title"),
        c.lab, exportField('req-exp-prio', 'Priority', c.prio), c.crit);
    }
    /** Brings the fields and the description up to date with the preview, in place. */
    function fill() {
      const fl = data.fields;
      if (!c) build();
      const active = card.contains(document.activeElement) ? document.activeElement : null;
      lead.textContent = `This is the ticket Worca will ${mode === 'update' ? 'update' : 'create'} in ${fl.project.value}. Change the issue type, labels or priority for this export.`;
      c.proj.textContent = fl.project.label;
      c.projFld.querySelector('.hint').textContent = `Saved in the export setup · ${fl.connection}`;
      c.summary.textContent = fl.summary;
      c.types = withNow(st.types || [], fl.issueType);
      c.prios = [{ value: '', label: 'None' }, ...withNow(st.prios || [], fl.priority)];
      syncSelect(selOf(c.type), c.types, fl.issueType.value);
      syncSelect(selOf(c.prio), c.prios, fl.priority ? fl.priority.value : '');
      // the Labels field is rebuilt only when the server's labels change; a label being typed survives it (labDraft)
      const sig = JSON.stringify(fl.labels);
      if (sig !== labSig) {
        labSig = sig;
        ownLabels = fl.labels.filter((l) => l !== fl.fixedLabel);
        const lab = labelsField({ id: 'req-exp-lab', ui: 'export-lab', labels: ownLabels, fixed: fl.fixedLabel,
          draft: st.labDraft, onChange: (next) => { st.labels = next; void load(); } });
        c.lab.replaceWith(lab);
        c.lab = lab;
      }
      const crit = fl.criteria.target === 'field'
        ? exportField(null, 'Acceptance criteria', [val(`→ ${fl.criteria.name}`), h('ul', { class: 'req-export-items' }, ...(fl.criteria.items || []).map((i) => h('li', { text: i })))])
        : exportField(null, 'Acceptance criteria', val('→ Description'), 'A section of the description, as in the export setup');
      c.crit.replaceWith(crit);
      c.crit = crit;
      if (data.ticket.description !== descMd) { descMd = data.ticket.description; desc.replaceChildren(...mdBlocks(descMd)); }
      // a control that was rebuilt under the focus hands it to its successor
      const ui = active && !active.isConnected ? active.getAttribute('data-ui') : null;
      if (ui) { const el = card.querySelector(`[data-ui="${ui}"]`); if (el && !el.disabled) el.focus(); }
    }
    function run() {
      if (busy || !data) return undefined;
      box.clear();
      return sendExport(f, g, { name, statusEl, buttons: [go, cancel], setBusy: ctx.setBusy,
        body: { ...bodyOf(), previewHash: data.previewHash, ...(forceNow ? { force: true } : {}) },
        onFail: (err) => sendFailed(box, err, ctx, g, showEdited) });
    }
    void load();
  }

  /** Export FEAT-7 again. The tracker is asked first (gone, edited); then Update (the default), a
   *  comment (only when something changed) or a new ticket, and Continue shows that result's preview. The choices are built
   *  once; picking one updates the dialog in place. `notice`: a sentence to say first (a ticket found and linked). */
  function openAgain(f, { reason = null, trigger = null, notice = null } = {}) {
    closeDialog(false);
    const name = (linkOf(f) || {}).tracker || trackerName(f) || 'the tracker';   // the tracker the ticket sits on
    let data = null; let mode = 'update'; let busy = false;
    const desc = h('p', { class: 'req-dlg-lead', id: 'req-again-desc' });
    const box = stateBox();
    const modes = h('div', { class: 'req-export-modes', role: 'radiogroup', 'aria-label': 'What should happen', hidden: true });
    const changes = h('div', { class: 'req-export-changes', role: 'group', 'aria-labelledby': 'req-again-chg', hidden: true });
    const note = h('p', { class: 'hint', hidden: true, text: 'The preview shows the result before anything is sent.' });
    const cont = h('button', { type: 'button', class: 'btn btn-primary', 'data-ui': 'again-continue', disabled: true,
      onclick: () => {
        if (busy || !data) return;
        if (mode === 'comment') openComment(f, { reason, trigger });
        // a new ticket needs the export setup, which a feature that started from a ticket may not have yet
        else if (mode === 'new') newTicket(f, { reason, trigger });
        else openPreview(f, { mode, reason, trigger });
      } }, 'Continue');
    const lk0 = linkOf(f) || {};
    const title = h('h2', { id: 'req-again-title', tabindex: '-1',
      text: lk0.origin === IMPORT_ORIGIN && lk0.sinceImport ? `Export ${f.id} to ${name}` : `Export ${f.id} again` });
    const card = h('section', { class: 'card req-dialog req-export req-export-again', role: 'dialog', 'aria-modal': 'true',
      'aria-labelledby': 'req-again-title', 'aria-describedby': 'req-again-desc' },
      // the alert (edited in Jira) under the choices, what changed and the note, so picking a choice moves no card
      backButton(f), title, desc, modes, changes, note, ...box.els,
      h('div', { class: 'req-dlg-btns' },
        h('button', { type: 'button', class: 'btn', 'data-ui': 'again-cancel', onclick: () => { if (!busy) closeDialog(true); } }, 'Cancel'), cont));
    const dlg = openModal(card, { trigger, first: title, canClose: () => !busy, page: true });   // the title until the choices load
    const g = dialogGen();
    const key = () => (data && data.link && data.link.key) || (linkOf(f) || {}).key || '';
    const ctx = { f, g, name, key, reason, trigger, setBusy: (b) => { busy = b; }, hideGo: (b) => { cont.hidden = b; },
      retryLabel: () => {}, reload: () => {}, reopen: () => openAgain(f, { reason, trigger }),
      notReady: (why, nf = f) => openAgain(nf, { reason: why, trigger }) };
    let loading = false;
    const retry = h('button', { type: 'button', class: 'btn btn-sm', 'data-ui': 'again-retry', onclick: () => { void load(); } }, 'Try again');
    const radios = {};
    const option = (value, label, hint, disabled = false) => {
      const r = h('input', { type: 'radio', name: 'req-again-mode', value, 'data-ui': `again-${value}`, disabled,
        onchange: () => { if (r.checked) { mode = value; update(); } } });
      radios[value] = r;
      return h('label', { class: `req-export-mode${disabled ? ' off' : ''}` }, r,
        h('span', { class: 'req-export-mode-txt' }, h('b', { text: label }), h('span', { class: 'hint', text: hint })));
    };
    const changeNode = (x) => {
      const i = x.id ? x.line.indexOf(x.id) : -1;
      return h('p', { class: 'req-export-change' }, ...(i >= 0 ? [x.line.slice(0, i), h('code', { text: x.id }), x.line.slice(i + x.id.length)] : [x.line]));
    };
    /** Once, with the tracker's answer. */
    function render() {
      const L = data.link;
      const changed = data.changes.length > 0;
      // an imported link says so: until the first export the dialog is about the import, then the usual one with "was imported on"
      const imported = L.origin === IMPORT_ORIGIN;
      const first = imported && L.sinceImport;
      title.textContent = first ? `Export ${f.id} to ${name}` : `Export ${f.id} again`;
      desc.textContent = first
        ? (changed ? `${f.id} started from ${L.key} on ${L.importedOn}. The spec has changed since. What should happen?`
          : `${f.id} started from ${L.key} on ${L.importedOn}. The spec has not changed since the import.`)
        : imported
          ? (changed ? `${L.key} was imported on ${L.importedOn}. The spec has changed since. What should happen?`
            : `${L.key} was imported on ${L.importedOn}. The spec has not changed since the last export (${L.lastOn}).`)
          : changed ? `${L.key} was made on ${L.madeOn}. The spec has changed since. What should happen?`
            : `${L.key} was made on ${L.madeOn}. The spec has not changed since the last export (${L.lastOn}).`;
      if (data.gone) {
        modes.hidden = true; changes.hidden = true; note.hidden = true; cont.hidden = true;
        showFailure(box, goneError(L.key, name), ctx, { focus: false });   // load() places the focus once
        return;
      }
      modes.replaceChildren(
        option('update', `Update ${L.key}`, first ? `Rewrites its summary, description and fields. Its description was written in ${name}; ${name} keeps the old text in the ticket's history.`
          : 'Rewrites its summary, description and fields.'),
        option('comment', `Add a comment to ${L.key}`, first ? 'Lists what changed since the import. The description stays.'
          : 'Lists what changed since the last export. The description stays.', !changed),
        option('new', 'Create a new ticket', 'For example when the feature was split.'));
      modes.hidden = false;
      changes.replaceChildren(h('h3', { id: 'req-again-chg', text: first ? `What changed since the import (${L.importedOn})` : `What changed since the last export (${L.lastOn})` }),
        ...data.changes.map(changeNode));
      changes.hidden = !changed;
      note.hidden = false;
      cont.disabled = false;
      update();
      if (notice && !(data.edited && mode === 'update')) box.show(notice);
    }
    /** The picked choice: its radio, the edited alert for Update, Continue. */
    function update() {
      for (const [v, r] of Object.entries(radios)) r.checked = v === mode;
      const warn = data.edited && mode === 'update';
      if (warn) {
        editedState(box, data.link.key, name, { onUpdate: () => openPreview(f, { mode: 'update', reason, force: true, trigger }),
          onComment: () => openComment(f, { reason, trigger }) });
      } else box.clear();
      cont.hidden = warn;
    }
    /** The tracker's answer on the ticket. A failure says why with Try again (Continue waits); NOT_READY opens Not Ready. */
    async function load() {
      if (loading) return;
      loading = true;
      try {
        const d = await api('POST', exportUrl(f, '/preview'), { mode: 'update', ...(reason ? { reason } : {}) });
        if (!live(g)) return;
        // the default choice once the choices exist, while the focus is still where the dialog put it (the title, or the Try
        // again this answer removes); never taken from the user. A gone ticket keeps it on the title (its alert is announced).
        const moveFocus = document.activeElement === title || document.activeElement === retry;
        data = d;
        dlg.refill(render);
        if (moveFocus && !d.gone && radios.update) radios.update.focus();
        else if (moveFocus) title.focus();   // gone: no choices; the title, as on open (a Try again focused is gone too)
        else if (d.gone) focusLost(title);   // gone with the focus lost: the title, never Forget the link first
      } catch (err) {
        if (!live(g)) return;
        const failing = err && err.data && Array.isArray(err.data.failing) ? err.data.failing : null;
        if (failing) failed(box, err, ctx);
        else box.show(errText(err, { asks: true }), { buttons: [retry] });
      } finally { loading = false; }
    }
    void load();
  }

  /** The comment itself before it is sent; the description and fields stay. Back returns to the choices. */
  function openComment(f, { reason = null, trigger = null } = {}) {
    closeDialog(false);
    const name = (linkOf(f) || {}).tracker || trackerName(f) || 'the tracker';   // the tracker the ticket sits on
    const linkKey = (linkOf(f) || {}).key || '';
    let data = null; let busy = false;
    const box = stateBox();
    const statusEl = h('p', { class: 'req-export-status', role: 'status' });
    // hidden until the first comment arrives (a first load that fails shows no empty box)
    const body = h('div', { class: 'req-export-desc req-export-comment', tabindex: '0', role: 'region', 'aria-label': 'Comment preview', hidden: true });
    const back = h('button', { type: 'button', class: 'btn', 'data-ui': 'comment-back', onclick: () => { if (!busy) openAgain(f, { reason, trigger }); } }, 'Back');
    const add = h('button', { type: 'button', class: 'btn btn-primary', 'data-ui': 'comment-add', disabled: true }, 'Add comment');
    const title = h('h2', { id: 'req-cm-title', tabindex: '-1', text: `Comment on ${linkKey}` });
    const card = h('section', { class: 'card req-dialog req-export req-export-commentdlg', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'req-cm-title' },
      backButton(f),
      title,
      h('p', { class: 'req-dlg-lead', text: `This comment is added to ${linkKey}. Its description and fields stay as they are.` }),
      body, ...box.top,
      h('div', { class: 'req-export-foot' }, h('span', { class: 'hint', text: `Only what you see here is sent to ${name}.` }), statusEl,
        h('div', { class: 'req-dlg-btns' }, back, add), box.hint));   // the note under the buttons
    openModal(card, { kind: 'decision', trigger, first: title, canClose: () => !busy, page: true });
    const g = dialogGen();
    const ctx = { f, g, name, key: () => linkKey, reason, trigger, setBusy: (b) => { busy = b; }, hideGo: (b) => { add.hidden = b; },
      retryLabel: (t) => { add.textContent = t; add.disabled = false; }, reload: () => load({ keep: true }), reopen: () => openComment(f, { reason, trigger }),
      main: () => add, wait: (b) => { add.disabled = b; back.disabled = b; },
      hasPreview: () => body.childElementCount > 0,   // a comment was drawn (it stays on screen when a later load fails)
      notReady: (why, nf = f) => openComment(nf, { reason: why, trigger }) };
    async function load({ keep = false } = {}) {
      add.disabled = true;
      try {
        const d = await api('POST', exportUrl(f, '/preview'), { mode: 'comment', ...(reason ? { reason } : {}) });
        if (!live(g)) return;
        data = d;
        if (!keep) box.clear();
        add.hidden = false;
        add.textContent = 'Add comment';
        add.disabled = false;
        body.replaceChildren(...mdBlocks(d.comment));
        body.hidden = false;
        if (d.gone) { add.hidden = true; showFailure(box, goneError(linkKey, name), ctx); }
      } catch (err) {
        if (!live(g)) return;
        data = null;
        if (failed(box, err, ctx, { asks: true }) || !live(g)) return;   // the Not Ready dialog takes over
        // a refusal (no starting point for comments yet, nothing changed) answers the same again: Back is the way on
        if (err && err.status === 409) add.hidden = true;
        else if (!add.hidden) { add.textContent = 'Try again'; add.disabled = false; }
      }
    }
    add.addEventListener('click', () => {
      if (busy) return;
      if (!data) { void load(); return; }
      box.clear();
      void sendExport(f, g, { name, statusEl, buttons: [add, back], setBusy: ctx.setBusy,
        body: { mode: 'comment', ...(reason ? { reason } : {}), previewHash: data.previewHash }, onFail: (err) => sendFailed(box, err, ctx, g) });
    });
    void load();
  }

  /** The ticket chip after the header chips: a link to the ticket, opened in a new tab (the shared external icon). */
  function exportChip(f) {
    const l = linkOf(f);
    if (!l) return null;
    const label = `${l.key}, opens the ticket in ${l.tracker || 'the tracker'} in a new tab`;
    const href = webHref(l.url);
    return href
      ? h('a', { class: 'chip req-export-chip', 'data-ui': 'export-chip', href, target: '_blank', rel: 'noopener', 'aria-label': label },
        h('span', { text: l.key }), sharedIcon(document, 'external', 12))
      : h('span', { class: 'chip req-export-chip', text: l.key });
  }
  /** "Created SHOP-123", one role=status node kept across paints (only its text changes are announced). */
  function exportDoneLine(f) {
    if (!xOf(f) || (!xOf(f).tracker && !linkOf(f))) return null;
    if (!exportDoneEl) exportDoneEl = h('p', { class: 'req-export-done', role: 'status' });
    const want = exportDone && exportDone.seq === f.seq ? exportDone.text : '';
    if (exportDoneEl.dataset.text !== want) {
      exportDoneEl.dataset.text = want;
      exportDoneEl.replaceChildren(...(want ? [icon(ICONS.check, { size: 14, width: 2.4 }), want] : []));
    }
    return exportDoneEl;
  }
  /** The History card, its export lines only, newest first; shown once the feature has one. */
  function historyCard(f) {
    const list = (xOf(f) && xOf(f).history) || [];
    if (!list.length) return null;
    const keyLink = (x) => (webHref(x.url) ? h('a', { href: webHref(x.url), target: '_blank', rel: 'noopener', text: x.key }) : x.key);
    const tracker = (x) => x.tracker || 'the tracker';
    const LINE = {
      created: (x) => [`Exported to ${tracker(x)} as `, keyLink(x)], new: (x) => [`Exported to ${tracker(x)} as `, keyLink(x)],
      updated: (x) => ['Updated ', keyLink(x), ` in ${tracker(x)}`], commented: (x) => ['Commented on ', keyLink(x), ` in ${tracker(x)}`],
      linked: (x) => ['Linked ', keyLink(x), ', which an earlier export made'], forgot: (x) => ['Forgot the link to ', keyLink(x)],
      // the import, linked to the ticket or not
      imported: (x) => (x.linked === false ? [`Started from ${x.key} in ${tracker(x)}, not linked: ${x.linkedTo || 'another feature'} is.`]
        : ['Imported ', keyLink(x), ` from ${tracker(x)}`]),
    };
    return h('section', { class: 'card req-history', 'aria-labelledby': 'req-history-h' },
      h('h3', { id: 'req-history-h', text: 'History' }),
      h('ul', { class: 'req-history-list' }, ...list.filter((x) => LINE[x.action]).map((x) => h('li', {},
        h('span', {}, ...LINE[x.action](x), x.when ? ` · ${x.when}` : '', x.reason ? ` · before Ready: ${x.reason}` : ''),
        x.by ? h('span', { class: 'hint', text: x.by }) : null))));
  }

  /** Whether a start tells the ticket how the run ended: on unless switched off. */
  const reportsBack = (seq) => reportBack.get(seq) !== false;
  /** Another feature is shown: the last one's "Created SHOP-123" goes. */
  const clearDone = () => { exportDone = null; exportDoneEl = null; };
  return { exportItems, exportArchNote, reportRow, exportChip, exportDoneLine, historyCard, reportsBack, clearDone };
}
