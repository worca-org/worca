import { icon, iconSvg } from './icons.mjs';

export const COPIED_MS = 1200;

export function copyIcons(doc, size = 14) {
  return [icon(doc, 'copy', size, 'ic ico-copy'), icon(doc, 'check', size, 'ic ico-check'), icon(doc, 'x', size, 'ic ico-x')];
}

export function copyIconsHtml(size = 14) {
  const span = (name, cls) => `<span class="ic ${cls}" aria-hidden="true" style="width:${size}px;height:${size}px">${iconSvg(name, size)}</span>`;
  return span('copy', 'ico-copy') + span('check', 'ico-check') + span('x', 'ico-x');
}

export function copyButton(doc, { name, label = null, title = name, cls = '', action = false }) {
  const b = doc.createElement('button');
  b.type = 'button';
  const look = action ? 'btn btn-sm copy-btn copy-btn-action' : `btn btn-sm btn-quiet copy-btn ${label == null ? 'btn-icon' : 'mono'}`;
  b.className = `${look}${cls ? ` ${cls}` : ''}`;
  b.title = title;
  b.setAttribute('aria-label', name);
  if (label != null) {
    const t = doc.createElement('span');
    t.className = 'copy-btn-text';
    t.textContent = label;
    b.append(t);
  }
  b.append(...copyIcons(doc));
  if (action) {
    const t = doc.createElement('span');
    t.className = 'copy-btn-words';
    t.textContent = name;
    b.append(t);
  }
  return b;
}

export async function writeClipboard(win, text, { html = null } = {}) {
  if (html && typeof win.ClipboardItem === 'function' && win.navigator.clipboard?.write) {
    try {
      const blob = (s, type) => new win.Blob([s], { type });
      await win.navigator.clipboard.write([new win.ClipboardItem({ 'text/html': blob(html, 'text/html'), 'text/plain': blob(text, 'text/plain') })]);
      return true;
    } catch {}
  }
  try {
    if (win.navigator.clipboard?.writeText) { await win.navigator.clipboard.writeText(text); return true; }
  } catch {}
  // Why: navigator.clipboard is missing on a plain http page: only the textarea copy works there.
  return legacyCopy(win.document, text);
}

function legacyCopy(doc, text) {
  try {
    const ta = doc.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    doc.body.appendChild(ta);
    ta.select();
    const ok = doc.execCommand('copy');
    doc.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function captionOf(btn) {
  let msg = btn.querySelector(':scope > .copy-btn-msg');
  if (!msg) {
    msg = btn.ownerDocument.createElement('span');
    msg.className = 'copy-btn-msg';
    btn.append(msg);
  }
  return msg;
}

export function announceCopy(doc, text) {
  let r = doc.getElementById('copy-live');
  if (!r) {
    r = doc.createElement('div');
    r.id = 'copy-live';
    r.className = 'sr-only';
    r.setAttribute('role', 'status');
    r.setAttribute('aria-live', 'polite');
    doc.body.append(r);
  }
  r.textContent = '';
  r.textContent = text;
}

export function flashCopy(btn, ok, miss = 'Copy failed') {
  if (btn.dataset.copyTitle === undefined) btn.dataset.copyTitle = btn.title;
  const say = ok ? 'Copied' : miss;
  captionOf(btn).textContent = say;
  btn.classList.toggle('copied', ok);
  btn.classList.toggle('copy-miss', !ok);
  btn.title = say;
  announceCopy(btn.ownerDocument, say);
  const win = btn.ownerDocument.defaultView;
  win.clearTimeout(btn._copyTimer);
  btn._copyTimer = win.setTimeout(() => {
    btn.classList.remove('copied', 'copy-miss');
    btn.title = btn.dataset.copyTitle;
  }, COPIED_MS);
}

export async function copyFromButton(btn, text, { empty = 'Nothing to copy', failed = 'Copy failed', html = null } = {}) {
  if (!text) { flashCopy(btn, false, empty); return false; }
  const ok = await writeClipboard(btn.ownerDocument.defaultView, text, { html });
  flashCopy(btn, ok, failed);
  return ok;
}
