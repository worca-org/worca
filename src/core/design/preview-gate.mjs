import { randomBytes } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { openArtifactUnder } from '../runs/artifact-index.mjs';
import { sendRange } from '../stream-handle.mjs';
import { mimeForPath } from '../../shared/artifact-kinds.mjs';
import { DESIGN_ID_RE } from './ids.mjs';
import { TOKEN_RE } from './preview-grants.mjs';
import { previewBase, previewCsp, previewHeaders } from './preview-doc.mjs';

export const PREVIEW_INLINE_DEFAULT = false;

export function designPreviewInline({ env = process.env, remoteAccess = null } = {}) {
  const set = env.WORCA_DESIGN_PREVIEW_INLINE;
  if (set === '1') return true;
  if (set === '0') return false;
  return !!remoteAccess?.identity || remoteAccess?.insecureNoIdentity === true;
}

const MODES = new Set(['build', 'run']);
// Why: Windows reads a colon as a drive or hidden stream, and drops a trailing dot or space from a name.
const BAD_SEGMENT_CHAR_RE = /[/\\:\x00-\x1f\x7f]/;
const BAD_SEGMENT_END_RE = /[. ]$/;
const SCRIPT_DESTS = ['script', 'worker', 'sharedworker', 'serviceworker'];
const PLAIN_TEXT = 'text/plain; charset=utf-8';

export function parsePreviewPath(pathname) {
  if (typeof pathname !== 'string') return null;
  const parts = pathname.split('/');
  if (parts.length < 4 || parts[0] !== '' || !TOKEN_RE.test(parts[1]) || !MODES.has(parts[2])) return null;
  const [, token, mode, ...rest] = parts;
  if (rest.length === 1 && rest[0] === '') return { token, mode, rel: '' };
  const segments = [];
  for (const raw of rest) {
    let seg;
    try { seg = decodeURIComponent(raw); } catch { return null; }
    if (seg === '' || seg.startsWith('.') || BAD_SEGMENT_CHAR_RE.test(seg) || BAD_SEGMENT_END_RE.test(seg)) return null;
    segments.push(seg);
  }
  return { token, mode, rel: segments.join('/') };
}

// Why: Agent scripts must never run in the worca page: only a cross-site frame gets them as script.
export function scriptServing(headers, mime) {
  const fetchHeader = (name) => String(headers?.[name] || '').toLowerCase();
  const site = fetchHeader('sec-fetch-site');
  const dest = fetchHeader('sec-fetch-dest');
  const isScript = typeof mime === 'string' && mime.startsWith('text/javascript');
  const refuse = isScript && site === 'same-origin' && SCRIPT_DESTS.includes(dest);
  const servedMime = isScript && site !== 'cross-site' ? PLAIN_TEXT : mime;
  return { refuse, servedMime };
}

function spelledExactly(workDir, rel) {
  try {
    return realpathSync.native(join(workDir, rel)) === join(realpathSync.native(workDir), rel);
  } catch {
    return false;
  }
}

const freshNonce = () => randomBytes(16).toString('base64url');
const notFound = (res) => res.status(404).json({ error: 'not found' });

export function createPreviewGate({ grants, hostNameOk, designFor, renderDoc, enabled, inlineDefault = () => false }) {
  return async (req, res) => {
    try {
      const host = req.headers.host;
      if (!hostNameOk(host) || !previewBase({ host, token: '' }).ok) return res.status(403).json({ error: 'forbidden' });
      if (!enabled()) return notFound(res);
      const parsed = parsePreviewPath(req.path);
      const grant = parsed && grants.check(parsed.token);
      if (!grant) return notFound(res);
      const design = await designFor(grant.designId);
      if (!design) {
        grants.revokeDesign(grant.designId);
        return notFound(res);
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return res.status(405).set('Allow', 'GET, HEAD').json({ error: 'method not allowed' });
      }
      const { token, mode, rel } = parsed;
      const { workDir, kind } = design;
      const { base } = previewBase({ host, forwardedProto: req.headers['x-forwarded-proto'], protocol: req.protocol, token });
      if (rel === '') {
        const nonce = freshNonce();
        const inline = req.query?.inline === '1' || base === null || PREVIEW_INLINE_DEFAULT || inlineDefault();
        const html = await renderDoc({ workDir, kind, mode, nonce, inline });
        res.status(200).set(previewHeaders({ csp: previewCsp({ mode, base, nonce }) }));
        res.set('Content-Type', 'text/html; charset=utf-8');
        return res.send(html);
      }
      return await sendPreviewFile(req, res, { workDir, rel, mode, base });
    } catch {
      if (res.headersSent) { res.destroy(); return; }
      for (const name of res.getHeaderNames()) res.removeHeader(name);
      res.status(500).json({ error: 'internal error' });
    }
  };
}

export function registerPreviewTokenRoute(app, { flagGate, grants, getDesign, viewerOf }) {
  app.post('/api/design/:id/preview-token', flagGate, (req, res) => {
    const id = req.params.id;
    const design = typeof id === 'string' && DESIGN_ID_RE.test(id) ? getDesign(id) : null;
    const viewer = viewerOf(req);
    if (!design || (viewer && design.createdBy && design.createdBy !== viewer)) {
      return res.status(404).json({ error: 'design not found' });
    }
    const { token, expiresAt } = grants.mint({ designId: id, owner: viewer });
    return res.json({ base: `/design-preview/${token}`, expiresAt });
  });
}

async function sendPreviewFile(req, res, { workDir, rel, mode, base }) {
  const mime = mimeForPath(rel);
  if (!mime) return notFound(res);
  const { refuse, servedMime } = scriptServing(req.headers, mime);
  if (refuse) return res.status(403).json({ error: 'artifact scripts do not run in the worca page' });
  const fh = await openArtifactUnder(workDir, rel);
  if (!fh) return notFound(res);
  let handed = false;
  try {
    if (!spelledExactly(workDir, rel)) return notFound(res);
    const { size } = await fh.stat();
    res.set(previewHeaders({ csp: previewCsp({ mode, base, nonce: freshNonce() }) }));
    handed = true;
    return sendRange(req, res, fh, { size, headers: { 'Content-Type': servedMime } });
  } finally {
    if (!handed) await fh.close().catch(() => {});
  }
}
