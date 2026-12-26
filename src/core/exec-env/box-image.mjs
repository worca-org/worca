import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomicSync } from '../fs-atomic.mjs';
import { normalizeEnvSpec } from './env-spec.mjs';
import { renderSpecLayers } from './spec-dockerfile.mjs';
import { MIN_NODE, cmpVersions } from '../preflight-node.mjs';
import { readProjectExecEnv } from '../config.mjs';

export const BOX_IMAGE_REPO = 'worca-box';
export const DEFAULT_BASE_REPO = 'ghcr.io/worca-org/worca';
export const RECORD_FILE = '.worca-box-image.json';
export const BUILD_DIR = 'box-image';
export const CLAUDE_CODE_LABEL = 'dev.worca.claude-code.version';
export const SPEC_LABEL = 'dev.worca.box-image.spec';
const IMAGE_REF = /^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,254}$/;
const SPEC_HASH = /^sha256:[0-9a-f]{64}$/;

export class BoxImageError extends Error {
  constructor(message) { super(message); this.name = 'BoxImageError'; this.code = 'BOX_IMAGE'; }
}

export function checkImageRef(ref, what = 'image') {
  if (typeof ref !== 'string' || !IMAGE_REF.test(ref) || ref.includes('..') || ref.includes('//')) {
    throw new BoxImageError(`${what} ${JSON.stringify(ref)} is not an image reference`);
  }
  return ref;
}

export function boxBaseImage(envFile) {
  const set = String(envFile('WORCA_BASE_IMAGE') || '').trim();
  if (set) return checkImageRef(set, 'WORCA_BASE_IMAGE');
  const tag = String(envFile('WORCA_TAG') || '').trim() || 'latest';
  return checkImageRef(`${DEFAULT_BASE_REPO}:${tag}`, 'WORCA_TAG');
}

export function unionSpecs(entries) {
  if (!entries.length) throw new BoxImageError('no project to build for');
  const tools = new Map();
  const apt = new Set();
  for (const { key, name, spec } of entries) {
    const who = name ? `${name} (${key})` : key;
    for (const t of spec?.tools ?? []) {
      const seen = tools.get(t.name);
      if (seen && seen.version !== t.version) {
        throw new BoxImageError(`tool ${t.name}: project ${seen.who} pins ${seen.version}, project ${who} pins ${t.version}. One box image serves both: align the versions, or build for one of them with --project`);
      }
      if (!seen) tools.set(t.name, { version: t.version, who });
    }
    for (const p of spec?.apt ?? []) apt.add(p);
  }
  try {
    return normalizeEnvSpec({ tools: [...tools].map(([n, { version }]) => ({ name: n, version })), apt: [...apt] });
  } catch (err) { throw new BoxImageError(`the projects' specs together: ${err.message}`); }
}

const PROJECT_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
export function boxImageProjectsValue(projects = []) {
  return projects.filter((p) => PROJECT_KEY.test(String(p?.key)) && SPEC_HASH.test(String(p?.specHash))).map((p) => `${p.key}=${p.specHash}`).join(',');
}

export function renderBoxDockerfile({ base, spec, projects = [] }) {
  checkImageRef(base, 'base image');
  if (!SPEC_HASH.test(String(spec?.hash))) throw new BoxImageError('the spec has no hash');
  const forProjects = boxImageProjectsValue(projects);
  return [
    '# Worca box image, written by `worca container build` (docs/environment-spec.md). Rebuild instead of editing.',
    `FROM ${base}`,
    'USER root',
    ...renderSpecLayers(spec),
    'USER worca',
    `LABEL ${SPEC_LABEL}="${spec.hash}"`,
    ...(forProjects ? [`ENV WORCA_BOX_IMAGE_PROJECTS="${forProjects}"`] : []),
    '',
  ].join('\n');
}

export function boxImageTag(dockerfile, baseId = '') {
  return `${BOX_IMAGE_REPO}:${createHash('sha256').update(`${dockerfile}\n${baseId}`).digest('hex').slice(0, 12)}`;
}

export const PROBE_SCRIPT = 'for c in node git claude worca; do v=$("$c" --version 2>/dev/null | head -n 1); printf \'%s=%s\\n\' "$c" "$v"; done';
const VERSION_IN = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)/;

export function parseBoxProbe(text) {
  const out = { node: null, git: null, claude: null, worca: null };
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = /^(node|git|claude|worca)=(.*)$/.exec(line.trim());
    if (!m) continue;
    const v = VERSION_IN.exec(m[2]);
    out[m[1]] = v ? v[1] : null;
  }
  return out;
}

export function parseLabels(text) {
  try { const v = JSON.parse(String(text ?? '').trim() || 'null'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; }
}

export function checkBoxProbe(probe, { labels, base, minNode = MIN_NODE }) {
  const problems = [];
  const pin = labels?.[CLAUDE_CODE_LABEL];
  if (!pin) {
    problems.push(`the base ${base} is not a Worca image or one built FROM it (it has no ${CLAUDE_CODE_LABEL} label)`);
  }
  if (!probe.node) problems.push('node is missing from the image');
  else if (cmpVersions(probe.node, minNode) < 0) problems.push(`node ${probe.node} runs in the image, but Worca needs ${minNode} or newer (does a spec tool pin an older node?)`);
  if (!probe.git) problems.push('git is missing from the image');
  if (!probe.claude) problems.push('Claude Code (claude) is missing from the image');
  else if (pin && probe.claude !== pin) problems.push(`Claude Code ${probe.claude} runs in the image, but the base pins ${pin} (does a spec tool replace it?)`);
  if (!probe.worca) problems.push('worca is missing from the image');
  return problems;
}

export function boxImageState({ record, envImage, base, specHashOf, baseId = null, withSpec = [] }) {
  if (!envImage) return { state: 'none', image: null, reasons: [], notes: record ? [`${record.image} was built, but .env does not name it: the box runs ${base}`] : [] };
  if (!record || record.image !== envImage) {
    return { state: 'detached', image: envImage, reasons: [`.env names ${envImage}, which worca container build did not record here`], notes: [] };
  }
  const reasons = [];
  for (const p of record.projects ?? []) {
    let now = null;
    try { now = specHashOf(p.key); } catch { now = null; }
    const who = p.name ? `${p.name} (${p.key})` : p.key;
    if (!now) reasons.push(`project ${who} no longer has an environment spec`);
    else if (now !== p.specHash) reasons.push(`project ${who} changed its environment spec`);
  }
  if (record.base !== base) reasons.push(`the base is now ${base} (built from ${record.base})`);
  else if (baseId && record.baseId && baseId !== record.baseId) reasons.push(`a newer ${base} is here (pulled since the build)`);
  const inImage = new Set((record.projects ?? []).map((p) => p.key));
  const notes = withSpec.filter((p) => !inImage.has(p.key)).map((p) => `project ${p.name ? `${p.name} (${p.key})` : p.key} has a spec that is not in the image`);
  return { state: reasons.length ? 'stale' : 'current', image: envImage, reasons, notes };
}

export function currentSpecHash(key) { return readProjectExecEnv(key).spec?.hash ?? null; }

export function boxImageForCompose({ dir, envFile, specHashOf = currentSpecHash }) {
  const envImage = String(envFile('WORCA_IMAGE') || '').trim();
  if (!envImage) return { overlay: false, notice: '' };
  let base;
  try { base = boxBaseImage(envFile); } catch { base = String(envFile('WORCA_BASE_IMAGE') || ''); }
  const st = boxImageState({ record: readBoxImageRecord(dir), envImage, base, specHashOf });
  if (st.state === 'stale') return { overlay: true, notice: `the box image ${envImage} is stale: ${st.reasons.join('; ')}. It is still used. Rebuild: worca container build` };
  if (st.state === 'detached') return { overlay: true, notice: `the box runs ${envImage} (WORCA_IMAGE in .env), which worca container build did not record` };
  return { overlay: true, notice: '' };
}

export function readBoxImageRecord(dir) {
  try { const v = JSON.parse(readFileSync(join(dir, RECORD_FILE), 'utf8')); return v && typeof v === 'object' && typeof v.image === 'string' ? v : null; } catch { return null; }
}
export function writeBoxImageRecord(dir, record) {
  writeFileAtomicSync(join(dir, RECORD_FILE), JSON.stringify(record, null, 2) + '\n');
}

export function setDotenvLine(body, key, value) {
  const live = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`);
  const example = new RegExp(`^\\s*#\\s*${key}\\s*=`);
  const line = value === null ? null : `${key}=${value}`;
  const out = [];
  let placed = false;
  for (const l of String(body ?? '').split('\n')) {
    if (!live.test(l)) { out.push(l); continue; }
    if (line && !placed) { out.push(line); placed = true; }
  }
  if (line && !placed) {
    const i = out.findIndex((l) => example.test(l));
    if (i >= 0) out.splice(i + 1, 0, line);
    else if (out.at(-1) === '') out.splice(out.length - 1, 0, line);
    else out.push(line, '');
  }
  return out.join('\n');
}
export function writeEnvValue(dir, key, value) {
  const file = join(dir, '.env');
  const body = existsSync(file) ? readFileSync(file, 'utf8') : '';
  writeFileSync(file, setDotenvLine(body, key, value), { mode: 0o600 });
}
