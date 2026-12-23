// ui/public/requirements/files-card.mjs — the Files card of a feature and the Documents card of a brief: a row per file with what Worca
// took from it, its ⋯ menu (edit, ask, replace, read again, remove), its send switch, and the source tag of a spec item.
import { icon as sharedIcon } from '../icons.mjs';
import { checkAttachment, REQ_ATTACH, reqLimits } from '../attach-files.mjs';
import { makeSwitch } from '../switch.mjs';
import { sizeLabel } from '../../../src/shared/format.mjs';
import {
  api, briefApi, cannotGo, encodeFile, h, icoBtn, icon, ICONS, isLocked, KIND_TITLE, linkOf, menuItem, nameTitle, privacyNote, READ_RANGE,
  refusalLine, scopeId, unsendable, usd, webHref,
} from './parts.mjs';

/** A stored row's label: a generic binary (octet-stream) is a "File", not a PDF. */
const rowTitle = (a) => (a.mime === 'application/octet-stream' ? KIND_TITLE.file : KIND_TITLE[a.kind] || 'Text');
/** The picks of the feature and brief pages, in requests of at most 100 MB each. */
export function uploadBatches(files) {
  const out = [];
  let cur = [];
  let n = 0;
  for (const f of files) {
    if (cur.length && n + f.size > REQ_ATTACH.maxRequestBytes) { out.push(cur); cur = []; n = 0; }
    cur.push(f);
    n += f.size;
  }
  if (cur.length) out.push(cur);
  return out;
}

/** The page gives `host`, `act(run)` (a refusal goes to the page's line), `say(text, cls)`, `errText(err)`,
 *  `repaint()` (fetched again), `redraw()` (painted again from what is there), `setFocusNext(ui)` (the control the next paint focuses),
 *  `starting()` (a start is under way), its dialog layer (`openModal`, `closeDialog`) and `menu`; for a brief's documents
 *  `briefShown()`, `redrawBrief()` and `setBriefFocus(ui)`. */
export function createFilesCard({ host, act, say, errText, repaint, redraw, setFocusNext, starting, openModal, closeDialog, menu, briefShown, redrawBrief, setBriefFocus }) {
  // Per file id its open editor text, ask text, Show all and history fold; per owner key
  // ('feature:<seq>') the last pick's refusals. The live nodes are kept across paints so they speak once (role=alert /
  // role=status): each file's Reading… badge and failed line, each owner's refusal line, and the card's status line.
  const fileUi = new Map();
  const fileMsgs = new Map();
  const fileMsgList = new Map();    // the same refusals, one per file, for the bold names
  const fileNodes = new Map();      // a file id → { badge, failed }
  const refusalEls = new Map();     // an owner key → its role=alert line
  const fileWas = new Map();        // a file id → its status at the last paint (what the status line says changed)
  const droppedKeys = new Set();    // owner keys whose refusal line says a dropped draft's file is being read
  const DROPPED_DRAFT = 'Worca is reading this file.';
  let filesLive = null;             // the Files card's sr-only role=status line

  /** Another feature's files, or another brief's: their ui state and live nodes start afresh. */
  function clearFiles() {
    for (const map of [fileUi, fileMsgs, fileMsgList, fileNodes, refusalEls, fileWas, droppedKeys]) map.clear();
    filesLive = null;
  }

  // a brief document's switch is "Send with every run": it speaks of runs and of interviews
  const cannotGoDoc = (name) => `${name} cannot go with runs: Worca could not open the stored file. Replace it, or leave it out.`;
  // the Files card's failed line for a tracker file whose download failed or was refused: the server's words
  const downloadSaid = (a) => (a.error.code === 'DOWNLOAD' ? `${String(a.error.message || '')} The interview lists it by name only.` : String(a.error.message || ''));

  const fu = (id) => { if (!fileUi.has(id)) fileUi.set(id, { all: false, edit: null, ask: null, asked: null, history: false }); return fileUi.get(id); };
  const hasTextOf = (a) => !!a.summary && (a.summaryEdited || a.status === 'done');
  const READ_REASON = Object.freeze({ TIMEOUT: 'it ran out of time', BAD_REPLY: 'its reply could not be read', INTERRUPTED: 'Worca restarted' });
  const reasonOf = (error) => READ_REASON[error && error.code] || String((error && error.message) || '').replace(/\.\s*$/, '');
  const CLAMP_CHARS = 240;   // three lines of the card
  const isClamped = (s) => s.length > CLAMP_CHARS || (s.match(/\n/g) || []).length >= 3;
  // At phone width the pencil is in the ⋯ menu (style.css): the focus goes back to whichever is shown.
  const narrow = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(max-width:600px)').matches;
  const editReturn = (a) => (narrow() ? `file-more-${a.id}` : `file-edit-${a.id}`);
  const fileNode = (id) => { if (!fileNodes.has(id)) fileNodes.set(id, { badge: null, failed: null }); return fileNodes.get(id); };

  /** A hidden file input; `onFiles` gets the picked files. */
  function filePicker(onFiles, { multiple = true } = {}) {
    const input = h('input', { type: 'file', hidden: true, multiple: multiple || null, tabindex: '-1', 'aria-hidden': 'true' });
    input.addEventListener('change', () => { const files = [...(input.files || [])]; input.value = ''; if (files.length) onFiles(files); });
    return input;
  }

  /** The page's early checks, the accepted files in requests of at most 100 MB, the refusals in the card's alert line.
   *  The focus goes back to Add files (`focusUi`) once the card is painted again; when the upload filled the card and
   *  Add files is disabled, to the card's heading (`fallbackUi`, tabindex=-1). `setFocus` names the field the owner's next
   *  paint focuses (the feature page's by default; the brief page passes its own). */
  async function uploadFiles({ url, key, existing, owner, rerender, focusUi = 'files-add', fallbackUi = 'files-head',
    setFocus = setFocusNext }, files) {
    const errors = [];
    const ok = [];
    const pending = existing.map((x) => ({ name: x.name, bytes: x.bytes }));
    for (const file of files) {
      const c = checkAttachment(file, { pending, limits: reqLimits({ owner }) });
      if (!c.ok) { errors.push(c.error); continue; }
      ok.push(file);
      pending.push({ name: file.name, bytes: file.size });
    }
    fileMsgs.set(key, errors.join(' '));
    fileMsgList.set(key, errors);
    setFocus(focusUi);
    if (!ok.length) { rerender(); return; }
    await act(async () => {
      try {
        for (const batch of uploadBatches(ok)) await api('POST', url, { attachments: await Promise.all(batch.map(encodeFile)) });
      } finally {
        setFocus(focusUi);
        await repaint();   // the batches already sent show, also when a later one is refused (the message comes after)
        const add = host.querySelector(`[data-ui="${focusUi}"]`);
        if (add && add.disabled) host.querySelector(`[data-ui="${fallbackUi}"]`)?.focus();
      }
    });
  }

  /** An owner's refusal line (role=alert), one node across paints: it speaks when a pick is refused, not on every repaint. */
  function refusalAlert(key) {
    let el = refusalEls.get(key);
    if (!el) { el = h('p', { class: 'req-file-refused', role: 'alert', hidden: true }); el.said = ''; refusalEls.set(key, el); }
    const msg = fileMsgs.get(key) || '';
    if (el.said !== msg) {
      el.said = msg;
      const list = fileMsgList.get(key) || (msg ? [msg] : []);
      el.replaceChildren(...list.flatMap((e, i) => (i ? [' ', refusalLine(e)] : [refusalLine(e)])));
      el.hidden = !msg;
    }
    return el;
  }

  function editBox(a, ctx) {
    const s = fu(a.id);
    const ta = h('textarea', { rows: '5', maxlength: '1500', 'aria-label': `What Worca took from ${a.name}`, 'data-ui': `file-edit-text-${a.id}` });
    ta.value = s.edit;
    ta.addEventListener('input', () => { s.edit = ta.value; });
    const cancel = () => { s.edit = null; ctx.focus(editReturn(a)); ctx.redraw(); };
    // Escape cancels, as Cancel does (the new-criterion field's grammar)
    ta.addEventListener('keydown', (e) => { if (e.key !== 'Escape') return; e.preventDefault(); e.stopPropagation(); cancel(); });
    return h('div', { class: 'req-edit req-file-edit' }, ta,
      h('div', { class: 'req-actions' },
        h('button', { type: 'button', class: 'btn btn-sm', onclick: cancel }, 'Cancel'),
        h('button', { type: 'button', class: 'btn btn-sm btn-primary', 'data-ui': `file-save-${a.id}`, disabled: ctx.locked,
          onclick: () => act(async () => { await api('PATCH', a.href, { summary: ta.value }); s.edit = null; ctx.focus(editReturn(a)); await repaint(); }) }, 'Save')));
  }
  const openEdit = (a, ctx) => { fu(a.id).edit = a.summary; ctx.focus(`file-edit-text-${a.id}`); ctx.redraw(); };

  // A replace whose new body could not be stored: only Replace mends it, so the server refuses Ask and Read again.
  const storeFailedOf = (a) => a.status === 'failed' && !!a.error && a.error.code === 'STORE_FAILED';
  const ASK_RANGE = '$0.05–0.15';   // an ask's cost before any read of that kind has been made
  const moreUi = (a) => `file-more-${a.id}`;
  const focusMore = (a) => { const el = host.querySelector(`[data-ui="${moreUi(a)}"]`); if (el) el.focus(); };

  /** The ⋯ of a file: Open · Edit what Worca took from it (the pencil at phone width) · Ask about this
   *  file… · Replace with a newer version… · Read again · Remove. Each state offers only what applies: nothing but Open
   *  and Remove while the file is read; Ask once it is read; Read again not on a version that could not be stored. The
   *  page's lock disables all but Open. `replace` is the row's file picker (also behind a stored-version failure's button).
   *  A tracker file without its body (downloading, or a failed or refused download) has no Open and no Read again. */
  function fileMenu(a, ctx, replace) {
    // an ask in progress waits like a read (one job per file); so does a download
    const reading = a.status === 'reading' || a.status === 'downloading' || !!a.asking;
    const absent = a.status === 'downloading' || (!!a.error && a.error.job === 'download');   // no body yet
    const stuck = storeFailedOf(a);
    const off = ctx.locked;
    const remove = menuItem('Remove', () => removeFile(a, ctx), { disabled: off, ui: `fmi-remove-${a.id}` });
    remove.classList.add('is-danger');
    const items = [
      absent ? null : h('a', { role: 'menuitem', class: 'menu-item req-menu-item', 'data-ui': `fmi-open-${a.id}`, href: a.href, target: '_blank', rel: 'noopener' }, 'Open'),
      hasTextOf(a) && !reading ? menuItem('Edit what Worca took from it', () => openEdit(a, ctx), { disabled: off, ui: `fmi-edit-${a.id}` }) : null,
      a.status === 'done' && !reading ? menuItem('Ask about this file…', () => openAsk(a, ctx), { disabled: off, ui: `fmi-ask-${a.id}` }) : null,
      reading ? null : menuItem('Replace with a newer version…', () => { focusMore(a); replace.click(); }, { disabled: off, ui: `fmi-replace-${a.id}` }),
      reading || stuck || absent ? null : menuItem('Read again', () => act(async () => {   // a missing body: Try again on its failed line
        if (a.summaryEdited && !window.confirm("Read again? Your text goes to the file's history.")) { focusMore(a); return; }
        await api('POST', `${a.href}/read-again`, {});
        ctx.focus(moreUi(a));
        await repaint();
      }), { disabled: off, ui: `fmi-again-${a.id}` }),
      h('div', { class: 'menu-sep', role: 'separator' }),
      remove,
    ];
    const wrap = menu(`file-${a.id}`, h('button', { type: 'button', class: 'req-ico req-file-more', 'aria-label': `More for ${a.name}`, title: `More for ${a.name}`, 'data-ui': moreUi(a) },
      icon(ICONS.dots, { size: 16, fill: 'currentColor', stroke: 'none' })), items);
    wrap.append(replace);
    return wrap;
  }

  /** Remove: asked first; the focus then goes to the next file, else the previous one, else Add files. */
  function removeFile(a, ctx) {
    return act(async () => {
      if (!window.confirm(`Remove ${a.name}? The file and what Worca took from it are deleted from Worca.`)) { focusMore(a); return; }
      const list = ctx.list || [];
      const i = list.findIndex((x) => x.id === a.id);
      const near = list[i + 1] || list[i - 1] || null;
      await api('DELETE', a.href);
      const to = near ? `file-name-${near.id}` : ctx.addUi || 'files-add';
      ctx.focus(to);
      await repaint();
      const el = host.querySelector(`[data-ui="${to}"]`);
      if (!el || el.disabled) host.querySelector(`[data-ui="${ctx.headUi || 'files-head'}"]`)?.focus();
    });
  }

  const openAsk = (a, ctx) => {
    const s = fu(a.id);
    s.ask = s.ask ?? '';
    const n = fileNode(a.id);
    if (n.askMsg) n.askMsg.textContent = '';
    ctx.focus(`file-ask-text-${a.id}`);
    ctx.redraw();
  };
  /** Ask about this file…: a panel under the file; the question is 1–200 characters. A refusal (the
   *  budget, one question at a time) shows in the panel's own alert line, which is one node across paints. */
  function askPanel(a, ctx) {
    const s = fu(a.id);
    const n = fileNode(a.id);
    if (!n.askMsg) n.askMsg = h('p', { class: 'req-file-failed req-file-askmsg', role: 'alert' });
    const id = `req-ask-${a.id}`;
    const input = h('input', { type: 'text', id, maxlength: '200', autocomplete: 'off', 'data-ui': `file-ask-text-${a.id}` });
    input.value = s.ask || '';
    // in flight: on the file's ui state (not this paint's panel), so a live repaint mid-request does not re-enable Ask
    const go = h('button', { type: 'button', class: 'btn btn-primary btn-sm', 'data-ui': `file-ask-go-${a.id}` }, 'Ask');
    const sync = () => { go.disabled = ctx.locked || !!s.askBusy || !input.value.trim(); };
    const close = () => { s.ask = null; n.askMsg.textContent = ''; ctx.focus(moreUi(a)); ctx.redraw(); };
    const send = async () => {
      const q = input.value.trim();
      if (s.askBusy || !q || ctx.locked) return;
      s.askBusy = true; sync(); n.askMsg.textContent = '';
      try {
        await api('POST', `${a.href}/ask`, { question: q });
        s.ask = null;
        s.asked = q;
        ctx.focus(moreUi(a));
        await repaint();
      } catch (err) {
        n.askMsg.textContent = errText(err);
      } finally {
        s.askBusy = false;
        // the panel on screen now (a repaint may have replaced this one)
        const now = host.querySelector(`[data-ui="file-ask-go-${a.id}"]`);
        const field = host.querySelector(`[data-ui="file-ask-text-${a.id}"]`);
        if (now && field) now.disabled = ctx.locked || !field.value.trim();
      }
    };
    input.addEventListener('input', () => { s.ask = input.value; sync(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); void send(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    });
    go.addEventListener('click', () => { void send(); });
    sync();
    return h('div', { class: 'req-file-askpanel' },
      h('label', { for: id, text: 'What should Worca look for?' }), input,
      h('div', { class: 'req-file-askfoot' },
        h('span', { class: 'hint', text: `One more read of this file · about ${typeof a.estimateUsd === 'number' ? usd(a.estimateUsd) : ASK_RANGE}` }),
        h('button', { type: 'button', class: 'btn btn-sm', onclick: close }, 'Cancel'), go),
      n.askMsg);
  }

  /** Replace with a newer version…: the page's early checks of the new file (a refusal goes to the card's
   *  alert line), then the dialog; the choice between Worca's text and the person's only when the summary was edited; the server's refusals in it. */
  function openReplace(a, ctx, file) {
    const c = checkAttachment(file, { pending: [], limits: reqLimits({ owner: ctx.doc ? 'brief' : 'feature' }) });
    if (!c.ok) { if (ctx.refuse) ctx.refuse(c.error); else say(c.error, 'err'); focusMore(a); return; }
    if (ctx.refuse) ctx.refuse('');
    closeDialog(false);
    const est = typeof a.estimateUsd === 'number' && a.kind === c.attKind ? usd(a.estimateUsd) : READ_RANGE;
    const on = ctx.doc ? !!a.sendWithEveryRun : !!a.sendWithRun;
    let keep = false;
    let busy = false;
    const radio = (value, label, checked, more = null) => {
      const r = h('input', { type: 'radio', name: 'req-replace-keep', value, checked: checked || null, 'data-ui': `replace-${value}` });
      r.addEventListener('change', () => { keep = value === 'keep'; });
      return h('label', { class: 'req-replace-opt' }, r, h('span', {}, label, more ? h('span', { class: 'hint', text: ` ${more}` }) : null));
    };
    const choice = a.summaryEdited ? h('fieldset', { class: 'req-replace-choice' }, h('legend', { text: 'You edited what Worca took from the old file' }),
      radio('rewrite', 'Let Worca write it again from the new file', true, "(your text is kept in the file's history)"), radio('keep', 'Keep my text', false)) : null;
    const msg = h('p', { class: 'form-msg err req-dlg-msg', role: 'alert' });
    const go = h('button', { type: 'button', class: 'btn btn-primary', 'data-ui': 'replace-go' }, 'Replace');
    go.addEventListener('click', async () => {
      if (busy) return;
      busy = true; go.disabled = true; msg.textContent = '';
      try {
        await api('POST', `${a.href}/replace`, { attachments: [await encodeFile(file)], keepSummary: keep });
        closeDialog(true);
        await repaint();
      } catch (err) {
        msg.textContent = errText(err);
      } finally { busy = false; go.disabled = false; }
    });
    const card = h('section', { class: 'card req-dialog req-replace', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'req-dlg-title', 'aria-describedby': 'req-dlg-desc' },
      h('h2', { id: 'req-dlg-title', text: `Replace ${a.name}` }),
      h('p', { class: 'req-dlg-lead req-replace-lead', id: 'req-dlg-desc' }, 'New file: ', h('b', { text: file.name }),
        ` · ${nameTitle(file.name)} · ${sizeLabel(file.size)}. Worca reads it again (about ${est}); ${ctx.doc ? '“Send with every run”' : '“Send with the run”'} stays ${on ? 'on' : 'off'}.`),
      choice,
      h('p', { class: 'hint req-replace-hint', text: ctx.doc ? "Interviews use the new version right away; the brief's sections change only when you Refresh it."
        : 'The next round uses the new version. A Ready feature gets one short follow-up round; after the start it counts as a change since the start.' }),
      msg,
      h('div', { class: 'req-dlg-btns' }, h('button', { type: 'button', class: 'btn', onclick: () => { if (!busy) closeDialog(true); } }, 'Cancel'), go));
    openModal(card, { kind: choice ? 'form' : 'decision', trigger: host.querySelector(`[data-ui="${moreUi(a)}"]`), first: choice ? choice.querySelector('input:checked') : go, canClose: () => !busy });
  }

  /** An item's source as a tag after its text: a link to the file while a feature file or brief document of that name
   *  exists (case-insensitive), plain text once none does. */
  function srcTag(f, source) {
    if (!source) return null;
    // a criterion from the feature's own ticket links to it (the tag names the key; a key is not a file name). The link
    // goes through the page's webHref guard, as exportChip; a URL it refuses leaves the plain tag below.
    const l = linkOf(f);
    const ticketHref = l ? webHref(l.url) : null;
    if (ticketHref && String(source).toUpperCase() === String(l.key).toUpperCase()) {
      return h('a', { class: 'req-src-tag req-src-ticket', href: ticketHref, target: '_blank', rel: 'noopener',
        'aria-label': `${l.key}, opens the ticket in ${l.tracker || 'the tracker'} in a new tab` }, l.key, sharedIcon(document, 'external', 11));
    }
    const k = String(source).toLowerCase();
    const all = [...(f.attachments || []), ...(f.briefDocuments || [])].filter(Boolean);
    const same = (name) => String(name || '').toLowerCase() === k;
    // a file replaced by a newer version under another name still counts: its history keeps the earlier name
    const file = all.find((x) => same(x.name)) || all.find((x) => (x.history || []).some((e) => e && e.reason === 'replaced' && same(e.name)));
    const kids = [icon(ICONS.clip, { size: 11 }), h('span', { class: 'sr-only', text: 'from ' }), String(source)];
    return file && file.href ? h('a', { class: 'req-src-tag', href: file.href, target: '_blank', rel: 'noopener' }, ...kids)
      : h('span', { class: 'req-src-tag' }, ...kids);
  }

  /** The Reading… badge (role=status), one node per file while it is read. */
  function readingBadge(a) {
    const n = fileNode(a.id);
    if (!n.badge) n.badge = h('span', { class: 'badge blue', role: 'status', text: 'Reading…' });
    return n.badge;
  }
  /** The Downloading… badge (role=status), one node per file while its body is on its way from the tracker. */
  function downloadingBadge(a) {
    const n = fileNode(a.id);
    if (!n.dl) n.dl = h('span', { class: 'badge blue', role: 'status', text: 'Downloading…' });
    return n.dl;
  }
  /** The Asking… badge (role=status), the same pattern: one node per file while a question about it is answered. */
  function askingBadge(a) {
    const n = fileNode(a.id);
    if (!n.asking) n.asking = h('span', { class: 'badge blue', role: 'status', text: 'Asking…' });
    return n.asking;
  }
  /** The failed line (role=alert) with Try again, one node per failure: a repaint updates it in place and says nothing. */
  function failedLine(a, ctx, replace) {
    const n = fileNode(a.id);
    if (!n.failed) {
      const words = h('span', { class: 'req-file-failed-text' });
      const btn = h('button', { type: 'button', class: 'btn btn-sm', 'data-ui': `file-retry-${a.id}` }, 'Try again');
      btn.addEventListener('click', () => n.failed.run());
      n.failed = { p: h('p', { class: 'req-file-failed', role: 'alert' }, words, ' ', btn), words, btn, run: () => {} };
    }
    // A version that could not be stored: the server's words, and Replace, which mends it (Read again is refused).
    const stuck = storeFailedOf(a);
    const dl = !!a.error && a.error.job === 'download';   // a tracker file that could not be got, or used
    const skipped = !!a.error && a.error.code === 'SKIPPED_ENGINE';   // this harness cannot take the file; Claude can (grey, not an alert)
    const said = stuck || skipped ? String(a.error.message || '')
      : dl ? downloadSaid(a)
        : `Worca could not read this file${reasonOf(a.error) ? `: ${reasonOf(a.error)}` : ''}. ${ctx.doc ? 'Interviews list' : 'The interview lists'} it by name only.`;
    if (n.failed.words.textContent !== said) n.failed.words.textContent = said;
    n.failed.p.classList.toggle('req-file-skipped', skipped);
    if (skipped) n.failed.p.removeAttribute('role'); else n.failed.p.setAttribute('role', 'alert');
    const label = stuck ? 'Replace with a newer version…' : skipped ? 'Read again' : 'Try again';
    if (n.failed.btn.textContent !== label) n.failed.btn.textContent = label;
    n.failed.btn.hidden = dl && a.error.code === 'REFUSED';   // the same file would be refused again: Remove is in the ⋯ menu
    n.failed.btn.setAttribute('data-ui', `${stuck ? 'file-replace' : 'file-retry'}-${a.id}`);
    n.failed.btn.disabled = ctx.locked;
    n.failed.run = stuck ? () => replace.click()
      : () => {
        if (n.failed.posting) return;   // one post per press
        n.failed.posting = true;
        act(async () => { await api('POST', `${a.href}/read-again`, {}); ctx.focus(`file-name-${a.id}`); await repaint(); })
          .finally(() => { if (n.failed) n.failed.posting = false; });
      };
    return n.failed.p;
  }
  /** A failed ask: one role=alert node per failure, so a repaint does not say it again. */
  function askFailedLine(a) {
    const n = fileNode(a.id);
    const e = a.error && a.error.job === 'ask' && a.status !== 'failed' ? a.error : null;
    if (!e) { n.askFailed = null; return null; }
    const said = `Worca could not answer “${e.question || ''}”${reasonOf(e) ? `: ${reasonOf(e)}` : ''}.`;
    const key = `${e.question}|${e.at || ''}`;
    if (!n.askFailed || n.askFailed.key !== key) n.askFailed = { key, p: h('p', { class: 'req-file-failed req-file-ask-failed', role: 'alert' }) };
    if (n.askFailed.p.textContent !== said) n.askFailed.p.textContent = said;
    return n.askFailed.p;
  }

  /** One file of the Files card or of the Documents card. The switch shows in every state but Reading:
   *  a file Worca could not read, or that the budget stopped, may still go to the run. Names and summaries are text only.
   *  A tracker file without its body yet (downloading, or a download that failed or was refused) has
   *  no switch, no Open, no Read again and no link on its name (its href would answer 404). */
  function fileRow(a, ctx) {
    const s = fu(a.id);
    const reading = a.status === 'reading';
    const downloading = a.status === 'downloading';   // its body is on its way
    const waiting = reading || downloading;
    const absent = downloading || (!!a.error && a.error.job === 'download');   // no body yet (downloading, or a download that failed or was refused)
    const hasText = hasTextOf(a);
    const n = fileNode(a.id);
    if (!reading) n.badge = null;
    if (!downloading) n.dl = null;
    const asking = !waiting && !!a.asking;   // an ask in progress: the answer's frame clears it
    if (!asking) n.asking = null;
    if (a.status !== 'failed') n.failed = null;   // a later failure is a new alert
    if (s.ask != null && (a.status !== 'done' || asking)) {   // Ask is for a read file; the lock only disables it
      if (document.activeElement && document.activeElement.getAttribute('data-ui') === `file-ask-text-${a.id}`) ctx.focus(moreUi(a));
      s.ask = null;
    }
    const replace = filePicker((files) => openReplace(a, ctx, files[0]), { multiple: false });
    const sendKey = ctx.doc ? 'sendWithEveryRun' : 'sendWithRun';
    const usesIt = ctx.doc ? 'Interviews use it once it is read.' : 'The next round uses it.';
    const meta = [`${rowTitle(a)} · ${sizeLabel(a.bytes)}`, a.from ? `from ${a.from.key}` : null,
      a.costUsd > 0 ? `read for ${usd(a.costUsd)}` : null].filter(Boolean).join(' · ');
    const top = h('div', { class: 'req-file-top' },
      // no body yet: the name is text, with the same data-ui and a tabindex, so ctx.focus('file-name-…') still lands
      absent ? h('span', { class: 'req-file-name', 'data-ui': `file-name-${a.id}`, tabindex: '-1', text: a.name })
        : h('a', { class: 'req-file-name', href: a.href, target: '_blank', rel: 'noopener', 'data-ui': `file-name-${a.id}`, text: a.name }),
      h('span', { class: 'hint req-file-meta', text: meta }),
      h('span', { class: 'req-file-gap' }),
      downloading ? downloadingBadge(a) : reading ? readingBadge(a) : null,
      asking ? askingBadge(a) : null,
      a.status === 'unread-budget' ? h('span', { class: 'badge amber', text: 'Not read yet' }) : null,
      hasText && !waiting && !asking ? icoBtn('pencil', `Edit what Worca took from ${a.name}`, () => openEdit(a, ctx),
        { cls: 'req-file-pencil', disabled: ctx.locked, 'data-ui': `file-edit-${a.id}` }) : null,
      fileMenu(a, ctx, replace));
    const est = typeof a.estimateUsd === 'number' ? ` (about ${usd(a.estimateUsd)})` : '';
    const state = downloading
      ? h('p', { class: 'hint req-file-state', text: `Worca is getting it from ${a.from ? a.from.key : 'the tracker'}. Then it reads it${est}.` })
      : reading
        ? h('p', { class: 'hint req-file-state', text: `${a.fetched && a.from ? `Downloaded from ${a.from.key}. ` : ''}Worca is reading it${est}. ${usesIt}` })
        : a.status === 'failed' ? failedLine(a, ctx, replace)
          : a.status === 'unread-budget'
            ? h('p', { class: 'hint req-file-state', text: `The Requirements budget is used up for this ${ctx.period === 'weekly' ? 'week' : 'month'}. Worca reads it when the budget allows; until then ${ctx.doc ? 'interviews list' : 'the interview lists'} it by name only.` })
            : asking ? h('p', { class: 'hint req-file-state req-file-asking', text: `Worca is looking for: “${a.asking}”…` }) : null;
    if (s.edit != null && (!hasText || reading)) {
      // The text went away under the open editor (read again, replaced): the draft cannot be saved, and the card says why.
      // The editor had the focus: it goes to the file's ⋯, which every state has.
      const typing = document.activeElement && document.activeElement.getAttribute('data-ui') === `file-edit-text-${a.id}`;
      s.edit = null;
      // only a file that is being read says so; one that went straight to failed has its own alert
      if (reading && ctx.dropped) ctx.dropped();
      if (typing) ctx.focus(`file-more-${a.id}`);
    }
    const clamp = hasText && !s.all && isClamped(a.summary);
    const took = s.edit != null ? editBox(a, ctx) : hasText ? [
      h('p', { class: 'req-file-cap' }, 'What Worca took from it', a.summaryEdited ? h('span', { class: 'req-edited', text: ' · edited by you' }) : null),
      h('p', { class: `req-file-took${clamp ? ' req-clamp' : ''}`, 'data-ui': `file-took-${a.id}`, tabindex: '-1', text: a.summary }),
      clamp ? h('button', { type: 'button', class: 'link-btn req-file-all', 'data-ui': `file-all-${a.id}`,
        onclick: () => { s.all = true; ctx.focus(`file-took-${a.id}`); ctx.redraw(); } }, 'Show all') : null,
    ] : null;
    // The answers under the summary, newest first, each labelled with its question; the one just asked on this page says
    // it was added (the card's status line says it once).
    const newest = [...(a.asks || [])].reverse();
    const asks = newest.length ? h('div', { class: 'req-file-asks' }, ...newest.map((q, i) => {
      const added = i === 0 && s.asked != null && q.question === s.asked;
      return h('div', { class: 'req-file-ask' },
        h('p', { class: `req-file-q${added ? ' req-file-added' : ''}`, text: added ? `Added to what Worca took from it · Q: ${q.question}` : `Q: ${q.question}` }),
        ' ', h('p', { class: 'req-file-a', text: q.answer }));
    })) : null;
    let history = null;
    if ((a.history || []).length) {
      history = h('details', { class: 'req-file-history', 'data-min-level': 'advanced', open: s.history },   // as a look's files (docs/ui-levels.md)
        h('summary', {}, `Earlier text (${a.history.length})`),
        h('ol', {}, ...a.history.map((x) => h('li', {}, h('span', { class: 'hint', text: `${String(x.at || '').slice(0, 10)} · ${x.name}` }), ' ', h('p', { text: x.summary })))));
      history.addEventListener('toggle', () => { s.history = history.open; });
    }
    let send = null;
    if (!reading && !absent) {   // a file without its body has nothing to send (and "could not open the stored file" would mislead)
      const sw = makeSwitch(document, { label: ctx.doc ? 'Send with every run' : 'Send with the run',
        ariaLabel: ctx.doc ? `Send ${a.name} with every run` : `Send ${a.name} with the run`, checked: !!a[sendKey], data: { ui: `file-send-${a.id}` } });
      // a file Start would refuse (sendable: false) can be switched off, not on, as its Files for the run chip
      const stuck = unsendable(a);
      sw.input.disabled = ctx.locked || (stuck && !a[sendKey]);
      if (stuck) sw.input.setAttribute('aria-describedby', `req-file-why-${a.id}`);
      // the focused switch keeps the focus across the repaint (capture() reads its data-ui)
      sw.input.addEventListener('change', () => act(async () => { await api('PATCH', a.href, { [sendKey]: sw.input.checked }); await repaint(); }));
      send = h('div', { class: 'req-file-send' }, sw.row,
        ...((a.mentions || []).length ? [' ', h('span', { class: 'hint', text: `The spec mentions this file (${a.mentions.join(', ')}).` })] : []),
        stuck ? h('p', { class: 'hint req-file-unsendable', id: `req-file-why-${a.id}`, text: ctx.doc ? cannotGoDoc(a.name) : cannotGo(a.name) }) : null);
    }
    const ask = s.ask != null ? askPanel(a, ctx) : null;
    return h('div', { class: 'req-file', 'data-file': a.id }, top, state, took, ask, askFailedLine(a), asks, history, send);
  }

  /** What changed since the last paint, said once in the card's status line: a read that finished or that the budget stopped
   *  (a failed read has its own alert). */
  function filesStatus(list) {
    if (!filesLive) filesLive = h('p', { class: 'sr-only req-files-live', role: 'status' });
    const said = [];
    for (const a of list) {
      const was = fileWas.get(a.id);
      if (was === 'reading' && a.status === 'done') said.push(`Worca read ${a.name}.`);
      else if (was === 'reading' && a.status === 'unread-budget') said.push(`${a.name}: Not read yet.`);
      // an answer to a question asked on this page has come
      const s = fileUi.get(a.id);
      if (s && s.asked != null && s.saidAsked !== s.asked && (a.asks || []).some((q) => q.question === s.asked)) {
        s.saidAsked = s.asked;
        said.push(`Added to what Worca took from it · Q: ${s.asked}`);
      }
    }
    fileWas.clear();
    for (const a of list) fileWas.set(a.id, a.status);
    if (said.length) filesLive.textContent = said.join(' ');
    return filesLive;
  }

  /** The setup the Files card and the Documents card share: the rows' context, the card's message line
   *  (`dropped`, a draft the page had to drop while its file is read, said until no file is read any more; `refuse`, a
   *  Replace pick the early checks refused, said now), the picker that uploads, and the rows. */
  function fileCardCtx({ key, list, doc, locked, period, redraw: rerender, setFocus, url, owner, addUi, headUi }) {
    const say1 = (text) => { fileMsgs.set(key, text); fileMsgList.set(key, text ? [text] : []); };
    const ctx = { doc, locked, period, list, redraw: rerender, focus: setFocus, addUi, headUi,
      dropped: () => { say1(DROPPED_DRAFT); droppedKeys.add(key); },
      refuse: (text) => { droppedKeys.delete(key); say1(text); const el = refusalAlert(key); if (!el.isConnected) rerender(); } };
    for (const id of fileNodes.keys()) if (!list.some((a) => a.id === id)) fileNodes.delete(id);
    const input = filePicker((files) => {
      droppedKeys.delete(key);
      uploadFiles({ url, key, existing: list, owner, rerender, focusUi: addUi, fallbackUi: headUi, setFocus }, files);
    });
    const rows = list.map((a) => fileRow(a, ctx));   // before the message line: a row may put a line there
    if (droppedKeys.has(key) && !list.some((a) => a.status === 'reading')) { droppedKeys.delete(key); say1(''); }
    return { input, rows };
  }

  function filesCard(f) {
    if (!Array.isArray(f.attachments)) return null;   // a feature view from before files
    const list = f.attachments;
    const locked = isLocked(f) || starting();
    const key = `feature:${f.seq}`;
    const { input, rows } = fileCardCtx({ key, list, doc: false, locked, period: f.resetPeriod, redraw,
      setFocus: setFocusNext, url: `/api/requirements/${f.seq}/attachments`, owner: 'feature', addUi: 'files-add', headUi: 'files-head' });
    return h('section', { class: 'card req-files', 'aria-label': 'Files', 'data-ui': 'files-card' },
      h('div', { class: 'req-card-head req-files-head' },
        h('div', {}, h('h3', { text: `Files · ${list.length}`, tabindex: '-1', 'data-ui': 'files-head' }),
          h('p', { class: 'hint', text: 'Worca reads each one once and uses what it took from it in every round.' })),
        h('button', { type: 'button', class: 'btn btn-sm', 'data-ui': 'files-add', disabled: locked || list.length >= REQ_ATTACH.maxFiles, onclick: () => input.click() }, 'Add files'),
        input),
      privacyNote(f.interview),
      refusalAlert(key),
      filesStatus(list),
      list.length ? h('div', { class: 'req-files-list' }, ...rows)
        : h('p', { class: 'hint req-files-empty', text: 'No files yet. Add emails, a spec, screenshots or a mockup.' }));
  }

  /** The Documents card: a made brief's documents, used by every feature of its scope. The rows, ⋯ menu,
   *  editor, Ask, Replace and Remove are the Files card's (`ctx.doc` names the switch "Send with every run" and the replace
   *  hint); the routes are the documents' (each row's `href`). Allowed while a refresh runs, so never locked. A
   *  page from before documents (no `documents`) has no card. */
  function docsCard(data, name) {
    if (!Array.isArray(data.documents)) return null;
    const s = briefShown();
    const list = data.documents;
    const key = `brief:${scopeId(s)}`;
    const { input, rows } = fileCardCtx({ key, list, doc: true, locked: false, period: data.resetPeriod, redraw: redrawBrief,
      setFocus: setBriefFocus, url: `${briefApi(s)}/documents`, owner: 'brief', addUi: 'docs-add', headUi: 'docs-head' });
    return h('section', { class: 'card req-files req-docs', 'aria-label': 'Documents', 'data-ui': 'docs-card' },
      h('div', { class: 'req-card-head req-files-head' },
        h('div', {}, h('h3', { text: `Documents · ${list.length}`, tabindex: '-1', 'data-ui': 'docs-head' }),
          h('p', { class: 'hint', text: `Worca uses these for every feature in ${name}.` })),
        h('button', { type: 'button', class: 'btn btn-sm', 'data-ui': 'docs-add', disabled: list.length >= REQ_ATTACH.maxFiles, onclick: () => input.click() }, 'Add documents'),
        input),
      privacyNote(data.interview),
      refusalAlert(key),
      filesStatus(list),
      list.length ? h('div', { class: 'req-files-list' }, ...rows) : h('p', { class: 'hint req-files-empty', text: 'No documents yet.' }),
      h('p', { class: 'hint req-docs-foot', text: `Interviews use a new document right away. The brief's sections change only when you Refresh it. “Send with every run” adds the document to every run started from a ${name} feature; each start card lists it.` }));
  }

  return { srcTag, filesCard, docsCard, clearFiles };
}
