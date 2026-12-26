// ui/public/settings/memory-controllers.mjs — what stands behind each Memory list (global, a project's, a workspace's, a team's):
// load, edit, share and the conflict check. One set per app: `memoryHosts` says which list is on screen where.
import {
  collectEditor, collectSeedDecisions, formatWhen, MEMORY_NAME_HELP, memoryRoute, NO_HOST_HINT, parseSnapshotId, renderClashCompare,
  renderEditor, renderFileList, renderHealthCard, renderMemoryHistory, renderProposals, renderSeedReview, renderTeamCard, renderTeamNotes,
  seedableCount, seedSummary, teamLoadOf, teamLoadValue,
} from '../memory-view.mjs';
import { cardAlert, clearFieldErrors, fieldError, notify, withButton } from '../feedback.mjs';
import { defragSchedulePick } from '../scheduled-runs/schedule-words.mjs';
import { toggleMenu } from '../workflows/menu.mjs';
import { coalesce, COMMENT_POKE_MS, reportStatus, viewApi } from '../page-util.mjs';
import { pendingSaves } from '../pending-saves.mjs';
import { failedTitle } from '../action-errors.mjs';
import { gitReasonLine } from '../../../src/shared/error-text.mjs';

function memoryApiBase(scopeKey) { return scopeKey === 'global' ? '/api/memory/global' : `/api/memory/${scopeKey}`; }
// Instant feedback only: isValidMemoryName on the server is the authority (it also knows the Win32
// reserved stems), and both spell the rule with the SAME string.
const MEMORY_NAME_RE = /^[A-Za-z0-9._-]+$/;
const memoryNameOk = (n) => MEMORY_NAME_RE.test(n) && n !== '.' && n !== '..' && !n.startsWith('.') && !n.endsWith('.') && !/\.md$/i.test(n);
/** decodeURIComponent that never throws: a hand-typed hash can hold a truncated escape. */
export const safeDecode = (s) => { try { return decodeURIComponent(s); } catch { return String(s); } };

export function createMemoryControllers({ host: el, deps }) {
  const {
    state, MEMORY_DEFRAG_WORKFLOW_ID, histDetailParam, confirmModal, openNewScheduleDialog, pluginModal,
    pluginModalShows, closePluginModal, selectedProjectPath, ensureHistoryLoaded,
  } = deps;

  // ── Settings → Memory / the project page's Memory tab ──
  // One controller per mounted scope: the Settings tab owns `memoryTabCtl` (global); the project
  // page owns `projDetail.memCtl` for the open project ('projects/<key>'). Pure renderers live in
  // memory-view.mjs; this owns the endpoint calls and ONE delegated listener pair.
  let memoryTabCtl = null;
  /** A body-less request sends no content-type — the request shapes stay identical to every other fetch here. */
  function memoryApi(method, url, body) { return viewApi(method, url, body); }

  /** A run's name for Settings › Memory: from the loaded History rows; null until they are in. */
  function memoryRunInfo(pid) {
    const p = (deps.historyAll || []).find((x) => x && x.id === pid);
    return p ? { title: String(p.title || '').trim(), href: `#history/${histDetailParam(p)}` } : null;
  }
  const memoryHosts = new Set();   // live controllers' hosts, patched when History lands

  // Why: Made per controller, a file reopened during its Save shows the old text, and saving that undoes it.
  const saves = pendingSaves();   // the page is built anew on every visit, and a save outlives it
  function createMemoryController({ host, msgEl, scopeKey, hostProject = null, navigate = true }) {
    const base = memoryApiBase(scopeKey);
    const fileUrl = (name) => `${base}/files/${encodeURIComponent(name)}`;
    memoryHosts.add(host);
    // `editor.loaded` is the text the editor was LOADED from — the dirty baseline. It has to survive
    // a frame refresh (a draft is not a baseline), or the next frame reads the editor as clean and
    // refetches over the unsaved text. `flash` carries a success message across the reload a write
    // triggers: load() clears the message as its first act, so say() before it would never be seen.
    const st = { report: null, selected: '', editor: null, isNew: false, snapshots: [], proposals: [], flash: null };
    // Request token: a frame poke, a save and a route change can all be in flight at once, and the
    // LAST one issued must win however the responses land.
    let seq = 0;
    let frameOwed = false;
    // A result is a toast (reportStatus); load()'s failure and the frame conflict stay inline.
    const say = (text, kind) => reportStatus(msgEl, 'form-msg', text, kind);
    const route = (name) => { if (navigate) location.hash = memoryRoute(scopeKey, name); };
    const hostRef = () => (typeof hostProject === 'function' ? hostProject() : hostProject);
    let defragMenu = null;   // the open Defragment ▾ menu's handle
    let visit = 0;           // counts what the person opens here; a reload of the same file is none
    let opening = null;      // the file on its way to the page
    const selectedName = () => opening ?? st.selected;

    function paint() {
      opening = null;
      const active = document.activeElement;
      const hadFocus = !!active && host.contains(active);
      // Remember WHICH editor control had focus, with its caret/selection and scroll: a frame repaint
      // while the user types must hand the keyboard back to the same field. Focus on a file row
      // instead would swallow the typing, and the next Space/Enter would reload the file over the draft.
      const field = hadFocus && active.classList ? ['mem-text', 'mem-name'].find((c) => active.classList.contains(c)) : null;
      const caret = field ? { start: active.selectionStart, end: active.selectionEnd, dir: active.selectionDirection, top: active.scrollTop } : null;
      // The Defragment │ ▾ split (or its open menu) held the focus: the rebuilt split takes it back.
      const onSplit = hadFocus && !!active.closest?.('.mem-defrag-split');
      const splitCls = onSplit && active.classList.contains('mem-defrag') ? 'mem-defrag' : 'mem-defrag-more';
      if (defragMenu) { defragMenu.close(); defragMenu = null; }
      host.replaceChildren();
      if (!st.report) return;
      // A live defragment run owns the scope: Save / Delete / Restore resume when it finishes.
      const locked = !!st.report.defragRunId;
      host.appendChild(renderHealthCard(st.report, { host: hostRef() }));
      const proposals = renderProposals(st.proposals, { runInfo: memoryRunInfo, locked });
      if (proposals) host.appendChild(proposals);
      host.appendChild(renderFileList(st.report.files, { selected: st.selected, runInfo: memoryRunInfo }));
      const right = document.createElement('div');
      right.className = 'mem-right';
      if (st.editor) right.appendChild(renderEditor(st.editor, { isNew: st.isNew, msg: st.editor.msg || '', msgErr: !!st.editor.msgErr, locked }));
      right.appendChild(renderMemoryHistory(st.snapshots, { locked, runInfo: memoryRunInfo }));
      host.appendChild(right);
      // replaceChildren drops focus to <body>; put it back where the user was.
      if (!hadFocus) return;
      if (onSplit) { host.querySelector(`.mem-defrag-split .${splitCls}`)?.focus({ preventScroll: true }); return; }
      const same = field ? host.querySelector(`.mem-editor .${field}`) : null;
      if (same && typeof same.focus === 'function') {
        same.focus({ preventScroll: true });
        try { same.setSelectionRange(caret.start, caret.end, caret.dir || 'none'); } catch { /* not a text control */ }
        same.scrollTop = caret.top;
        return;
      }
      const back = st.isNew ? host.querySelector('.mem-name')
        : (st.selected ? [...host.querySelectorAll('.mem-row')].find((r) => r.dataset.name === st.selected)?.querySelector('.mem-row-main') : null);
      if (back && typeof back.focus === 'function') back.focus({ preventScroll: true });
    }

    // An editor whose text differs from what it was LOADED from, or a New file (never saved).
    const isDirty = () => !!st.editor && (st.isNew || collectEditor(host).text !== st.editor.loaded);

    /** `fromFrame`: a memory-changed refetch. `keepDraft`: a reload the user's own action triggered
     *  (Defragment, a 409, a route back to the file already shown) — it keeps a dirty editor like a
     *  frame does, without the conflict warning, and it keeps the message the caller already said. */
    async function load(name = '', { fromFrame = false, keepDraft = false } = {}) {
      const my = ++seq;
      if (name !== st.selected) fromFrame = keepDraft = false;   // a reload while another file is on its way
      if (!fromFrame && !keepDraft) { visit += 1; opening = name; }
      // A later keepDraft reload (a settings-changed repaint) can supersede a frame's: the conflict
      // that frame came to report must survive it.
      if (fromFrame) frameOwed = true;
      if (!fromFrame && !keepDraft && !st.flash) say('');
      if (name) await saves.settled(fileUrl(name));
      if (my !== seq) return;
      // The file already open: a read anew keeps what is typed in it, also while the read is out.
      const kept = () => (fromFrame || keepDraft || (!!name && name === st.selected)) && isDirty();
      const r = await memoryApi('GET', base);
      if (my !== seq) return;
      if (!r.ok) {
        say(r.data.error || `HTTP ${r.status}`, 'err-inline');
        opening = null;
        if (!st.editor) { st.report = null; paint(); }   // an open editor stays, with what is typed in it
        return;
      }
      const report = r.data;
      const hist = await memoryApi('GET', `${base}/history`);
      if (my !== seq) return;
      const props = await memoryApi('GET', '/api/memory/proposals');
      if (my !== seq) return;
      const f = name && !kept() ? await memoryApi('GET', fileUrl(name)) : null;
      if (my !== seq) return;
      st.proposals = props.ok && Array.isArray(props.data.proposals) ? props.data.proposals.filter((p) => p.scope === scopeKey) : [];
      st.report = report;
      st.snapshots = hist.ok && Array.isArray(hist.data.snapshots) ? hist.data.snapshots : [];
      if (kept() || (name && !f)) {
        // Someone else wrote this scope while the user was typing (or the user's own action reloads
        // it): refresh the card, the list and the history, keep every unsaved byte, and — for a frame —
        // say what the two exits do.
        const cur = collectEditor(host);
        st.editor = { ...st.editor, name: st.isNew ? cur.name : st.editor.name, text: cur.text };
        paint();
        const owed = fromFrame || frameOwed;
        frameOwed = false;
        if (st.flash) { say(...st.flash); st.flash = null; }
        else if (owed) say('This scope changed on disk while you were editing. Save overwrites, Cancel reloads.', 'warn-inline');
        return;
      }
      frameOwed = false;
      st.selected = ''; st.editor = null; st.isNew = false;
      if (f) {
        // `held`: a sandbox run wrote it (memory-store isHeldSource); Save approves it.
        if (f.ok) { st.selected = name; st.editor = { name, text: f.data.text, loaded: f.data.text, held: !!st.report.files?.find((x) => x.name === name)?.held }; }
        else say(f.data.error || `memory file "${name}" not found`, 'err-inline');
      }
      paint();
      if (st.flash) { say(...st.flash); st.flash = null; }
    }

    /** At a click: answers whether the person has opened another file, or left the page, since. Yes at once when another
     *  file was on its way already. */
    const movedSince = () => {
      const leaving = opening !== null && (st.isNew || opening !== st.selected);
      const at = `${visit} ${location.hash}`;
      return () => leaving || `${visit} ${location.hash}` !== at;
    };

    // Save shows busy → "Saved"; the name rule is a field error, a refusal a card alert above
    // the buttons (the editor keeps what was typed, so no repaint); success is a toast.
    async function save() {
      const ed = host.querySelector('.mem-editor');
      if (!ed) return;
      ed.querySelector('.mem-actions')?.setAttribute('data-card-actions', '');
      clearFieldErrors(ed);
      cardAlert(ed, null);
      const { name, text } = collectEditor(ed);
      st.editor = { ...st.editor, name, text, msg: '', msgErr: false };
      if (!memoryNameOk(name)) { fieldError(ed.querySelector('.mem-name'), `Name: ${MEMORY_NAME_HELP}.`); return; }
      const moved = movedSince();
      const done = [`Memory ${st.editor.held ? 'approved' : 'saved'}: ${name}.md`, 'ok'];
      const r = await withButton(ed.querySelector('.mem-save'), async () => {
        const res = await saves.save(fileUrl(name), async () => {
          const put = await memoryApi('PUT', fileUrl(name), { text });
          if (put.ok && st.selected === name && st.editor) st.editor = { ...st.editor, loaded: text, held: false };   // saved, also when another file is on its way
          return put;
        });
        return res.ok ? res : { ok: false, status: res.status, error: res.data.error || `HTTP ${res.status}` };
      });
      if (r.skipped) return;
      if (moved()) { say(...(r.ok ? done : [r.error, 'err'])); return; }   // the file open by now keeps its name, its text and its Delete
      if (!r.ok) { cardAlert(ed, { title: failedTitle(r.status), detail: r.error }); return; }
      st.flash = done;
      st.selected = name; st.isNew = false;
      st.editor = { ...st.editor, name, text, loaded: text, msg: '', msgErr: false, held: false };
      // Route only when the hash would actually change: an unchanged hash fires no hashchange, so the
      // repaint would never happen.
      if (navigate && location.hash.slice(1) !== memoryRoute(scopeKey, name)) route(name);
      else await load(name, { keepDraft: true });   // the same file: no other one was opened
    }

    async function remove() {
      const name = st.selected;
      if (!name) return;
      const moved = movedSince();
      const ok = await confirmModal({
        title: 'Delete memory file',
        message: `Delete “${name}.md”? A snapshot stays in this scope's History. Restoring it puts the whole scope back as it is now, not only this file.`,
        confirmLabel: 'Delete', danger: true,
      });
      if (!ok) return;
      await saves.settled(fileUrl(name));   // a Save still out would write the file again
      const r = await saves.save(fileUrl(name), () => memoryApi('DELETE', fileUrl(name)));
      if (!r.ok) { say(r.data.error || `HTTP ${r.status}`, 'err'); return; }
      const done = [`Deleted ${name}.md`, 'ok'];
      if (moved()) { say(...done); return; }
      st.flash = done;
      st.selected = ''; st.isNew = false; st.editor = null;
      if (navigate && location.hash.slice(1) !== memoryRoute(scopeKey)) route('');
      else await load('');
    }

    async function restore(id) {
      const when = formatWhen(parseSnapshotId(id).iso) || 'that time';
      const ok = await confirmModal({
        title: 'Restore snapshot',
        message: `Replace every file of this scope with the snapshot from ${when}? The current files are snapshotted first.`,
        confirmLabel: 'Restore',
      });
      if (!ok) return;
      const r = await memoryApi('POST', `${base}/history/${encodeURIComponent(id)}/restore`);
      if (!r.ok) { say(r.data.error || `HTTP ${r.status}`, 'err'); if (r.status === 409) await load(selectedName(), { keepDraft: true }); return; }
      st.flash = [`Restored the snapshot from ${when}`, 'ok'];
      await load('');
    }

    /** Approve writes a run's proposed note to this scope, Reject drops it. */
    async function decide(id, action, button) {
      const r = await withButton(button, async () => {
        const res = await memoryApi('POST', `/api/memory/proposals/${encodeURIComponent(id)}/${action}`);
        return res.ok ? res : { ok: false, error: res.data.error || `HTTP ${res.status}` };
      });
      if (r.skipped) return;
      if (!r.ok) { say(r.error, 'err'); return; }
      const p = st.proposals.find((x) => x.id === id);
      st.flash = [`${action === 'approve' ? 'Approved' : 'Rejected'}${p ? ` ${p.name}.md` : ''}`, 'ok'];
      await load(selectedName(), { keepDraft: true });
    }

    async function defragment(runId) {
      // ONE control: while a run is live the same button opens it instead of starting a second.
      if (runId) { location.hash = `running/${runId}`; return; }
      const h = hostRef();
      const r = await memoryApi('POST', `${base}/defragment`, scopeKey === 'global' ? { projectKey: h ? h.key : '' } : undefined);
      if (!r.ok) { say(r.data.error || `HTTP ${r.status}`, 'err'); if (r.status === 409) await load(selectedName(), { keepDraft: true }); return; }
      st.flash = ['Defragment run started.', 'ok'];
      await load(selectedName(), { keepDraft: true });
    }

    /** Defragment ▾: one item, Schedule… (menu.mjs owns Escape, an outside press, the pick's focus and aria-expanded). */
    function openDefragMenu(anchor) {
      defragMenu = toggleMenu({
        doc: document, anchor, host: anchor.closest('.btn-split'), className: 'btn-split-menu mem-defrag-menu', align: 'end',
        label: 'Defragment options',
        items: [{ label: 'Schedule…', hint: 'Pick when it runs, once or on repeat', onSelect: () => { void scheduleDefrag(); } }],
      });
    }
    /** Schedule…: the New schedule dialog over this page, preset to Memory defragment, this card's scope, the host project
     *  for global (the scope's own project otherwise), weekly on Monday at 09:00. Cancel stays here. */
    async function scheduleDefrag() {
      const scope = scopeKey === 'global' ? 'global' : 'project';
      const key = scope === 'global' ? hostRef()?.key : scopeKey.slice('projects/'.length);
      const p = key ? (state.projects || []).find((x) => x && x.key === key) : null;
      if (!p || !p.path) { say(NO_HOST_HINT, 'err'); return; }   // the caret is disabled with no host: a fallback
      await openNewScheduleDialog({ workflowId: MEMORY_DEFRAG_WORKFLOW_ID, memoryScope: scope, target: `p:${p.path}`, pick: defragSchedulePick }, { stay: true });
      // The card repaints on memory frames, so the dialog's own opener can be detached by now: the current caret.
      if (!document.activeElement || document.activeElement === document.body) host.querySelector('.mem-defrag-more')?.focus({ preventScroll: true });
    }

    const open = (name) => {
      if (navigate && location.hash.slice(1) !== memoryRoute(scopeKey, name)) route(name);
      else void load(name);
    };
    const onClick = (e) => {
      if (e.target.closest && e.target.closest('a[href]')) return;   // a run link navigates; it never opens the file
      const t = e.target;
      const hit = (cls) => (t.closest ? t.closest(`.${cls}`) : null);
      if (hit('mem-new')) { visit += 1; seq += 1; st.selected = ''; st.isNew = true; st.editor = { name: '', text: '' }; paint(); return; }
      if (hit('mem-cancel')) {
        visit += 1;
        st.selected = ''; st.isNew = false; st.editor = null; paint();
        if (navigate && location.hash.slice(1) !== memoryRoute(scopeKey)) route('');
        return;
      }
      if (hit('mem-save')) { void save(); return; }
      if (hit('mem-delete')) { void remove(); return; }
      if (hit('mem-restore')) { void restore(hit('mem-restore').dataset.id); return; }
      // The caret is a sibling of .mem-defrag, never inside it.
      if (hit('mem-defrag-more')) { openDefragMenu(hit('mem-defrag-more')); return; }
      if (hit('mem-defrag')) { void defragment(hit('mem-defrag').dataset.runId || ''); return; }
      if (hit('mem-prop-approve')) { void decide(hit('mem-prop-approve').dataset.id, 'approve', hit('mem-prop-approve')); return; }
      if (hit('mem-prop-reject')) { void decide(hit('mem-prop-reject').dataset.id, 'reject', hit('mem-prop-reject')); return; }
      const row = hit('mem-row');
      if (row) open(row.dataset.name);
    };
    const onKey = (e) => {
      if (e.target.closest && e.target.closest('a[href]')) return;
      if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
      const main = e.target.closest && e.target.closest('.mem-row-main');
      if (!main) return;
      e.preventDefault();
      open(main.closest('.mem-row').dataset.name);
    };
    host.addEventListener('click', onClick);
    host.addEventListener('keydown', onKey);
    return {
      scopeKey,
      load,
      selectedName,
      loaded: () => !!st.report,
      dirty: isDirty,
      destroy() {
        if (defragMenu) { defragMenu.close(); defragMenu = null; }
        memoryHosts.delete(host); host.removeEventListener('click', onClick); host.removeEventListener('keydown', onKey); host.replaceChildren();
      },
    };
  }

  // ── The project page's Memory › Team view (team memory 1b) ──
  // memory-view.mjs paints it; this owns /api/memory/team/:key[/…], the switch (the project setting memory.team) and the
  // seeding / Compare dialog in #plugin-modal — which the project page's Escape arm already stands down for.
  // `current`: the page's team controller now — a closed page drops it at once, and destroys it only after its slide-out.
  function createTeamMemoryController({ host, msgEl, projectKey, current = null }) {
    const base = `/api/memory/team/${encodeURIComponent(projectKey)}`;
    const st = { status: null, busy: false };
    let seq = 0;
    let dialogSeq = 0;
    let self = null;
    let dead = false;
    let dialogBody = null;   // the body of the seeding / Compare dialog this controller opened last
    const say = (text, kind) => reportStatus(msgEl, 'form-msg', text, kind);
    const fail = (r) => (r.data && r.data.error) || `HTTP ${r.status}`;
    // Destroyed, or no longer its page's (the page closed or another one opened): it opens no dialog and acts on no click.
    const gone = () => dead || (!!current && current() !== self);
    // #plugin-modal shows THIS dialog — not just any: once ours is closed, another feature may hold the modal.
    const holds = pluginModalShows;
    const ours = (body) => !gone() && holds(body);
    // A dialog's refusal sits in its pinned foot, above the actions: `.dlg-body` is the only scroller, and an alert under
    // a long review would be out of sight (docs/design-system.md › Modals). null clears it.
    const footAlert = (opts) => { const box = cardAlert(el.pluginModalActions.parentElement, opts); if (box) el.pluginModalActions.before(box); };
    function paint() {
      host.replaceChildren();
      if (!st.status) return;
      host.appendChild(renderTeamCard(st.status, { busy: st.busy }));
      if (st.status.enabled) host.appendChild(renderTeamNotes(st.status, { busy: st.busy }));
    }
    const setStatus = (status) => { if (status && typeof status.enabled === 'boolean') { st.status = status; paint(); } };
    async function load() {
      const my = ++seq;
      const r = await memoryApi('GET', base);
      if (my !== seq) return;
      // A 200 without the status shape (an older server) is an error, never "off". A failed REFETCH keeps the last status
      // on screen: only a first load has nothing to show.
      if (!r.ok || !r.data || typeof r.data.enabled !== 'boolean') { paint(); say(fail(r), 'err-inline'); return; }
      setStatus(r.data);
    }
    /** Local · Team · Both (team-memory-load-choice.md): Local is the switch-off (its confirm), Team or Both from Local
     *  the switch-on (its seeding offer), Team ↔ Both changes only what loads. */
    async function setLoad(next) {
      const was = teamLoadOf(st.status);
      if (!st.status || next === was) return;
      const on = next !== 'local';
      if (!on) {
        const ok = await confirmModal({
          title: 'Turn team memory off',
          message: 'Stop sharing this project\'s notes? Nothing is fetched, loaded or pushed any more, and changes waiting to be pushed from this machine are dropped. Your notes stay here.',
          confirmLabel: 'Turn off', danger: true,
        });
        if (!ok) { paint(); return; }
      }
      st.busy = true; paint();
      const r = await memoryApi('PATCH', `/api/projects/${encodeURIComponent(projectKey)}/settings`, { 'memory.team': teamLoadValue(next) });
      st.busy = false;
      const refused = was === 'local' ? 'Team memory is still off' : on ? 'What loads did not change' : 'Team memory is still on';
      if (!r.ok) notify({ tone: 'err', title: failedTitle(r.status, refused, 'Team memory may not have changed'), detail: fail(r) });
      await load();
      // The first switch-on raises the offer (Q&A seed-offer); the Team view keeps it until finished or dismissed. Never
      // over another page: this one may have closed while the switch was saved.
      if (r.ok && on && was === 'local' && !gone() && st.status && st.status.enabled && st.status.seed && st.status.seed.offer === 'pending' && seedableCount(st.status) > 0) await openSeeding();
    }
    /** Every request of this view and its dialog, one at a time: while it runs, every control waits for it (a second Undo
     *  would answer "Not undone" right after the first one's success; Compare's other side would race it). */
    async function request(method, path, body) {
      st.busy = true; paint();
      ++seq;   // a load() under way is older than this answer: it never repaints over it
      const r = await memoryApi(method, `${base}${path}`, body);
      st.busy = false;
      if (r.ok) setStatus(r.data.status); else paint();
      return r;
    }
    const post = (path, body) => request('POST', path, body);
    async function sync() {
      const r = await post('/sync');
      if (!r.ok) { notify({ tone: 'err', title: failedTitle(r.status, 'Sync failed', 'Team memory may not have been synced'), detail: fail(r) }); return; }
      const f = r.data.flush;
      if (f && f.ok === false) notify({ tone: 'warn', title: 'The push failed', detail: `${gitReasonLine(f.stderr) || f.code}${f.hint ? `. To fix: ${f.hint}` : ''}` });
      else say('Synced with the team.', 'ok');
    }
    async function dismiss() { const r = await post('/seed/dismiss'); if (!r.ok) say(fail(r), 'err'); }
    async function undo() {
      const ok = await confirmModal({
        title: 'Undo last seeding',
        message: 'Put back the notes the last seeding changed on this machine and release the notes it held? Nothing is pushed: what it shared stays on the team. The notes as they are now stay in History.',
        confirmLabel: 'Undo',
      });
      if (!ok) return;
      const r = await post('/seed/undo');
      if (!r.ok) { notify({ tone: 'err', title: failedTitle(r.status, 'Not undone', 'It may not have been undone'), detail: fail(r) }); return; }
      const d = r.data;
      const parts = [d.restored.length ? `${d.restored.length} put back` : '', d.released.length ? `${d.released.length} released` : '', d.cancelled.length ? `${d.cancelled.length} not pushed after all` : ''].filter(Boolean);
      notify({ tone: d.failed.length ? 'warn' : 'ok', title: parts.length ? `Seeding undone: ${parts.join(' · ')}` : 'Seeding undone. Nothing needed putting back',
        detail: d.failed.map((x) => `${x.name}.md: ${x.error}`).join('; ') });
    }
    async function removeFromTeam(name) {
      const local = !!(st.status && (st.status.notes || []).some((n) => n.name === name && n.local));   // a team-only note has no copy here
      const ok = await confirmModal({
        title: 'Remove from the team',
        message: `Remove “${name}.md” from the team branch? ${local ? 'A copy on this machine stays as a plain local note; the' : 'The'} branch's git history keeps the team's version.`,
        confirmLabel: 'Remove', danger: true,
      });
      if (!ok) return;
      const r = await request('DELETE', `/notes/${encodeURIComponent(name)}`);
      if (!r.ok) { notify({ tone: 'err', title: failedTitle(r.status, 'Not removed', 'It may not have been removed'), detail: fail(r) }); return; }
      say(`${name}.md is being removed from the team.`, 'ok');
    }
    /** The seeding dialog — or, with `name`, Compare on one clash. Fetches a fresh preview each time it opens. */
    async function openSeeding({ name = '' } = {}) {
      const my = ++dialogSeq;
      const body = document.createElement('div');
      body.className = 'mem-seed-host';
      body.appendChild(Object.assign(document.createElement('p'), { className: 'hint', textContent: 'Fetching the team\'s notes…' }));
      const title = name ? `Compare ${name}.md with the team` : 'Share existing notes with the team';
      const cancel = ['Cancel', 'btn btn-sm btn-quiet', () => closePluginModal()];
      dialogBody = body;
      pluginModal(title, body, [cancel]);
      const r = await memoryApi('GET', `${base}/seed${name ? `?name=${encodeURIComponent(name)}` : ''}`);
      if (my !== dialogSeq || !ours(body)) return;   // closed or opened again meanwhile, its page gone, or another dialog holds the modal
      if (!r.ok) { body.replaceChildren(); cardAlert(body, { title: 'Could not read the notes', detail: fail(r) }); return; }
      if (name) { paintCompare(body, r.data, name, title, cancel); return; }
      body.replaceChildren(renderSeedReview(r.data));
      pluginModal(title, body, [cancel, ['Share', 'btn btn-primary btn-sm mem-seed-submit', () => void commit(body)]]);
      const label = () => {
        const btn = el.pluginModalActions.querySelector('.mem-seed-submit');
        if (!btn || btn.dataset.fbState) return;   // withButton owns the label while busy / done
        const d = collectSeedDecisions(body);
        const shares = d.filter((x) => x.action === 'share').length;
        btn.disabled = !d.length;
        btn.textContent = shares ? `Share ${shares} note${shares === 1 ? '' : 's'}` : 'Apply';
      };
      body.addEventListener('change', label);
      label();
    }
    /** A dialog's POST, through `post` (one request at a time): only from this page's own dialog. null: nothing was sent. */
    async function dialogRequest(body, btn, path, payload, busy) {
      if (st.busy || !ours(body)) return null;
      const r = await withButton(btn, async () => {
        const res = await post(path, payload);
        return res.ok ? res : { ...res, ok: false };
      }, { busy, done: 'Done' });
      return r.skipped ? null : r;
    }
    /** After a dialog's POST: true when it was applied. A dialog still this page's shows a refusal in place (STALE opens
     *  the review again) and closes on success; one closed meanwhile (Cancel, its page left) leaves #plugin-modal alone —
     *  another dialog may hold it by now — and a refusal, a STALE too, is a toast. */
    async function settleDialog(body, r, { refused, reopen }) {
      const open = ours(body);
      if (!r.ok && open && r.status === 409 && r.data && r.data.code === 'STALE') { await reopen(); return false; }
      if (!r.ok) {
        const said = { title: failedTitle(r.status, refused), detail: fail(r) };
        if (open) footAlert(said); else notify({ tone: 'err', ...said });
        return false;
      }
      if (open) closePluginModal();
      return true;
    }
    async function commit(body) {
      footAlert(null);
      const r = await dialogRequest(body, el.pluginModalActions.querySelector('.mem-seed-submit'), '/seed', { decisions: collectSeedDecisions(body) }, 'Sharing…');
      // A refused commit writes nothing.
      if (!r || !(await settleDialog(body, r, { refused: 'Nothing was applied',
        reopen: async () => { say('Some notes changed since you opened this. Review them again.', 'warn'); await openSeeding(); } }))) return;
      const f = r.data.flush;
      // A share the remote refused is blocked, never pending (seedSummary's rule): only one still waiting stays pending.
      const rows = new Map(((r.data.status && r.data.status.notes) || []).map((n) => [n.name, n.state]));
      const pending = (r.data.shared || []).some((n) => rows.get(n) !== 'shared' && rows.get(n) !== 'blocked');
      notify({ tone: f && f.ok === false ? 'warn' : 'ok', title: seedSummary(r.data),
        detail: f && f.ok === false ? `The push failed (${f.code})${pending ? ', and the notes stay pending' : ''}; the Team view says why.` : '' });
    }
    function paintCompare(body, preview, name, title, cancel) {
      const note = (preview.notes || []).find((n) => n.name === name);
      if (!note || !note.team || note.team.same) {
        body.replaceChildren(Object.assign(document.createElement('p'), { className: 'hint', textContent: `${name}.md no longer differs from a team version.` }));
        return;
      }
      body.replaceChildren(renderClashCompare(note));
      if (note.blocked) body.appendChild(Object.assign(document.createElement('p'), { className: 'hint', textContent: `Your version is blocked by the secret check: ${note.blocked.reason}` }));
      const actions = [cancel];
      // A note recorded BLOCKED (its edit was blocked, the host refused it) stays here until an edit passes the check:
      // no side can be picked for it — the commit refuses one.
      if (note.state !== 'blocked') {
        if (!note.team.tooBig) actions.push(['Take team', 'btn btn-sm btn-quiet mem-cmp-take', () => void resolve(body, note, 'take-team')]);
        if (!note.blocked) actions.push(['Keep mine', 'btn btn-primary btn-sm mem-cmp-keep', () => void resolve(body, note, 'share')]);
      }
      pluginModal(title, body, actions);
    }
    async function resolve(body, note, action) {
      const btn = el.pluginModalActions.querySelector(action === 'share' ? '.mem-cmp-keep' : '.mem-cmp-take');
      const other = el.pluginModalActions.querySelector(action === 'share' ? '.mem-cmp-take' : '.mem-cmp-keep');
      if (other) other.disabled = true;   // one side at a time
      const r = await dialogRequest(body, btn, '/resolve', { name: note.name, action, hash: note.hash, teamHash: note.team.hash }, 'Saving…');
      if (other) other.disabled = false;
      if (!r || !(await settleDialog(body, r, { refused: 'Not changed', reopen: () => openSeeding({ name: note.name }) }))) return;
      // Mine is shared once the returned status shows it on the team, blocked when the remote refused it (seedSummary's
      // rule): else it waits to be pushed.
      const mine = action === 'share' ? ((r.data.status?.notes || []).find((n) => n.name === note.name) || {}).state : null;
      const onTeam = action !== 'share' || mine === 'shared';
      notify({ tone: onTeam ? 'ok' : 'warn', title: action !== 'share' ? `${note.name}.md: the team's version is here now`
        : onTeam ? `${note.name}.md: your version is shared`
          : `${note.name}.md: your version ${mine === 'blocked' ? 'is blocked' : 'waits to be pushed'}; the Team view says why` });
    }
    const onClick = (e) => {
      if (st.busy || gone()) return;   // one request at a time (its controls are disabled meanwhile); never a page that left
      const hit = (cls) => (e.target.closest ? e.target.closest(`.${cls}`) : null);
      if (hit('mem-team-load')) { void setLoad(hit('mem-team-load').dataset.load); return; }
      if (hit('mem-team-sync')) { void sync(); return; }
      if (hit('mem-team-seed')) { void openSeeding(); return; }
      if (hit('mem-team-dismiss')) { void dismiss(); return; }
      if (hit('mem-team-undo')) { void undo(); return; }
      if (hit('mem-team-compare')) { void openSeeding({ name: hit('mem-team-compare').dataset.name }); return; }
      if (hit('mem-team-remove')) void removeFromTeam(hit('mem-team-remove').dataset.name);
    };
    host.addEventListener('click', onClick);
    self = {
      projectKey,
      load,
      destroy() {
        const owned = holds(dialogBody);
        dead = true;
        host.removeEventListener('click', onClick); host.replaceChildren();
        if (owned) closePluginModal();   // the dialog this page opened goes with it — never another feature's
      },
    };
    return self;
  }

  /** The project that hosts a GLOBAL defragment run: the one picked on New pipeline, else the
   *  first registered project that exists. Disabled only when NO project is registered. */
  function globalDefragHost() {
    const path = selectedProjectPath();
    const picked = path ? state.projects.find((x) => x && x.path === path) : null;
    const p = picked || state.projects.find((x) => x && x.exists && x.key) || null;
    return p && p.key ? { key: p.key, name: p.name } : null;
  }

  async function loadMemoryTab(sub = '') {
    if (!el.memoryHost) return;
    ensureHistoryLoaded();   // the file meta and History name runs from these rows
    if (!memoryTabCtl) {
      memoryTabCtl = createMemoryController({ host: el.memoryHost, msgEl: el.memoryMsg, scopeKey: 'global', hostProject: globalDefragHost });
    }
    await memoryTabCtl.load(sub ? safeDecode(sub) : '');
  }

  // A burst of `memory-changed` frames (an Ask turn remembering five things) costs one refetch per scope.
  const pokeGlobalMemory = coalesce(() => {
    if (memoryTabCtl) void memoryTabCtl.load(memoryTabCtl.selectedName(), { fromFrame: true });
  }, COMMENT_POKE_MS);

  return {
    memoryApi, memoryRunInfo, memoryHosts, createMemoryController, createTeamMemoryController, loadMemoryTab,
    pokeGlobalMemory,
    get memoryTabCtl() { return memoryTabCtl; }, set memoryTabCtl(v) { memoryTabCtl = v; },
  };
}
