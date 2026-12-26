import { RENDERERS, renderArtifact, renderText, stampKind } from './render.mjs';
import { langForPath, rowsFromHtml, MAX_HIGHLIGHT_INPUT_BYTES, MAX_HIGHLIGHT_INPUT_ROWS } from '../syntax-highlight.mjs';
import { previewKindFor, parseDelimited, CSV_MAX_BYTES } from './common.mjs';

const encoder = new TextEncoder();

export async function highlightPre(pre, text, lang, loader) {
  if (!pre || !lang || !loader || typeof loader.forLanguage !== 'function') return false;
  const src = String(text ?? '');
  const lines = src.split('\n');
  if (lines.length > MAX_HIGHLIGHT_INPUT_ROWS || encoder.encode(src).byteLength > MAX_HIGHLIGHT_INPUT_BYTES) return false;
  let rows = null;
  try {
    const bound = await loader.forLanguage(lang);
    if (!bound || typeof bound.highlight !== 'function') return false;
    // Why: File text is untrusted: rowsFromHtml refuses every tag but the highlighter's own class spans.
    rows = rowsFromHtml(bound.highlight(src, lang));
  } catch { return false; }
  if (!rows || rows.length !== lines.length) return false;
  pre.innerHTML = rows.join('\n');
  if (pre.textContent !== src) { pre.textContent = src; return false; }
  pre.classList.add('is-highlighted');
  return true;
}

export function renderCsv(text, relPath, mount) {
  const src = String(text ?? '');
  const sep = /\.tsv$/i.test(String(relPath)) ? '\t' : ',';
  const rows = encoder.encode(src).byteLength <= CSV_MAX_BYTES ? parseDelimited(src, sep) : null;
  if (!rows || !rows.length) { stampKind(mount, 'text'); return renderText(src, mount); }
  const doc = mount.ownerDocument;
  const wrap = doc.createElement('div');
  wrap.className = 'apv-table-wrap';
  const table = doc.createElement('table');
  table.className = 'apv-csv';
  const thead = doc.createElement('thead');
  const head = doc.createElement('tr');
  for (const cell of rows[0]) {
    const th = doc.createElement('th');
    th.scope = 'col';
    th.textContent = cell;
    head.appendChild(th);
  }
  thead.appendChild(head);
  const tbody = doc.createElement('tbody');
  for (const r of rows.slice(1)) {
    const tr = doc.createElement('tr');
    for (const cell of r) {
      const td = doc.createElement('td');
      td.textContent = cell;
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  table.append(thead, tbody);
  wrap.appendChild(table);
  mount.replaceChildren(wrap);
  return table;
}

const PREVIEWS = Object.freeze({
  ...RENDERERS,
  csv: ({ text, relPath }, mount) => renderCsv(text, relPath, mount),
  code: async ({ text, relPath }, mount, deps) => {
    const pre = renderText(text, mount);
    pre.classList.add('apv-code');
    await highlightPre(pre, text, langForPath(relPath), deps.hljsLoader);
    return pre;
  },
  json: async (artifact, mount, deps) => {
    const pre = RENDERERS.json(artifact, mount, deps);
    pre.classList.add('apv-code');
    await highlightPre(pre, pre.textContent, 'json', deps.hljsLoader);
    return pre;
  },
});

export const PINNABLE_PREVIEW_KINDS = Object.freeze(new Set(['markdown', 'json', 'diff', 'text', 'image', 'pdf', 'audio', 'video', 'csv', 'code']));

export async function renderPreview(artifact, mount, deps = {}) {
  const { kind = null, relPath = '', text = '', url = '', previewKind = null } = artifact || {};
  const view = previewKind ? (PINNABLE_PREVIEW_KINDS.has(previewKind) ? previewKind : 'text') : previewKindFor(kind, relPath);
  if (!PREVIEWS[view]) return renderArtifact({ kind, relPath, text, url }, mount, deps);
  stampKind(mount, view);
  return PREVIEWS[view]({ relPath, text, url }, mount, deps);
}
