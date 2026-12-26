#!/usr/bin/env node
import { build } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildManifest, manifestVersion } from '../extension/src/manifest.mjs';
import { normalizeBaseUrl } from '../extension/src/worca-client.mjs';
import { sidebarCss, shadowCss } from './extension-css.mjs';
import { zipDirectory } from './zip.mjs';
import { readStyleParts } from '../src/core/read-style-css.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'extension/src');
const DIST = join(ROOT, 'extension/dist');
const BROWSERS = ['chrome', 'edge', 'firefox'];
export const ICON_SIZES = [16, 32, 48, 128];
const FONTS = ['poppins-latin-300-normal', 'poppins-latin-400-normal', 'poppins-latin-500-normal', 'poppins-latin-600-normal', 'poppins-latin-700-normal', 'jetbrains-mono-latin-400-normal'];

export function parseArgs(argv) {
  const o = { browsers: BROWSERS, zip: false, test: false, pack: false, demo: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--zip') o.zip = true;
    else if (a === '--test') o.test = true;
    else if (a === '--demo') o.demo = true;
    else if (a === '--pack') o.pack = true;
    else if (a === '--browser') { const b = argv[++i]; if (!BROWSERS.includes(b) && b !== 'all') { console.error(`unknown browser: ${b}`); process.exit(2); } o.browsers = b === 'all' ? BROWSERS : [b]; }
    else if (a === '--help') { console.log('usage: build-extension.mjs [--browser chrome|edge|firefox|all] [--zip] [--test] [--demo] [--pack]'); process.exit(0); }
    else { console.error(`unknown argument: ${a}`); process.exit(2); }
  }
  return o;
}

export function releaseBuildRefusal(o, env = process.env) {
  if (!o.zip && !o.pack) return null;
  if (o.demo) return `${o.pack ? '--pack' : '--zip'} builds a release: drop --demo (the demo-video build is never released)`;
  if (o.pack && o.test) return '--pack builds the production extension for the npm package: drop --test';
  if (o.pack && o.browsers.length !== BROWSERS.length) return '--pack always builds chrome, edge and firefox: drop --browser';
  if (env.WORCA_EXT_PORT || env.WORCA_EXT_BASE_URL) {
    return `${o.pack ? '--pack' : '--zip'} refuses to run while WORCA_EXT_PORT or WORCA_EXT_BASE_URL is set: unset them for a release build`;
  }
  return null;
}

const LOOPBACK_HINT = 'http on 127.0.0.1 or localhost, e.g. http://127.0.0.1:4327';
export function defaultBaseUrlFromEnv(env = process.env) {
  const url = String(env.WORCA_EXT_BASE_URL ?? '').trim();
  if (url) {
    const v = normalizeBaseUrl(url);
    if (!v) throw new Error(`WORCA_EXT_BASE_URL=${url} is not a local Worca address: use ${LOOPBACK_HINT}`);
    return v;
  }
  const port = String(env.WORCA_EXT_PORT ?? '').trim();
  if (!port) return null;
  const n = /^\d+$/.test(port) ? Number(port) : NaN;
  if (!(n >= 1 && n <= 65535)) throw new Error(`WORCA_EXT_PORT=${port} is not a port (1-65535)`);
  return `http://127.0.0.1:${n}`;
}

export async function buildOne(browser, { test = false, demo = false, dist = DIST, env = process.env } = {}) {
  const hooks = test || demo;
  const baseUrl = defaultBaseUrlFromEnv(env);
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const { version, versionName } = manifestVersion(pkg.version);
  const out = join(dist, demo ? `${browser}-demo` : test ? `${browser}-test` : browser);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(out, 'fonts'), { recursive: true });
  mkdirSync(join(out, 'icons'), { recursive: true });
  const styleParts = readStyleParts();
  const shadow = shadowCss(styleParts, readFileSync(join(SRC, 'content/shadow.css'), 'utf8'));
  const define = { __WORCA_EXT_TEST__: JSON.stringify(hooks), __WORCA_EXT_DEMO__: JSON.stringify(demo), __WORCA_EXT_BROWSER__: JSON.stringify(browser), __WORCA_EXT_DEFAULT_BASE_URL__: JSON.stringify(baseUrl || '') };
  const shadowPlugin = { name: 'worca-shadow-css', setup(b) {
    b.onResolve({ filter: /^worca:shadow-css$/ }, () => ({ path: 'shadow-css', namespace: 'worca' }));
    b.onLoad({ filter: /.*/, namespace: 'worca' }, () => ({ contents: `export default ${JSON.stringify(shadow)};`, loader: 'js' }));
  } };
  const common = { bundle: true, minifySyntax: true, minifyWhitespace: false, minifyIdentifiers: false, sourcemap: false, target: ['chrome116', 'firefox140'], define, legalComments: 'eof', logLevel: 'warning' };
  await build({ ...common, entryPoints: [join(SRC, 'background.mjs')], format: 'iife', outfile: join(out, 'background.js') });
  await build({ ...common, entryPoints: [join(SRC, 'content/content.mjs')], format: 'iife', outfile: join(out, 'content.js'), plugins: [shadowPlugin] });
  await build({ ...common, entryPoints: [join(SRC, 'sidebar/sidebar.mjs')], format: 'esm', outfile: join(out, 'sidebar.js') });
  writeFileSync(join(out, 'sidebar.css'), sidebarCss(styleParts, readFileSync(join(SRC, 'sidebar/sidebar.css'), 'utf8')));
  cpSync(join(SRC, 'sidebar/sidebar.html'), join(out, 'sidebar.html'));
  for (const f of FONTS) cpSync(join(ROOT, 'ui/public/fonts', `${f}.woff2`), join(out, 'fonts', `${f}.woff2`));
  for (const s of ICON_SIZES) cpSync(join(ROOT, 'extension/icons', `worca-${s}.png`), join(out, 'icons', `worca-${s}.png`));
  writeFileSync(join(out, 'manifest.json'), `${JSON.stringify(buildManifest(browser, { version, versionName, test: hooks, demo }), null, 2)}\n`);
  if (!hooks) for (const f of ['background.js', 'content.js', 'sidebar.js']) {
    const js = readFileSync(join(out, f), 'utf8');
    if (/__worcaTest|__worcaSidebarTest|worca-demo-build/.test(js)) throw new Error(`${browser}/${f}: a test hook leaked into the production build`);
  }
  return { out, version: versionName, baseUrl };
}

export function pngSize(buf) {
  if (buf.length < 24 || buf.readUInt32BE(12) !== 0x49484452) throw new Error('not a PNG');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

// Why: argv keeps a symlink in the path: without realpath the build then does nothing and exits 0.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const o = parseArgs(process.argv.slice(2));
  const refusal = releaseBuildRefusal(o);
  if (refusal) { console.error(refusal); process.exit(2); }
  try { defaultBaseUrlFromEnv(); } catch (err) { console.error(`build-extension: ${err.message}`); process.exit(1); }
  for (const b of o.browsers) {
    const { out, version, baseUrl } = await buildOne(b, { test: o.test, demo: o.demo });
    console.log(`built ${b}${o.demo ? ' (demo)' : o.test ? ' (test)' : ''} → ${out}${baseUrl ? ` (default Worca address ${baseUrl})` : ''}`);
    if (o.zip && !o.test) { const z = join(DIST, `worca-${b}-${version}.zip`); const r = zipDirectory(out, z); console.log(`  zip → ${z} (${r.files} files, ${r.bytes} bytes)`); }
  }
}
