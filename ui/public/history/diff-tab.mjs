import { jsonResult, refusalText } from '../http.mjs';
import { button, svg } from '../dom.mjs';
import { buildOpenFileButton, editorOpenFor, firstChangedLine } from '../diff-open-editor.mjs';
import { patchIndex, sectionKey, splitPatchSections } from '../../../src/shared/diff-view.mjs';
import { stamp } from '../../../src/shared/format.mjs';
import { diffFileRows, diffSectionMeta, diffTotals, fileCountsNode, renderDiffGrid, renderFileBody, renderPaneHead } from '../diff-pane.mjs';
import { buildFileTree, firstFile, renderFileTree } from '../file-tree.mjs';
import { commentWhen, groupCommentThreads } from '../comment-thread.mjs';
import { decorateDiff } from '../pinpoint-surfaces.mjs';
import { coalesce, COMMENT_POKE_MS, cssEscape, runScopeQuery } from '../page-util.mjs';

const HD_CMT_BLOCK = 'hd-cmt-block';

function hdCommentIndex(list) {
  const byFile = new Map();
  for (const c of Array.isArray(list) ? list : []) {
    const key = sectionKey(c.projectKey || null, c.path);
    if (!byFile.has(key)) byFile.set(key, []);
    byFile.get(key).push(c);
  }
  return byFile;
}

const hdUnresolved = (list) => (list || []).filter((c) => !c.resolved && !c.parentId).length;

function hdRowFor(body, comment) {
  const attr = comment.side === 'old' ? 'data-old' : 'data-new';
  return body.querySelector(`.hd-dl-row[${attr}="${cssEscape(String(comment.line))}"]`);
}

function hdCmtIcon(doc, kind) {
  const paths = kind === 'reply'
    ? ['M3 3.75h10a1.25 1.25 0 0 1 1.25 1.25v5.5A1.25 1.25 0 0 1 13 11.75H7.5L4.5 14v-2.25H3A1.25 1.25 0 0 1 1.75 10.5V5A1.25 1.25 0 0 1 3 3.75Z', 'M5 7h6M5 9.25h4']
    : ['M5.5 8h5', ...(kind === 'plus' ? ['M8 5.5v5'] : [])];
  return svg(doc, 'svg', { viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5',
    'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
  kind === 'reply' ? null : svg(doc, 'circle', { cx: 8, cy: 8, r: '6.25' }),
  paths.map((d) => svg(doc, 'path', { d })));
}

function hdCmtToggleLabel(doc, btn, collapsed, n) {
  btn.replaceChildren(hdCmtIcon(doc, collapsed ? 'plus' : 'minus'),
    doc.createTextNode(`${collapsed ? 'Show' : 'Hide'} replies (${n})`));
  btn.setAttribute('aria-expanded', String(!collapsed));
}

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

function hdRunFinished(data) {
  return String(data?.state?.status || '').toLowerCase() === 'done';
}

function hdPartialDiffNotice(doc) {
  const note = doc.createElement('div');
  note.className = 'hd-diff-partial';
  note.textContent = 'This run did not finish. The diff is a snapshot of the worktree at the moment it '
    + 'stopped, so it may contain partially written files, and any review findings come from the '
    + 'cycles that completed.';
  return note;
}

export function gitOnlyResults(results, folderKeys) {
  if (!results || !results.perProject || !Array.isArray(folderKeys) || !folderKeys.length) return results;
  const perProject = Object.fromEntries(Object.entries(results.perProject).filter(([k]) => !folderKeys.includes(k)));
  const summary = { ...(results.summary || {}) };
  for (const k of ['filesNew', 'filesChanged', 'filesDeleted', 'linesAdded', 'linesRemoved']) summary[k] = Object.values(perProject).reduce((t, r) => t + (Number(r && r.summary && r.summary[k]) || 0), 0);
  return { ...results, perProject, summary };
}

const commentRefusal = (what, status, data) => (status ? data.error || `could not ${what} (${status})` : refusalText(status));

export function createDiffTab({ deps }) {
  const {
    hdMarkdown, diffHljsLoader, pinpoint, diffBody, personLabel, pinpointDraft, confirmModal, diffEditorModel,
    openInEditor, historyRunUrl, hdStoreKey, hdFolderMembers, openChat, askAboutDiffComment,
  } = deps;

  const pokeOpenDiffTab = coalesce(() => { if (hdCommentState) void hdCommentState.reload(); }, COMMENT_POKE_MS);
  let hdCommentState = null;
  let hdPinpoint = null;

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

  function hdCommentCard(doc, comment, ctx, { detached = false, reply = false, last = false, replyCount = 0, root = null, threadEl = null } = {}) {
    const card = doc.createElement('div');
    card.className = `hd-cmt-card ${reply ? 'reply' : 'root'}${detached ? ' detached' : ''}`;
    card.dataset.commentId = comment.id;

    const head = doc.createElement('div');
    head.className = 'hd-cmt-head';
    if (comment.author === 'ask') {
      const mark = doc.createElement('span');
      mark.className = 'hd-cmt-mark';
      mark.setAttribute('aria-hidden', 'true');
      head.appendChild(mark);
    }
    const who = doc.createElement('span');
    who.className = 'hd-cmt-author';
    const author = personLabel(comment.authorName);
    who.textContent = comment.author === 'ask' ? 'Worca' : (!author || author === 'you' ? 'You' : author);
    const when = doc.createElement('time');
    when.className = 'hd-cmt-time';
    when.dateTime = comment.createdAt || '';
    when.title = stamp(comment.createdAt);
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
    if (reply || comment.parentId) {
      foot.appendChild(act('hd-cmt-delete', 'Delete', () => { void ctx.remove(comment); }));
      if (reply && last) actions.appendChild(act('hd-cmt-reply', 'Reply', () => ctx.openReply(root, threadEl), 'reply'));
    } else {
      if (replyCount) {
        const toggle = act('hd-cmt-toggle', '', () => ctx.toggleCollapsed(comment, threadEl, toggle));
        hdCmtToggleLabel(doc, toggle, ctx.isCollapsed(comment.id), replyCount);
        foot.appendChild(toggle);
      } else {
        foot.appendChild(doc.createElement('span'));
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

  function hdReplyRow(doc, comment, ctx, { last, root, threadEl }) {
    const row = doc.createElement('div');
    row.className = `hd-cmt-reply-row ${comment.author === 'ask' ? 'ask' : 'user'}`;
    row.appendChild(hdCommentCard(doc, comment, ctx, { reply: true, last, root, threadEl }));
    return row;
  }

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
    actions.append(cancel, save);
    wrap.append(title, ta, pv, msg, actions);

    const focus = () => { try { ta.focus(); } catch {} };
    const setMode = (preview) => {
      tabText.setAttribute('aria-selected', String(!preview));
      tabPreview.setAttribute('aria-selected', String(preview));
      ta.hidden = preview;
      pv.hidden = !preview;
      if (!preview) { if (wrap.isConnected) focus(); return; }
      if (wrap.isConnected) { try { tabPreview.focus(); } catch {} }
      const text = ta.value.trim();
      const out = text && hdMarkdown.isReady() ? hdMarkdown.render(text) : { kind: 'plain' };
      pv.className = `hd-cmt-preview hd-cmt-body${out.kind === 'md' ? ' ask-md' : ''}`;
      if (out.kind === 'md') { pv.replaceChildren(out.frag); void hdMarkdown.highlight(pv); }
      else pv.textContent = text;
    };
    setMode(false);
    tabText.addEventListener('click', (e) => { e.stopPropagation(); setMode(false); });
    tabPreview.addEventListener('click', (e) => { e.stopPropagation(); setMode(true); });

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
    wrap.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.isComposing) { e.preventDefault(); void submit(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); }
    });
    return { wrap, focus };
  }
  function buildHdDiff(sec, record, data) {
    sec.innerHTML = '';
    hdCommentState = null;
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
    if (!hdRunFinished(data)) sec.append(hdPartialDiffNotice(document));
    const { pane, rowsHost } = renderDiffGrid({ host: sec, head: diffTotals(document, results) });

    const baseRows = diffFileRows(results);
    const pstate = { index: null, patchPromise: null, error: null, selEpoch: 0 };
    let pp = null;

    const cstate = { comments: [], byFile: new Map(), patchAvailable: false, treeSig: null,
      guarded: new Set(),
      collapsed: new Set(),
      collapsedThreads: new Set() };
    let commentsPromise = null;
    let lastPick = null;
    let lastMeta = null;

    const hdPaneLive = () => pane.isConnected && !!deps.histDetailState?.screen?.contains(pane);

    async function fetchComments() {
      const { ok, data: out } = await jsonResult('GET', historyRunUrl(record.id, record, '/comments'));
      if (ok && Array.isArray(out.comments)) {
        cstate.comments = out.comments;
        cstate.patchAvailable = !!out.patchAvailable;
        cstate.guarded = new Set(Array.isArray(out.protectedPaths) ? out.protectedPaths : []);
      } else {
        cstate.patchAvailable = false;
      }
      cstate.byFile = hdCommentIndex(cstate.comments);
    }
    function ensureComments() {
      if (!commentsPromise) commentsPromise = fetchComments();
      return commentsPromise;
    }

    const ctx = {
      canCreate: () => cstate.patchAvailable,
      guarded: (project, path) => cstate.guarded.has(sectionKey(project || null, path)),
      for: (project, path) => cstate.byFile.get(sectionKey(project || null, path)) || [],
      async create(anchor, body) {
        const { ok, status, data: said } = await jsonResult('POST', historyRunUrl(record.id, record, '/comments'), {
          ...(anchor.project ? { project: anchor.project } : {}),
          path: anchor.path, side: anchor.side, line: anchor.line, body,
        });
        if (!ok) return commentRefusal('save', status, said);
        await reload();
        return null;
      },
      async reply(root, body) {
        const { ok, status, data: said } = await jsonResult('POST', historyRunUrl(record.id, record, `/comments/${root.id}/replies`), { body });
        if (!ok) return commentRefusal('save', status, said);
        await reload();
        return null;
      },
      replyCountOf: (root) => ctx.for(root.projectKey, root.path).filter((c) => c.parentId === root.id).length,
      isCollapsed: (rootId) => cstate.collapsedThreads.has(rootId),
      toggleCollapsed(root, threadEl, btn) {
        const on = !cstate.collapsedThreads.has(root.id);
        if (on) cstate.collapsedThreads.add(root.id); else cstate.collapsedThreads.delete(root.id);
        threadEl?.classList.toggle('collapsed', on);
        if (btn) hdCmtToggleLabel(document, btn, on, ctx.replyCountOf(root));
      },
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
          repaintCards();
        }, { mode: 'reply', root });
        row.appendChild(wrap);
        col.appendChild(row);
        focus();
      },
      async setResolved(comment, resolved, card = null) {
        const { ok, status, data: said } = await jsonResult('PATCH', historyRunUrl(record.id, record, `/comments/${comment.id}`), { resolved });
        if (!ok && status) { hdCmtCardError(card, commentRefusal('update', status, said)); return; }
        await reload();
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
        await jsonResult('DELETE', historyRunUrl(record.id, record, `/comments/${comment.id}`));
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

    function syntheticCommentRows() {
      const have = new Set(baseRows.map((r) => sectionKey(r.project ?? null, r.f.path)));
      const extra = [];
      for (const [key, list] of cstate.byFile) {
        if (have.has(key)) continue;
        const c = list[0];
        extra.push({ project: c.projectKey || null, f: { path: c.path }, isNew: false, synthetic: true });
        have.add(key);
      }
      return extra;
    }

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

    function paintFileList({ force = false } = {}) {
      const extra = syntheticCommentRows();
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
        collapsed: cstate.collapsed,
      });
      const scrolled = rowsHost.scrollTop;
      rowsHost.replaceChildren(tree);
      rowsHost.scrollTop = scrolled;
      paintCommentBadges();
      if (deps.askSide?.shown()) deps.askPanel?.pageChanged?.();
      return firstNode;
    }

    function attachComments(body, meta) {
      const threads = groupCommentThreads(ctx.for(meta.project, meta.path));
      const live = new Set(threads.map((t) => t.root.id));
      const orphans = [];
      for (const thread of threads) {
        const { root } = thread;
        const row = hdRowFor(body, root);
        if (!row) { orphans.push(thread); continue; }
        const away = body.querySelector(`.hd-cmt-detached [data-thread-id="${cssEscape(root.id)}"]`);
        if (away && away.dataset.draft === '1') { orphans.push(thread); continue; }
        away?.remove();
        const existing = body.querySelector(`.hd-cmt-block [data-thread-id="${cssEscape(root.id)}"]`);
        if (existing) {
          if (existing.dataset.draft !== '1') existing.replaceWith(hdCommentThread(document, thread, ctx));
          continue;
        }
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
      for (const stale of body.querySelectorAll('.hd-cmt-block [data-thread-id]')) {
        // Why: A thread deleted elsewhere stays while its reply is open, or the text being typed is lost.
        if (!live.has(stale.dataset.threadId) && stale.dataset.draft !== '1') stale.remove();
      }
      for (const b of body.querySelectorAll(':scope > .hd-cmt-block')) {
        if (b.dataset.composer !== '1' && !b.childElementCount) b.remove();
      }
      paintDetached(body, orphans);
      pp?.paint(cstate.comments);
    }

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
      body.appendChild(block);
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

    function repaintCards() {
      const body = pane.querySelector('.hd-diff-body');
      if (!body || !lastMeta) return;
      for (const el of body.querySelectorAll(':scope > .hd-cmt-block, :scope > .hd-cmt-detached')) {
        if (el.dataset.composer === '1') continue;
        if (el.querySelector('.hd-cmt-thread[data-draft="1"]')) continue;
        el.remove();
      }
      attachComments(body, lastMeta);
      armCommentGutter(body, lastMeta);
    }

    async function reload() {
      commentsPromise = null;
      await ensureComments();
      if (!hdPaneLive()) return;
      const late = paintFileList();
      repaintCards();
      if (!lastPick && late) { lastPick = { entry: late.entry, key: late.key }; await select(late.entry, late.key); }
    }

    const diffStopCells = (body) => [...body.querySelectorAll('.hd-dl-row')]
      .filter((r) => r.dataset.new || r.dataset.old)
      .map((r) => r.querySelector('.hd-dl-code')).filter(Boolean);
    function ensureStop(body) {
      const list = diffStopCells(body);
      list.forEach((c) => { if (!c.hasAttribute('aria-label')) c.setAttribute('aria-label', 'Diff line, press Tab for comment'); });
      if (list.length && !list.some((c) => c.tabIndex === 0)) list[0].tabIndex = 0;
    }

    function armCommentGutter(body, meta) {
      if (!ctx.canCreate()) return;
      if (ctx.guarded(meta.project, meta.path)) return;
      ensureStop(body);
      if (body.dataset.gutterArmed === '1') return;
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
        const side = armed.dataset.new ? 'new' : 'old';
        const line = Number(armed.dataset.new || armed.dataset.old);
        if (!Number.isSafeInteger(line) || line < 1) return;
        body.querySelector(':scope > .hd-cmt-block[data-composer="1"]')?.remove();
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
      const anchorable = (row) => !!row && !!(row.dataset.new || row.dataset.old);
      const arm = (row) => {
        if (btn.contains(document.activeElement)) return;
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
        if (!e.relatedTarget) return;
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
        if (btn.contains(document.activeElement)) return;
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
            // Why: A failed load must not stay memoized: every file would show the error until the page is reopened.
            pstate.patchPromise = null;
          }
        })();
      }
      return pstate.patchPromise;
    }

    async function select(entry, fileKey) {
      const epoch = ++pstate.selEpoch;
      pane.innerHTML = '';
      const { head, headEnd } = renderPaneHead(pane, entry);

      await Promise.all([ensurePatch(), ensureComments()]);
      if (epoch !== pstate.selEpoch
        || !pane.isConnected
        || !deps.histDetailState?.screen?.contains(pane)) return;

      if (cstate.patchAvailable && ctx.guarded(entry.project, entry.f.path)) {
        const lock = document.createElement('span');
        lock.className = 'hd-diff-guarded';
        lock.textContent = 'protected path';
        lock.title = 'New comments are not stored for credential-shaped paths (.env*, *.pem, *.key, **/secrets/**, …). Existing comments still show.';
        head.insertBefore(lock, headEnd);
      }

      const section = pstate.index && pstate.index.get(sectionKey(entry.project, entry.f.path));
      const meta = diffSectionMeta(entry, fileKey, section);
      lastMeta = meta;
      const { body, parsed } = renderFileBody(pane, section, {
        ...diffBody, meta,
        note: pstate.error ? `Could not load the patch: ${pstate.error}` : undefined,
        owns: () => epoch === pstate.selEpoch && !!deps.histDetailState?.screen?.contains(pane),
        onWindow: attachComments,
        highlight: diffHljsLoader,
      });
      void addOpenIcon(firstChangedLine(parsed)).catch(() => {});
      if (body.querySelector('.hd-dl-row')) armCommentGutter(body, meta);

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
    // Why: Set before the first load ends: a comment that lands meanwhile would otherwise not show.
    hdCommentState = { key: hdStoreKey(record), id: record.id, reload };
    void hdMarkdown.ensure().then((ok) => { if (ok && hdPaneLive()) repaintCards(); });
    void ensureComments().then(() => {
      if (!hdPaneLive()) return;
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
