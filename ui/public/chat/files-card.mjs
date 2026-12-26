import { registerChatCard } from './extensions.mjs';
import { registerFileRenderer, fileRendererFor, filePreviewOf } from './file-renderers.mjs';
import { langForPath } from '../syntax-highlight.mjs';
import { formatBytes } from '../artifacts/common.mjs';
import { fileCardAction } from '../chat-link-route.mjs';
import { h as make } from '../dom.mjs';
import { strokeSvg } from '../icons.mjs';

export const FILES_CARD_TYPE = 'files';

export function attachmentUrl(threadId, attId) {
  return `/api/ask/threads/${encodeURIComponent(threadId)}/attachments/${encodeURIComponent(attId)}`;
}

export function filesForViewer(items) {
  return items.map((it) => ({ relPath: `${it.attId}/${it.name}`, bytes: it.bytes, previewKind: filePreviewOf(it) }));
}

export function fileViewerUrls(threadId) {
  const at = (rel) => attachmentUrl(threadId, String(rel).split('/')[0]);
  return { raw: at, download: at, text: (rel) => `${at(rel)}?as=text`, pdf: (rel) => `${at(rel)}?as=pdf` };
}

const GLYPH = {
  download: '<path d="M12 4v11M7 10l5 5 5-5M5 19h14"/>',
  folder: '<path d="M3.5 6.5A1.5 1.5 0 0 1 5 5h4.6l2 2.5H19a1.5 1.5 0 0 1 1.5 1.5v8.5A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z"/>',
  panel: '<rect x="3.5" y="4.5" width="17" height="15" rx="1.5"/><path d="M14 4.5v15"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.75"/>',
};
function glyph(doc, body) {
  const s = strokeSvg(doc, []);
  s.innerHTML = body;
  return s;
}

function fileActions(doc, item, href, ctx, tid, quick = null) {
  const box = make(doc, 'span', 'ask-filescard-acts');
  if (quick) {
    const qb = make(doc, 'button', 'btn btn-sm btn-quiet btn-icon ask-filescard-ib ask-filescard-quick');
    qb.type = 'button';
    qb.title = 'Quick look';
    qb.setAttribute('aria-label', `Quick look at ${item.name}`);
    qb.appendChild(glyph(doc, GLYPH.eye));
    qb.addEventListener('click', (e) => { e.stopPropagation(); quick(); });
    box.appendChild(qb);
  } else if (tid && item.attId && typeof ctx.openInPanel === 'function') {
    const pb = make(doc, 'button', 'btn btn-sm btn-quiet btn-icon ask-filescard-ib ask-filescard-panel');
    pb.type = 'button';
    pb.title = 'Open in panel';
    pb.setAttribute('aria-label', `Open ${item.name} in the panel`);
    pb.appendChild(glyph(doc, GLYPH.panel));
    pb.addEventListener('click', (e) => { e.stopPropagation(); ctx.openInPanel({ threadId: tid, item }); });
    box.appendChild(pb);
  }
  if (item.source === true && tid && typeof ctx.revealFile === 'function' && typeof ctx.revealInfo === 'function') {
    const fb = make(doc, 'button', 'btn btn-sm btn-quiet btn-icon ask-filescard-ib ask-filescard-reveal');
    fb.type = 'button';
    fb.hidden = true;
    fb.appendChild(glyph(doc, GLYPH.folder));
    fb.addEventListener('click', (e) => { e.stopPropagation(); ctx.revealFile({ threadId: tid, attId: item.attId, name: item.name }); });
    Promise.resolve(ctx.revealInfo()).then((info) => {
      if (!info || !info.label) return;
      fb.title = `Show in ${info.label}`;
      fb.setAttribute('aria-label', `Show ${item.name} in ${info.label}`);
      fb.hidden = false;
    }, () => {});
    box.appendChild(fb);
  }
  if (href) {
    const dl = make(doc, 'a', 'btn btn-sm btn-quiet btn-icon ask-filescard-ib ask-filescard-dl');
    dl.href = href;
    dl.setAttribute('download', item.name);
    dl.title = 'Download';
    dl.setAttribute('aria-label', `Download ${item.name}`);
    dl.appendChild(glyph(doc, GLYPH.download));
    dl.addEventListener('click', (e) => e.stopPropagation());
    box.appendChild(dl);
  }
  return box;
}

function imageThumb(item, ctx) {
  const img = make(ctx.doc, 'img', 'ask-filescard-img');
  img.src = ctx.url(item);
  img.alt = item.name;
  img.loading = 'lazy';
  img.decoding = 'async';
  if (item.width && item.height) { img.width = item.width; img.height = item.height; }
  return img;
}

export function registerBuiltinFileRenderers() {
  registerFileRenderer('image', { label: 'Image', preview: 'image', thumb: imageThumb });
  registerFileRenderer('svg', { label: 'SVG', preview: 'image', thumb: imageThumb });
  registerFileRenderer('pdf', { label: 'PDF', preview: 'pdf' });
  registerFileRenderer('video', { label: 'Video', preview: 'video' });
  registerFileRenderer('audio', { label: 'Audio', preview: 'audio' });
  registerFileRenderer('office', { label: 'Document', preview: 'office' });
  registerFileRenderer('markdown', { label: 'Markdown', preview: 'markdown' });
  registerFileRenderer('json', { label: 'JSON', preview: 'json' });
  registerFileRenderer('diff', { label: 'Diff', preview: 'diff' });
  registerFileRenderer('csv', { label: 'Table', preview: 'csv' });
  registerFileRenderer('html', { label: 'HTML source', preview: 'code' });
  registerFileRenderer('text', { label: 'Text', preview: (item) => (langForPath(item.name) ? 'code' : 'text') });
}

function fileRow(doc, item, r, href, onOpen, ctx, tid, { toPanel = false, quick = null } = {}) {
  const row = make(doc, 'div', 'ask-filescard-file');
  const name = make(doc, 'button', 'ask-filescard-name', item.name);
  name.type = 'button';
  name.title = toPanel ? `Open ${item.name} in the panel` : `Open ${item.name}`;
  name.addEventListener('click', onOpen);
  const meta = make(doc, 'span', 'ask-filescard-meta', `${r.label} · ${formatBytes(item.bytes)}`);
  row.append(name, meta);
  const acts = fileActions(doc, item, href, ctx, tid, toPanel ? quick : null);
  if (acts.childElementCount) row.appendChild(acts);
  return row;
}

export function buildFilesCard(block, ctx) {
  const doc = ctx.doc;
  const card = (block && block.card) || {};
  const items = (Array.isArray(card.items) ? card.items : []).filter((it) => it && typeof it.attId === 'string' && typeof it.name === 'string');
  const tid = typeof ctx.threadId === 'function' ? ctx.threadId() : null;
  const url = (item) => (tid ? attachmentUrl(tid, item.attId) : '');
  const title = card.caption || card.title || (items.length === 1 ? items[0].name : `${items.length} files`);
  const root = make(doc, 'div', 'ask-card ask-mcard ask-filescard');
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', title);
  const head = make(doc, 'div', 'ask-mcard-head');
  head.append(make(doc, 'span', 'ask-mcard-title', title), make(doc, 'span', 'ask-mcard-kind', 'Files'));
  root.appendChild(head);
  const open = (index) => { if (tid && typeof ctx.openFiles === 'function') ctx.openFiles({ threadId: tid, items, index }); };
  const panelOk = (item) => !!tid && !!item.attId && typeof ctx.openInPanel === 'function';
  const routeOf = (item) => (panelOk(item)
    ? fileCardAction({ preview: filePreviewOf(item), enabled: !(typeof ctx.linksInPanel === 'function' && ctx.linksInPanel() === false) })
    : 'popup');
  const activate = (item, index) => { if (routeOf(item) === 'panel') ctx.openInPanel({ threadId: tid, item }); else open(index); };
  const grid = make(doc, 'div', 'ask-filescard-grid');
  const list = make(doc, 'div', 'ask-filescard-list');
  items.forEach((item, index) => {
    const r = fileRendererFor(item);
    let tile = null;
    if (r.thumb && tid) { try { tile = r.thumb(item, { doc, url }); } catch { tile = null; } }
    if (tile) {
      const b = make(doc, 'button', 'ask-filescard-thumb');
      b.type = 'button';
      b.title = item.name;
      b.setAttribute('aria-label', `Open ${item.name}`);
      b.appendChild(tile);
      b.addEventListener('click', () => activate(item, index));
      const cell = make(doc, 'div', 'ask-filescard-tile');
      cell.appendChild(b);
      const acts = fileActions(doc, item, url(item), ctx, tid);
      if (acts.childElementCount) cell.appendChild(acts);
      grid.appendChild(cell);
    } else {
      const toPanel = routeOf(item) === 'panel';
      list.appendChild(fileRow(doc, item, r, url(item), () => activate(item, index), ctx, tid, { toPanel, quick: () => open(index) }));
    }
  });
  if (grid.childElementCount === 1) grid.classList.add('is-single');
  if (grid.childElementCount) root.appendChild(grid);
  if (list.childElementCount) root.appendChild(list);
  const skipped = Array.isArray(card.skipped) ? card.skipped : [];
  if (skipped.length) {
    root.appendChild(make(doc, 'p', 'ask-filescard-skipped',
      `Not shown: ${skipped.map((s) => `${s.name || 'a file'} (${s.reason || 'refused'})`).join('; ')}`));
  }
  return { el: root };
}

export function registerFilesCard() {
  registerBuiltinFileRenderers();
  registerChatCard(FILES_CARD_TYPE, buildFilesCard);
}
