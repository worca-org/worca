import { EventEmitter } from 'node:events';
import { FLAGS, UPGRADED_FLAGS, wasFlag } from '../shared/flags/registry.mjs';
import { resolveFlags } from '../shared/flags/resolve.mjs';
import { storedFlags, writeStoredFlags } from './settings.mjs';

export class FlagError extends Error {
  constructor(code, message, key = null) { super(message); this.code = code; this.key = key; }
}

const warned = new Set();
function warnUnknownOnce(key, where) {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(`[worca] unknown feature flag ${JSON.stringify(key)} in ${where}; ignored (src/shared/flags/registry.mjs lists the flags)`);
}

export function createFlags({
  registry = FLAGS, env = () => process.env.WORCA_FLAGS, read = storedFlags, write = writeStoredFlags, warn = warnUnknownOnce,
} = {}) {
  const events = new EventEmitter();
  const byKey = new Map(registry.map((f) => [f.key, f]));
  const resolve = (stored = read(), w = warn) => resolveFlags({ registry, env: env() || '', stored, warn: w });
  const map = (r = resolve()) => Object.fromEntries(registry.map((f) => [f.key, r[f.key].on]));

  function enabled(key) {
    if (!byKey.has(key)) { warn(key, 'code'); return false; }
    return resolve()[key].on;
  }

  function list() {
    const r = resolve();
    return registry.filter((f) => f.stage !== 'retiring').map((f) => ({
      key: f.key, title: f.title, description: f.description, stage: f.stage,
      on: r[f.key].on, source: r[f.key].source, locked: r[f.key].locked,
      docs: f.docs || null, requires: [...(f.requires || [])],
    }));
  }

  let queue = Promise.resolve();
  function set(patch) {
    const run = queue.then(() => apply(patch));
    queue = run.catch(() => {});
    return run;
  }

  function plan(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new FlagError('invalid', 'send an object of flag keys, each true, false or null');
    const stored = read({ toChange: true });
    const next = { ...stored };
    patch = { ...patch };
    for (const k of Object.keys(patch)) {
      if (patch[k] === null && !byKey.has(k) && (wasFlag(k) || Object.hasOwn(stored, k))) { delete next[k]; delete patch[k]; }
    }
    const before = resolve(next);
    for (const [k, v] of Object.entries(patch)) {
      const def = byKey.get(k);
      if (!def || def.stage === 'retiring') throw new FlagError('invalid', `unknown flag ${JSON.stringify(k)}`, k);
      if (v !== true && v !== false && v !== null) throw new FlagError('invalid', `${JSON.stringify(k)} must be true, false or null`, k);
      if (before[k].locked) throw new FlagError('locked', `${JSON.stringify(k)} is locked by WORCA_FLAGS`, k);
    }
    for (const [k, v] of Object.entries(patch)) { if (v === null) delete next[k]; else next[k] = v; }
    cascade(next, patch, stored);
    const clean = {};
    for (const k of UPGRADED_FLAGS) if (typeof next[k] === 'boolean') clean[k] = next[k];
    for (const f of registry) {
      if (f.stage !== 'retiring' && typeof next[f.key] === 'boolean' && next[f.key] !== f.default) clean[f.key] = next[f.key];
    }
    return clean;
  }

  async function apply(patch) {
    const clean = plan(patch);
    if (!Object.keys(patch).length) return list();
    await write(clean);
    events.emit('changed', map());
    return list();
  }

  function cascade(next, patch, stored) {
    const quiet = () => {};
    const closure = new Set();
    const add = (k) => { for (const r of byKey.get(k).requires || []) if (!closure.has(r)) { closure.add(r); add(r); } };
    for (const [k, v] of Object.entries(patch)) if (v === true) add(k);
    let r = resolve(next, quiet);
    for (const k of closure) {
      if (r[k].self) continue;
      if (r[k].locked) throw new FlagError('locked', `${JSON.stringify(k)} is locked off by WORCA_FLAGS, and the flag you turned on needs it`, k);
      next[k] = true;
    }
    const prev = resolve(stored, quiet);
    r = resolve(next, quiet);
    const off = new Set(Object.keys(patch).filter((k) => patch[k] !== true && prev[k].self && !r[k].self));
    for (let grew = true; grew;) {
      grew = false;
      r = resolve(next, quiet);
      for (const f of registry) {
        if (off.has(f.key) || patch[f.key] === true || closure.has(f.key)) continue;
        if (!(f.requires || []).some((q) => off.has(q))) continue;
        if (r[f.key].self) {
          if (r[f.key].locked) throw new FlagError('locked', `${JSON.stringify(f.key)} is locked on by WORCA_FLAGS and needs the flag you turned off`, f.key);
          next[f.key] = false;
        }
        off.add(f.key);
        grew = true;
      }
    }
  }

  function requireFlag(key) {
    if (!byKey.has(key)) throw new Error(`requireFlag: unknown flag ${JSON.stringify(key)}`);
    return (_req, res, next) => (enabled(key) ? next() : res.status(404).json({ error: 'not found' }));
  }

  return { events, enabled, list, map, set, plan, check: (patch) => { plan(patch); }, requireFlag };
}

const flags = createFlags();
export const flagEvents = flags.events;
export const flagEnabled = (key) => flags.enabled(key);
export const allFlags = () => flags.map();
export const listFlags = () => flags.list();
export const setFlags = (patch) => flags.set(patch);
export const planFlags = (patch) => flags.plan(patch);
export const checkFlags = (patch) => flags.check(patch);
export const requireFlag = (key) => flags.requireFlag(key);
