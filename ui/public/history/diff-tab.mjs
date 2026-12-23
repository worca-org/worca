// ui/public/history/diff-tab.mjs — the Diff tab of a saved run: its files, the comments beside the lines, and Pinpoint.
import { jsonResult, refusalText } from '../http.mjs';
import { button, svg } from '../dom.mjs';
import { buildOpenFileButton, editorOpenFor, firstChangedLine } from '../diff-open-editor.mjs';
import { patchIndex, sectionKey, splitPatchSections } from '../../../src/shared/diff-view.mjs';
import { diffFileRows, diffSectionMeta, diffTotals, fileCountsNode, renderDiffGrid, renderFileBody, renderPaneHead } from '../diff-pane.mjs';
import { buildFileTree, firstFile, renderFileTree } from '../file-tree.mjs';
import { commentWhen, groupCommentThreads } from '../comment-thread.mjs';
import { decorateDiff } from '../pinpoint-surfaces.mjs';
import { coalesce, COMMENT_POKE_MS, cssEscape, runScopeQuery } from '../page-util.mjs';

// --- Diff tab: file list + patch viewer -------------------------------------

const HD_CMT_BLOCK = 'hd-cmt-block';

// Comments indexed by the SAME key the patch index uses, so a card and its section
// can never disagree about which file they belong to. The server already orders by
// path, line and creation; that order is preserved inside each bucket.
function hdCommentIndex(list) {
  const byFile = new Map();
  for (const c of Array.isArray(list) ? list : []) {
    const key = sectionKey(c.projectKey || null, c.path);
    if (!byFile.has(key)) byFile.set(key, []);
    byFile.get(key).push(c);
  }
  return byFile;
}

const hdUnresolved = (list) => (list || []).filter((c) => !c.resolved && !c.parentId).length;   // threads, not rows

function hdCmtStamp(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const s = d.toISOString();
  return `${s.slice(0, 10)} ${s.slice(11, 16)}`;
}

// The live row for one anchor inside the CURRENT window, or null. diff-pane.mjs stamps
// data-old AND data-new on every row, using '' where that side has no number, so
// an exact-value match is unambiguous: a ctx row carries both, a del row only the
// old, an add row only the new.
function hdRowFor(body, comment) {
  const attr = comment.side === 'old' ? 'data-old' : 'data-new';
  return body.querySelector(`.hd-dl-row[${attr}="${cssEscape(String(comment.line))}"]`);
}

/** The three 14px stroke icons of the component: circle-minus / circle-plus for the
 *  replies toggle, a speech bubble for Reply. currentColor, so they follow the button. */
function hdCmtIcon(doc, kind) {
  const paths = kind === 'reply'
    ? ['M3 3.75h10a1.25 1.25 0 0 1 1.25 1.25v5.5A1.25 1.25 0 0 1 13 11.75H7.5L4.5 14v-2.25H3A1.25 1.25 0 0 1 1.75 10.5V5A1.25 1.25 0 0 1 3 3.75Z', 'M5 7h6M5 9.25h4']
    : ['M5.5 8h5', ...(kind === 'plus' ? ['M8 5.5v5'] : [])];
  return svg(doc, 'svg', { viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5',
    'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
  kind === 'reply' ? null : svg(doc, 'circle', { cx: 8, cy: 8, r: '6.25' }),
  paths.map((d) => svg(doc, 'path', { d })));
}

/** "Hide replies (2)" / "Show replies (2)" with the matching icon. */
function hdCmtToggleLabel(doc, btn, collapsed, n) {
  btn.replaceChildren(hdCmtIcon(doc, collapsed ? 'plus' : 'minus'),
    doc.createTextNode(`${collapsed ? 'Show' : 'Hide'} replies (${n})`));
  btn.setAttribute('aria-expanded', String(!collapsed));
}

/** The composer's inline-error idiom (`.hd-cmt-err`, hidden while `:empty`), reused
 *  on a CARD when the server refuses one of its actions. Created lazily, above the
 *  action row, so an ordinary card carries no extra node. */
function hdCmtCardError(card, text) {
  if (!card) return;
  let el = card.querySelector(':scope > .hd-cmt-err');
  if (!el) {
    el = card.ownerDocument.createElement('div');
    el.className = 'hd-cmt-err';
    card.insertBefore(el, card.querySelector(':scope > .hd-cmt-foot'));
  }
  el.textContent = text;
}

/** True only for a run that reached `done`; everything else may hold partial work. */
function hdRunFinished(data) {
  return String(data?.state?.status || '').toLowerCase() === 'done';
}

/** The banner above a non-done run's diff: what the artifact actually is. */
function hdPartialDiffNotice(doc) {
  const note = doc.createElement('div');
  note.className = 'hd-diff-partial';
  note.textContent = 'This run did not finish. The diff is a snapshot of the worktree at the moment it '
    + 'stopped, so it may contain partially written files, and any review findings come from the '
    + 'cycles that completed.';
  return note;
}

// A mixed workspace run's results.json lists its Folder members too (the Changes tab shows them): the git Diff
// lists and counts its Git members only.
export function gitOnlyResults(results, folderKeys) {
  if (!results || !results.perProject || !Array.isArray(folderKeys) || !folderKeys.length) return results;
  const perProject = Object.fromEntries(Object.entries(results.perProject).filter(([k]) => !folderKeys.includes(k)));
  const summary = { ...(results.summary || {}) };
  for (const k of ['filesNew', 'filesChanged', 'filesDeleted', 'linesAdded', 'linesRemoved']) summary[k] = Object.values(perProject).reduce((t, r) => t + (Number(r && r.summary && r.summary[k]) || 0), 0);
  return { ...results, perProject, summary };
}

/** What a refused or lost write to a comment says, inline: the server's words, else what could not be done. */
const commentRefusal = (what, status, data) => (status ? data.error || `could not ${what} (${status})` : refusalText(status));

export function createDiffTab({ deps }) {
  const {
    hdMarkdown, diffHljsLoader, pinpoint, diffBody, personLabel, pinpointDraft, confirmModal, diffEditorModel,
    openInEditor, historyRunUrl, hdStoreKey, hdFolderMembers, openChat, askAboutDiffComment,
  } = deps;

  const pokeOpenDiffTab = coalesce(() => { if (hdCommentState) void hdCommentState.reload(); }, COMMENT_POKE_MS);
  // The open Diff tab's comment layer, published so the WS router can poke it.
  // Assigned by buildHdDiff, cleared by closeHistDetail and by the next buildHdDiff.
  // `reload` refetches the comments and repaints CARDS ONLY — never the diff, never
  // the patch.
  let hdCommentState = null; // { key, id, reload }
  let hdPinpoint = null;      // the open Diff tab's Pinpoint: { paint(comments), off() }

  // A body is markdown, rendered through the SAME sanitized pipeline as an Ask
  // answer — marked, then DOMPurify's allow-list — so a comment can never inject
  // markup. Until the renderer is ready (or if it failed to load) the body is plain
  // text: same words, no styling; buildHdDiff repaints once it is.
  function hdCmtBody(doc, text, cls = 'hd-cmt-body') {
    const el = doc.createElement('div');
    const out = hdMarkdown.isReady() ? hdMarkdown.render(text) : { kind: 'plain' };
    if (out.kind === 'md') {
      el.className = `${cls} ask-md`;
      el.appendChild(out.frag);
      void hdMarkdown.highlight(el);
    } else {
      el.className = cls;
      el.textContent = String(text ?? '');
    }
    return el;
  }

  // One comment card: the thread's ROOT (tags, the detached anchor, the toggle
  // and the full action row) or a REPLY (`reply: true` — Delete, plus Reply on the
  // LAST one). Actions are wired to `ctx` (the per-tab controller) rather than to
  // captured DOM, so a repaint after a WS poke rebuilds them cleanly. `root` is the
  // thread's first comment (what Reply posts to); `threadEl` the thread element.
  function hdCommentCard(doc, comment, ctx, { detached = false, reply = false, last = false, replyCount = 0, root = null, threadEl = null } = {}) {
    const card = doc.createElement('div');
    card.className = `hd-cmt-card ${reply ? 'reply' : 'root'}${detached ? ' detached' : ''}`;
    card.dataset.commentId = comment.id;

    const head = doc.createElement('div');
    head.className = 'hd-cmt-head';
    if (comment.author === 'ask') {
      // The Worca mark, inline left of the name. The user has no picture.
      const mark = doc.createElement('span');
      mark.className = 'hd-cmt-mark';
      mark.setAttribute('aria-hidden', 'true');
      head.appendChild(mark);
    }
    const who = doc.createElement('span');
    who.className = 'hd-cmt-author';
    // A person's comment names them once attribution knows who (identity.mjs); else the old "You".
    // Shared deployments name the author ("You" for the viewer); elsewhere every human comment is "You".
    const author = personLabel(comment.authorName);
    who.textContent = comment.author === 'ask' ? 'Worca' : (!author || author === 'you' ? 'You' : author);
    const when = doc.createElement('time');
    when.className = 'hd-cmt-time';
    when.dateTime = comment.createdAt || '';
    when.title = hdCmtStamp(comment.createdAt);
    when.textContent = commentWhen(comment.createdAt);
    head.append(who, when);
    if (!reply && comment.resolved) {
      const tag = doc.createElement('span');
      tag.className = 'hd-cmt-tag';
      tag.textContent = 'Resolved';
      head.appendChild(tag);
    }
    if (!reply && comment.sentRunId) {
      const sent = doc.createElement('span');
      sent.className = 'hd-cmt-sent';
      sent.textContent = `sent to #${comment.sentRunId}`;
      head.appendChild(sent);
    }
    card.appendChild(head);

    if (detached && !reply) {
      // The anchor could not be rendered (cut by the parse cap, a binary section, or
      // a path that is not in the patch at all). The comment is NEVER dropped — the
      // line_text snapshot is exactly what this case exists for. Anchoring is
      // exact-match only; nothing is ever re-attached to a "nearby" line.
      const where = doc.createElement('div');
      where.className = 'hd-cmt-where mono';
      where.textContent = `${comment.path}:${comment.line} (${comment.side})`;
      const quoted = doc.createElement('div');
      quoted.className = 'hd-cmt-quote mono';
      quoted.textContent = comment.lineText || '';
      card.append(where, quoted);
    }

    card.appendChild(hdCmtBody(doc, comment.body));

    const foot = doc.createElement('div');
    foot.className = 'hd-cmt-foot';
    const act = (cls, text, fn, glyph = null) => button(doc, text, { cls: `hd-cmt-btn ${cls}`, icon: glyph && hdCmtIcon(doc, glyph),
      onClick: (e) => { e.stopPropagation(); fn(); } });
    const actions = doc.createElement('div');
    actions.className = 'hd-cmt-actions';
    // A thread root that carries a parentId is a STRAY — groupCommentThreads promotes
    // a reply whose root is missing rather than drop it. It is still a reply to the
    // store, which refuses Resolve on one and has no thread for Reply or Ask
    // Worca to address, so it gets the reply foot: Delete and nothing else.
    if (reply || comment.parentId) {
      foot.appendChild(act('hd-cmt-delete', 'Delete', () => { void ctx.remove(comment); }));
      if (reply && last) actions.appendChild(act('hd-cmt-reply', 'Reply', () => ctx.openReply(root, threadEl), 'reply'));
    } else {
      if (replyCount) {
        const toggle = act('hd-cmt-toggle', '', () => ctx.toggleCollapsed(comment, threadEl, toggle));
        hdCmtToggleLabel(doc, toggle, ctx.isCollapsed(comment.id), replyCount);
        foot.appendChild(toggle);
      } else {
        foot.appendChild(doc.createElement('span'));   // keeps the actions on the right
      }
      actions.append(
        act('hd-cmt-resolve', comment.resolved ? 'Reopen' : 'Resolve', () => { void ctx.setResolved(comment, !comment.resolved, card); }),
        act('hd-cmt-ask', 'Ask in Chat', () => ctx.toAsk(comment)),
        act('hd-cmt-delete', 'Delete', () => { void ctx.remove(comment); }),
        act('hd-cmt-reply', 'Reply', () => ctx.openReply(comment, threadEl), 'reply'),
      );
    }
    if (actions.childElementCount) foot.appendChild(actions);
    card.appendChild(foot);
    return card;
  }

  /** One row of the reply column: draws its own elbow off the rail (CSS), holds the card. */
  function hdReplyRow(doc, comment, ctx, { last, root, threadEl }) {
    const row = doc.createElement('div');
    row.className = `hd-cmt-reply-row ${comment.author === 'ask' ? 'ask' : 'user'}`;
    row.appendChild(hdCommentCard(doc, comment, ctx, { reply: true, last, root, threadEl }));
    return row;
  }

  /** One thread: the root card, then — when there are replies — the reply
   *  column. ctx.openReply appends the composing row to that column (creating it
   *  for a thread without replies) and marks the thread data-draft. */
  function hdCommentThread(doc, thread, ctx, { detached = false } = {}) {
    const { root, replies } = thread;
    const el = doc.createElement('div');
    el.className = `hd-cmt-thread${root.resolved ? ' resolved' : ''}${replies.length && ctx.isCollapsed(root.id) ? ' collapsed' : ''}`;
    el.dataset.threadId = root.id;
    el.appendChild(hdCommentCard(doc, root, ctx, { detached, replyCount: replies.length, threadEl: el }));
    if (replies.length) {
      const col = doc.createElement('div');
      col.className = 'hd-cmt-replies';
      replies.forEach((r, i) => col.appendChild(hdReplyRow(doc, r, ctx, { last: i === replies.length - 1, root, threadEl: el })));
      el.appendChild(col);
    }
    return el;
  }

  /** The composer card: a NEW comment from a row's + button (`anchor`), or a
   *  REPLY at the end of a thread (`mode:'reply'`, `root`). Titled, with a Text /
   *  Preview segmented control; the card itself carries the focus ring (CSS). */
  function hdCommentComposer(doc, anchor, ctx, onClose, { mode = 'comment', root = null } = {}) {
    const isReply = mode === 'reply';
    const wrap = doc.createElement('div');
    wrap.className = `hd-cmt-card hd-cmt-composer${isReply ? ' reply' : ''}`;

    const title = doc.createElement('div');
    title.className = 'hd-cmt-composer-title';
    const label = doc.createElement('span');
    label.textContent = isReply ? 'Your reply' : 'New comment';
    const tabs = doc.createElement('div');
    tabs.className = 'hd-cmt-tabs tabs';
    tabs.setAttribute('role', 'tablist');
    const tab = (text) => {
      const b = button(doc, text, { cls: 'hd-cmt-tab tab' });
      b.setAttribute('role', 'tab');
      return b;
    };
    const tabText = tab('Text');
    const tabPreview = tab('Preview');
    tabs.append(tabText, tabPreview);
    title.append(label, tabs);

    const ta = doc.createElement('textarea');
    ta.className = 'hd-cmt-input';
    ta.rows = isReply ? 2 : 3;
    ta.placeholder = isReply ? 'Reply…' : 'Leave a note on this line…';
    ta.setAttribute('aria-label', isReply
      ? `Reply to the comment on ${root.path} line ${root.line}`
      : `Comment on ${anchor.path} line ${anchor.line}`);
    const pv = doc.createElement('div');
    pv.className = 'hd-cmt-preview hd-cmt-body';
    pv.hidden = true;
    const msg = doc.createElement('div');
    msg.className = 'hd-cmt-err';
    const actions = doc.createElement('div');
    actions.className = 'hd-cmt-actions';
    const save = doc.createElement('button');
    save.type = 'button';
    save.className = 'hd-cmt-btn hd-cmt-save';
    save.textContent = isReply ? 'Reply' : 'Comment';
    const cancel = doc.createElement('button');
    cancel.type = 'button';
    cancel.className = 'hd-cmt-btn hd-cmt-cancel';
    cancel.textContent = 'Cancel';
    actions.append(cancel, save);          // primary on the right
    wrap.append(title, ta, pv, msg, actions);

    const focus = () => { try { ta.focus(); } catch { /* detached */ } };
    // Text / Preview. Preview renders the CURRENT draft through the same sanitized
    // pipeline as a saved body; the textarea keeps the raw markdown, so Text loses
    // nothing and Cmd+Enter (on `wrap`) saves from either tab.
    const setMode = (preview) => {
      tabText.setAttribute('aria-selected', String(!preview));
      tabPreview.setAttribute('aria-selected', String(preview));
      ta.hidden = preview;
      pv.hidden = !preview;
      if (!preview) { if (wrap.isConnected) focus(); return; }
      // Preview hides the textarea, which is usually the focused element. Not every
      // browser focuses a clicked button, and once focus leaves the card entirely
      // `.hd-cmt-composer:focus-within` drops the ring AND the keydown listener on
      // `wrap` stops receiving Cmd+Enter — so put it on the tab explicitly.
      if (wrap.isConnected) { try { tabPreview.focus(); } catch { /* detached */ } }
      const text = ta.value.trim();
      const out = text && hdMarkdown.isReady() ? hdMarkdown.render(text) : { kind: 'plain' };
      pv.className = `hd-cmt-preview hd-cmt-body${out.kind === 'md' ? ' ask-md' : ''}`;
      if (out.kind === 'md') { pv.replaceChildren(out.frag); void hdMarkdown.highlight(pv); }
      else pv.textContent = text;          // '' leaves it :empty → the CSS "Nothing to preview yet" hint
    };
    setMode(false);
    tabText.addEventListener('click', (e) => { e.stopPropagation(); setMode(false); });
    tabPreview.addEventListener('click', (e) => { e.stopPropagation(); setMode(true); });

    // `save.disabled` gates the BUTTON only — the Cmd+Enter listener lives on `wrap`
    // and fires whatever the button's state — so an impatient second press posted the
    // same body twice. One flag in this closure covers both paths; the finally clears
    // it even when the request throws, so a failed save is still retryable.
    let busy = false;
    const submit = async () => {
      const text = ta.value.trim();
      if (!text || busy) return;
      busy = true;
      save.disabled = true;
      let err;
      try { err = isReply ? await ctx.reply(root, text) : await ctx.create(anchor, text); }
      finally { busy = false; save.disabled = false; }
      if (err) { msg.textContent = err; return; }
      onClose();
    };
    cancel.addEventListener('click', (e) => { e.stopPropagation(); onClose(); });
    save.addEventListener('click', (e) => { e.stopPropagation(); void submit(); });
    // Bound to `wrap`, NOT to `ta`. The Escape guard opts the whole `.hd-cmt-composer`
    // subtree out of the global Escape handler, so if this listener only covered the
    // textarea, Escape while the Comment/Cancel button had focus would be swallowed by
    // the guard and handled by nobody — the draft would neither close nor navigate.
    // keydown bubbles, so one listener on `wrap` covers the textarea and both buttons.
    wrap.addEventListener('keydown', (e) => {
      // Cmd/Ctrl+Enter saves, Esc cancels.
      //
      // stopPropagation() here is NOT what makes Esc safe. The handler that
      // would throw the draft away (`location.hash = 'runs'`) is registered on
      // `document` in the CAPTURE phase, so it has already run by the time this
      // bubble-phase listener sees the event. That handler gets an explicit guard
      // instead. stopPropagation stays only to shield the draft from BUBBLE-phase
      // document listeners.
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.isComposing) { e.preventDefault(); void submit(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); }
    });
    return { wrap, focus };
  }
  function buildHdDiff(sec, record, data) {
    sec.innerHTML = '';
    hdCommentState = null;   // a new Diff tab supersedes the old one's poke target
    const results = gitOnlyResults(data.results, hdFolderMembers(record, data).map((m) => m.memberKey));
    if (!results) {
      const empty = document.createElement('div');
      empty.className = 'hd-diff-empty';
      const line = document.createElement('div');
      line.textContent = 'No diff captured for this run.';
      empty.appendChild(line);
      if (!hdRunFinished(data)) {
        const sub = document.createElement('div');
        sub.className = 'hint';
        // NOT "diffs are captured when a run completes" any more: the orchestrator
        // builds the artifact on the stopped and error paths too. What is left here
        // is a run that committed nothing (stopped before its first commit, or still
        // going) and an archived run whose artifacts are gone.
        sub.textContent = 'Nothing was captured yet. The run has committed no work, or its artifacts have been archived.';
        empty.appendChild(sub);
      }
      sec.appendChild(empty);
      return;
    }

    const sectionHeading = document.createElement('h2');
    sectionHeading.className = 'sr-only';
    sectionHeading.textContent = 'Changed files and diff';
    sec.append(sectionHeading);
    // results.json carries NO partial flag — its determinism invariant (results.mjs
    // header) forbids one — so partial-ness is derived from the run status instead.
    if (!hdRunFinished(data)) sec.append(hdPartialDiffNotice(document));
    const { pane, rowsHost } = renderDiffGrid({ host: sec, head: diffTotals(document, results) });

    const baseRows = diffFileRows(results);
    // patchPromise memoizes the ONE fetch (concurrent selects await the same
    // promise — a bare boolean flag would let a second click read a null index
    // mid-flight); selEpoch drops the stale continuation when the user picks
    // another file while the patch is still downloading (without it both selects
    // resume after the await and append two bodies to the same pane).
    const pstate = { index: null, patchPromise: null, error: null, selEpoch: 0 };
    // Pinpoint: selection actions on the diff (registered below, once the comment layer exists).
    let pp = null;

    // ---- the comment layer ---------------------------------------------------
    const cstate = { comments: [], byFile: new Map(), patchAvailable: false, treeSig: null,
      guarded: new Set(),      // section keys the protected-path floor always refuses (m16)
      collapsed: new Set(),       // dir keys the user collapsed; survives a tree re-render (m11)
      collapsedThreads: new Set() };   // thread root ids the user folded; local, survives a poke repaint
    let commentsPromise = null;
    let lastPick = null;   // { entry, key } — the file currently selected
    let lastMeta = null;   // diffSectionMeta of the body currently in the pane

    const hdPaneLive = () => pane.isConnected && !!deps.histDetailState?.screen?.contains(pane);

    async function fetchComments() {
      const { ok, data: out } = await jsonResult('GET', historyRunUrl(record.id, record, '/comments'));
      if (ok && Array.isArray(out.comments)) {
        cstate.comments = out.comments;
        cstate.patchAvailable = !!out.patchAvailable;
        // Section keys (sectionKey(project, path)) the server's protected-path floor
        // will always refuse. The glob preset stays server-side; the browser only
        // ever compares keys it already indexes its file rows by.
        cstate.guarded = new Set(Array.isArray(out.protectedPaths) ? out.protectedPaths : []);
      } else {
        // A failed fetch, or a body that cannot be read, leaves patchAvailable false, so this render has no gutter —
        // but repaintCards() re-arms on every poke and on every successful reload, so
        // creation comes back on its own; no re-select is needed. Cards are restored
        // by the same path.
        cstate.patchAvailable = false;
      }
      cstate.byFile = hdCommentIndex(cstate.comments);
    }
    // NOTE paintFileList() already calls paintCommentBadges() on BOTH of its arms, so
    // reload() must not call it a second time (harmless, but it doubles the DOM walk
    // on every poke).
    function ensureComments() {
      if (!commentsPromise) commentsPromise = fetchComments();
      return commentsPromise;
    }

    const ctx = {
      canCreate: () => cstate.patchAvailable,
      /** true when POST /comments would be refused for this file whatever the line. */
      guarded: (project, path) => cstate.guarded.has(sectionKey(project || null, path)),
      for: (project, path) => cstate.byFile.get(sectionKey(project || null, path)) || [],
      /** @returns {Promise<string|null>} an error message to show inline, or null */
      async create(anchor, body) {
        const { ok, status, data: said } = await jsonResult('POST', historyRunUrl(record.id, record, '/comments'), {
          ...(anchor.project ? { project: anchor.project } : {}),
          path: anchor.path, side: anchor.side, line: anchor.line, body,
        });
        if (!ok) return commentRefusal('save', status, said);
        await reload();
        return null;
      },
      /** @returns {Promise<string|null>} an error message to show inline, or null */
      async reply(root, body) {
        const { ok, status, data: said } = await jsonResult('POST', historyRunUrl(record.id, record, `/comments/${root.id}/replies`), { body });
        if (!ok) return commentRefusal('save', status, said);
        await reload();
        return null;
      },
      replyCountOf: (root) => ctx.for(root.projectKey, root.path).filter((c) => c.parentId === root.id).length,
      isCollapsed: (rootId) => cstate.collapsedThreads.has(rootId),
      /** Local only: the choice lives in this tab's state, so a poke repaint keeps it. */
      toggleCollapsed(root, threadEl, btn) {
        const on = !cstate.collapsedThreads.has(root.id);
        if (on) cstate.collapsedThreads.add(root.id); else cstate.collapsedThreads.delete(root.id);
        threadEl?.classList.toggle('collapsed', on);
        if (btn) hdCmtToggleLabel(document, btn, on, ctx.replyCountOf(root));
      },
      /** Open the reply composer as the last row of `threadEl`'s column — one open
       *  draft per pane. The thread is marked data-draft so a poke leaves it
       *  alone until the draft closes, at which point the thread catches up. */
      openReply(root, threadEl) {
        if (!threadEl) return;
        const body = threadEl.closest('.hd-diff-body');
        for (const open of body ? body.querySelectorAll('.hd-cmt-thread[data-draft="1"]') : []) {
          if (open === threadEl) continue;
          const col = open.querySelector(':scope > .hd-cmt-replies');
          col?.querySelector(':scope > .hd-cmt-reply-row.composing')?.remove();
          if (col && !col.childElementCount) col.remove();
          delete open.dataset.draft;
        }
        if (threadEl.dataset.draft === '1') { threadEl.querySelector('.hd-cmt-input')?.focus(); return; }
        // A folded thread opens so the draft is visible; the fold is forgotten.
        cstate.collapsedThreads.delete(root.id);
        threadEl.classList.remove('collapsed');
        const toggle = threadEl.querySelector(':scope > .hd-cmt-card > .hd-cmt-foot > .hd-cmt-toggle');
        if (toggle) hdCmtToggleLabel(document, toggle, false, ctx.replyCountOf(root));
        let col = threadEl.querySelector(':scope > .hd-cmt-replies');
        if (!col) { col = document.createElement('div'); col.className = 'hd-cmt-replies'; threadEl.appendChild(col); }
        threadEl.dataset.draft = '1';
        const row = document.createElement('div');
        row.className = 'hd-cmt-reply-row composing';
        const { wrap, focus } = hdCommentComposer(document, null, ctx, () => {
          row.remove();
          if (!col.childElementCount) col.remove();
          delete threadEl.dataset.draft;
          repaintCards();      // anything a poke brought while drafting lands now
        }, { mode: 'reply', root });
        row.appendChild(wrap);
        col.appendChild(row);
        focus();
      },
      async setResolved(comment, resolved, card = null) {
        const { ok, status, data: said } = await jsonResult('PATCH', historyRunUrl(record.id, record, `/comments/${comment.id}`), { resolved });
        // A refusal used to be swallowed whole: the button did nothing and said
        // nothing. Same inline idiom as a failed save in the composer — and no
        // reload(), which would rebuild the card and wipe the message off it.
        if (!ok && status) { hdCmtCardError(card, commentRefusal('update', status, said)); return; }
        await reload();                            // no answer: the reload shows which one holds, else the next poke does
      },
      async remove(comment) {
        const replies = comment.parentId ? 0 : ctx.replyCountOf(comment);
        const ok = await confirmModal({
          title: comment.parentId ? 'Delete this reply?' : 'Delete this comment?',
          message: `${replies
            ? `This comment and its ${replies} ${replies === 1 ? 'reply' : 'replies'} cannot`
            : 'Comments cannot'} be recovered. This does not change the diff or the run.`,
          confirmLabel: 'Delete',
          danger: true,
        });
        if (!ok) return;
        await jsonResult('DELETE', historyRunUrl(record.id, record, `/comments/${comment.id}`));   // refused or lost: the reload shows it still
        await reload();
      },
      toAsk(comment) { askAboutDiffComment(comment, ctx.replyCountOf(comment), record.id); },
    };
    hdPinpoint?.off();
    pp = decorateDiff({
      pinpoint, doc: document, win: window, pane, trayHost: sec, ctx, runId: record.id, finished: hdRunFinished(data),
      draft: pinpointDraft,
      send: (text) => { openChat(); deps.askPanel?.sendQuoted({ quote: null, text }); },
    });
    hdPinpoint = pp;

    // A comment can name a path the patch does not contain (or the patch may be gone
    // entirely). Such a path gets a SYNTHETIC file row so it is reachable and counts
    // in the badges; selecting it lands in the no-section branch, which renders its
    // detached cards.
    function syntheticCommentRows() {
      const have = new Set(baseRows.map((r) => sectionKey(r.project ?? null, r.f.path)));
      const extra = [];
      for (const [key, list] of cstate.byFile) {
        if (have.has(key)) continue;
        const c = list[0];
        // `f` carries the path and NOTHING else on purpose: fileCountsNode returns an
        // EMPTY chip when `f.added == null`, so a synthetic row shows no counts at all
        // rather than a bogus "+0 −0" for a file that has no diff here. fileStatus()
        // with no `status` and isNew:false lands on 'mod', and renderFile's aria-label
        // degrades to "0 lines added, 0 lines removed".
        extra.push({ project: c.projectKey || null, f: { path: c.path }, isNew: false, synthetic: true });
        have.add(key);
      }
      return extra;
    }

    // renderFileTree's `counts` slot is one-shot and has no update hook, so badges are
    // painted onto the buttons afterwards. `btn.dataset.project` is '' (never null) for
    // a single-project run, and sectionKey('', p) === sectionKey(null, p) === p, so
    // `|| null` below is belt-and-braces, not a fix.
    function paintCommentBadges() {
      for (const btn of rowsHost.querySelectorAll('.hd-diff-file')) {
        const n = hdUnresolved(cstate.byFile.get(sectionKey(btn.dataset.project || null, btn.dataset.path)));
        let badge = btn.querySelector('.hd-cmt-badge');
        if (!n) { badge?.remove(); continue; }
        if (!badge) {
          badge = document.createElement('span');
          badge.className = 'hd-cmt-badge';
          btn.appendChild(badge);
        }
        badge.textContent = String(n);
        badge.title = `${n} unresolved comment${n === 1 ? '' : 's'}`;
      }
    }

    // The tree is re-rendered ONLY when the synthetic-row set moves, and only
    // into rowsHost — never the pane, so the open diff and its window cursor are
    // untouched. `initialKey` re-activates the selected button without firing onPick.
    // @returns the first file node, or null when there is nothing to select.
    function paintFileList({ force = false } = {}) {
      const extra = syntheticCommentRows();
      // Join on a SEPARATOR, never ''. With an empty joiner ['ab','c'] and ['a','bc']
      // hash the same, so a real change to the synthetic-row set would be skipped and
      // the new file row would never appear.
      const sig = extra.map((r) => sectionKey(r.project, r.f.path)).join('\u0001');
      if (!force && sig === cstate.treeSig) { paintCommentBadges(); return null; }
      cstate.treeSig = sig;
      const nodes = buildFileTree([...baseRows, ...extra]);
      const firstNode = firstFile(nodes);
      const tree = renderFileTree(nodes, {
        doc: document,
        initialKey: (lastPick && lastPick.key) || firstNode?.key || null,
        counts: (entry) => fileCountsNode(document, entry.f),
        onPick: (entry, key) => { lastPick = { entry, key }; select(entry, key).catch(() => {}); },
        // The SAME Set across re-renders, mutated by renderFileTree's own toggles:
        // a poke that adds a synthetic row must not silently re-open every folder
        // the user collapsed (the diff pane is kept above; this keeps the file list).
        collapsed: cstate.collapsed,
      });
      // replaceChildren resets scrollTop, and .hd-diff-rows is a 860px scroller.
      const scrolled = rowsHost.scrollTop;
      rowsHost.replaceChildren(tree);
      rowsHost.scrollTop = scrolled;
      paintCommentBadges();
      if (deps.askSide?.shown()) deps.askPanel?.pageChanged?.();   // Ask worca beside the page: the first file opens with no click
      return firstNode;
    }

    // Threads for every comment of this file: under the root's row when that row is
    // in the CURRENT window, in the detached block otherwise. Idempotent — a later
    // window never doubles a thread, a thread already on screen is refreshed IN PLACE
    // (its replies may have grown), and a thread with an open reply draft is left
    // exactly as it is.
    function attachComments(body, meta) {
      const threads = groupCommentThreads(ctx.for(meta.project, meta.path));
      const live = new Set(threads.map((t) => t.root.id));
      const orphans = [];
      for (const thread of threads) {
        const { root } = thread;
        const row = hdRowFor(body, root);
        if (!row) { orphans.push(thread); continue; }
        // The row is in the window now, so this thread belongs under it — UNLESS the
        // detached copy has an open reply draft: re-homing it would delete the
        // composer and the typed text with it. Leave it detached (orphans keeps the
        // block alive and paintDetached refuses to rebuild a drafting thread) and do
        // NOT also render it under the row, which would show one thread twice. The
        // draft's own close calls repaintCards(), and that pass re-homes it.
        const away = body.querySelector(`.hd-cmt-detached [data-thread-id="${cssEscape(root.id)}"]`);
        if (away && away.dataset.draft === '1') { orphans.push(thread); continue; }
        away?.remove();
        const existing = body.querySelector(`.hd-cmt-block [data-thread-id="${cssEscape(root.id)}"]`);
        if (existing) {
          if (existing.dataset.draft !== '1') existing.replaceWith(hdCommentThread(document, thread, ctx));
          continue;
        }
        // A context row carries BOTH numbers, so one row can host an old-side and a
        // new-side block: match on line AND side, and scan the whole run of blocks
        // already following the row rather than only its immediate sibling. A new
        // block goes after the LAST of that run — row.after() would put the later
        // comment above the earlier one. An open composer is a block too; it is
        // skipped, never appended into.
        let block = null;
        let tail = row;
        for (let n = row.nextElementSibling;
          n && n.classList.contains(HD_CMT_BLOCK); n = n.nextElementSibling) {
          tail = n;
          if (n.dataset.composer !== '1'
            && n.dataset.line === String(root.line)
            && n.dataset.side === root.side) { block = n; break; }
        }
        if (!block) {
          block = document.createElement('div');
          block.className = HD_CMT_BLOCK;
          block.dataset.line = String(root.line);
          block.dataset.side = root.side;
          tail.after(block);
        }
        block.appendChild(hdCommentThread(document, thread, ctx));
      }
      // A thread deleted elsewhere (another tab, Ask) leaves; a block left empty goes too.
      for (const stale of body.querySelectorAll('.hd-cmt-block [data-thread-id]')) {
        if (!live.has(stale.dataset.threadId) && stale.dataset.draft !== '1') stale.remove();
      }
      for (const b of body.querySelectorAll(':scope > .hd-cmt-block')) {
        if (b.dataset.composer !== '1' && !b.childElementCount) b.remove();
      }
      paintDetached(body, orphans);
      pp?.paint(cstate.comments);   // Pinpoint: the quoted code's highlights and the fix-run tray
    }

    // A thread whose root anchor is not renderable still shows — at the BOTTOM of the
    // pane, below the truncation / no-textual-diff note.
    //
    // The block is re-appended on EVERY call, not only when it is created: `tail` is
    // null for any file that is not truncated, and the window appender's
    // `body.insertBefore(frag, tail)` degrades to a plain append when tail is null.
    // So on a long-but-not-truncated file the next "Show more" window would land
    // AFTER this block and strand it mid-diff, where it would stay for every further
    // window. appendChild MOVES an already-connected node, so calling it
    // unconditionally is both the fix and a no-op when the block is already last.
    function paintDetached(body, orphans) {
      let block = body.querySelector(':scope > .hd-cmt-detached');
      if (!orphans.length) { block?.remove(); return; }
      if (!block) {
        block = document.createElement('div');
        block.className = 'hd-cmt-detached';
        const head = document.createElement('div');
        head.className = 'hd-cmt-detached-head';
        head.textContent = 'Comments on lines not shown here';
        block.appendChild(head);
      }
      body.appendChild(block);   // create OR re-home: always the last child
      const keep = new Set(orphans.map((t) => t.root.id));
      for (const el of block.querySelectorAll('[data-thread-id]')) {
        if (!keep.has(el.dataset.threadId) && el.dataset.draft !== '1') el.remove();
      }
      for (const thread of orphans) {
        const existing = block.querySelector(`[data-thread-id="${cssEscape(thread.root.id)}"]`);
        if (existing) {
          if (existing.dataset.draft !== '1') existing.replaceWith(hdCommentThread(document, thread, ctx, { detached: true }));
          continue;
        }
        block.appendChild(hdCommentThread(document, thread, ctx, { detached: true }));
      }
    }

    // Patch the CARDS of the body already on screen. NEVER re-run select() — it
    // starts with pane.innerHTML = '', which would discard the window cursor and the
    // scroll position of anyone who had clicked "Show more".
    function repaintCards() {
      const body = pane.querySelector('.hd-diff-body');
      if (!body || !lastMeta) return;
      for (const el of body.querySelectorAll(':scope > .hd-cmt-block, :scope > .hd-cmt-detached')) {
        if (el.dataset.composer === '1') continue;                          // never destroy an open draft
        if (el.querySelector('.hd-cmt-thread[data-draft="1"]')) continue;   // nor an open reply draft — attachComments refreshes its siblings in place
        el.remove();
      }
      attachComments(body, lastMeta);
      // The FIRST comment fetch may have failed, in which case select() rendered
      // this body with canCreate() false and no gutter. Re-arm here so a poke (or a
      // retried fetch) brings the '+' back without forcing a re-select;
      // armCommentGutter is idempotent per body. Unlike select(), this also reaches
      // the two early-return bodies (the "(no textual diff for this file)" notes) —
      // inert, since they carry no .hd-dl-row for the delegated mouseover to match.
      armCommentGutter(body, lastMeta);
    }

    // What a diff-comments-changed poke calls, and what every local mutation calls
    // after its request settles. Refetch, repaint badges + cards. The patch is never
    // refetched (pstate memoizes it) and the diff is never rebuilt.
    async function reload() {
      commentsPromise = null;
      await ensureComments();
      if (!hdPaneLive()) return;
      const late = paintFileList();     // paints the badges on both of its arms
      repaintCards();
      // Nothing was selectable before (no results files) but comments now name one.
      if (!lastPick && late) { lastPick = { entry: late.entry, key: late.key }; await select(late.entry, late.key); }
    }

    // Keyboard path to the "+": the row is display:contents (no box to focus), so the line's code
    // cell is the roving stop, one tabindex=0 per body. Windows only append rows, so focusin re-checks.
    const diffStopCells = (body) => [...body.querySelectorAll('.hd-dl-row')]
      .filter((r) => r.dataset.new || r.dataset.old)
      .map((r) => r.querySelector('.hd-dl-code')).filter(Boolean);
    function ensureStop(body) {
      const list = diffStopCells(body);
      list.forEach((c) => { if (!c.hasAttribute('aria-label')) c.setAttribute('aria-label', 'Diff line, press Tab for comment'); });
      if (list.length && !list.some((c) => c.tabIndex === 0)) list[0].tabIndex = 0;
    }

    // ONE button per body, moved into the hovered row's code cell. A button per row
    // would double the node count the window exists to bound, and
    // `.hd-dl-row{display:contents}` gives the row no box for a CSS :hover to match
    // anyway — so hover is delegated. It rides in `.hd-dl-code`, NEVER in
    // `.hd-dl-src`: the highlighter calls replaceChildren on that span.
    function armCommentGutter(body, meta) {
      if (!ctx.canCreate()) return;                       // no patch: read-only, no creation
      if (ctx.guarded(meta.project, meta.path)) return;   // the floor refuses every line here  [m16]
      ensureStop(body);                                   // also on re-arm: a repaint that replaced rows restores the roving stop
      if (body.dataset.gutterArmed === '1') return;       // idempotent: repaintCards re-arms
      body.dataset.gutterArmed = '1';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hd-cmt-add';
      btn.title = 'Comment on this line';
      btn.setAttribute('aria-label', 'Comment on this line');
      btn.textContent = '+';
      let armed = null;
      const stopCells = () => diffStopCells(body);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!armed || !body.contains(armed)) return;
        // A ctx row carries BOTH numbers; the brief anchors it on the new side.
        const side = armed.dataset.new ? 'new' : 'old';
        const line = Number(armed.dataset.new || armed.dataset.old);
        if (!Number.isSafeInteger(line) || line < 1) return;   // an unnumbered row is not anchorable
        body.querySelector(':scope > .hd-cmt-block[data-composer="1"]')?.remove();  // one draft at a time
        const host = document.createElement('div');
        host.className = HD_CMT_BLOCK;
        host.dataset.composer = '1';
        host.dataset.line = String(line);
        armed.after(host);
        const { wrap, focus } = hdCommentComposer(
          document, { project: meta.project || null, path: meta.path, side, line }, ctx,
          () => host.remove());
        host.appendChild(wrap);
        focus();
      });
      const anchorable = (row) => !!row && !!(row.dataset.new || row.dataset.old);   // no line number -> not anchorable
      const arm = (row) => {
        if (btn.contains(document.activeElement)) return;     // keyboard user is on the +: do not move it
        if (!row || !body.contains(row) || !anchorable(row)) return;
        armed = row;
        const code = row.querySelector('.hd-dl-code');
        if (code && btn.parentElement !== code) code.prepend(btn);
      };
      body.addEventListener('focusin', (e) => {
        ensureStop(body);
        const cell = e.target && e.target.closest ? e.target.closest('.hd-dl-code') : null;
        if (cell) arm(cell.closest('.hd-dl-row'));
      });
      body.addEventListener('focusout', (e) => {
        if (!e.relatedTarget) return;                          // window blur: keep the button where it is
        if (e.relatedTarget.closest && e.relatedTarget.closest('.hd-dl-row') === armed) return;
        if (!btn.contains(e.relatedTarget) && !btn.contains(document.activeElement)) { btn.remove(); armed = null; }
      });
      body.addEventListener('keydown', (e) => {
        const cell = e.target && e.target.closest ? e.target.closest('.hd-dl-code') : null;
        if (!cell || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
        const list = stopCells();
        const next = list[list.indexOf(cell) + (e.key === 'ArrowDown' ? 1 : -1)];
        if (!next) return;
        e.preventDefault();
        cell.tabIndex = -1;
        next.tabIndex = 0;
        next.focus();
      });
      body.addEventListener('mouseover', (e) => {
        arm(e.target && e.target.closest ? e.target.closest('.hd-dl-row') : null);
      });
      body.addEventListener('mouseleave', () => {
        if (btn.contains(document.activeElement)) return;     // keyboard user: keep it
        btn.remove(); armed = null;
      });
    }

    function ensurePatch() {
      if (!pstate.patchPromise) {
        pstate.patchPromise = (async () => {
          pstate.error = null;
          try {
            const res = await fetch(historyRunUrl(record.id, record, '/diff'));
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            pstate.index = patchIndex(splitPatchSections(await res.text()));
          } catch (e) {
            pstate.error = e.message;
            // Drop the memo, exactly as the Logs tab re-arms itself: keeping a SETTLED
            // rejection here would show "Could not load the patch: …" for every file
            // for the life of the screen, recoverable only through Back + reopen.
            // Concurrent awaiters already hold this promise, so they still settle.
            pstate.patchPromise = null;
          }
        })();
      }
      return pstate.patchPromise;
    }

    async function select(entry, fileKey) {
      const epoch = ++pstate.selEpoch;
      pane.innerHTML = '';
      const { head, headEnd } = renderPaneHead(pane, entry);   // the open icon joins headEnd (diff-open-editor.mjs)

      // Both loads, not just the patch — so the first window already has cards and
      // canCreate() is decided before the gutter is armed.
      await Promise.all([ensurePatch(), ensureComments()]);
      if (epoch !== pstate.selEpoch
        || !pane.isConnected
        || !deps.histDetailState?.screen?.contains(pane)) return;

      // The floor is a BASENAME match, so it also catches ordinary files (`*.key`,
      // `**/secrets/**` — src/secrets/README.md is refused). Say so once, here,
      // instead of arming a '+' that only fails on submit.
      if (cstate.patchAvailable && ctx.guarded(entry.project, entry.f.path)) {
        const lock = document.createElement('span');
        lock.className = 'hd-diff-guarded';
        lock.textContent = 'protected path';
        lock.title = 'New comments are not stored for credential-shaped paths (.env*, *.pem, *.key, **/secrets/**, …). Existing comments still show.';
        head.insertBefore(lock, headEnd);
      }

      const section = pstate.index && pstate.index.get(sectionKey(entry.project, entry.f.path));
      const meta = diffSectionMeta(entry, fileKey, section);
      lastMeta = meta;                                   // what repaintCards re-attaches against
      const { body, parsed } = renderFileBody(pane, section, {
        ...diffBody, meta,
        note: pstate.error ? `Could not load the patch: ${pstate.error}` : undefined,
        owns: () => epoch === pstate.selEpoch && !!deps.histDetailState?.screen?.contains(pane),
        onWindow: attachComments,                        // every window, incl. "Show more"; for a note, detached cards below it
        highlight: diffHljsLoader,
      });
      void addOpenIcon(firstChangedLine(parsed)).catch(() => {});
      if (body.querySelector('.hd-dl-row')) armCommentGutter(body, meta);   // once per rendered body with lines

      // The file head's open icon, once the run's Actions model says it may show (a deleted file, a comment-only
      // row, a protected path, an archived run or a blocked checkout get none). Dropped if another file was picked.
      async function addOpenIcon(line) {
        if (entry.f.status === 'D' || entry.synthetic || ctx.guarded(entry.project, entry.f.path)) return;
        const q = runScopeQuery(record);
        const model = await diffEditorModel(record.id, q, { finishedNow: hdRunFinished(data) });
        if (epoch !== pstate.selEpoch || !headEnd.isConnected) return;
        const pick = editorOpenFor(model, { projectKey: entry.project, archived: !!data.state?.archivedAt });
        if (!pick) return;
        headEnd.append(buildOpenFileButton(document, { fileName: entry.f.path.split('/').pop(), label: pick.label, mode: pick.mode,
          onOpen: () => openInEditor(record.id, q, { member: pick.member, workspace: !!model.workspace, file: entry.f.path, line, mode: pick.mode }) }));
      }
    }

    // The file list paints immediately from `results`; the comment load runs in
    // parallel and repaints when it lands, so the first paint is never blocked on a
    // second round trip — while select() still awaits both, so cards attach in the
    // first window rather than a tick later.
    const firstNode = paintFileList({ force: true });
    if (firstNode) {
      lastPick = { entry: firstNode.entry, key: firstNode.key };
      select(firstNode.entry, firstNode.key).catch(() => {});
    } else {
      const none = document.createElement('div');
      none.className = 'hint hd-diff-none';
      none.textContent = '(no files changed)';
      pane.appendChild(none);
    }
    // Publish the poke target BEFORE the first fetch settles: a mutation from another
    // tab can land while this one is still loading.
    hdCommentState = { key: hdStoreKey(record), id: record.id, reload };
    // Bodies are markdown. The renderer loads lazily, so the first paint may be
    // plain text; repaint the cards once it is ready (a no-op when it already was,
    // and nothing happens when it failed — plain text is the fallback, not an error).
    void hdMarkdown.ensure().then((ok) => { if (ok && hdPaneLive()) repaintCards(); });
    void ensureComments().then(() => {
      if (!hdPaneLive()) return;
      // Synthetic rows may appear now (a comment on a path the patch never had, or a
      // run whose patch is gone entirely: the list comes from comments).
      const late = paintFileList();
      if (!lastPick && late) {
        lastPick = { entry: late.entry, key: late.key };
        select(late.entry, late.key).catch(() => {});
      } else if (lastPick) {
        paintCommentBadges();
        repaintCards();
      }
    });
  }

  return {
    pokeOpenDiffTab, buildHdDiff,
    get hdCommentState() { return hdCommentState; }, set hdCommentState(v) { hdCommentState = v; },
  };
}
