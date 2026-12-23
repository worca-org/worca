// ui/server/vendor-files.mjs — the packages' own browser files the app serves under /vendor, out of node_modules: which
// address gives which file, and the one handler that sends them. ui/server.mjs registers a route per row; a package that
// is not installed gives no row, and the /vendor 404 answers for it.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { HLJS_GRAMMAR_IDS } from '../../src/shared/hljs-languages.mjs';

const require = createRequire(import.meta.url);

const JS = 'text/javascript';
const DAY = 'public, max-age=86400';

/** What `how` makes of the package address `spec`, or null with one warning: `what` says which part of the app goes
 *  without. Each package is on its own, so a missing one takes only its own routes away. */
function resolveAsset(spec, how, what, warn = (msg) => console.warn(msg)) {
  try {
    return how(spec);
  } catch (err) {
    warn(`[worca-ui] ${what}: ${err?.message || err}`);
    return null;
  }
}

const HLJS_LANGUAGE_FILE_RE = /^[a-z0-9][a-z0-9-]{0,63}\.min\.js$/;
// Primaries plus the sub-language grammars their instances register
// (hljs-languages.mjs); a shipped but unmapped grammar stays a plain 404.
const HLJS_LANGUAGE_FILES = new Set(
  HLJS_GRAMMAR_IDS.map((id) => `${id}.min.js`),
);

export const resolveHljsAssets = (resolve = require.resolve, warn = undefined) => resolveAsset('@highlightjs/cdn-assets/es/core.min.js', (spec) => {
  const core = resolve(spec);
  return { core, languages: path.join(path.dirname(core), 'languages') };
}, 'syntax-highlighter assets unavailable', warn);

// The Models page's brand marks (@lobehub/icons-static-svg): the package has no main and no exports, so its
// package.json is resolved and the svgs are its icons/ folder.
const BRAND_ICON_FILE_RE = /^[a-z0-9][a-z0-9-]*\.svg$/;
export const resolveBrandIconsDir = (resolve = require.resolve, warn = undefined) => resolveAsset('@lobehub/icons-static-svg/package.json',
  (spec) => path.join(path.dirname(resolve(spec)), 'icons'), 'brand icons unavailable', warn);

// The chat's markdown packages are resolved with import.meta.resolve: the CJS require.resolve lands on marked's CJS
// build, and dompurify/package.json is not exported.
const resolveEsmAsset = (spec, resolve = (s) => import.meta.resolve(s), warn = undefined) => resolveAsset(spec,
  (s) => fileURLToPath(resolve(s)), `ask markdown asset unavailable (${spec})`, warn);

/** The folder of a package's main file. */
const resolveVendorDir = (spec, what) => resolveAsset(spec, (s) => path.dirname(fileURLToPath(import.meta.resolve(s))), `${what} asset unavailable (${spec})`);

/** `rel` below `dir`, or null when the package is missing. */
const under = (dir, ...rel) => (dir ? path.join(dir, ...rel) : null);

/**
 * The rows, in the order their routes are registered:
 * - `path`: the address; `file`: the one file it gives, or `dir` + `allows(name)`: a folder that gives the files its
 *   allow list names (never a listing);
 * - `type`, and the `cache` and `csp` headers of the rows that have them;
 * - `checked`: the file must exist when the server starts, else a warning in this word and no route.
 */
export function vendorFiles() {
  const hljs = resolveHljsAssets();
  // The Office preview fallback's UMD builds (artifacts/office-lite.mjs), reached through the package folders:
  // docx-preview's exports map hides dist/*.min.js from a subpath resolve.
  const jszip = resolveVendorDir('jszip', 'office preview');
  const docx = resolveVendorDir('docx-preview', 'office preview');
  // Voice mode (docs/speech.md): the Silero VAD and its onnxruntime-web wasm runtime. Only the runtime that vad-web's
  // built-in ORT 1.22.0 JS fetches (wasmPaths + name). Without them the mic reports "voice activity detection unavailable".
  const ort = resolveVendorDir('onnxruntime-web/wasm', 'voice');
  const vad = resolveVendorDir('@ricky0123/vad-web', 'voice');
  // The terminal pane: xterm.js and its fit addon (`<pkg>/lib` for both). Without them the pane says the terminal could
  // not load.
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

/** The brand marks' row, one svg at a time, or null when the package is missing. */
export function brandIconFiles() {
  const dir = resolveBrandIconsDir();
  return dir && { dir, allows: (name) => BRAND_ICON_FILE_RE.test(name), type: 'image/svg+xml', cache: DAY, csp: 'sandbox' };
}

/** The handler of one row. The allow list comes before any disk read; a name off it, or a file that is gone, falls
 *  through to the /vendor 404. */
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
  res.sendFile(path.basename(at), { root: path.dirname(at) }, (err) => {   // root: Express 5 404s a dot folder anywhere in an absolute path (~/.nvm); Express 4 checked the name only
    if (!err) return;
    if (res.headersSent) return next(err);
    next();
  });
};
