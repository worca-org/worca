import { SEVERITIES } from '../../assemble/score.mjs';

export const TRYOUT_VERSION = 1;
export const TRYOUT_MAX_BYTES = 128 * 1024;
export const LENS = 'browser';
export const MAX = { tried: 6, problems: 8, notReached: 4, earlier: 20, pictures: 10, text: 200, detail: 380 };
const STATUSES = ['done', 'not-needed', 'stopped'];
const TIMES = ['always', 'sometimes'];
const BASES = ['works', 'fails', 'not there', 'not tried'];
const POINT_ID = /^[0-9a-f]{12}$/;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v, max = MAX.text) => typeof v === 'string' && v.trim() !== '' && v.length <= max;
const steps = (v) => Array.isArray(v) && v.length <= 20 && v.every((n) => Number.isInteger(n) && n > 0);
const list = (v, max) => v === undefined || (Array.isArray(v) && v.length <= max && v.every(isObj));

export function reportErrors(r) {
  if (!isObj(r)) return ['the report must be an object'];
  const e = [];
  if (typeof r.needed !== 'boolean') e.push('"needed" must be true or false');
  if (r.needed === false) return text(r.why) ? e : [...e, `"why" must say in at most ${MAX.text} characters why nothing had to be tried`];
  for (const k of ['tried', 'problems', 'notReached', 'earlier', 'pictures']) if (!list(r[k], MAX[k])) e.push(`"${k}" must be a list of at most ${MAX[k]} objects`);
  if (e.length) return e;
  if (!r.tried?.length && !r.notReached?.length) e.push('"tried" must say what you tried, or "notReached" what you could not reach');
  r.tried?.forEach((t, i) => { if (!text(t.saw)) e.push(`tried ${i + 1}: "saw" must be text of at most ${MAX.text} characters`); if (!steps(t.steps) || !t.steps.length) e.push(`tried ${i + 1}: "steps" must list the step numbers`); });
  r.problems?.forEach((p, i) => {
    const at = `problem ${i + 1}`;
    if (!text(p.title, 200)) e.push(`${at}: "title" must be text of at most 200 characters`);
    if (!text(p.consequence, 160)) e.push(`${at}: "consequence" must be one plain sentence of at most 160 characters`);
    if (!text(p.detail, MAX.detail)) e.push(`${at}: "detail" must be text of at most ${MAX.detail} characters`);
    if (!text(p.next, 200) || !p.next.trim().endsWith('?')) e.push(`${at}: "next" must be a question of at most 200 characters`);
    if (!SEVERITIES.includes(p.severity)) e.push(`${at}: "severity" must be one of ${SEVERITIES.join(', ')}`);
    if (!text(p.location, 300)) e.push(`${at}: "location" must be the changed file, with its line where you know it`);
    if (!TIMES.includes(p.times)) e.push(`${at}: "times" must be always or sometimes`);
    if (!BASES.includes(p.base)) e.push(`${at}: "base" must be one of ${BASES.join(', ')}`);
    if (!steps(p.steps) || !p.steps.length) e.push(`${at}: "steps" must list the step numbers on this pull request that show it`);
    if (!steps(p.baseSteps ?? [])) e.push(`${at}: "baseSteps" must list step numbers`);
    if (p.earlier !== undefined && !POINT_ID.test(p.earlier)) e.push(`${at}: "earlier" must be the id of an earlier point`);
  });
  r.notReached?.forEach((n, i) => { if (!text(n.what) || !text(n.why)) e.push(`notReached ${i + 1}: "what" and "why" must be text of at most ${MAX.text} characters`); });
  r.earlier?.forEach((p, i) => { if (!POINT_ID.test(p.id ?? '') || typeof p.works !== 'boolean' || !text(p.saw)) e.push(`earlier ${i + 1}: needs "id", "works" (true or false) and "saw"`); });
  r.pictures?.forEach((p, i) => { if (!Number.isInteger(p.step) || !text(p.caption, 160)) e.push(`picture ${i + 1}: needs "step" and a "caption" of at most 160 characters`); });
  return e;
}

export function proofErrors(r, log, { baseGone = false, over = false } = {}) {
  if (r.needed === false) return [];
  const side = (n) => log.get(n)?.side;
  const e = [];
  const known = (at, ns, want) => ns.forEach((n) => { if (side(n) !== want) e.push(`${at}: step ${n} is not a step on the ${want === 'head' ? 'pull request' : 'base'}`); });
  r.tried?.forEach((t, i) => t.steps.forEach((n) => { if (!log.has(n)) e.push(`tried ${i + 1}: there is no step ${n}`); }));
  r.problems?.forEach((p, i) => {
    const at = `problem ${i + 1}`;
    known(at, p.steps, 'head');
    known(at, p.baseSteps ?? [], 'base');
    if (over) return;
    if (p.times === 'always' && new Set(p.steps).size < 2) e.push(`${at}: do it again from the start first, then name the steps of both times`);
    if (p.base === 'not tried' && !baseGone) e.push(`${at}: do the same on the base first (side "base")`);
    if (p.base !== 'not tried' && !(p.baseSteps ?? []).length) e.push(`${at}: "baseSteps" must name the steps on the base`);
  });
  r.pictures?.forEach((p, i) => { if (!log.get(p.step)?.picture) e.push(`picture ${i + 1}: step ${p.step} has no picture`); });
  return e;
}

// Why: only a fault that shows every time here and not on the base is held against the pull request.
export function kindOf(p) {
  if (p.base === 'fails') return 'before';
  if (p.times === 'always' && new Set(p.steps).size >= 2 && ['works', 'not there'].includes(p.base) && (p.baseSteps ?? []).length) return 'new';
  return 'unsure';
}

export function parseTryout(raw, { head } = {}) {
  const bad = (error) => ({ ok: false, error });
  if (typeof raw !== 'string' || Buffer.byteLength(raw) > TRYOUT_MAX_BYTES) return bad('the browser report is not text or too large');
  let t;
  try { t = JSON.parse(raw); } catch { return bad('the browser report is not valid JSON'); }
  if (!isObj(t) || t.version !== TRYOUT_VERSION || !STATUSES.includes(t.status)) return bad('the browser report has an unknown form');
  if (head !== undefined && t.head !== head) return bad('the browser report is for another commit');
  if (t.status === 'stopped') return text(t.why) ? { ok: true, tryout: { status: 'stopped', why: t.why } } : bad('the browser report does not say why it stopped');
  const errors = reportErrors(t.report);
  if (errors.length || t.report.needed !== (t.status === 'done')) return bad(`the browser report is not valid: ${errors[0] ?? 'its status does not fit'}`);
  if (t.status === 'not-needed') return { ok: true, tryout: { status: 'not-needed', why: t.report.why } };
  const { tried = [], problems = [], notReached = [], earlier = [], pictures = [] } = t.report;
  return { ok: true, tryout: { status: 'done', tried, problems: problems.map((p) => ({ ...p, kind: kindOf(p) })), notReached, earlier, pictures: pictures.length } };
}
