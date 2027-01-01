import { FLAGS, flagByKey } from '../../src/shared/flags/registry.mjs';
import { flagsAttr, flagGateCss } from '../../src/shared/flags/resolve.mjs';

export const STAGE_LABEL = Object.freeze({ experimental: 'Labs', beta: 'Beta', retiring: 'Retiring' });

const docOf = (doc) => doc || globalThis.document;
const listeners = new Map();

export function currentFlags(doc) {
  const on = new Set(String(docOf(doc).documentElement?.dataset.flags || '').split(/\s+/).filter(Boolean));
  return Object.fromEntries(FLAGS.map((f) => [f.key, on.has(f.key)]));
}

export function flagOn(key, doc) { return currentFlags(doc)[key] === true; }

export function onFlagChange(key, fn) {
  if (!listeners.has(key)) listeners.set(key, new Set());
  listeners.get(key).add(fn);
  return () => { listeners.get(key)?.delete(fn); };
}

export function applyFlags(patch, doc) {
  const d = docOf(doc);
  const before = currentFlags(d);
  const next = { ...before };
  for (const [k, v] of Object.entries(patch || {})) if (flagByKey(k) && typeof v === 'boolean') next[k] = v;
  d.documentElement.dataset.flags = flagsAttr(FLAGS, next);
  let gates = d.getElementById('flag-gates');
  if (!gates) { gates = d.createElement('style'); gates.id = 'flag-gates'; d.head.appendChild(gates); }
  gates.textContent = flagGateCss(FLAGS, next);
  const changed = FLAGS.map((f) => f.key).filter((k) => next[k] !== before[k]);
  for (const k of changed) {
    for (const fn of listeners.get(k) || []) { try { fn(next[k]); } catch (e) { console.warn('[worca] flag listener failed', e); } }
  }
  if (changed.length) {
    const Ev = (d.defaultView && d.defaultView.CustomEvent) || globalThis.CustomEvent;
    d.dispatchEvent(new Ev('worca:flags', { detail: { flags: next, changed } }));
  }
  return next;
}

const INTERACTIVE = 'a, button, input, select, textarea, label, summary';
const TAB_HOST = '[role="tab"], .tab, .tabs > button, .seg > button';

export function chip(el, doc) {
  const d = docOf(doc || (el && el.ownerDocument));
  const named = el && el.dataset && el.dataset.flagChip;
  const key = String(named || (el && el.dataset && el.dataset.flag) || '').split(/\s+/).find((k) => flagByKey(k));
  if (!key || el.dataset.flagChipped) return el;
  el.dataset.flagChipped = '1';
  const f = flagByKey(key);
  const label = STAGE_LABEL[f.stage] || f.stage;
  const title = `${f.title} is ${f.stage === 'beta' ? 'in beta' : 'in Labs'}.`;
  if (el.matches(TAB_HOST) || el.matches('.nav button, .acct-menu .mi')) {
    const s = d.createElement('span');
    s.className = `flag-chip flag-chip-${f.stage}`;
    if (el.dataset.flag) s.dataset.flag = el.dataset.flag;
    s.textContent = label;
    s.title = title;
    el.appendChild(s);
    return el;
  }
  const a = d.createElement('a');
  a.className = `flag-chip flag-chip-${f.stage}`;
  a.href = `#settings/experimental/${key}`;
  if (el.dataset.flag) a.dataset.flag = el.dataset.flag;
  a.textContent = label;
  a.title = `${title} Open its switch in Settings › Labs.`;
  if (el.matches(INTERACTIVE)) el.after(a); else el.appendChild(a);
  return el;
}

export function decorateFlagChips(root) {
  const r = root || docOf();
  for (const el of r.querySelectorAll('[data-flag-chip]')) chip(el, el.ownerDocument);
  return r;
}
