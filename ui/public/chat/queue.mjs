// ui/public/chat/queue.mjs — the messages sent while a reply runs: at most three wait per chat, the oldest goes when the reply
// finishes, and each can be edited in place or taken out. The queues themselves (st.queues) stay on the panel's state: a
// chat that is deleted or left takes its own with it.
import { createAttachStore } from '../requirements-attach/store.mjs';
import { renderAttachedCards } from '../requirements-attach/cards.mjs';
import { revalidate } from '../requirements-attach/revalidate.mjs';
import { icon } from '../icons.mjs';
import { sizeInput } from '../ask/composer-parts.mjs';

export const QUEUE_MAX = 3;            // messages a chat may stack while a reply runs (client-side: the server runs one turn per chat)

// Path data of the two glyphs a card's pencil swaps between, drawn in the panel's own weight (ctx.lineIcon).
const ICONS = {
  pencil: ['M12 20h9', 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z'],
  check: 'M5 13l4 4L19 7',
};

/** ctx: { doc, st, el, resolveFetch, fitInput, make, lineIcon, renderChips, turnBusy, motionOk, updateSendStop, sendMessage,
 *  settleSentElsewhere, requirementsOn, attachScope, dropAttached, announce, focusComposer, pageContext }. */
export function createQueue(ctx) {
  const { doc, st, el, resolveFetch, fitInput, make, lineIcon, renderChips, turnBusy, motionOk, updateSendStop, sendMessage,
    settleSentElsewhere, requirementsOn, attachScope, dropAttached, announce, focusComposer, pageContext } = ctx;
  let queueEdit = null;          // {id, item, li, ta}: the queued card whose text is being edited in place (one at a time)
  let queueSeq = 0;              // the queue items' keys (a card's identity across repaints, for its exit and FLIP shift)
  const ghosts = new Map();      // a leaving card's copy → its backstop timer

  function queueOf(id) { return id ? st.queues.get(id) || null : null; }

  /** The composer's draft joins the open chat's queue: text, quote and files are snapshotted and the composer clears. */
  function enqueueDraft(draft) {
    const id = st.threadId;
    if (!id) return false;
    let q = st.queues.get(id);
    if (!q) { q = { items: [], paused: false, draining: false }; st.queues.set(id, q); }
    if (q.items.length >= QUEUE_MAX) {
      announce(`Queue full: ${QUEUE_MAX} messages wait for this reply`);
      renderQueue();
      return false;
    }
    // The page it was typed on rides with it — the person may be elsewhere when it sends.
    const item = { key: `q${++queueSeq}`, text: draft.text, quote: draft.quote || null, files: draft.files.slice(), requirements: (draft.requirements || []).slice(), features: (draft.features || []).map((f) => ({ ...f })), page: draft.page || pageContext(),
      ...(draft.voice ? { voice: true } : {}), ...(draft.supersedes ? { supersedes: draft.supersedes } : {}),
      ...(draft.voiceSendId ? { voiceSendId: draft.voiceSendId } : {}) };
    q.items.push(item);
    if (st.draftFor === id) {
      el.input.value = '';
      st.hist = { idx: -1, draft: '' };
      dropAttached(item.requirements);               // the features travel with the queued text, like the input
      fitInput();                                    // a programmatic clear fires no input event
      st.pendingFiles = [];
      if (st.quote === draft.quote) st.quote = null;
      renderChips();
    } else settleSentElsewhere(id, draft.text);      // a "turn in flight" answer while the next chat loads
    renderQueue();
    announce(`Queued: ${q.items.length} of ${QUEUE_MAX}, sends when the reply finishes`);
    return 'queued';
  }

  /** Send the oldest item of the open chat's queue (one per finished reply). */
  async function drainQueue() {
    const id = st.threadId;
    const q = queueOf(id);
    if (!q) return;
    // A finish seen while an item's POST is out (its turn ran and ended before the 202): drain again after it.
    if (q.draining) { q.again = true; return; }
    if (q.paused || !q.items.length || st.destroyed) return;
    if (st.sending || turnBusy()) return;            // the next ask-done drains
    const item = q.items[0];
    if (queueEdit && queueEdit.item === item) return;   // it waits: saving or cancelling the edit drains
    q.draining = true;
    q.again = false;
    renderQueue();
    announce('Sending the next queued message');
    let r = false;
    try { r = await sendMessage(item); } catch { r = false; }
    q.draining = false;
    if (st.destroyed) return;
    if (r === true) {
      removeQueued(id, item, { sent: true });
      if (q.again && id === st.threadId) { q.again = false; drainQueue(); }
    } else if (r !== 'busy' && q.items.includes(item)) {
      pauseQueue(id);                                // the composer line says why
      if (item.requirements && item.requirements.length) void recheckQueuedFeatures(item);
    }
    else if (id === st.threadId) renderQueue();
  }

  function pauseQueue(id = st.threadId) {
    const q = queueOf(id);
    if (!q || !q.items.length || q.paused) return;
    q.paused = true;
    if (id === st.threadId) { renderQueue(); announce('Queue paused'); }
  }

  function resumeQueue() {
    const q = queueOf(st.threadId);
    if (!q) return;
    q.paused = false;
    const hadFocus = doc.activeElement === el.queueResume;
    renderQueue();
    if (hadFocus) focusComposer();                    // the button hides itself: focus must not fall to the page
    announce('Queue resumed');
    drainQueue();                                     // sends now when idle; else the next clean finish sends
  }

  function removeQueued(id, item, { sent = false, silent = false } = {}) {
    const q = queueOf(id);
    if (!q) return;
    const i = q.items.indexOf(item);
    if (i < 0) return;
    q.items.splice(i, 1);
    if (!q.items.length) st.queues.delete(id);
    if (id === st.threadId) renderQueue({ leaving: item.key, sent });
    if (!silent && id === st.threadId) announce(sent ? 'Queued message sent' : 'Removed from the queue');
  }

  /** The pencil or a card's text: the text turns into a textarea in place — the item keeps its place, files and quote.
   *  Not the item being sent. */
  function startQueueEdit(item) {
    const id = st.threadId;
    const q = queueOf(id);
    if (!q || !q.items.includes(item) || (q.draining && q.items[0] === item)) return;
    if (queueEdit) {
      if (queueEdit.item === item) { queueEdit.ta.focus(); return; }
      endQueueEdit(true, { refocus: false });
    }
    const li = [...el.queueList.children].find((c) => c.dataset.key === item.key);
    if (!li) return;
    const ta = make('textarea', 'ask-queue-edit');
    ta.rows = 1;
    ta.value = item.text;
    ta.addEventListener('input', () => sizeInput(ta));
    ta.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); endQueueEdit(true); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); endQueueEdit(false); }
    });
    // Why: Closing without a save here would lose the text the person typed before they clicked elsewhere.
    ta.addEventListener('blur', () => { if (queueEdit && queueEdit.ta === ta) endQueueEdit(true, { refocus: false }); });
    queueEdit = { id, item, li, ta };
    li.classList.add('is-editing');
    li.querySelector('.ask-queue-text').after(ta);
    renderQueue();
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
    sizeInput(ta);
  }

  /** Drop the open edit's field; with `save` its text becomes the item's (non-empty only). Paints nothing.
   *  @returns {'saved'|'emptied'|'same'|'gone'} */
  function closeQueueEdit(save) {
    const ed = queueEdit;
    queueEdit = null;
    ed.ta.remove();
    ed.li.classList.remove('is-editing');
    const q = queueOf(ed.id);
    if (!q || !q.items.includes(ed.item)) return 'gone';
    const text = ed.ta.value.trim();
    if (!save || text === ed.item.text) return 'same';
    if (!text) return 'emptied';
    ed.item.text = text;
    return 'saved';
  }

  /** Save (Enter, ✓, blur with a change) or cancel (Escape, blur without one). Saving empty text removes the item,
   *  like ×. Focus goes back to the card's text; a first item the edit held back drains now if the chat is idle. */
  function endQueueEdit(save, { refocus = true } = {}) {
    const ed = queueEdit;
    if (!ed) return;
    const how = closeQueueEdit(save);
    const open = ed.id === st.threadId;
    if (how === 'emptied') {
      if (refocus && open) removeQueuedByUser(ed.item); else removeQueued(ed.id, ed.item);
    } else if (open) {
      renderQueue();
      if (how === 'saved') announce('Queued message updated');
      if (refocus && ed.li.isConnected) ed.li.querySelector('.ask-queue-text').focus();
    }
    const q = queueOf(ed.id);
    if (open && how !== 'emptied' && q && q.items[0] === ed.item && !q.draining) drainQueue();
  }

  function queueExcerpt(text) { const line = String(text).split('\n').find((l) => l.trim()) || ''; return line.trim(); }

  /** A new card: its parts are built once; fillQueueCard keeps text, position and state current.
   *  Only a new card plays the entry animation — a kept card must not, or it hides the FLIP shift. */
  function queueCard(item) {
    const li = make('li', 'ask-queue-item is-entering');
    li.dataset.key = item.key;
    li.setAttribute('data-ask-queue-item', '');
    li.addEventListener('animationend', () => li.classList.remove('is-entering'), { once: true });
    const txt = make('button', 'ask-queue-text', queueExcerpt(item.text));
    txt.type = 'button';
    txt.title = 'Edit this message';
    txt.addEventListener('click', () => startQueueEdit(item));
    li.appendChild(txt);
    const extras = [];
    if (item.files.length) extras.push(`${item.files.length} file${item.files.length === 1 ? '' : 's'}`);
    if (item.quote) extras.push('quote');
    if (extras.length) li.appendChild(make('span', 'ask-queue-meta', extras.join(' · ')));
    const feats = make('div', 'ask-chips ask-queue-features');
    feats.setAttribute('data-ask-queue-features', '');
    feats.hidden = true;
    li.appendChild(feats);
    // The pencil turns into ✓ (Save) while the card is edited.
    const pen = make('button', 'ask-queue-pen');
    pen.type = 'button';
    // Why: Without this the press blurs and saves, then the click opens the edit again and the queue waits.
    pen.addEventListener('mousedown', (e) => { if (li.classList.contains('is-editing')) e.preventDefault(); });   // keep the field's focus: no blur-save first
    pen.addEventListener('click', () => { if (queueEdit && queueEdit.item === item) endQueueEdit(true); else startQueueEdit(item); });
    li.appendChild(pen);
    const x = make('button', 'btn btn-sm btn-quiet btn-icon ask-queue-x');
    x.type = 'button';
    x.setAttribute('aria-label', 'Remove from the queue');
    x.append(icon(doc, 'x', 14));
    x.addEventListener('click', () => removeQueuedByUser(item));
    li.appendChild(x);
    return li;
  }

  function fillQueueCard(li, item, pos, total, q) {
    const sending = q.draining && q.items[0] === item;
    li.classList.toggle('is-sending', sending);
    const editing = !!queueEdit && queueEdit.item === item;
    const txt = li.querySelector('.ask-queue-text');
    const pen = li.querySelector('.ask-queue-pen');
    const x = li.querySelector('.ask-queue-x');
    txt.disabled = sending;
    pen.disabled = sending;
    x.disabled = sending;
    const feats = li.querySelector('.ask-queue-features');
    if (feats) {
      const shown = requirementsOn() ? (item.features || []) : [];
      renderAttachedCards(feats, shown, { onRemove: (seq) => removeQueuedFeature(item, seq), flagOn: requirementsOn });
      feats.hidden = !shown.length;
    }
    txt.textContent = queueExcerpt(item.text);
    txt.setAttribute('aria-label', `Queued message ${pos} of ${total}${pos === 1 ? ', sends next' : ''}: ${queueExcerpt(item.text)}. Edit`);
    if (pen.dataset.mode !== (editing ? 'save' : 'edit')) {
      pen.dataset.mode = editing ? 'save' : 'edit';
      pen.replaceChildren(lineIcon(editing ? ICONS.check : ICONS.pencil, 13, 2));
    }
    pen.setAttribute('aria-label', `${editing ? 'Save' : 'Edit'} queued message ${pos}`);
    pen.title = editing ? 'Save' : 'Edit';
    if (editing) queueEdit.ta.setAttribute('aria-label', `Edit queued message ${pos}`);
    x.setAttribute('aria-label', `Remove queued message ${pos}`);
  }

  /** × on a queued message's feature card: the message keeps its text and loses that feature (a refused one can be cleared). */
  function removeQueuedFeature(item, seq) {
    item.requirements = (item.requirements || []).filter((r) => r.seq !== seq);
    item.features = (item.features || []).filter((f) => f.seq !== seq);
    renderQueue();
  }
  /** A queued message the server refused for its features: read their statuses afresh so the cards say why. */
  async function recheckQueuedFeatures(item) {
    if (!item.features || !item.features.length) return;
    const tmp = createAttachStore({ storage: null, key: 'queued' });
    tmp.add(item.features);
    await revalidate(tmp, resolveFetch, attachScope(), requirementsOn).catch(() => null);
    const by = new Map(tmp.get().items.map((i) => [i.seq, i]));
    item.features = item.features.map((f) => by.get(f.seq) || f);
    renderQueue();
  }

  /** × on a card: the item leaves and focus goes to a neighbour card (or the input), not to the page body. */
  function removeQueuedByUser(item) {
    const shown = [...el.queueList.children];
    const at = shown.findIndex((li) => li.dataset.key === item.key);
    removeQueued(st.threadId, item);
    const left = [...el.queueList.children];
    const next = left[Math.min(at, left.length - 1)];
    if (next) next.querySelector('.ask-queue-text').focus();
    else focusComposer();
  }

  /** Repaint the open chat's queue, keyed by item: shown cards are kept and updated, new ones created. `leaving`: the
   *  key of a card just sent or removed — its clone slides out while the rest shift (FLIP). Motion is skipped under
   *  prefers-reduced-motion; the data is already final either way. */
  function renderQueue({ leaving = null, sent = false } = {}) {
    if (!el.queue) return;
    const q = queueOf(st.threadId);
    const items = q ? q.items : [];
    const shown = [...el.queueList.children];
    const hadFocus = el.queueList.contains(doc.activeElement);
    const motion = motionOk() && shown.length > 0;
    const before = motion ? new Map(shown.map((li) => [li.dataset.key, li.getBoundingClientRect()])) : null;
    if (motion && leaving) {
      const old = shown.find((li) => li.dataset.key === leaving);
      if (old) spawnQueueGhost(old, sent);
    }
    const kept = new Map(shown.map((li) => [li.dataset.key, li]));
    // Newest on top, oldest last — next to the input box it will be sent from.
    const want = items.map((it, i) => {
      const li = kept.get(it.key) || queueCard(it);
      fillQueueCard(li, it, i + 1, items.length, q);
      return li;
    }).reverse();
    // A card edited in another chat, or whose item went away, keeps a non-empty change and closes its field.
    if (queueEdit && !want.includes(queueEdit.li)) closeQueueEdit(true);
    for (const li of shown) if (!want.includes(li)) li.remove();
    // Why: Moving a kept card drops its focus: an open edit would close half-typed and that text would be sent.
    want.forEach((li, i) => { if (el.queueList.children[i] !== li) el.queueList.insertBefore(li, el.queueList.children[i] || null); });
    el.queue.hidden = !items.length;
    // A focused card that left (sent or removed) or turned to sending: focus goes to the input, not the page.
    const at = doc.activeElement;
    if (hadFocus && (!el.queueList.contains(at) || at.disabled)) focusComposer();
    const paused = !!q && q.paused;
    el.queueResume.hidden = !paused;
    el.queueNote.textContent = paused ? 'Queue paused'
      : items.length >= QUEUE_MAX ? 'Queue full: sends when the reply finishes'
        : 'Sends when the reply finishes';
    if (before) {
      for (const li of el.queueList.children) {
        const was = before.get(li.dataset.key);
        if (!was) continue;
        const dy = was.top - li.getBoundingClientRect().top;
        if (!dy) continue;
        li.style.transition = 'none';
        li.style.transform = `translateY(${dy}px)`;
        void li.offsetHeight;                        // commit the start position before the transition runs
        li.style.transition = '';
        li.style.transform = '';
      }
    }
    updateSendStop();
  }

  function spawnQueueGhost(li, sent) {
    const host = el.queue.parentNode;
    if (!host) return;
    const box = host.getBoundingClientRect();
    const r = li.getBoundingClientRect();
    const ghost = li.cloneNode(true);
    ghost.classList.remove('is-entering');           // its entry animation would outrank the exit one
    ghost.classList.add('ask-queue-ghost');
    if (sent) ghost.classList.add('is-sent');
    ghost.removeAttribute('data-ask-queue-item');
    ghost.setAttribute('data-ask-queue-ghost', '');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.inert = true;
    ghost.style.top = `${r.top - box.top}px`;
    ghost.style.left = `${r.left - box.left}px`;
    ghost.style.width = `${r.width}px`;
    host.appendChild(ghost);
    const done = () => { clearTimeout(ghosts.get(ghost)); ghosts.delete(ghost); ghost.remove(); };
    ghost.addEventListener('animationend', done, { once: true });
    const t = setTimeout(done, 400);                 // backstop: no animationend (hidden tab, reduced motion set late)
    if (t && typeof t.unref === 'function') t.unref();
    ghosts.set(ghost, t);
  }

  /** Every queue is forgotten, and no copy of a card is waited for. */
  function destroy() {
    st.queues.clear();
    for (const t of ghosts.values()) clearTimeout(t);
    ghosts.clear();
  }

  return { queueOf, enqueueDraft, drainQueue, pauseQueue, resumeQueue, renderQueue, destroy };
}
