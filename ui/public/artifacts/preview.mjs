// ui/public/artifacts/preview.mjs — the popup viewer's renderers: render.mjs's map for markdown, diff, text,
// image, pdf, html, c4, audio and video, widened with syntax-highlighted code and json (the vendored hljs through
// hljs-loader, inside syntax-highlight.mjs's input caps) and csv/tsv as a table when small. Untrusted text reaches the
// DOM only as textContent or as rowsFromHtml-validated hljs spans.
import { RENDERERS, renderArtifact, renderText, stampKind } from './render.mjs';
import { langForPath, rowsFromHtml, MAX_HIGHLIGHT_INPUT_BYTES, MAX_HIGHLIGHT_INPUT_ROWS } from '../syntax-highlight.mjs';
import { previewKindFor, parseDelimited, CSV_MAX_BYTES } from './common.mjs';

const encoder = new TextEncoder();

/** Swap a <pre>'s text for hljs spans when the source is inside the caps, the loader has the grammar, and the output
 *  parses back to exactly one row per line. Anything else leaves the plain text. → whether it highlighted. */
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
  pre.innerHTML = rows.join('\n');        // rowsFromHtml admits hljs class spans and escaped text, nothing else
  // Like the diff view: spans that do not spell the source exactly are dropped for the plain text.
  if (pre.textContent !== src) { pre.textContent = src; return false; }
  pre.classList.add('is-highlighted');
  return true;
}

/** csv/tsv as a table (first row = header) when it is small and well formed; otherwise the plain text. */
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

/** render.mjs's renderers with this viewer's own over them. */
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

/** The views a caller may pin. Not html or c4: those, and junk, pin 'text', so a pinned file can never be framed,
 *  whatever its name. */
export const PINNABLE_PREVIEW_KINDS = Object.freeze(new Set(['markdown', 'json', 'diff', 'text', 'image', 'pdf', 'audio', 'video', 'csv', 'code']));

/**
 * Render one artifact into `mount`.
 * @param {{kind?:string|null, relPath:string, text?:string, url?:string, previewKind?:string|null}} artifact  `text` for the
 *   text kinds, `url` (the raw route) for image/pdf/html/audio/video; `previewKind` pins the view (PINNABLE_PREVIEW_KINDS):
 *   the chat files card pins the kind the server sniffed, which the name may contradict (a JSON body in out.txt)
 * @param {Element} mount
 * @param {{loadMarkdown?:Function, hljsLoader?:{forLanguage:Function}}} [deps]
 */
export async function renderPreview(artifact, mount, deps = {}) {
  const { kind = null, relPath = '', text = '', url = '', previewKind = null } = artifact || {};
  const view = previewKind ? (PINNABLE_PREVIEW_KINDS.has(previewKind) ? previewKind : 'text') : previewKindFor(kind, relPath);
  // 'none' is the viewer's info view, not a renderer: a caller that draws anyway gets the artifact's own viewer.
  if (!PREVIEWS[view]) return renderArtifact({ kind, relPath, text, url }, mount, deps);
  stampKind(mount, view);
  return PREVIEWS[view]({ relPath, text, url }, mount, deps);
}
