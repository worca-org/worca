import { createSheet } from '../design-system/layers.mjs';
import { newCard, needsTick, isIncluded, isReady, isUpToDate, footState, sheetTitle, previewedLabel } from './update-model.mjs';
import { renderUpdateCard, renderUpdateFoot } from './update-view.mjs';
import { h as make } from '../dom.mjs';

const list = (v) => (Array.isArray(v) ? v : []);

export function createUpdateReview({ doc, win, page, deps }) {
  let token = 0;
  let applying = false;
  let running = null;
  let current = null;
  const sheet = createSheet({ doc, win, onClose: () => {
    token += 1;
    const a = doc.activeElement;
    if (sheet.root.classList.contains('hidden') && (!a || a === doc.body || sheet.root.contains(a))) doc.querySelector('.mk-tab[data-tab="installed"]')?.focus();
  } });
  const url = (card) => `/api/plugins/${encodeURIComponent(card.name)}/update`;

  const mine = () => sheet.panel.dataset.mode === 'update';
  const ours = (cur) => !!cur && cur.t === token && mine();
  const live = (cur) => ours(cur) && sheet.isOpen();

  function paintCard(cur, card) {
    if (!ours(cur)) return null;
    const old = [...cur.list.children].find((n) => n.dataset.name === card.name);
    const had = !!old?.contains(doc.activeElement);
    const fresh = renderUpdateCard(doc, card);
    if (old) old.replaceWith(fresh); else cur.list.append(fresh);
    if (had) (fresh.querySelector('.mk-disc') || sheet.panel).focus();
    return fresh;
  }

  function paintHead(cur) {
    if (ours(cur)) cur.when.textContent = previewedLabel(cur.cards);
  }

  function paintFoot(cur) {
    if (!ours(cur)) return;
    const hadFocus = sheet.foot.contains(doc.activeElement) || doc.activeElement === sheet.panel;
    const nodes = renderUpdateFoot(doc, footState(cur.cards));
    for (const b of nodes) {
      if (b.tagName !== 'BUTTON') continue;
      if (applying) b.disabled = true;
      b.addEventListener('click', () => onFoot(cur, b.dataset.act));
    }
    sheet.replace({ foot: nodes });
    if (hadFocus && sheet.isOpen()) {
      const go = nodes.find((n) => n.dataset?.act === 'go');
      if (go && !go.disabled) go.focus(); else sheet.panel.focus();
    }
  }

  async function previewCard(cur, card) {
    if (!live(cur)) return;
    const r = await deps.api('POST', url(card), {}, { asks: true });
    if (!live(cur)) return;
    const p = r?.ok ? r.data?.preview : null;
    if (p && typeof p === 'object' && typeof p.candidateSha === 'string' && p.candidateSha) {
      card.preview = p;
      card.error = null;
      if (isUpToDate(p)) card.state = 'uptodate';
      else { card.state = 'review'; card.expanded = needsTick(card); }
    } else if (r?.status === 409 && r.data?.code === 'GIT_MISSING') {
      card.state = 'failed';
      card.error = { message: null, gitMissing: true, phase: 'preview' };
    } else {
      card.state = 'failed';
      card.error = { message: r?.data?.error || 'update preview failed', gitMissing: false, phase: 'preview' };
    }
    paintCard(cur, card);
    paintHead(cur);
    paintFoot(cur);
  }

  async function run(cur, targets) {
    if (applying || !targets.length) return;
    applying = true;
    sheet.setBusy(true);
    paintFoot(cur);
    try {
      for (const card of targets) {
        if (!isReady(card)) continue;
        card.state = 'applying';
        card.error = null;
        paintCard(cur, card);
        const r = await deps.api('POST', url(card), { confirm: true, candidateSha: card.preview.candidateSha });
        if (r?.ok) card.state = r.data?.updated === false ? 'uptodate' : 'done';
        else if (r?.status === 409 && r.data?.code === 'STALE_PREVIEW') {
          card.state = 'loading';
          paintCard(cur, card);
          await previewCard(cur, card);
          if (card.state === 'review') { card.stale = true; card.reviewed = false; card.expanded = true; }
        } else if (r?.status === 409 && r.data?.code === 'GIT_MISSING') {
          card.state = 'failed';
          card.error = { message: null, gitMissing: true, phase: 'apply' };
        } else {
          card.state = 'failed';
          card.error = { message: r?.data?.error || 'update failed', gitMissing: false, phase: 'apply' };
        }
        paintCard(cur, card);
        paintFoot(cur);
      }
    } finally {
      applying = false;
      sheet.setBusy(false);
    }
    if (targets.some((c) => c.state === 'done')) deps.invalidateAgentCaches?.();
    await page.load();
    paintHead(current);
    paintFoot(current);
  }

  function onFoot(cur, act) {
    if (!ours(cur) || applying) return;
    const fs = footState(cur.cards);
    if (act === 'go' && fs.finished) { close(); return; }
    const targets = act === 'go' ? (fs.enabled ? cur.cards.filter(isIncluded) : []) : act === 'only' ? cur.cards.filter(isReady) : [];
    if (targets.length) running = run(cur, targets);
  }

  function onListChange(cur, ev) {
    if (!ours(cur)) return;
    const input = ev.target;
    const card = cur.cards.find((c) => c.name === input?.dataset?.name);
    if (!card) return;
    if (input.classList.contains('mk-include')) card.include = !!input.checked;
    else if (input.classList.contains('mk-reviewed')) card.reviewed = !!input.checked;
    else return;
    paintFoot(cur);
  }

  function onListClick(cur, ev) {
    if (!ours(cur)) return;
    const disc = ev.target.closest?.('.mk-disc');
    if (!disc || !cur.list.contains(disc)) return;
    const card = cur.cards.find((c) => c.name === disc.dataset.name);
    if (!card) return;
    card.expanded = !card.expanded;
    paintCard(cur, card)?.querySelector('.mk-disc')?.focus();
  }

  async function open(names = null, { opener = null } = {}) {
    if (!String(win.location?.hash ?? '').startsWith('#marketplace')) return;
    const rows = list(page.state.plugins).filter((r) => r && typeof r.name === 'string');
    const wanted = Array.isArray(names) ? names : rows.filter((r) => r.latest).map((r) => r.name);
    const cards = rows.filter((r) => wanted.includes(r.name)).sort((a, b) => a.name.localeCompare(b.name)).map(newCard);
    if (!cards.length) return;
    const focusBack = opener || doc.activeElement;
    token += 1;
    const box = make(doc, 'div', 'mk-upd-list');
    const id = make(doc, 'div', 'mk-sheet-id');
    const main = make(doc, 'div', 'mk-sheet-id-main');
    const title = make(doc, 'h2', 'subpage-title', sheetTitle(cards));
    title.id = 'mk-sheet-title';
    const when = make(doc, 'div', 'mk-meta mk-upd-when');
    main.append(title, when);
    id.append(main);
    const cur = { t: token, cards, list: box, when };
    current = cur;
    box.addEventListener('change', (ev) => onListChange(cur, ev));
    box.addEventListener('click', (ev) => onListClick(cur, ev));
    box.append(...cards.map((c) => renderUpdateCard(doc, c)));
    sheet.setBusy(applying);
    sheet.setKind('viewer');
    sheet.replace({ head: id, body: box, foot: [] });
    sheet.panel.dataset.mode = 'update';
    sheet.open(focusBack);
    if (!sheet.panel.contains(doc.activeElement)) sheet.panel.focus();
    paintHead(cur);
    paintFoot(cur);
    if (applying) await running;
    for (const card of cards) {
      if (!live(cur)) break;
      await previewCard(cur, card);
    }
  }

  function close() {
    if (!applying) sheet.close();
  }

  function onHash() {
    if (mine() && sheet.isOpen() && !String(win.location?.hash ?? '').startsWith('#marketplace')) sheet.close();
  }
  win.addEventListener('hashchange', onHash);

  return { open, close, isOpen: () => sheet.isOpen(), isApplying: () => applying };
}
