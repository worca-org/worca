import { createMarkdownRenderer } from '../ask-markdown.mjs';
import { RAW_KINDS, BULK_ARTIFACT_THRESHOLD, viewerKindFor as kindForPath } from '../../../src/shared/artifact-kinds.mjs';
export { escapeHtml } from '../../../src/shared/html.mjs';

export const BULK_KIND_THRESHOLD = BULK_ARTIFACT_THRESHOLD;

const C4_PATH = /\.(c4|likec4|c4\.json)$/i;

export function viewerKindFor(kind, relPath = '') {
  const path = String(relPath);
  if (kind === 'c4' || C4_PATH.test(path)) return 'c4';
  const byPath = kindForPath(path);
  if (RAW_KINDS.has(byPath)) return byPath;
  const ending = path.split('.').pop().toLowerCase();
  if (ending === 'md') return 'markdown';
  if (ending === 'diff' || ending === 'patch') return 'diff';
  if (ending === 'json') return 'json';
  if (kind === 'plan' || kind === 'review') return 'markdown';
  if (kind === 'result') return 'diff';
  return 'text';
}

export function artifactsByNodeCycle(artifacts = []) {
  const groups = new Map();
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

export function groupArtifactsByKind(artifacts = [], { threshold = BULK_KIND_THRESHOLD } = {}) {
  const byKind = new Map();
  for (const a of artifacts || []) {
    const kind = (a && a.kind) || '';
    if (!byKind.has(kind)) byKind.set(kind, []);
    byKind.get(kind).push(a);
  }
  return [...byKind].map(([kind, items]) => ({ kind, collapsed: items.length > threshold, items }));
}

export function rawArtifactUrl(base, rel) {
  return `${base}/artifact-raw/` + String(rel || '').split('/').filter(Boolean).map(encodeURIComponent).join('/');
}

export function stampKind(mount, view) {
  for (const c of [...mount.classList]) if (c.startsWith('kind-')) mount.classList.remove(c);
  if (view !== 'c4') mount.classList.remove('zoomed');
  mount.classList.add('artifact-view', `kind-${view}`);
}

export function renderText(text, mount) {
  const pre = mount.ownerDocument.createElement('pre');
  pre.className = 'artifact-text';
  pre.textContent = String(text ?? '');
  mount.replaceChildren(pre);
  return pre;
}

export function renderJson(text, mount) {
  let pretty = String(text ?? '');
  try { pretty = JSON.stringify(JSON.parse(pretty), null, 2); } catch {}
  const pre = mount.ownerDocument.createElement('pre');
  pre.className = 'artifact-json';
  pre.textContent = pretty;
  mount.replaceChildren(pre);
  return pre;
}

export function renderDiff(text, mount) {
  const doc = mount.ownerDocument;
  const pre = doc.createElement('pre');
  pre.className = 'artifact-diff';
  for (const line of String(text ?? '').split('\n')) {
    const row = doc.createElement('span');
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

export function renderImage(url, relPath, mount) {
  const img = mount.ownerDocument.createElement('img');
  img.src = url;
  img.alt = relPath;
  img.loading = 'lazy';
  img.addEventListener('click', () => mount.classList.toggle('zoomed'));
  mount.replaceChildren(img);
  return img;
}

export function renderPdf(url, mount) {
  const embed = mount.ownerDocument.createElement('embed');
  embed.type = 'application/pdf';
  embed.src = url;
  mount.replaceChildren(embed);
  return embed;
}

export function renderHtml(url, relPath, mount) {
  const frame = mount.ownerDocument.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.setAttribute('loading', 'lazy');
  frame.title = relPath;
  frame.src = url;
  mount.replaceChildren(frame);
  return frame;
}

export function renderAudio(url, relPath, mount) {
  const el = mount.ownerDocument.createElement('audio');
  el.setAttribute('controls', '');
  el.setAttribute('preload', 'metadata');
  el.setAttribute('aria-label', String(relPath).split(/[\\/]/).pop() || 'audio');
  el.setAttribute('src', url);
  mount.replaceChildren(el);
  return el;
}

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
const fromUrl = (draw) => (artifact, mount) => (artifact.url ? draw(artifact, mount) : download(artifact, mount));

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

export async function renderArtifact(artifact, mount, deps = {}) {
  const view = viewerKindFor(artifact.kind, artifact.relPath);
  stampKind(mount, view);
  return RENDERERS[view](artifact, mount, deps);
}
