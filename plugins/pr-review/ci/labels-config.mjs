import { globToRegExp } from '../gate/glob.mjs';

export const DEFAULT_CRITERIA_DIR = '.worca/pr-review';
export const labelsPathOf = (dir) => `${dir}/labels.json`;
const CRITERIA_DIR = /^[A-Za-z0-9._][A-Za-z0-9._/-]{0,199}$/;

export function criteriaDirOf(env) {
  const raw = env.PR_REVIEW_CRITERIA_DIR;
  if (raw === undefined || raw === '') return { ok: true, dir: DEFAULT_CRITERIA_DIR };
  const dir = raw.endsWith('/') ? raw.slice(0, -1) : raw;
  if (!CRITERIA_DIR.test(dir) || dir.includes('..')) return { ok: false, error: 'PR_REVIEW_CRITERIA_DIR must be a plain relative folder' };
  return { ok: true, dir };
}
export const MAX_LABELS_BYTES = 65536;
export const STATES = ['waiting', 'changes', 'ready', 'done'];

const TOP_KEYS = ['version', 'sets', 'ready', 'quietAfter'];
const SET_KEYS = ['id', 'roles', 'logins', 'others', 'from', 'labels'];
const READY_KEYS = ['score', 'waitMinutes', 'checks', 'approval'];
const APPROVAL_KEYS = ['paths', 'roles', 'logins'];
const WHO_KEYS = ['roles', 'logins'];
const ID = /^[a-z0-9-]{1,40}$/;
const LOGIN = /^[A-Za-z0-9-]{1,39}$/;
const CONTROL = /[\x00-\x1f\x7f]/;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const whole = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

function unknownKeys(o, allowed, where, errors) {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) errors.push(`labels.json: ${where}unknown key "${k}"`);
}

function textList(list, key, where, errors, { max, test }) {
  if (!Array.isArray(list) || list.length > max) {
    errors.push(`labels.json: ${where}"${key}" must be a list of at most ${max} names`);
    return;
  }
  list.forEach((v) => {
    if (!test(v)) errors.push(`labels.json: ${where}"${key}" holds a name that is not allowed`);
  });
}

function whoList(o, where, errors) {
  if ('roles' in o) textList(o.roles, 'roles', where, errors, { max: 50, test: (v) => typeof v === 'string' && v.length >= 1 && v.length <= 50 && !CONTROL.test(v) });
  if ('logins' in o) textList(o.logins, 'logins', where, errors, { max: 100, test: (v) => typeof v === 'string' && LOGIN.test(v) });
}

function hasWho(o) {
  return ['roles', 'logins'].some((k) => Array.isArray(o[k]) && o[k].length > 0);
}

function checkSets(sets, errors) {
  if (!Array.isArray(sets) || sets.length < 1 || sets.length > 5) {
    errors.push('labels.json: "sets" must be a list of 1 to 5 sets');
    return;
  }
  const ids = new Set();
  const stateOfName = new Map();
  let others = 0;
  sets.forEach((s, i) => {
    const where = isObj(s) && typeof s.id === 'string' ? `set ${i + 1} ("${s.id}"): ` : `set ${i + 1}: `;
    if (!isObj(s)) {
      errors.push(`labels.json: ${where}must be an object`);
      return;
    }
    unknownKeys(s, SET_KEYS, where, errors);
    if (typeof s.id !== 'string' || !ID.test(s.id)) errors.push(`labels.json: ${where}"id" must be 1 to 40 characters of a-z, 0-9 and -`);
    else if (ids.has(s.id)) errors.push(`labels.json: ${where}"id" is used by another set`);
    else ids.add(s.id);
    whoList(s, where, errors);
    if ('others' in s) {
      if (s.others !== true) errors.push(`labels.json: ${where}"others" must be true`);
      else {
        others += 1;
        if (i !== sets.length - 1) errors.push(`labels.json: ${where}the "others" set must be the last set`);
        if (others > 1) errors.push(`labels.json: ${where}only one set may have "others"`);
        if ('roles' in s || 'logins' in s) errors.push(`labels.json: ${where}"others" cannot be combined with "roles" or "logins"`);
      }
    } else if (!hasWho(s)) errors.push(`labels.json: ${where}needs "roles", "logins" or "others"`);
    if (s.from !== 'opened' && s.from !== 'asked') errors.push(`labels.json: ${where}"from" must be "opened" or "asked"`);
    if (!isObj(s.labels)) {
      errors.push(`labels.json: ${where}"labels" must be an object`);
      return;
    }
    const own = new Map();
    for (const [state, name] of Object.entries(s.labels)) {
      if (!STATES.includes(state)) {
        errors.push(`labels.json: ${where}"labels" has the unknown state "${state}"`);
        continue;
      }
      if (typeof name !== 'string' || name.length < 1) {
        errors.push(`labels.json: ${where}label "${state}" must be a name`);
        continue;
      }
      if (name.length > 50) errors.push(`labels.json: ${where}label "${state}" is longer than 50 characters`);
      else if (name.includes(',') || CONTROL.test(name)) errors.push(`labels.json: ${where}label "${state}" has a comma or a control character`);
      else {
        const key = name.toLowerCase();
        if (own.has(key)) errors.push(`labels.json: ${where}the name "${name}" stands for two states`);
        own.set(key, state);
        const seen = stateOfName.get(key);
        if (seen && seen !== state) errors.push(`labels.json: ${where}the name "${name}" stands for "${state}" here and "${seen}" in another set`);
        else stateOfName.set(key, state);
      }
    }
  });
}

function checkReady(ready, errors) {
  if (!isObj(ready)) {
    errors.push('labels.json: "ready" must be an object');
    return;
  }
  unknownKeys(ready, READY_KEYS, 'ready: ', errors);
  if ('score' in ready && !whole(ready.score, 0, 100)) errors.push('labels.json: ready: "score" must be a whole number from 0 to 100');
  if ('waitMinutes' in ready && !whole(ready.waitMinutes, 0, 60)) errors.push('labels.json: ready: "waitMinutes" must be a whole number from 0 to 60');
  if ('checks' in ready) {
    const ok = Array.isArray(ready.checks) && ready.checks.length <= 50
      && ready.checks.every((c) => typeof c === 'string' && c.length >= 1 && c.length <= 100 && !CONTROL.test(c));
    if (!ok) errors.push('labels.json: ready: "checks" must be a list of at most 50 names of 1 to 100 characters');
  }
  if ('approval' in ready) {
    const a = ready.approval;
    if (!isObj(a)) {
      errors.push('labels.json: ready: "approval" must be an object');
      return;
    }
    unknownKeys(a, APPROVAL_KEYS, 'ready: approval: ', errors);
    const p = a.paths;
    let pathsOk = p === 'sensitive';
    if (!pathsOk && Array.isArray(p) && p.length > 0) {
      pathsOk = p.every((g) => {
        try { globToRegExp(g); return true; } catch { return false; }
      });
    }
    if (!pathsOk) errors.push('labels.json: ready: approval: "paths" must be "sensitive" or a list of globs');
    whoList(a, 'ready: approval: ', errors);
    if (!hasWho(a)) errors.push('labels.json: ready: approval: needs "roles" or "logins"');
  }
}

export function validateLabelsConfig(obj) {
  const errors = [];
  if (!isObj(obj)) return { ok: false, errors: ['labels.json: must be a JSON object'] };
  unknownKeys(obj, TOP_KEYS, '', errors);
  if (obj.version !== 1) errors.push('labels.json: "version" must be 1');
  checkSets(obj.sets, errors);
  if ('ready' in obj) checkReady(obj.ready, errors);
  if ('quietAfter' in obj) {
    if (!isObj(obj.quietAfter)) errors.push('labels.json: "quietAfter" must be an object');
    else {
      unknownKeys(obj.quietAfter, WHO_KEYS, 'quietAfter: ', errors);
      whoList(obj.quietAfter, 'quietAfter: ', errors);
      if (!hasWho(obj.quietAfter)) errors.push('labels.json: quietAfter: needs "roles" or "logins"');
    }
  }
  if (errors.length) return { ok: false, errors };
  const value = structuredClone(obj);
  if (value.ready && !('waitMinutes' in value.ready)) value.ready.waitMinutes = 0;
  return { ok: true, value };
}

export function parseLabelsText(text) {
  const raw = String(text ?? '');
  if (Buffer.byteLength(raw) > MAX_LABELS_BYTES) return { ok: false, error: 'labels.json: larger than 64 KiB' };
  let obj;
  try { obj = JSON.parse(raw); } catch { return { ok: false, error: 'labels.json: not valid JSON' }; }
  const r = validateLabelsConfig(obj);
  return r.ok ? r : { ok: false, error: r.errors[0] };
}
