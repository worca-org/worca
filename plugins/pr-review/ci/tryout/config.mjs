import { readBaseFile } from '../../gate/criteria.mjs';

export const DEFAULTS = { enabled: true, maxSteps: 80, maxMinutes: 16, maxCostUsd: 5 };
const LIMITS = { maxSteps: [5, 200], maxMinutes: [2, 20], maxCostUsd: [0.1, 50] };

const APP_KEYS = ['name', 'about', 'start', 'beside', 'readyPath', 'fresh'];
export const APP_NAME = /^[a-z][a-z0-9 ]{0,29}$/;
const PATH_RE = /^\/[A-Za-z0-9/#?=&._-]{0,200}$/;
const ABOUT_MAX = 900;
const FILE_RE = /^[A-Za-z0-9_.][A-Za-z0-9._/-]{0,199}\.mjs$/;

const PLAIN_FILE_RE = /^[A-Za-z0-9_.][A-Za-z0-9._/-]{0,199}$/;

const isAbout = (x) => typeof x === 'string' && x.trim() !== '' && x.length <= ABOUT_MAX;
const isFile = (x) => FILE_RE.test(x) && !x.split('/').includes('..');
const isPlainFile = (x) => typeof x === 'string' && PLAIN_FILE_RE.test(x) && !x.split('/').includes('..');

function appError(a, i, all) {
  const at = `"apps" ${i + 1}`;
  if (a === null || typeof a !== 'object' || Array.isArray(a)) return `${at}: it must be an object`;
  const extra = Object.keys(a).find((k) => !APP_KEYS.includes(k));
  if (extra) return `${at}: unknown key "${extra.slice(0, 40)}"`;
  if (!APP_NAME.test(a.name ?? '') || all.findIndex((b) => b?.name === a.name) !== i) return `${at}: "name" must be a name of its own in small letters, at most 30 characters`;
  if (!isAbout(a.about)) return `${at}: "about" must say in at most ${ABOUT_MAX} characters what is there and how to use it`;
  if (typeof a.start !== 'string' || !a.start.trim()) return `${at}: "start" must be a command`;
  if (a.beside !== undefined && !isFile(a.beside)) return `${at}: "beside" must be an .mjs file inside the repository`;
  if (a.fresh !== undefined && typeof a.fresh !== 'boolean') return `${at}: "fresh" must be true or false`;
  if (a.readyPath !== undefined && !PATH_RE.test(a.readyPath)) return `${at}: "readyPath" must be a path that starts with "/"`;
  return null;
}

export function validateTryout(obj) {
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, error: 'it must be a JSON object' };
  for (const k of Object.keys(obj)) if (!['version', 'about', 'start', 'before', 'files', 'apps'].includes(k) && !(k in DEFAULTS)) return { ok: false, error: `unknown key "${k.slice(0, 40)}"` };
  if (obj.version !== 1) return { ok: false, error: '"version" must be 1' };
  if (obj.enabled !== undefined && typeof obj.enabled !== 'boolean') return { ok: false, error: '"enabled" must be true or false' };
  for (const [k, [min, max]] of Object.entries(LIMITS)) {
    const v = obj[k];
    if (v !== undefined && !(typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max && (k === 'maxCostUsd' || Number.isInteger(v)))) return { ok: false, error: `"${k}" must be a number from ${min} to ${max}` };
  }
  if (obj.about !== undefined && !isAbout(obj.about)) return { ok: false, error: `"about" must say in at most ${ABOUT_MAX} characters what is in the app and how to use it` };
  if (obj.before !== undefined && !isFile(obj.before)) return { ok: false, error: '"before" must be an .mjs file inside the repository' };
  if (obj.start !== undefined && (typeof obj.start !== 'string' || !obj.start.trim())) return { ok: false, error: '"start" must be a command' };
  if (obj.files !== undefined && !(obj.before && Array.isArray(obj.files) && obj.files.length <= 40 && obj.files.every(isPlainFile))) return { ok: false, error: '"files" must list at most 40 files inside the repository that "before" uses' };
  const apps = obj.apps ?? [];
  if (!Array.isArray(apps) || apps.length > 5) return { ok: false, error: '"apps" must be a list of at most 5' };
  const bad = apps.map(appError).find(Boolean);
  if (bad) return { ok: false, error: bad };
  const { version, ...rest } = obj;
  return { ok: true, value: { ...DEFAULTS, ...rest, apps } };
}

export function loadTryout({ cwd, base, criteriaDir, read = readBaseFile }) {
  const path = `${criteriaDir}/tryout.json`;
  let text;
  try { text = read({ cwd, base, path }); } catch (e) { return { error: `${path} could not be read: ${e.message}` }; }
  if (text === null || text === undefined) return { config: { ...DEFAULTS, apps: [] } };
  let obj;
  try { obj = JSON.parse(text); } catch { return { error: `${path} is not valid JSON` }; }
  const r = validateTryout(obj);
  return r.ok ? { config: r.value } : { error: `${path} is not valid: ${r.error}` };
}

// Why: the files come from the base branch, so a pull request cannot change the sign-in or the data it is tried with.
export function appsOf(config, app, { cwd, base, read = readBaseFile }) {
  const before = config.before ? read({ cwd, base, path: config.before }) : null;
  const files = before ? Object.fromEntries((config.files ?? []).map((path) => [path, read({ cwd, base, path })]).filter(([, text]) => typeof text === 'string')) : {};
  const usual = { ...app, ...(config.start ? { start: config.start } : {}), ...(before ? { before } : {}), ...(Object.keys(files).length ? { files } : {}) };
  const ways = { usual: { ...usual, ...(config.about ? { about: config.about } : {}) } };
  for (const a of config.apps) {
    const beside = a.beside ? read({ cwd, base, path: a.beside }) : undefined;
    if (a.beside && !beside) continue;
    const { prepare, ...same } = a.fresh ? app : usual;
    ways[a.name] = { ...same, ...(prepare && !beside && !a.fresh ? { prepare } : {}), name: a.name, about: a.about, start: a.start, readyPath: a.readyPath ?? app.readyPath, ...(beside ? { beside } : {}) };
  }
  return ways;
}

// Why: starting the app does not count as looking at it. It has its own time, enough for two slow starts.
export const START_MS = 400000;

// Why: a change without a screen of its own needs one step confirmed, so it gets room for that and not for more.
export const SHORT = { maxSteps: 25, maxMinutes: 6 };
export const shortLimits = (l) => ({ ...l, maxSteps: Math.min(l.maxSteps, SHORT.maxSteps), maxMinutes: Math.min(l.maxMinutes, SHORT.maxMinutes) });

const FIRST_SHARE = 0.7;
const cents = (n) => Math.floor(n * 100) / 100;
export const costFor = (config, reviewLimit) => cents(Math.min(config.maxCostUsd, reviewLimit / 2));
export const firstCost = (total) => cents(total * FIRST_SHARE);
export const pointsCost = (total) => cents(total - firstCost(total));
export const pointsLimits = (config) => ({ ...config, maxSteps: Math.ceil(config.maxSteps * 0.6), maxMinutes: Math.ceil(config.maxMinutes * 0.6) });
