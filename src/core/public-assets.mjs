import fs from 'node:fs';
import path from 'node:path';
import { isWithin } from './fs-scope.mjs';

const MANIFEST = 'parts.json';
const KIND_EXT = { css: '.css', html: '.html' };
const DIR_RE = /^[a-z][a-z0-9-]*$/;

function validEntry(rel, ext) {
  if (typeof rel !== 'string' || rel === '' || rel.startsWith('/') || /[\\:\0]/.test(rel)) return false;
  return rel.split('/').every((s) => s !== '' && s !== '.' && s !== '..') && path.posix.extname(rel) === ext;
}
const realOf = (abs) => fs.realpathSync.native(abs);

const manifests = new Map();
export function readPartsManifest(publicDir) {
  const root = path.resolve(publicDir);
  const file = path.join(root, MANIFEST);
  let st;
  try { st = fs.statSync(file); } catch (err) { if (err.code === 'ENOENT') return null; throw err; }
  const key = `${st.mtimeMs}:${st.size}`;
  const hit = manifests.get(root);
  if (hit && hit.key === key) return hit.value;
  const m = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const kind of ['css', 'html']) {
    if (!Array.isArray(m[kind])) throw new Error(`parts.json: ${kind} must be a list`);
    for (const rel of m[kind]) {
      if (!validEntry(rel, KIND_EXT[kind]) || !isWithin(path.resolve(root, rel), root)) throw new Error(`parts.json: bad ${kind} entry ${JSON.stringify(rel)}`);
    }
  }
  const dirs = m.dirs ?? [];
  if (!Array.isArray(dirs)) throw new Error('parts.json: dirs must be a list');
  for (const d of dirs) if (!DIR_RE.test(d)) throw new Error(`parts.json: bad dir ${JSON.stringify(d)}`);
  const realRoot = realOf(root);
  const real = new Set([realOf(file)]);
  for (const [kind, list] of [['css', m.css], ['html', m.html], ['dir', dirs]]) {
    for (const rel of list) {
      let r;
      try { r = realOf(path.join(root, rel)); } catch { throw new Error(`missing part: ui/public/${rel}`); }
      if (!isWithin(r, realRoot)) throw new Error(`parts.json: ${kind} entry ${JSON.stringify(rel)} resolves outside ui/public`);
      real.add(r);
    }
  }
  const value = Object.freeze({ version: m.version, css: m.css, html: m.html, dirs, real });
  manifests.set(root, { key, value });
  return value;
}

const texts = new Map();
export function assemble(kind, monolith, publicDir) {
  const m = readPartsManifest(publicDir);
  const files = m ? m[kind].map((rel) => path.join(publicDir, rel)) : [path.join(publicDir, monolith)];
  if (m) for (const f of files) if (!m.real.has(realOf(f))) throw new Error(`parts.json: part ${JSON.stringify(path.relative(publicDir, f))} resolves outside its manifest`);
  const stats = files.map((f) => fs.statSync(f));
  const key = stats.map((s) => `${s.mtimeMs}:${s.size}`).join('|');
  const ck = `${path.resolve(publicDir)}\0${kind}`;
  const hit = texts.get(ck);
  if (hit && hit.key === key) return hit;
  const entry = { key, text: files.map((f) => fs.readFileSync(f, 'utf8')).join(''), mtimeMs: Math.max(...stats.map((s) => s.mtimeMs)) };
  texts.set(ck, entry);
  return entry;
}

const UP_PATH = /(?:^|[\\/])\.\.(?:[\\/]|$)/;
export function publicRelPath(reqPath) {
  let decoded;
  try { decoded = decodeURIComponent(reqPath); } catch { return null; }
  if (decoded.includes('\0')) return null;
  const rel = path.posix.normalize('./' + decoded);
  if (UP_PATH.test(rel)) return null;
  return rel.replace(/^\/+/, '').replace(/^\.\/?$/, '');
}

export function isPublicPart(reqPath, publicDir) {
  const m = readPartsManifest(publicDir);
  if (!m) return false;
  const resolved = publicRelPath(reqPath);
  if (resolved === null) return false;
  const rel = resolved.replace(/\/+$/, '');
  if (!rel) return false;
  const abs = path.join(path.resolve(publicDir), rel);
  const candidates = path.posix.extname(rel) ? [abs] : [abs, abs + '.html'];
  for (const c of candidates) {
    let real;
    try { real = realOf(c); } catch { continue; }
    return m.real.has(real);
  }
  return false;
}
