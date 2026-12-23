// ui/public/requirements/import-dialogs.mjs — start a feature from a tracker's ticket: what can import for a project or workspace, the
// ticket pick, and the preview of what the new feature takes from it.
import { icon as sharedIcon } from '../icons.mjs';
import { REQ_ATTACH } from '../attach-files.mjs';
import { sizeLabel } from '../../../src/shared/format.mjs';
import { plural } from '../../../src/shared/text.mjs';
import { api, h, icon, ICONS, KIND_TITLE, scopeId } from './parts.mjs';
import { connFrom, connValue, createTrackerForm, exportField, focusLost, mdBlocks, stateBox } from './tracker-form.mjs';

// The caps of the New feature form, said where a ticket's attachment cannot be ticked
const CAP_FILES_UI = 'A feature takes up to 10 files; 10 are picked.';
const CAP_BYTES_UI = "Picked files are at 100 MB, a new feature's limit. Add more on the feature page.";

/** Both dialogs are the page's modal with the page behind inert (openModal's `page`; the page releases it on close and on leaving).
 *  `dialogGen` drops an answer for a dialog that is gone, and a search's own number one that a newer search superseded. Ticket text is
 *  set with textContent only, never as HTML.
 *  The page gives its one dialog layer (`openModal`, `closeDialog`, `dialogGen()`, `shownDialog()`), `errText(err)`, and
 *  `targets()`: the projects and workspaces it knows. */
export function createImportDialogs({ openModal, closeDialog, dialogGen, shownDialog, errText, targets }) {
  const { live, syncSelect, exportSelect } = createTrackerForm({ dialogGen, shownDialog });
  let importPrefs = null;   // the connection and project last used, for the page session: { conn, project }
  const importUrl = (s, path = '') => `/api/requirements/import/${s.scopeType}/${encodeURIComponent(s.scopeKey)}${path}`;
  // What can import for a target (GET import/:scopeType/:scopeKey): asked for when New feature starts to paint, kept for IMPORT_INFO_TTL_MS
  // and handed to the dialog, so neither the button nor the dialog waits on a request of its own. An answer without a source, or a
  // failed one, is not kept: a connection added meanwhile shows at the next visit.
  const IMPORT_INFO_TTL_MS = 5 * 60_000;
  const importInfos = new Map();   // scopeId → { at, p, info }
  const importInfoFresh = (e) => !!e && Date.now() - e.at < IMPORT_INFO_TTL_MS;
  function importInfoFor(s) {
    const id = scopeId(s);
    const hit = importInfos.get(id);
    if (importInfoFresh(hit)) return hit.p;
    const e = { at: Date.now(), p: null, info: null };
    e.p = api('GET', importUrl(s));
    importInfos.set(id, e);
    e.p.then((info) => {
      if (info && Array.isArray(info.sources) && info.sources.length) e.info = info; else if (importInfos.get(id) === e) importInfos.delete(id);
    }, () => { if (importInfos.get(id) === e) importInfos.delete(id); });
    return e.p;
  }
  /** A plugin was installed, removed, enabled, disabled or configured, or a source binding changed: what can import is asked again. */
  const importChanged = () => { importInfos.clear(); };
  /** The answer for a target when one is in hand and fresh, else null. */
  const importInfoCached = (s) => { const e = importInfos.get(scopeId(s)); return importInfoFresh(e) ? e.info : null; };
  /** The target New feature opens on (the form's first option), or null before the projects are known. */
  const firstTarget = () => (targets().projects.length ? { scopeType: 'project', scopeKey: targets().projects[0].key }
    : targets().workspaces.length ? { scopeType: 'workspace', scopeKey: targets().workspaces[0].id } : null);
  const SEARCH_MS = 300;
  const pastedKeyOf = (v) => {
    const s = String(v || '').trim();
    if (/^[A-Z][A-Z0-9_]*-\d+$/i.test(s)) return s.toUpperCase();
    const m = /(?:\/browse\/|[?&]selectedIssue=)([A-Z][A-Z0-9_]*-\d+)\b/i.exec(s);
    return m ? m[1].toUpperCase() : null;
  };
  /** An import route's refusal: a gone ticket answers 404 with `gone` and its own sentence, which is not the flag's 404.
   *  Every one of them only reads the tracker. */
  const importErr = (err) => (err && err.data && err.data.gone && typeof err.data.error === 'string' ? err.data.error : errText(err, { asks: true }));
  const sameConnUi = (a, b) => !!a && !!b && a.plugin === b.plugin && a.sourceId === b.sourceId && (a.profile || null) === (b.profile || null);
  /** The tracker's name for a pick's connection (its source's displayName). */
  const pickTracker = (st) => {
    const src = st && st.info && st.conn ? (st.info.sources || []).find((x) => x.plugin === st.conn.plugin && x.sourceId === st.conn.sourceId) : null;
    return (src && src.name) || 'the tracker';
  };
  /** A sheet's way back to New feature (shown at 900 px and narrower only, by CSS). */
  const importBack = () => h('button', { type: 'button', class: 'link-btn req-export-back', 'data-ui': 'import-back', 'aria-label': 'Back to New feature',
    onclick: () => { if (shownDialog()?.canClose()) closeDialog(true); } }, '← New feature');

  /** Start from a ticket. `keep`: the pick Back comes back to (its search, results and choice). */
  function openPick(ctx, keep = null) {
    closeDialog(false);
    const s = ctx.scope();
    const st = keep || { info: importInfoCached(s), conn: null, project: '', projects: [], search: '', searched: '', tickets: [], cursor: null, chosen: null, seq: 0, projSeq: 0 };
    let timer = null;
    const title = h('h2', { id: 'req-pick-title', tabindex: '-1', text: 'Start from a ticket' });
    const lead = h('p', { class: 'req-dlg-lead', id: 'req-pick-desc' });
    const connField = h('div', { class: 'field req-export-fld', hidden: true });
    const projLabel = h('label', { for: 'req-pick-project' });
    const projSel = h('select', { id: 'req-pick-project', 'data-ui': 'pick-project' });
    const search = h('input', { type: 'search', id: 'req-pick-search', 'data-ui': 'pick-search', placeholder: 'Search by key or words',
      'aria-describedby': 'req-pick-paste', autocomplete: 'off' });
    const status = h('p', { class: 'req-import-status', role: 'status' });   // one node: "Searching SHOP…", then the count line
    const empty = h('p', { class: 'hint req-import-empty', hidden: true, text: "Try other words, or paste the ticket's key or link." });
    const failEl = h('p', { class: 'form-msg err req-export-alert', role: 'alert' });
    const note = h('p', { class: 'hint req-import-note', hidden: true }, 'Nothing was changed.', h('span', { 'data-min-level': 'advanced' }));
    // Try again re-runs the step that failed: the sources, the connection's projects (then the search), or the search
    const retry = h('button', { type: 'button', class: 'btn btn-sm', 'data-ui': 'pick-retry', hidden: true,
      onclick: () => { void (!st.info ? load() : projFailed ? projectsThenSearch() : run()); } }, 'Try again');
    const results = h('div', { class: 'req-import-results', role: 'radiogroup', 'aria-label': 'Tickets' });
    const more = h('button', { type: 'button', class: 'btn btn-sm req-import-more', 'data-ui': 'pick-more', hidden: true, onclick: () => { void run({ next: true }); } },
      'Show more');
    const cont = h('button', { type: 'button', class: 'btn btn-primary', 'data-ui': 'pick-continue', disabled: true,
      onclick: () => { if (!st.chosen) return; importPrefs = { conn: st.conn, project: st.project }; openImportPreview(ctx, st); } }, 'Continue');
    const card = h('section', { class: 'card req-dialog req-export req-import req-import-pick', role: 'dialog', 'aria-modal': 'true',
      'aria-labelledby': 'req-pick-title', 'aria-describedby': 'req-pick-desc' },
      importBack(), title, lead, connField,
      h('div', { class: 'field req-export-fld' }, projLabel, h('div', { class: 'select-wrap' }, projSel)),
      h('div', { class: 'field req-export-fld' }, h('label', { for: 'req-pick-search' }, 'Find a ticket'),
        h('div', { class: 'req-import-search' }, sharedIcon(document, 'search', 14), search),
        h('p', { class: 'hint', id: 'req-pick-paste', text: "Paste a ticket's key or link to find it in any project." })),
      status, empty, failEl, note, retry, results, more,
      h('div', { class: 'req-dlg-btns' },
        h('button', { type: 'button', class: 'btn', 'data-ui': 'pick-cancel', onclick: () => closeDialog(true) }, 'Cancel'), cont));
    openModal(card, { trigger: ctx.trigger, first: title, page: true, isDirty: () => false });   // a search and a picked ticket are quickly made again
    const g = dialogGen();
    let projFailed = false;   // the last projects call for this connection failed: Try again loads them again
    const where = () => st.project || null;
    const searching = () => status.replaceChildren(h('span', { class: 'badge blue', text: where() ? `Searching ${where()}…` : 'Searching all projects…' }));
    // the server's sentence; for a tracker that could not be reached also "Nothing was changed." and, at the
    // Advanced level, where the connection is fixed
    const showFail = (err) => {
      status.textContent = '';
      failEl.textContent = importErr(err);
      note.lastChild.textContent = ` Fix the connection on the Marketplace page (Installed › ${pickTracker(st)}), then try again.`;
      note.hidden = !(err && err.status === 502);
      retry.hidden = false;
    };
    const clearFail = () => { failEl.textContent = ''; note.hidden = true; retry.hidden = true; };
    const countText = () => {
      const typed = st.searched;
      if (!typed) return where() ? `Recently updated in ${where()}` : 'Recently updated';
      const n = st.tickets.length;
      const key = pastedKeyOf(typed);
      if (!n) {
        return key ? `${key} was not found in ${pickTracker(st)}, or this connection cannot see it.`
          : where() ? `No ticket in ${where()} matches “${typed}”.` : `No ticket matches “${typed}”.`;
      }
      const verb = n === 1 ? 'matches' : 'match';
      return where() ? `${plural(n, 'ticket')} in ${where()} ${verb} “${typed}”.` : `${plural(n, 'ticket')} ${verb} “${typed}”.`;
    };
    function render() {
      status.textContent = countText();
      empty.hidden = !(st.searched && !st.tickets.length && !pastedKeyOf(st.searched));
      results.replaceChildren(...st.tickets.map((t, i) => {
        // the radio's name is the key and title; the rest of the row (type, status, date, the linked feature's chip) describes it
        const hintId = `req-pick-row-${i}-hint`;
        const chipId = `req-pick-row-${i}-link`;
        const radio = h('input', { type: 'radio', name: 'req-pick-ticket', value: t.key, 'data-ui': `pick-${t.key}`, 'aria-label': `${t.key} ${t.title}`,
          'aria-describedby': t.linkedTo ? `${hintId} ${chipId}` : hintId });
        radio.checked = st.chosen === t.key;
        radio.addEventListener('change', () => { if (radio.checked) { st.chosen = t.key; cont.disabled = false; } });
        return h('label', { class: 'req-import-ticket' }, radio,
          h('span', { class: 'req-import-ticket-txt' },
            h('span', { class: 'req-import-ticket-head' }, h('b', { text: t.key }), ' ', h('span', { text: t.title })),
            h('span', { class: 'hint', id: hintId, text: [t.type, t.status, t.updatedOn ? `updated ${t.updatedOn}` : null].filter(Boolean).join(' · ') })),
          t.linkedTo ? h('span', { class: 'chip req-import-linkchip', id: chipId, text: `Linked to ${t.linkedTo.id}` }) : null);
      }));
      more.hidden = !st.cursor;
      cont.disabled = !st.chosen;
    }
    async function run({ next = false } = {}) {
      if (!st.conn) return;
      const n = ++st.seq;
      const typed = search.value.trim();
      clearFail();
      searching();
      try {
        const r = await api('POST', importUrl(s, '/search'), { ...st.conn, ...(st.project ? { project: st.project } : {}), ...(typed ? { search: typed } : {}),
          ...(next && st.cursor ? { cursor: st.cursor } : {}) });
        if (!live(g) || n !== st.seq) return;   // the dialog is gone, or a newer search (or a Connection change) superseded this one
        const had = next ? st.tickets.length : 0;
        st.searched = typed;
        st.tickets = next ? [...st.tickets, ...(r.tickets || [])] : (r.tickets || []);
        st.cursor = r.cursor || null;
        if (!next && st.chosen && !st.tickets.some((t) => t.key === st.chosen)) st.chosen = null;
        render();
        // Show more hides itself on the last page: the focus goes to the first ticket it added, not to <body>; only while it is
        // still on Show more (or left the dialog), never taken from the search box the user went on to type in
        const added = next && st.tickets.length > had ? results.querySelectorAll('input[type="radio"]')[had] : null;
        if (added && (document.activeElement === more || !card.contains(document.activeElement))) added.focus();
      } catch (err) { if (live(g) && n === st.seq) showFail(err); }
    }
    // The connection's projects. Its own request number: after two quick Connection changes only the last one's
    // answer fills the select; an earlier one (also an earlier failure) is dropped. Answers whether this answer was used.
    async function loadProjects() {
      const n = ++st.projSeq;
      let r;
      try { r = await api('POST', importUrl(s, '/options'), { ...st.conn }); }
      catch (err) { if (live(g) && n === st.projSeq) { projFailed = true; throw err; } return false; }
      if (!live(g) || n !== st.projSeq) return false;
      projFailed = false;
      st.projects = r.projects || [];
      if (st.project && !st.projects.some((p) => p.value === st.project)) st.project = '';
      syncSelect(projSel, [{ value: '', label: 'All projects' }, ...st.projects], st.project);
      return true;
    }
    // The projects, then a search with them (a Connection change, and Try again after a projects call failed)
    const projectsThenSearch = () => {
      clearFail();
      searching();
      return loadProjects().then((used) => (used ? run() : undefined), (err) => { if (live(g)) showFail(err); });
    };
    async function load() {
      clearFail();
      try {
        if (!st.info) {
          const info = await api('GET', importUrl(s));
          if (!live(g)) return;
          st.info = info;
        }
        const sources = st.info.sources || [];
        const conns = sources.flatMap((t) => (t.profiles || []).map((p) => ({ conn: { plugin: t.plugin, sourceId: t.sourceId, profile: p.id || null },
          label: sources.length > 1 ? `${t.name} · ${p.label}` : p.label })));
        if (!st.conn) {
          const pref = importPrefs && conns.find((c) => sameConnUi(c.conn, importPrefs.conn));
          st.conn = pref ? pref.conn : st.info.defaultConnection || (conns[0] && conns[0].conn) || null;
          st.project = pref ? importPrefs.project || '' : st.info.defaultProject || '';
        }
        const name = pickTracker(st);
        lead.textContent = `Pick the ticket this feature starts from. Worca reads it through your ${name} connection and changes nothing in ${name}.`;
        projLabel.textContent = `${name} project`;
        if (conns.length > 1) {
          connField.replaceChildren(h('label', { for: 'req-pick-conn' }, 'Connection'),
            exportSelect({ id: 'req-pick-conn', ui: 'pick-conn', list: conns.map((c) => ({ value: connValue(c.conn), label: c.label })), value: connValue(st.conn),
              onchange: (e) => {
                st.conn = connFrom(e.target.value);
                st.project = '';
                st.chosen = null;
                importPrefs = { conn: st.conn, project: '' };
                // the old connection's tickets go at once (none can be picked and previewed through the new one), and its
                // search in flight is superseded; the select keeps only All projects until the new projects arrive
                st.seq += 1;
                st.tickets = [];
                st.cursor = null;
                st.searched = '';
                st.projects = [];
                syncSelect(projSel, [{ value: '', label: 'All projects' }], '');
                render();
                void projectsThenSearch();
              } }));
          connField.hidden = false;
        }
        // Back from the preview (`keep`): its search words, project and tickets are on screen before the projects call, so a
        // failed call shows its error and Try again under them and Try again searches the same words
        if (keep) {
          search.value = st.search;
          syncSelect(projSel, [{ value: '', label: 'All projects' }, ...st.projects], st.project);
          render();
        }
        if (!keep && !st.project) {
          // All projects: the search does not need the list, so both go out together. A failed list supersedes the search (as when
          // the list came first: its error and Try again, no tickets under them).
          const [listed, searched] = await Promise.allSettled([loadProjects(), run()]);
          if (!live(g)) return;
          if (listed.status === 'rejected') {
            st.seq += 1; st.tickets = []; st.cursor = null; st.searched = ''; st.chosen = null;   // whatever the search got is dropped
            render();
            throw listed.reason;
          }
          if (searched.status === 'rejected') throw searched.reason;
          return;
        }
        await loadProjects();
        if (!live(g)) return;
        if (keep) render(); else await run();   // the kept pick again, with the projects as they came back
      } catch (err) { if (live(g)) showFail(err); }
    }
    projSel.addEventListener('change', () => { st.project = projSel.value; importPrefs = { conn: st.conn, project: st.project }; void run(); });
    search.addEventListener('input', () => {
      st.search = search.value;
      clearTimeout(timer);
      timer = setTimeout(() => { if (live(g)) void run(); }, SEARCH_MS);   // 300 ms after the last key
    });
    void load();
  }

  /** Start from SHOP-124: what the new feature takes, each part with a checkbox. Nothing is imported
   *  until Start the interview; Use this ticket only fills the form. */
  function openImportPreview(ctx, pick) {
    closeDialog(false);
    const s = ctx.scope();
    const key = pick.chosen;
    const name = pickTracker(pick);
    let data = null;
    let loading = false;
    const title = h('h2', { id: 'req-ipv-title', tabindex: '-1', text: `Start from ${key}` });
    const box = stateBox();
    const body = h('div', { class: 'req-import-body' });
    // a tracker that could not be reached also says nothing changed and, at the Advanced level, where the
    // connection is fixed — the same persistent line as the pick's
    const note = h('p', { class: 'hint req-import-note', hidden: true }, 'Nothing was changed.', h('span', { 'data-min-level': 'advanced' }));
    const retry = h('button', { type: 'button', class: 'btn btn-sm', 'data-ui': 'ipv-retry', onclick: () => { void load(); } }, 'Try again');
    const use = h('button', { type: 'button', class: 'btn btn-primary', 'data-ui': 'ipv-use', disabled: true,
      onclick: () => { if (!data) return; const t = chosen(); closeDialog(false); ctx.onUse(t, pick); } }, 'Use this ticket');
    const card = h('section', { class: 'card req-dialog req-export req-import req-import-preview', role: 'dialog', 'aria-modal': 'true',
      'aria-labelledby': 'req-ipv-title', 'aria-describedby': 'req-ipv-desc' },
      importBack(), title,
      h('p', { class: 'req-dlg-lead', id: 'req-ipv-desc', text: `This is what the new feature takes from ${key}. Untick what it should not start with. Nothing changes in ${name}.` }),
      box.els[0], note, ...box.els.slice(1), body,
      h('div', { class: 'req-export-foot' }, h('p', { class: 'hint', text: `Nothing is sent to ${name}.` }),
        h('div', { class: 'req-dlg-btns' }, h('button', { type: 'button', class: 'btn', 'data-ui': 'ipv-back', onclick: () => openPick(ctx, pick) }, 'Back'), use)));
    const dlg = openModal(card, { trigger: ctx.trigger, first: title, page: true });
    const g = dialogGen();
    const ui = { crit: [], comments: new Map(), atts: new Map(), critHead: null, critHint: null, comHead: null, attHead: null };

    function critSection(L) {
      const items = L.criteria.items || [];
      ui.crit = items.map((t, i) => {
        const cb = h('input', { type: 'checkbox', 'data-ui': `ipv-crit-${i}` });
        cb.checked = !Array.isArray(L.criteria.picked) || L.criteria.picked[i] !== false;
        cb.addEventListener('change', sync);
        return { cb, code: h('code', { class: 'req-import-code' }), text: t };
      });
      const found = L.criteria.from === 'field' ? `found in the ${name} field “${L.criteria.name}”`
        : L.criteria.from === 'section' ? `found under “${L.criteria.name}” in the description` : null;
      ui.critHead = h('h3', { class: 'req-import-h' });
      ui.critHint = h('p', { class: 'hint', 'data-ui': 'ipv-hint-crit' });
      return h('section', { class: 'req-import-sec' }, ui.critHead, found ? h('p', { class: 'hint', text: found }) : null,
        items.length ? h('ul', { class: 'req-import-list' }, ...ui.crit.map((c) => h('li', {}, h('label', { class: 'req-import-check' }, c.cb, c.code, h('span', { text: c.text })))))
          : null,
        ui.critHint);
    }
    function commentsSection(L) {
      ui.comments.clear();
      ui.comHead = h('h3', { class: 'req-import-h' });
      const rows = L.comments.map((c) => {
        const cb = h('input', { type: 'checkbox', 'data-ui': `ipv-com-${c.id}`, 'aria-label': `Use the comment by ${c.author}, ${c.when}`, 'aria-describedby': `req-ipv-cbody-${c.id}` });
        cb.checked = !!c.picked;
        cb.addEventListener('change', sync);
        ui.comments.set(c.id, cb);
        return h('li', { class: 'req-import-com' }, h('label', { class: 'req-import-check' }, cb,
          h('span', { class: 'req-import-ctext' }, h('span', { class: 'req-import-cby' }, h('b', { text: c.author }), ` · ${c.when}`),
            h('span', { class: 'req-import-cbody', id: `req-ipv-cbody-${c.id}`, text: c.body }))));
      });
      const restricted = Number(L.restrictedComments) || 0;
      // on a phone: author and date only, three at first; the rest fold behind Show all (CSS shows it at 900 px and narrower)
      const folded = rows.length > 3;
      rows.forEach((li, i) => { if (folded && i >= 3) li.classList.add('folded'); });
      const showAll = folded ? h('button', { type: 'button', class: 'link-btn req-import-showall', 'data-ui': 'ipv-showall',
        onclick: () => {
          for (const li of rows) li.classList.remove('folded');
          showAll.hidden = true;
          rows[3].querySelector('input').focus();   // the button hid itself: the focus goes to the first comment it unfolded
        } }, `Show all ${rows.length} comments`) : null;
      return h('section', { class: 'req-import-sec' }, ui.comHead,
        rows.length ? h('p', { class: 'hint', text: `Context for the interview, not spec text. Worca puts the picked ones in one file, ${L.key} comments.md, and reads it like your other files. Authors are shown by name only.` }) : null,
        rows.length ? h('ul', { class: 'req-import-list' }, ...rows) : null, showAll,
        L.olderComments ? h('p', { class: 'hint', text: `and ${plural(L.olderComments, 'older comment')}` }) : null,
        restricted ? h('p', { class: 'hint', text: restricted === 1 ? `1 comment visible only to a ${name} group or role is left out.`
          : `${restricted} comments visible only to a ${name} group or role are left out.` }) : null);
    }
    function attachmentsSection(L) {
      ui.atts.clear();
      ui.attHead = h('h3', { class: 'req-import-h' });
      const rows = L.attachments.map((a) => {
        const cb = h('input', { type: 'checkbox', 'data-ui': `ipv-att-${a.id}`, 'aria-label': `Add ${a.name} as a feature file` });
        cb.checked = !!a.picked && !a.refused;
        cb.disabled = !!a.refused;
        cb.addEventListener('change', sync);
        const why = h('p', { class: 'hint req-import-why', id: `req-ipv-why-${a.id}`, hidden: !a.refused, text: a.refused || '' });
        cb.setAttribute('aria-describedby', a.refused ? `req-ipv-ameta-${a.id} ${why.id}` : `req-ipv-ameta-${a.id}`);
        ui.atts.set(a.id, { cb, why, a });
        return h('li', { class: a.refused ? 'req-import-off' : null }, h('label', { class: 'req-import-check' }, cb,
          icon(a.kind === 'image' ? ICONS.image : ICONS.file, { size: 16 }), h('span', { class: 'req-import-aname', text: a.name }),
          h('span', { class: 'hint', id: `req-ipv-ameta-${a.id}`, text: a.kind ? `${KIND_TITLE[a.kind]} · ${sizeLabel(a.bytes)}` : sizeLabel(a.bytes) })), why);
      });
      return h('section', { class: 'req-import-sec' }, ui.attHead,
        rows.length ? h('p', { class: 'hint', text: `Picked files become feature files. Worca gets them from ${name} when you start the interview and reads each once, like a file you add.` }) : null,
        rows.length ? h('ul', { class: 'req-import-list' }, ...rows) : null);
    }
    function render() {
      const L = data;
      const meta = [L.meta && L.meta.type && L.meta.type.name, L.meta && L.meta.status, L.meta && L.meta.priority && L.meta.priority.name, L.connection]
        .filter(Boolean).join(' · ');
      const hidden = Number(L.redacted) || 0;
      body.replaceChildren(
        ...(L.linkedTo ? [h('p', { class: 'req-import-linked', role: 'alert',
          text: `${L.key} is linked to ${L.linkedTo.id} · ${L.linkedTo.title}. The new feature can start from it but stays unlinked: one ticket follows one feature.` })] : []),
        h('p', { class: 'hint req-import-meta', text: meta }),
        h('div', { class: 'req-import-cols' },
          h('div', { class: 'req-import-col' },
            exportField(null, 'Title', h('p', { class: 'req-import-title', text: L.title })),
            exportField(null, 'Description', L.description
              ? h('div', { class: 'req-export-desc req-import-desc', role: 'region', 'aria-label': 'Description preview', tabindex: '0' }, ...mdBlocks(L.description))
              : h('p', { class: 'hint', text: `${L.key} has no description.` })),
            L.criteria.from === 'section' ? h('p', { class: 'hint', text: 'Without its Acceptance criteria section, which becomes the criteria below.' }) : null,
            L.clipped ? h('p', { class: 'hint', text: `${L.key}'s description is longer than 20,000 characters. The form keeps the start; the whole text goes along as ${L.key} description.md.` }) : null,
            hidden ? h('p', { class: 'hint', text: hidden === 1 ? 'Worca hid 1 thing that looked like a key or password.' : `Worca hid ${hidden} things that looked like keys or passwords.` }) : null,
            critSection(L)),
          h('div', { class: 'req-import-col' }, commentsSection(L), attachmentsSection(L))));
      sync();
    }
    /** The ticks as they stand: the criteria's future ids, the headings' counts. */
    function sync() {
      const L = data;
      let n = 0;
      for (const c of ui.crit) {
        if (c.cb.checked) { n += 1; c.code.textContent = `R-po-${n}`; c.cb.setAttribute('aria-label', `Use R-po-${n}: ${c.text}`); }
        else { c.code.textContent = ''; c.cb.setAttribute('aria-label', `Use this criterion: ${c.text}`); }
      }
      const items = L.criteria.items || [];
      ui.critHead.textContent = items.length ? `Acceptance criteria · ${items.length}` : 'Acceptance criteria · none';
      ui.critHint.textContent = !items.length ? `None found in ${L.key}. Round 1 asks for them.`
        : `Ticked criteria start the spec as ${n === 1 ? 'R-po-1' : `R-po-1 to R-po-${n}`}, kept as your own edits and marked “from ${L.key}”. Unticked ones are left out; they stay in ${name}.`;
      ui.critHint.hidden = items.length > 0 && n === 0;   // none ticked: the R-po line would be false, so it hides
      const coms = L.comments.filter((c) => ui.comments.get(c.id).checked);
      ui.comHead.textContent = L.comments.length ? `Comments · ${coms.length} of ${L.comments.length}` : 'Comments · none';
      const atts = [...ui.atts.values()].filter((x) => x.cb.checked);
      ui.attHead.textContent = L.attachments.length ? `Attachments · ${atts.length} of ${L.attachments.length}` : 'Attachments · none';
      // the caps count every file the form would hold: its own files, the comments file, the description file, the ticked attachments.
      // An unticked attachment whose tick would pass one is disabled with that line (aria-describedby, after its kind and size); room
      // made frees it again.
      const form = ctx.formFiles();
      const count = form.count + (coms.length ? 1 : 0) + (L.descriptionFile ? 1 : 0) + atts.length;
      const bytes = form.bytes + coms.reduce((sum, c) => sum + (Number(c.bytes) || 0), 0) + (L.descriptionFile ? L.descriptionFile.bytes : 0)
        + atts.reduce((sum, x) => sum + x.a.bytes, 0);
      for (const x of ui.atts.values()) {
        if (x.a.refused) continue;
        const cap = x.cb.checked ? null : count + 1 > REQ_ATTACH.maxFiles ? CAP_FILES_UI : bytes + x.a.bytes > REQ_ATTACH.maxRequestBytes ? CAP_BYTES_UI : null;
        x.cb.disabled = !!cap;
        x.cb.closest('li').classList.toggle('req-import-off', !!cap);   // a capped row looks off like a refused one
        x.why.textContent = cap || '';
        x.why.hidden = !cap;
        x.cb.setAttribute('aria-describedby', cap ? `req-ipv-ameta-${x.a.id} ${x.why.id}` : `req-ipv-ameta-${x.a.id}`);
      }
    }
    /** What Use this ticket hands the form. */
    function chosen() {
      const L = data;
      const comments = L.comments.filter((c) => ui.comments.get(c.id).checked);
      return { conn: pick.conn, tracker: L.tracker, key: L.key, url: L.url, meta: L.meta || {}, connection: L.connection, linkedTo: L.linkedTo || null,
        title: L.title, description: L.description, clipped: !!L.clipped, descriptionFile: L.descriptionFile || null,
        criteria: ui.crit.filter((c) => c.cb.checked).map((c) => c.text),
        comments: comments.map((c) => ({ id: c.id, author: c.author, when: c.when, bytes: c.bytes })),
        commentsFile: comments.length ? { name: `${L.key} comments.md`, bytes: comments.reduce((sum, c) => sum + (Number(c.bytes) || 0), 0) } : null,
        attachments: [...ui.atts.values()].filter((x) => x.cb.checked).map(({ a }) => ({ id: a.id, name: a.name, kind: a.kind, bytes: a.bytes })) };
    }
    async function load() {
      if (loading) return;
      loading = true;
      try {
        const answer = await api('POST', importUrl(s, '/preview'), { ...pick.conn, key, formFiles: ctx.formFiles() });
        if (!live(g)) return;   // Back, Cancel or Escape came first
        data = answer;
        box.clear();
        note.hidden = true;
        dlg.refill(render);
        use.disabled = false;
        focusLost(title);   // Try again was the focus and is gone
      } catch (err) {
        if (!live(g)) return;
        const gone = !!(err && err.data && err.data.gone);
        box.show(importErr(err), { buttons: gone ? [] : [retry] });
        if (gone) focusLost(title);
        note.lastChild.textContent = ` Fix the connection on the Marketplace page (Installed › ${name}), then try again.`;
        note.hidden = !(err && err.status === 502);
      } finally { loading = false; }
    }
    void load();
  }

  return { importInfoFor, importChanged, firstTarget, importErr, openPick };
}
