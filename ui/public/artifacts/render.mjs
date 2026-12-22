// ui/public/artifacts/render.mjs — which viewer an artifact opens in, and the viewers: one decision (viewerKindFor),
// one renderer per kind (RENDERERS), one stamp on the mount. preview.mjs adds its own kinds to the map.
//
// Artifact content is untrusted. Text reaches the DOM through textContent only; Markdown goes through
// ask-markdown.mjs's createMarkdownRenderer, the same marked + DOMPurify path the Ask panel uses, so there is one
// security-sensitive Markdown path to audit; HTML is framed without the page's origin.
import { createMarkdownRenderer } from '../ask-markdown.mjs';
import { RAW_KINDS, BULK_ARTIFACT_THRESHOLD, viewerKindFor as kindForPath } from '../../../src/shared/artifact-kinds.mjs';

/** The burst size under the name the UI uses. The value lives in the shared artifact-kind table so the live log, the
 *  persisted log and the artifact list cannot disagree about what counts as a burst. */
export const BULK_KIND_THRESHOLD = BULK_ARTIFACT_THRESHOLD;

const C4_PATH = /\.(c4|likec4|c4\.json)$/i;

/** Escape the five HTML metacharacters. Pure. */
export function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * Pick a viewer for an artifact by kind + relPath. Pure.
 *
 * The ending decides when it names a viewer, so a 'result' that is a .json reads as JSON and not as a diff; the kind
 * (plan/review/result) speaks only for the rest. That is narrower than the shared table, which reads a path alone:
 * here `.markdown` and `.txt` are left to the kind.
 * @param {string|null} kind
 * @param {string} [relPath]
 * @returns {'c4'|'image'|'pdf'|'html'|'audio'|'video'|'office'|'binary'|'markdown'|'diff'|'json'|'text'}
 */
export function viewerKindFor(kind, relPath = '') {
  const path = String(relPath);
  if (kind === 'c4' || C4_PATH.test(path)) return 'c4';
  const byPath = kindForPath(path);
  if (RAW_KINDS.has(byPath)) return byPath;
  // Not the shared table's reading of the name: a file called just `json` or `.md` keeps its viewer here.
  const ending = path.split('.').pop().toLowerCase();
  if (ending === 'md') return 'markdown';
  if (ending === 'diff' || ending === 'patch') return 'diff';
  if (ending === 'json') return 'json';
  if (kind === 'plan' || kind === 'review') return 'markdown';
  if (kind === 'result') return 'diff';
  return 'text';
}

/**
 * Group a run's artifacts by nodeId then cycle for the per-node UI. Legacy
 * artifacts (nodeId == null) fall into the '__run__' bucket. Pure.
 * @param {Array<{nodeId?:string|null, cycle?:number|null}>} [artifacts]
 * @returns {Map<string, Map<number, Array>>} nodeId -> cycle -> artifacts[]
 */
export function artifactsByNodeCycle(artifacts = []) {
  const groups = new Map(); // nodeId -> Map(cycle -> [])
  for (const a of artifacts) {
    const node = a.nodeId ?? '__run__';
    const cyc = a.cycle ?? 0;
    if (!groups.has(node)) groups.set(node, new Map());
    const byCyc = groups.get(node);
    if (!byCyc.has(cyc)) byCyc.set(cyc, []);
    byCyc.get(cyc).push(a);
  }
  return groups;
}

/**
 * Group one bucket's artifacts by kind, in first-appearance order, flagging the
 * kinds bulky enough to collapse. Members keep their arrival order. Pure.
 * @param {Array<{kind?:string}>} [artifacts]
 * @param {{threshold?:number}} [opts]
 * @returns {Array<{kind:string, collapsed:boolean, items:Array}>}
 */
export function groupArtifactsByKind(artifacts = [], { threshold = BULK_KIND_THRESHOLD } = {}) {
  const byKind = new Map();
  for (const a of artifacts || []) {
    const kind = (a && a.kind) || '';
    if (!byKind.has(kind)) byKind.set(kind, []);
    byKind.get(kind).push(a);
  }
  return [...byKind].map(([kind, items]) => ({ kind, collapsed: items.length > threshold, items }));
}

/** The raw-bytes route for one artifact, each path segment encoded. */
export function rawArtifactUrl(base, rel) {
  return `${base}/artifact-raw/` + String(rel || '').split('/').filter(Boolean).map(encodeURIComponent).join('/');
}

/** Keep the mount's `artifact-view` + `kind-<view>` classes in step, so the CSS that keys on them
 *  (`.artifact-view.kind-image img`, `.zoomed`) matches and a second render into the same host never leaves the last
 *  kind behind. The C4 viewer has a zoom of its own and leaves `zoomed` alone. */
export function stampKind(mount, view) {
  for (const c of [...mount.classList]) if (c.startsWith('kind-')) mount.classList.remove(c);
  if (view !== 'c4') mount.classList.remove('zoomed');
  mount.classList.add('artifact-view', `kind-${view}`);
}

/** Render escaped plaintext into a <pre>. */
export function renderText(text, mount) {
  const pre = mount.ownerDocument.createElement('pre');
  pre.className = 'artifact-text';
  pre.textContent = String(text ?? '');
  mount.replaceChildren(pre);
  return pre;
}

/** Pretty-print JSON (falls back to plaintext when it does not parse). */
export function renderJson(text, mount) {
  let pretty = String(text ?? '');
  try { pretty = JSON.stringify(JSON.parse(pretty), null, 2); } catch { /* keep raw text */ }
  const pre = mount.ownerDocument.createElement('pre');
  pre.className = 'artifact-json';
  pre.textContent = pretty;
  mount.replaceChildren(pre);
  return pre;
}

/** Render a unified diff, colouring +/-/@@ lines. */
export function renderDiff(text, mount) {
  const doc = mount.ownerDocument;
  const pre = doc.createElement('pre');
  pre.className = 'artifact-diff';
  for (const line of String(text ?? '').split('\n')) {
    const row = doc.createElement('span');
    // File headers are the space-terminated '+++ '/'--- ' forms (plus diff/index);
    // a bare '+++'/'---' with no space is real added/removed CONTENT (e.g. deleting
    // '--flag' yields the line '---flag'), so classify meta FIRST, then +/-.
    row.className = 'artifact-diff-line'
      + (line.startsWith('+++ ') || line.startsWith('--- ')
        || line.startsWith('diff ') || line.startsWith('index ') ? ' meta'
        : line.startsWith('+') ? ' add'
          : line.startsWith('-') ? ' del'
            : line.startsWith('@@') ? ' hunk' : '');
    row.textContent = `${line}\n`;
    pre.appendChild(row);
  }
  mount.replaceChildren(pre);
  return pre;
}

/**
 * Render markdown through ask-markdown.mjs's createMarkdownRenderer. `deps.loadMarkdown` returns
 * { marked, createDOMPurify } (app.js wires it to window.__worcaTestHooks?.askMarkdown in tests). Falls back to
 * escaped plaintext when the bundle is unavailable or parsing/sanitizing fails.
 */
export async function renderMarkdown(text, mount, deps = {}) {
  const doc = mount.ownerDocument;
  const load = deps.loadMarkdown;
  if (typeof load !== 'function') return renderText(text, mount);
  const renderer = createMarkdownRenderer({ doc, load });
  if (!(await renderer.ensure())) return renderText(text, mount);
  const out = renderer.render(text);
  if (out.kind !== 'md') return renderText(text, mount);
  const box = doc.createElement('div');
  box.className = 'artifact-markdown';
  box.appendChild(out.frag);
  mount.replaceChildren(box);
  return box;
}

/** <img> against the raw route; click toggles natural size. */
export function renderImage(url, relPath, mount) {
  const img = mount.ownerDocument.createElement('img');
  img.src = url;
  img.alt = relPath;
  img.loading = 'lazy';
  img.addEventListener('click', () => mount.classList.toggle('zoomed'));
  mount.replaceChildren(img);
  return img;
}

/** <embed type="application/pdf"> — the browser's own PDF viewer. */
export function renderPdf(url, mount) {
  const embed = mount.ownerDocument.createElement('embed');
  embed.type = 'application/pdf';
  embed.src = url;
  mount.replaceChildren(embed);
  return embed;
}

/**
 * Scriptable markup, framed. sandbox="allow-scripts" and NEVER allow-same-origin:
 * the two together let the framed page reach its own frame element and remove the
 * sandbox attribute, defeating it entirely. allow-scripts alone is required
 * because a deck without scripts has no <deck-stage>, no navigation, no reveals.
 */
export function renderHtml(url, relPath, mount) {
  const frame = mount.ownerDocument.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');      // NEVER add allow-same-origin
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.setAttribute('loading', 'lazy');
  frame.title = relPath;
  frame.src = url;
  mount.replaceChildren(frame);
  return frame;
}

/** <audio controls> against the raw route — the browser's own player. Seeking rides HTTP Range, which the raw
 *  route answers (express sendFile). preload=metadata: nothing past the header is fetched until Play. */
export function renderAudio(url, relPath, mount) {
  const el = mount.ownerDocument.createElement('audio');
  el.setAttribute('controls', '');
  el.setAttribute('preload', 'metadata');
  el.setAttribute('aria-label', String(relPath).split(/[\\/]/).pop() || 'audio');
  el.setAttribute('src', url);
  mount.replaceChildren(el);
  return el;
}

/** <video controls playsinline> against the raw route. */
export function renderVideo(url, relPath, mount) {
  const el = mount.ownerDocument.createElement('video');
  el.setAttribute('controls', '');
  el.setAttribute('preload', 'metadata');
  el.setAttribute('playsinline', '');
  el.setAttribute('aria-label', String(relPath).split(/[\\/]/).pop() || 'video');
  el.setAttribute('src', url);
  mount.replaceChildren(el);
  return el;
}

/** No preview attempt — a download link only. */
export function renderBinary(url, relPath, mount) {
  const doc = mount.ownerDocument;
  const p = doc.createElement('p');
  p.textContent = 'No preview for this file type. ';
  const a = doc.createElement('a');
  a.href = url;
  a.setAttribute('download', String(relPath).split('/').pop() || 'artifact');
  a.textContent = 'Download';
  p.appendChild(a);
  mount.replaceChildren(p);
  return p;
}

let viewerReady = null;
/** Load the component and its layout engine once, on first use: the vendored dagre is a classic
 *  script that sets window.dagre, so it is injected rather than imported. A dagre that fails to
 *  load still leaves a working viewer — element views fall back to rows. */
export function ensureC4Viewer(doc = document) {
  if (viewerReady) return viewerReady;
  const dagre = doc.defaultView && doc.defaultView.dagre ? Promise.resolve() : new Promise((resolve) => {
    const s = doc.createElement('script');
    s.src = '/c4/dagre.min.js';
    s.onload = () => resolve();
    s.onerror = () => resolve();
    doc.head.appendChild(s);
  });
  viewerReady = Promise.all([dagre, import('../c4/c4-view.mjs')]).then(() => undefined);
  return viewerReady;
}

/** Mount <worca-c4>, with the info rail and the JPEG button, and load the source. The modal's CSS sizes it
 *  (.artifact-view.kind-c4). */
export async function renderC4(text, relPath, mount, { view = null } = {}) {
  mount.textContent = 'Loading the C4 viewer…';
  await ensureC4Viewer(mount.ownerDocument);
  const el = mount.ownerDocument.createElement('worca-c4');
  el.setAttribute('info', '');
  el.setAttribute('toolbar', '');
  el.setAttribute('aria-label', `C4 diagram: ${String(relPath).split('/').pop()}`);
  if (view) el.setAttribute('view', view);
  mount.replaceChildren(el);
  el.load(String(text ?? ''));
  return el;
}

const download = ({ url, relPath }, mount) => renderBinary(url || '', relPath, mount);
/** A viewer of raw bytes: with no url it gives the download link, never src="". */
const fromUrl = (draw) => (artifact, mount) => (artifact.url ? draw(artifact, mount) : download(artifact, mount));

/** How each view draws: ({ relPath, text, url }, mount, deps) → the element, or a promise of it. The mount is stamped
 *  before the call. */
export const RENDERERS = Object.freeze({
  markdown: ({ text }, mount, deps) => renderMarkdown(text, mount, deps),
  diff: ({ text }, mount) => renderDiff(text, mount),
  json: ({ text }, mount) => renderJson(text, mount),
  text: ({ text }, mount) => renderText(text, mount),
  c4: ({ text, relPath }, mount, deps) => renderC4(text || '', relPath, mount, deps),
  image: fromUrl(({ url, relPath }, mount) => renderImage(url, relPath, mount)),
  pdf: fromUrl(({ url }, mount) => renderPdf(url, mount)),
  html: fromUrl(({ url, relPath }, mount) => renderHtml(url, relPath, mount)),
  audio: fromUrl(({ url, relPath }, mount) => renderAudio(url, relPath, mount)),
  video: fromUrl(({ url, relPath }, mount) => renderVideo(url, relPath, mount)),
  office: download,
  binary: download,
});

/**
 * Render one artifact into `mount`, by viewerKindFor.
 * @param {{kind:string, relPath:string, text?:string, url?:string}} artifact  `text`: the decoded body, for the text
 *   kinds; `url`: the raw-bytes route (rawArtifactUrl(base, rel)), which the byte kinds frame, embed or link
 * @param {Element} mount
 * @param {{loadMarkdown?:Function, view?:string|null}} [deps]
 */
export async function renderArtifact(artifact, mount, deps = {}) {
  const view = viewerKindFor(artifact.kind, artifact.relPath);
  stampKind(mount, view);
  return RENDERERS[view](artifact, mount, deps);
}
