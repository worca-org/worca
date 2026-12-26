// ui/public/requirements/brief-page.mjs — the Product brief page of a project or workspace: Give Worca a head start while there is no
// brief yet, the made brief with its editors, chips and code-moved-on notice, and Your notes for Worca.
import { icon as sharedIcon } from '../icons.mjs';
import { GIT_MISSING_TEXT } from '../git-gate.mjs';
import { makeSwitch } from '../switch.mjs';
import { briefRefreshDialog, choiceBox, costWord } from '../requirements-model.mjs';
import { engineLabel } from '../../../src/shared/engine-switch.mjs';
import { andList, plural } from '../../../src/shared/text.mjs';
import {
  age, ageOld, api, areaLabel, briefApi, briefPath, estimateFor, h, icoBtn, icon, ICONS, loadCatalog, menuItem, scopeId, usd,
} from './parts.mjs';

// The Product brief's four sections and an area's status badge.
const BRIEF_SECTIONS = [['product', 'What the product does'], ['users', 'Who uses it'], ['terms', 'The words it uses'], ['areas', 'What exists today']];
const AREA_STATUS = Object.freeze({ exists: { label: 'Exists', cls: 'green' }, partly: { label: 'Partly', cls: 'amber' } });
const BRIEF_FORMAT = Object.freeze({ users: 'One per line, as Name: what they can do.', terms: 'One per line, as Term: what it means.',
  areas: 'One per line, as Name (exists or partly): what exists. The status is optional.' });
const NOTES_MAX = 10000;   // Your notes for Worca (store.mjs LIMITS.context)

/** A section as the editor's text (the server's `sectionText`): one item per line, split on the first ": ". */
function briefSectionText(key, value) {
  if (key === 'product') return String(value ?? '');
  const line = (head, text) => `${head || ''}: ${text || ''}`.trimEnd();
  return (Array.isArray(value) ? value : []).filter(Boolean).map((x) => (key === 'users' ? line(x.name, x.can)
    : key === 'terms' ? line(x.term, x.meaning) : line(`${x.name}${x.status ? ` (${x.status})` : ''}`, x.text))).join('\n');
}

/** The page gives `host`, `paintHost(...nodes)`, `paintOver(key, draw)` (draws, and drops a fetch already under way), `route(param)`,
 *  `say(text, cls)`, `fail(err)`, `act(run)` (a refusal goes to the page's line), `repaint()`, its dialog layer (`openModal`,
 *  `closeDialog`, `dialogGen()`), `menu`, `scopeSeen(seq, id)` (a feature's scope, learned here) and `docsCard(data, name)`. */
export function createBriefPage({ host, paintHost, paintOver, route, say, fail, act, repaint, openModal, closeDialog, dialogGen, menu, scopeSeen, docsCard }) {
  // The scope on screen, its last body (a repaint without a fetch), a Create in flight,
  // the notes as last painted and their unsaved text.
  let briefShown = null;     // { scopeType, scopeKey } | null
  let briefCatalogLoading = false;   // a models load in flight; a load that failed or came back empty is asked again at the next paint
  let briefCatalog = null;   // the harnesses and models the brief's box picks from; null until loaded or when they cannot be
  let briefBoxRef = null;    // the head-start box's choice, read by Create
  let briefPick = null;      // { id, value }: that choice kept across repaints of the page
  let briefData = null;
  let creating = false;
  let notesBase = null;      // { body, look } as painted from the server
  let notesDraft = null;     // { body, look } typed and not saved yet
  // The made brief: the section open in its editor and its unsaved text ({ key, text }), the notes
  // editor opened from Edit notes, the right column's folds, a save in flight, the field the next paint focuses.
  let briefEditing = null;
  let briefEditVal = null;
  let notesEditing = false;
  let briefFolds = { notes: true, read: false };
  let briefSaving = false;
  let briefFocusNext = null;

  /** Another scope is shown, or none: nothing typed or opened on the last one is kept. */
  function resetBrief() {
    briefData = null; notesBase = null; notesDraft = null;
    briefEditing = null; briefEditVal = null; notesEditing = false; briefFolds = { notes: true, read: false }; briefFocusNext = null;
  }

  // The green line under For when the chosen target has a usable brief: no look before round 1.
  function briefLine(s, name, b) {
    const to = briefPath(s.scopeType, s.scopeKey);
    return h('p', { class: 'req-brief-line' }, icon(ICONS.check, { size: 16, width: 2.4 }),
      h('span', {}, `Worca knows ${name} from its `, briefLink(to), ` (${ageOld(b.madeAt)}), so it starts asking right away.`,
        b.lookAtCode !== false ? ' It looks closer at the code only if you ask.' : ''));
  }
  const briefLink = (to) => h('a', { class: 'req-brief-link', href: `#requirements/${to}`, onclick: (e) => { e.preventDefault(); route(to); } }, 'product brief');

  const briefLabel = (s, name) => `${s.scopeType === 'workspace' ? 'Workspace' : 'Project'} · ${name}`;

  // Read the page's unsaved input before a rebuild: the notes' text and switch (kept only when they differ from
  // what was painted), the open section editor's text, the folds, and the focused field with its caret.
  function captureBrief() {
    const s = briefShown;
    const page = host.querySelector('[data-req-brief]');
    if (!s || !page || page.getAttribute('data-req-brief') !== scopeId(s)) return null;
    const active = document.activeElement;
    const focus = active && host.contains(active) ? active.getAttribute('data-ui') : null;
    const typed = !!(focus && (active.tagName === 'TEXTAREA' || (active.tagName === 'INPUT' && active.type === 'text')));
    const sel = typed ? [active.selectionStart, active.selectionEnd, active.selectionDirection] : null;
    const area = host.querySelector('[data-ui="notes-body"]');
    const look = host.querySelector('[data-ui="notes-look"]');
    if (area && look && notesBase) {
      const v = { body: area.value, look: look.checked };
      // Why: Keep the notes only when the person changed them, else a repaint
      // holds old text and Save overwrites newer notes.
      notesDraft = v.body !== notesBase.body || v.look !== notesBase.look ? v : null;
    }
    const ed = host.querySelector('[data-ui="brief-edit-text"]');
    if (ed && briefEditing) briefEditVal = { key: ed.closest('[data-section]')?.getAttribute('data-section'), text: ed.value };
    const notesFold = host.querySelector('details.req-brief-notes-read');
    if (notesFold) briefFolds.notes = notesFold.open;
    const readFold = host.querySelector('details.req-brief-read');
    if (readFold) briefFolds.read = readFold.open;
    return { focus, sel };
  }

  function paintBrief(data) {
    // A brief that was being made and is not any more (the frame-driven repaint after the job): said once in the
    // message line, the polite live region, for whoever is not looking at the page.
    const wasMaking = !!(briefData && briefData.brief && briefData.brief.status === 'making');
    const now = data && data.brief;
    if (wasMaking && now && now.status !== 'making') {
      if (now.error && now.error.message) say(`The product brief could not be made: ${now.error.message}`, 'err');
      else if (now.madeAt) say('The product brief is ready.', 'ok');
    }
    briefData = data;
    const s = briefShown;
    if (!briefCatalog && !briefCatalogLoading) {
      briefCatalogLoading = true;
      void loadCatalog().then((c) => { briefCatalogLoading = false; if (c) { briefCatalog = c; redrawBrief(); } });
    }
    for (const u of data.usedBy || []) if (u && u.seq != null) scopeSeen(Number(u.seq), scopeId(s));
    const kept = captureBrief();
    const name = (data.target && data.target.name) || s.scopeKey;
    const b = data.brief || null;
    const made = !!(b && b.madeAt);
    if (!made) { briefEditing = null; briefEditVal = null; notesEditing = false; }
    paintHost(h('div', { class: `req-page req-brief-page${made ? ' req-brief-made' : ''}`, 'data-req-brief': scopeId(s) },
      h('a', { href: '#requirements', class: 'hint req-back', onclick: (e) => { e.preventDefault(); route(''); } }, '← All features'),
      briefHead(data, name, made),
      made ? staleNotice(data) : headStartCard(data),
      made ? h('div', { class: 'req-brief-cols' }, briefCard(b), briefSide(data, name)) : notesCard(data)));
    if (briefEditVal && briefEditVal.key !== briefEditing) briefEditVal = null;
    // A field just opened takes the focus; otherwise the focused field keeps it, with its caret and selection.
    const want = briefFocusNext || (kept && kept.focus);
    const sel = briefFocusNext ? null : kept && kept.sel;
    briefFocusNext = null;
    const el = want ? host.querySelector(`[data-ui="${want}"]`) : null;
    if (el && !el.disabled) {
      el.focus();
      if (sel && typeof el.setSelectionRange === 'function') { try { el.setSelectionRange(sel[0], sel[1], sel[2] || 'none'); } catch { /* not a text field */ } }
    }
  }
  const redrawBrief = () => { if (briefShown && briefData) paintBrief(briefData); };
  // Why: Else a late answer paints this brief on another scope's page, and Save there overwrites its notes.
  function paintAnswer(s, data) {
    if (!briefShown || scopeId(briefShown) !== scopeId(s)) return;
    paintOver(`brief/${scopeId(s)}`, () => paintBrief(data));
  }

  // Create, and Refresh (the same POST): every control that starts it is marked `data-brief-go` and disabled
  // at once, so a double press posts once.
  function createBrief(choice) {
    if (creating || !briefShown) return;
    const s = briefShown;
    creating = true;
    for (const el of host.querySelectorAll('[data-brief-go]')) el.disabled = true;
    say('');
    void (async () => {
      try {
        const refresh = !!(briefData && briefData.brief && briefData.brief.madeAt);
        const data = await api('POST', briefApi(s), choice && choice.model ? { choice: { engine: choice.engine, model: choice.model, effort: choice.effort || null } } : {});
        creating = false;
        paintAnswer(s, data);
        // the pressed button is disabled now, so the focus is lost: the polite message line says the work started
        say(`Worca is ${refresh ? 'refreshing' : 'making'} the brief. This takes a few minutes; you can leave this page.`, 'ok');
      } catch (err) {
        creating = false;
        // refused (budget, busy, the switch, no repository): said in the message line; the button stays
        fail(err);
        redrawBrief();
      }
    })();
  }

  // Give Worca a head start : the four parts and the cost box with Create; and being made, a failed first make, the switch off, no repository, members left out.
  function headStartCard(data) {
    const s = briefShown;
    const b = data.brief || null;
    const t = data.target || {};
    const est = data.estimate || {};
    const making = !!(b && b.status === 'making');
    const failed = !making && b && b.error && b.error.message ? b.error.message : null;
    const switchOff = !!(data.notes && data.notes.lookAtCode === false);
    const slow = Array.isArray(t.slow) && t.slow.length > 0;
    // no repository: a project without a default branch, a workspace whose members have none (`repositories` 0)
    const noRepo = !slow && (s.scopeType === 'project' ? !t.branch : t.repositories === 0);
    const whyNot = making ? 'Worca is reading the code. This takes a few minutes; you can leave this page.'
      : switchOff ? 'Code looks are off. Turn them on under Your notes for Worca.'
        : noRepo ? 'There is no repository to look at.' : null;
    // with the models known the box picks who makes it and the note says the cost; else the estimate's line stays
    const bd = data.briefDefault && data.briefDefault.choice && data.briefDefault.choice.model ? data.briefDefault : null;
    const picker = briefCatalog && bd;
    briefBoxRef = null;
    if (picker) {
      const id = scopeId(s);
      const start = briefPick && briefPick.id === id ? briefPick.value : bd.choice;
      briefBoxRef = choiceBox(document, { catalog: briefCatalog, choice: start, defaultChoice: null, fallbackReason: bd.fallbackReason, kind: 'brief', legend: 'Who makes it',
        repoOnly: true, hint: false, fetchEstimate: estimateFor('brief'), onChange: (v) => { briefPick = { id, value: v }; } });
      briefBoxRef.el.className = 'req-who-box req-brief-who';
    }
    const facts = [
      s.scopeType === 'workspace' ? ["Each project's default branch"] : t.branch ? ['Branch ', h('code', { text: t.branch })] : null,
      !picker && typeof est.costUsd === 'number' ? ['about ', h('code', { text: usd(est.costUsd) })] : null,
      ['3 to 5 minutes'],
    ].filter(Boolean).flatMap((part, i) => (i ? [' · ', ...part] : part));
    const leftOut = s.scopeType === 'workspace' && Array.isArray(t.leftOut) && t.leftOut.length ? t.leftOut : null;
    const part = (title, rest) => h('li', {}, icon(ICONS.check, { size: 15, width: 2.4 }), h('span', {}, h('b', { text: title }), rest));
    return h('section', { class: 'card req-brief-start', 'aria-label': 'Give Worca a head start' },
      h('div', { class: 'req-brief-main' },
        h('h3', { text: 'Give Worca a head start' }),
        h('p', { class: 'req-brief-why', text: 'Today Worca does a code look again for every new feature. A brief is one deeper look, done once, that every feature here reuses: interviews ask better questions sooner, and each feature saves its own code look.' }),
        h('ul', { class: 'req-brief-parts' },
          part('What the product does', ', in a few sentences'),
          part('Who uses it', ' and what each of them can do'),
          part('The words the product uses', ': its concepts and what they mean'),
          part('What exists today', ', area by area, and what only partly exists')),
        h('p', { class: 'hint req-brief-plain', text: 'Plain product language, no code. You can edit every part; your text is kept.' })),
      // The look's box (facts, estimate, Create) checks out the code: hidden while git is missing (git-gate.mjs).
      h('div', { class: 'req-brief-cost', 'data-needs-git': true },
        h('span', { class: 'req-brief-look', text: 'One look, read-only' }),
        h('span', { class: 'req-brief-facts' }, ...facts),
        // a page that names the brief's default pick waits for the models, never that line; a page without the pick keeps it
        picker ? briefBoxRef.el : !data.briefDefault && est.model && est.model.label ? h('span', { class: 'hint req-brief-model', text: `${est.model.label} · counts toward your limit` }) : null,
        slow ? h('span', { class: 'hint req-brief-slow', text: `Worca could not read ${andList(t.slow)} in time; Create tries again.` }) : null,
        leftOut ? h('span', { class: 'hint req-brief-left-out',
          text: `Worca reads at most 8 projects of a workspace: ${andList(leftOut)} ${leftOut.length === 1 ? 'is' : 'are'} left out.` }) : null,
        failed ? h('p', { class: 'form-msg err req-brief-failed', role: 'status', text: failed }) : null,
        h('button', { type: 'button', class: 'btn btn-primary req-brief-create', 'data-ui': 'brief-create', 'data-brief-go': true, disabled: creating || !!whyNot,
          onclick: () => createBrief(briefBoxRef ? briefBoxRef.value() : undefined) },
          making || creating ? 'Creating…' : failed ? 'Try again' : 'Create the brief'),
        whyNot ? h('span', { class: 'hint req-brief-why-not', text: whyNot }) : null),
      // shown only while git is missing (style.css), in place of the box above
      h('p', { class: 'hint req-brief-nogit-create', text: `A brief needs git to read the code, and ${GIT_MISSING_TEXT}.` }));
  }

  // Your notes for Worca : the notes and the switch, saved together. On a
  // made brief it is opened by Edit notes (`onCancel` closes it) and goes back to the notes once saved.
  function notesCard(data, { onCancel = null } = {}) {
    const s = briefShown;
    const n = data.notes || {};
    notesBase = { body: typeof n.body === 'string' ? n.body : '', look: n.lookAtCode !== false };
    const v = notesDraft || notesBase;
    const area = h('textarea', { rows: '4', 'aria-label': 'Your notes for Worca', 'data-ui': 'notes-body', maxlength: String(NOTES_MAX),
      placeholder: 'Actors, terms and standing rules every feature here should know' });
    area.value = v.body;
    // the shared switch (switch.mjs): an on/off setting is a switch, not a checkbox (docs/design-system.md › Switch)
    const { row: lookRow, input: look } = makeSwitch(document, { checked: v.look, rowClass: 'req-brief-notes-look', data: { ui: 'notes-look' },
      label: 'Let Worca do code looks (for the brief, and when you press Look closer on a feature)' });
    const save = () => act(async () => {
      await api('PUT', `/api/requirements/context/${s.scopeType}/${encodeURIComponent(s.scopeKey)}`, { body: area.value, lookAtCode: look.checked });
      notesDraft = null; notesBase = null;
      if (notesEditing) { notesEditing = false; briefFocusNext = 'notes-edit'; }
      say('Notes saved.', 'ok');
      await repaint();
    });
    return h('section', { class: 'card req-brief-notes', 'aria-label': 'Your notes for Worca' },
      h('div', { class: 'req-card-head' }, h('h3', { text: 'Your notes for Worca' })),
      area,
      lookRow,
      h('div', { class: 'req-brief-notes-foot' },
        onCancel ? h('button', { type: 'button', class: 'btn btn-sm', 'data-ui': 'notes-cancel', onclick: onCancel }, 'Cancel') : null,
        h('button', { type: 'button', class: 'btn btn-sm', 'data-ui': 'notes-save', onclick: save }, 'Save notes')));
  }

  // ---- the brief page once made ----

  /** The header: the title and target chip; once made, the chips, Export ▾ and ⋯, and a failed refresh under them. */
  function briefHead(data, name, made) {
    const s = briefShown;
    const title = h('div', { class: 'req-head-title' }, h('h2', { text: 'Product brief' }), h('span', { class: 'chip', text: briefLabel(s, name) }));
    if (!made) {
      return h('div', { class: 'req-brief-head' },
        h('div', { class: 'req-brief-head-row' }, h('div', { class: 'req-brief-head-main' }, title)),
        h('p', { class: 'req-sub', text: `What the product does, in your words and Worca's. Every interview for ${name} starts from it.` }));
    }
    const b = data.brief;
    const making = b.status === 'making';
    const failed = !making && b.error && b.error.message ? String(b.error.message) : null;
    return h('div', { class: 'req-brief-head' },
      h('div', { class: 'req-brief-head-row' },
        h('div', { class: 'req-brief-head-main' }, title,
          h('div', { class: 'req-brief-chips' }, ...briefChips(data), making ? h('span', { class: 'badge running', text: 'Refreshing' }) : null)),
        h('div', { class: 'req-head-tools' }, exportMenu(), moreMenu(data))),
      failed ? h('p', { class: 'form-msg err req-brief-refresh-failed', role: 'status' }, `The last refresh failed: ${failed} `,
        refreshButton(data, 'Refresh', 'brief-refresh-again')) : null);
  }

  /** "Made from <branch @ sha> · <age> ago" (a workspace: its number of projects), the cost, the features using it,
   *  and for a workspace seeded from its map, when the map was scanned. */
  function briefChips(data) {
    const b = data.brief;
    const a = age(b.madeAt);
    const when = a === 'today' || a === 'yesterday' ? a : a ? `${a} ago` : '';
    const srcs = (b.sources || []).filter((x) => x && typeof x.sha === 'string' && x.sha);
    let from;
    if (briefShown.scopeType === 'workspace' && srcs.length) from = [`Made from ${plural(srcs.length, 'project')}`];
    else if (srcs.length) from = ['Made from ', h('code', { text: `${srcs[0].branch ? `${srcs[0].branch} @ ` : ''}${srcs[0].sha.slice(0, 7)}` })];
    else from = ['Made'];
    const used = (data.usedBy || []).length;
    const docs = docsOf(data).length;
    const seed = b.seed && b.seed.kind === 'workspace-map' ? b.seed : null;
    // the cost of the make that made it ("cost unknown" for a harness that reports none); a brief with no booked make cost
    // (an old one, a mock make) says what it cost in all, as before
    const madeCost = b.madeCostKind ? costWord(b.madeCostKind, b.madeCostUsd) : usd(b.costUsd);
    return [
      h('span', { class: 'chip' }, ...from, when ? (srcs.length ? ` · ${when}` : ` ${when}`) : ''),
      h('span', { class: 'chip', text: data.madeWith && data.madeWith.model ? `${data.madeWith.label || data.madeWith.model} on ${engineLabel(data.madeWith.engine)}${madeCost ? ` · ${madeCost}` : ''}` : usd(b.costUsd) }),
      h('span', { class: 'chip', text: `Used by ${plural(used, 'feature')}` }),
      docs ? h('span', { class: 'chip', text: plural(docs, 'document') }) : null,
      seed ? h('span', { class: 'chip', text: `Built from the workspace map${seed.scannedAt ? `, scanned ${String(seed.scannedAt).slice(0, 10)}` : ''}` }) : null,
    ];
  }

  /** Refresh asks who makes it first (starting from what made the brief last); without the models it refreshes at once, as before. */
  async function openRefresh(trigger) {
    if (creating || !briefShown) return;
    closeDialog(false);
    const gen = dialogGen();
    const s = briefShown;
    // a Refresh button is off while the models are asked for (no second press); the dialog or the post then takes over
    const pressed = trigger && trigger.hasAttribute && trigger.hasAttribute('data-brief-go') ? trigger : null;
    if (pressed) pressed.disabled = true;
    const catalog = briefCatalog || await loadCatalog();
    if (pressed && pressed.isConnected) pressed.disabled = false;
    if (dialogGen() !== gen || !briefShown || scopeId(briefShown) !== scopeId(s)) return;
    const data = briefData;
    const bd = data && data.briefDefault && data.briefDefault.choice && data.briefDefault.choice.model ? data.briefDefault.choice : null;
    if (!catalog || !bd) { createBrief(); return; }   // the models are not there: refresh at once, as before
    briefCatalog = catalog;
    const mw = data.madeWith && data.madeWith.model ? data.madeWith : null;
    const t = data.target || {};
    const dlg = briefRefreshDialog(document, { catalog, choice: mw ? { engine: mw.engine, model: mw.model, effort: null } : bd, defaultChoice: bd, madeWith: mw,
      branch: s.scopeType === 'project' ? t.branch || null : null, workspace: s.scopeType === 'workspace', fetchEstimate: estimateFor('brief'),
      onCancel: () => closeDialog(true),
      onSave: (c) => { closeDialog(true); createBrief(c); } });
    openModal(dlg.card, { trigger, first: dlg.first });
  }

  const estimateText = (data) => (data.estimate && typeof data.estimate.costUsd === 'number' ? ` · about ${usd(data.estimate.costUsd)}` : '');
  /** A Refresh button (the notice's, the failed refresh's): the same POST as Create, disabled while the brief is made. */
  function refreshButton(data, label, key) {
    const making = !!(data.brief && data.brief.status === 'making');
    // a refresh checks out the code again: hidden while git is missing (git-gate.mjs)
    return h('button', { type: 'button', class: 'btn btn-sm', 'data-ui': key, 'data-brief-go': true, 'data-needs-git': true, disabled: creating || making,
      onclick: (e) => { void openRefresh(e.currentTarget); } }, label);
  }

  function exportMenu() {
    const s = briefShown;
    const copy = () => act(async () => {
      const res = await fetch(`${briefApi(s)}/markdown`);
      if (!res.ok) throw new Error(`Could not copy the Markdown (HTTP ${res.status}).`);
      await navigator.clipboard.writeText(await res.text());
      say('Copied as Markdown.', 'ok');
    });
    return menu('brief-export', h('button', { type: 'button', class: 'btn btn-sm', 'data-ui': 'brief-export' }, 'Export', sharedIcon(document, 'chevron-down', 14)), [
      menuItem('Copy Markdown', copy, { ui: 'mi-brief-copy' }),
      h('a', { role: 'menuitem', class: 'menu-item req-menu-item', 'data-ui': 'mi-brief-download', href: `${briefApi(s)}/markdown?download=1`, download: '' }, 'Download .md'),
    ]);
  }

  // ⋯: Refresh the brief and Delete the brief, whose confirmation names the features using it.
  function moreMenu(data) {
    const s = briefShown;
    const making = data.brief.status === 'making';
    const refresh = menuItem(`Refresh the brief${estimateText(data)}`, () => { void openRefresh(host.querySelector('[data-ui="brief-more"]')); }, { disabled: creating || making, ui: 'mi-brief-refresh' });
    refresh.setAttribute('data-brief-go', '');
    refresh.dataset.needsGit = '';   // a refresh checks out the code again: hidden while git is missing (git-gate.mjs)
    const del = () => act(async () => {
      const ids = ((briefData && briefData.usedBy) || []).map((u) => u && (u.id || (u.seq != null ? `FEAT-${u.seq}` : null))).filter(Boolean);
      const who = !ids.length ? 'No feature uses this brief yet.'
        : ids.length === 1 ? `${ids[0]} uses this brief; it goes back to doing its own code look when asked.`
          : `${andList(ids)} use this brief; they go back to doing their own code look when asked.`;
      // the brief's documents go with it
      const nDocs = docsOf(briefData).length;
      const docsWord = nDocs === 1 ? ' Its 1 document is deleted too.' : nDocs ? ` Its ${nDocs} documents are deleted too.` : '';
      if (!window.confirm(`Delete the brief? ${who}${docsWord}`)) return;
      briefEditing = null; briefEditVal = null; notesEditing = false;
      const data = await api('DELETE', briefApi(s));
      briefFocusNext = 'brief-create';
      paintAnswer(s, data);
      say('The brief is deleted.', 'ok');
    });
    return menu('brief-more', h('button', { type: 'button', class: 'req-ico', 'aria-label': 'More actions', title: 'More actions', 'data-ui': 'brief-more' },
      icon(ICONS.dots, { size: 18, fill: 'currentColor', stroke: 'none' })), [
      refresh,
      menuItem('Delete the brief', del, { disabled: making, ui: 'mi-brief-delete' }),
    ]);
  }

  // The newest commits the staleness check reads files of (`commitFilesSince … -n 2000`).
  const STALE_SCAN = 2000;
  /** "A", "A and B", "A, B and C", each bold. */
  const boldList = (xs) => xs.flatMap((x, i) => [i === 0 ? null : i === xs.length - 1 ? ' and ' : ', ', h('b', { text: x })]).filter(Boolean);
  const STALE_REASON = Object.freeze({
    missing: (branch, ws) => [ws ? "a project's folder is missing." : "the project's folder is missing."],
    removed: () => ['none of the projects it was made from is in the workspace any more.'],
    'branch-gone': (branch) => (branch ? ['the branch ', h('code', { text: branch }), ' no longer exists.'] : ['its branch no longer exists.']),
    rewritten: (branch) => (branch ? ['the commit this brief was made from is no longer on ', h('code', { text: branch }), '.']
      : ['the commit this brief was made from is no longer on its branch.']),
    slow: () => ['checking took too long; reload to try again.'],
  });

  /**
   * The code moved on since this brief: the commits since, the areas they change, and one Refresh;
   * or, when that cannot be told, why. None when nothing moved on, when the areas were not checked, or
   * when the product owner owns What exists today.
   */
  function staleNotice(data) {
    const b = data.brief;
    const st = data.staleness;
    if (!st || typeof st !== 'object' || (b.edited && b.edited.areas)) return null;
    const ws = briefShown.scopeType === 'workspace';
    const unknown = ws && Array.isArray(st.unknown) ? st.unknown.filter(Boolean) : [];
    const added = ws && Array.isArray(st.added) ? st.added.filter(Boolean) : [];
    const members = [
      unknown.length ? h('p', { class: 'req-brief-stale-unknown', text: `Not checked: ${andList(unknown)}.` }) : null,
      added.length ? h('p', { class: 'req-brief-stale-added', text: `${andList(added)} joined after this brief; refresh to include them.` }) : null,
    ];
    // Nothing moved on: a workspace still says which members the brief does not cover, as a small note.
    const small = () => (unknown.length || added.length ? h('div', { class: 'hint req-brief-members', role: 'note' }, ...members,
      added.length ? h('div', { class: 'req-actions' }, refreshButton(data, `Refresh${estimateText(data)}`, 'brief-refresh')) : null) : null);
    // Without git nothing is known about the code (routes.mjs answers reason 'no-git'): a quiet note, not the amber box.
    if (st.known === false && st.reason === 'no-git') {
      return h('p', { class: 'hint req-brief-nogit', role: 'note', text: `Worca cannot check this brief against the code: ${GIT_MISSING_TEXT}.` });
    }
    let says;
    if (st.known === true) {
      const n = Number(st.commits) || 0;
      if (n <= 0 || st.checked === false) return small();
      const m = Number(st.touching) || 0;
      const areas = Array.isArray(st.areas) ? st.areas.filter((x) => typeof x === 'string' && x) : [];
      const src = (Array.isArray(st.sources) && st.sources[0]) || (b.sources || [])[0] || {};
      const sha = typeof src.sha === 'string' ? src.sha.slice(0, 7) : '';
      const where = ws ? [' in its projects since this brief']
        : [...(src.branch ? [' on ', h('code', { text: src.branch })] : []), ...(sha ? [' since ', h('code', { text: sha })] : [' since this brief'])];
      // partial: the file scan read only the newest STALE_SCAN commits, so the area count is of those, and says so
      const partial = !!st.partial && n > STALE_SCAN;
      const of = partial ? `; of the newest ${STALE_SCAN}, ` : '; ';
      const some = partial ? `${m}` : `${m} of them`;
      const what = m <= 0 ? [`${of}${partial ? 'none' : 'none of them'} change areas the brief describes.`]
        : areas.length ? [`${of}${some} ${m === 1 ? 'changes' : 'change'} areas the brief describes: `, ...boldList(areas), '.']
          : [`${of}${some} ${m === 1 ? 'changes' : 'change'} areas the brief describes.`];
      says = [partial ? `More than ${STALE_SCAN} commits` : plural(n, 'commit'), ...where, ...what, ' Interviews still use the brief as it is.'];
    } else if (st.known === false) {
      const branch = st.branch || ((Array.isArray(st.sources) ? st.sources : []).find((x) => x && x.known === false && x.branch) || {}).branch || null;
      const why = STALE_REASON[st.reason];
      says = why ? ['Worca cannot tell how far the code moved on: ', ...why(branch, ws)] : ['Worca cannot tell how far the code moved on.'];
    } else return small();
    return h('section', { class: 'req-changed req-brief-stale', 'aria-label': 'The brief is behind the code' },
      icon(ICONS.warn, { size: 18 }),
      h('div', { class: 'req-changed-body' },
        h('b', { text: st.known === false ? 'Worca cannot check this brief against the code' : 'The code moved on since this brief' }),
        h('p', { class: 'req-brief-stale-text' }, ...says),
        ...members,
        h('div', { class: 'req-actions' }, refreshButton(data, `Refresh${estimateText(data)}`, 'brief-refresh'))));
  }

  // A made brief's documents (a page from before documents has none), and a brief item's source as
  // "(from <name>)" after its text.
  const docsOf = (data) => (data && Array.isArray(data.documents) ? data.documents : []);
  const fromHint = (x) => (x && typeof x.source === 'string' && x.source ? h('span', { class: 'hint req-brief-src', text: ` (from ${x.source})` }) : null);

  /** One section's body as read: the product text, users with the name bold, terms as a grid, areas as rows. */
  function briefSectionBody(key, value) {
    const none = () => h('p', { class: 'hint', text: 'Not yet.' });
    if (key === 'product') return typeof value === 'string' && value.trim() ? h('p', { class: 'req-brief-product', text: value }) : none();
    const list = Array.isArray(value) ? value.filter((x) => x && typeof x === 'object') : [];
    if (!list.length) return none();
    if (key === 'users') return h('ul', { class: 'req-brief-users' }, ...list.map((u) => h('li', {}, h('b', { text: u.name || '' }), u.can ? `: ${u.can}` : '', fromHint(u))));
    if (key === 'terms') return h('div', { class: 'req-brief-terms' }, ...list.flatMap((t) => [h('b', { text: t.term || '' }), h('span', {}, t.meaning || '', fromHint(t))]));
    return h('div', { class: 'req-brief-areas' }, ...list.map((a) => {
      const st = AREA_STATUS[a.status];
      return h('div', { class: 'req-brief-area' },
        h('span', {}, h('b', { text: areaLabel(a) || '' }), a.text ? ` · ${a.text}` : '', fromHint(a)),
        st ? ' ' : null, st ? h('span', { class: `badge ${st.cls}`, text: st.label }) : null);
    }));
  }

  // One section with its head (the pencil, "· edited by you", Let Worca rewrite this) and its body, or the inline
  // editor (its text form, Save / Cancel). Editable while a refresh runs.
  function briefSection(b, key, title) {
    const s = briefShown;
    const edited = !!(b.edited && b.edited[key]);
    const value = (b.sections || {})[key];
    const url = `${briefApi(s)}/sections/${key}`;
    let body;
    if (briefEditing === key) {
      const text = briefEditVal && briefEditVal.key === key ? briefEditVal.text : briefSectionText(key, value);
      const lines = text.split('\n').length;
      const ta = h('textarea', { rows: String(Math.min(14, Math.max(5, lines + 2))), 'aria-label': title, 'data-ui': 'brief-edit-text' });
      ta.value = text;
      const save = () => act(async () => {
        if (briefSaving) return;
        briefSaving = true;
        try {
          const out = await api('PUT', url, { value: ta.value });
          briefEditing = null; briefEditVal = null; briefFocusNext = `brief-edit-${key}`;
          paintAnswer(s, out);
        } finally { briefSaving = false; }
      });
      body = h('div', { class: 'req-edit' }, ta,
        BRIEF_FORMAT[key] ? h('p', { class: 'hint', text: BRIEF_FORMAT[key] }) : null,
        h('div', { class: 'req-actions' },
          h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { briefEditing = null; briefEditVal = null; briefFocusNext = `brief-edit-${key}`; redrawBrief(); } }, 'Cancel'),
          h('button', { type: 'button', class: 'btn btn-primary', onclick: save }, 'Save')));
    } else body = briefSectionBody(key, value);
    const rewrite = () => act(async () => { briefFocusNext = `brief-edit-${key}`; paintAnswer(s, await api('DELETE', `${url}/edited`)); });
    return h('section', { class: 'req-sect', 'data-section': key },
      h('div', { class: 'req-sect-head' },
        h('h4', {}, title, edited ? h('span', { class: 'req-edited', text: ' · edited by you' }) : null),
        edited ? h('button', { type: 'button', class: 'link-btn req-rewrite', 'aria-label': `Let Worca rewrite this: ${title}`, onclick: rewrite }, 'Let Worca rewrite this') : null,
        icoBtn('pencil', `Edit ${title}`, () => { briefEditing = key; briefEditVal = null; briefFocusNext = 'brief-edit-text'; redrawBrief(); },
          { cls: null, 'data-ui': `brief-edit-${key}` })),
      body);
  }

  const briefCard = (b) => h('section', { class: 'card req-brief-card', 'aria-label': 'The brief' }, ...BRIEF_SECTIONS.map(([key, title]) => briefSection(b, key, title)));

  /** The right column: How Worca uses it (with the features using the brief), Your notes for Worca, What Worca read. */
  function briefSide(data, name) {
    const b = data.brief;
    const used = (data.usedBy || []).filter((u) => u && u.seq != null);
    const featureLink = (u) => h('a', { class: 'req-brief-link', href: `#requirements/feature/${u.seq}`,
      onclick: (e) => { e.preventDefault(); route(`feature/${u.seq}`); } }, u.id || `FEAT-${u.seq}`);
    const notesBody = data.notes && typeof data.notes.body === 'string' ? data.notes.body : '';
    const notes = notesEditing
      ? notesCard(data, { onCancel: () => { notesEditing = false; notesDraft = null; briefFocusNext = 'notes-edit'; redrawBrief(); } })
      : h('details', { class: 'card req-brief-notes-read', open: briefFolds.notes },
        h('summary', {}, 'Your notes for Worca'),
        notesBody.trim() ? h('p', { text: notesBody }) : h('p', { class: 'hint', text: 'No notes yet.' }),
        h('button', { type: 'button', class: 'btn btn-sm', 'data-ui': 'notes-edit',
          onclick: () => { notesEditing = true; notesDraft = null; briefFocusNext = 'notes-body'; redrawBrief(); } }, 'Edit notes'));
    const files = Array.isArray(b.files) ? b.files.filter((p) => typeof p === 'string') : [];
    const reads = docsOf(data).length ? `Every interview round for ${name} reads the brief and these documents. ` : `Every interview round for ${name} reads it. `;
    return h('aside', { class: 'req-brief-side' },
      docsCard(data, name),
      h('section', { class: 'card req-brief-how', 'aria-label': 'How Worca uses it' },
        h('h3', { text: 'How Worca uses it' }),
        h('p', {}, `${reads}New features no longer need their own code look; `,
          h('b', { text: 'Look closer' }), ' on a feature adds one when the brief is not enough.'),
        used.length ? h('p', { class: 'req-brief-used' }, 'Used by ', ...used.flatMap((u, i) => [i ? ', ' : null, featureLink(u)])) : null),
      notes,
      h('details', { class: 'card req-brief-read', open: briefFolds.read, 'data-min-level': 'advanced' },   // as a look's files (docs/ui-levels.md)
        h('summary', {}, 'What Worca read', ' ', h('span', { class: 'hint req-brief-read-n', text: plural(files.length, 'file') })),
        files.length ? h('ul', { class: 'req-brief-files' }, ...files.map((p) => h('li', { text: p }))) : null));
  }

  return { briefLine, briefLink, paintBrief, redrawBrief, resetBrief,
    briefShown: () => briefShown, setBriefShown: (s) => { briefShown = s; }, setBriefFocus: (key) => { briefFocusNext = key; } };
}
