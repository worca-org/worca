import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { HLJS_GRAMMAR_IDS } from '../../src/shared/hljs-languages.mjs';

const require = createRequire(import.meta.url);

const JS = 'text/javascript';
const DAY = 'public, max-age=86400';

// Why: If this threw, one missing package would stop the whole server from starting.
function resolveAsset(spec, how, what, warn = (msg) => console.warn(msg)) {
  try {
    return how(spec);
  } catch (err) {
    warn(`[worca-ui] ${what}: ${err?.message || err}`);
    return null;
  }
}

const HLJS_LANGUAGE_FILE_RE = /^[a-z0-9][a-z0-9-]{0,63}\.min\.js$/;
const HLJS_LANGUAGE_FILES = new Set(
  HLJS_GRAMMAR_IDS.map((id) => `${id}.min.js`),
);

export const resolveHljsAssets = (resolve = require.resolve, warn = undefined) => resolveAsset('@highlightjs/cdn-assets/es/core.min.js', (spec) => {
  const core = resolve(spec);
  return { core, languages: path.join(path.dirname(core), 'languages') };
}, 'syntax-highlighter assets unavailable', warn);

const BRAND_ICON_FILE_RE = /^[a-z0-9][a-z0-9-]*\.svg$/;
export const resolveBrandIconsDir = (resolve = require.resolve, warn = undefined) => resolveAsset('@lobehub/icons-static-svg/package.json',
  (spec) => path.join(path.dirname(resolve(spec)), 'icons'), 'brand icons unavailable', warn);

const resolveEsmAsset = (spec, resolve = (s) => import.meta.resolve(s), warn = undefined) => resolveAsset(spec,
  (s) => fileURLToPath(resolve(s)), `ask markdown asset unavailable (${spec})`, warn);

const resolveVendorDir = (spec, what) => resolveAsset(spec, (s) => path.dirname(fileURLToPath(import.meta.resolve(s))), `${what} asset unavailable (${spec})`);

const under = (dir, ...rel) => (dir ? path.join(dir, ...rel) : null);

export function vendorFiles() {
  const hljs = resolveHljsAssets();
  const jszip = resolveVendorDir('jszip', 'office preview');
  const docx = resolveVendorDir('docx-preview', 'office preview');
  const ort = resolveVendorDir('onnxruntime-web/wasm', 'voice');
  const vad = resolveVendorDir('@ricky0123/vad-web', 'voice');
  const xterm = resolveVendorDir('@xterm/xterm', 'terminal');
  const fit = resolveVendorDir('@xterm/addon-fit', 'terminal');
  const rows = [
    { path: '/vendor/hljs/core.min.js', file: hljs?.core, type: JS },
    { path: '/vendor/hljs/languages/:file', dir: hljs?.languages, allows: (name) => HLJS_LANGUAGE_FILE_RE.test(name) && HLJS_LANGUAGE_FILES.has(name), type: JS },
    { path: '/vendor/marked/marked.esm.js', file: resolveEsmAsset('marked'), type: JS },
    { path: '/vendor/dompurify/purify.es.mjs', file: resolveEsmAsset('dompurify'), type: JS },
    { path: '/vendor/jszip/jszip.min.js', file: under(jszip, '../dist/jszip.min.js'), type: JS },
    { path: '/vendor/docx-preview/docx-preview.min.js', file: under(docx, 'docx-preview.min.js'), type: JS },
    { path: '/vendor/ort/ort-wasm-simd-threaded.mjs', file: under(ort, 'ort-wasm-simd-threaded.mjs'), type: JS, cache: DAY, checked: 'voice' },
    { path: '/vendor/ort/ort-wasm-simd-threaded.wasm', file: under(ort, 'ort-wasm-simd-threaded.wasm'), type: 'application/wasm', cache: DAY, checked: 'voice' },
    { path: '/vendor/vad/bundle.min.js', file: under(vad, 'bundle.min.js'), type: JS, cache: DAY, checked: 'voice' },
    { path: '/vendor/vad/vad.worklet.bundle.min.js', file: under(vad, 'vad.worklet.bundle.min.js'), type: JS, cache: DAY, checked: 'voice' },
    { path: '/vendor/vad/silero_vad_v5.onnx', file: under(vad, 'silero_vad_v5.onnx'), type: 'application/octet-stream', cache: DAY, checked: 'voice' },
    { path: '/vendor/xterm/xterm.mjs', file: under(xterm, 'xterm.mjs'), type: JS, cache: DAY, checked: 'terminal' },
    { path: '/vendor/xterm/xterm.css', file: under(xterm, '..', 'css', 'xterm.css'), type: 'text/css', cache: DAY, checked: 'terminal' },
    { path: '/vendor/xterm/addon-fit.mjs', file: under(fit, 'addon-fit.mjs'), type: JS, cache: DAY, checked: 'terminal' },
  ];
  return rows.filter((row) => {
    if (!row.file && !row.dir) return false;
    if (!row.checked || fs.existsSync(row.file)) return true;
    console.warn(`[worca-ui] ${row.checked} asset missing: ${row.file}`);
    return false;
  });
}

export function brandIconFiles() {
  const dir = resolveBrandIconsDir();
  return dir && { dir, allows: (name) => BRAND_ICON_FILE_RE.test(name), type: 'image/svg+xml', cache: DAY, csp: 'sandbox' };
}

export const sendVendorFile = ({ file, dir, allows, type, cache, csp }) => (req, res, next) => {
  let at = file;
  if (dir) {
    const name = String(req.params.file || '');
    if (!allows(name)) return next();
    at = path.join(dir, name);
    try {
      if (!fs.statSync(at).isFile()) return next();
    } catch {
      return next();
    }
  }
  res.type(type);
  res.set('X-Content-Type-Options', 'nosniff');
  if (csp) res.set('Content-Security-Policy', csp);
  if (cache) res.set('Cache-Control', cache);
  // Why: Without root, Express 5 answers 404 for every file of an install below a dot folder.
  res.sendFile(path.basename(at), { root: path.dirname(at) }, (err) => {
    if (!err) return;
    if (res.headersSent) return next(err);
    next();
  });
};
