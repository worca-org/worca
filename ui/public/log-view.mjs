export const LOG_VIEW_KEY = 'worca-cc.logs.view';
const VIEWS = ['summary', 'raw'];

export function readLogView(storage) {
  try { const v = storage ? storage.getItem(LOG_VIEW_KEY) : null; return VIEWS.includes(v) ? v : 'summary'; } catch { return 'summary'; }
}

export function writeLogView(storage, view) {
  if (!VIEWS.includes(view)) return;
  try { if (storage) storage.setItem(LOG_VIEW_KEY, view); } catch {}
}

const descOf = (rec) => (typeof rec?.desc === 'string' && rec.desc ? rec.desc : '');

export function logMsgText(rec, view) {
  const raw = rec?.text == null ? '' : String(rec.text);
  const d = descOf(rec);
  return view === 'summary' && d ? `→ ${d}` : raw;
}

export function paintLogMsg(m, rec, view) {
  const d = descOf(rec);
  if (d) { m.dataset.desc = d; m.dataset.raw = rec.text == null ? '' : String(rec.text); }
  m.textContent = logMsgText(rec, view);
  if (view === 'summary' && d) m.title = m.dataset.raw;
  else m.removeAttribute('title');
}

export function syncLogViewSeg(seg, view) {
  for (const b of seg.querySelectorAll('button[data-log-view]')) {
    const on = b.dataset.logView === view;
    b.setAttribute('aria-pressed', String(on));
    b.classList.toggle('on', on);
  }
}

export function applyLogView(root, view) {
  for (const m of root.querySelectorAll('.log-msg[data-desc]')) paintLogMsg(m, { text: m.dataset.raw, desc: m.dataset.desc }, view);
  for (const seg of root.querySelectorAll('.log-view-seg')) syncLogViewSeg(seg, view);
}
