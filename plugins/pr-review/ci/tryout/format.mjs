import { SEVERITIES } from '../../assemble/score.mjs';

export const TRYOUT_VERSION = 1;
export const TRYOUT_MAX_BYTES = 128 * 1024;
export const LENS = 'browser';
export const MAX = { tried: 6, problems: 8, notReached: 4, points: 12, how: 8, earlier: 20, pictures: 10, cases: 14, text: 200, detail: 380 };
const STATUSES = ['done', 'not-needed', 'stopped'];
const TIMES = ['always', 'sometimes'];
const BASES = ['works', 'fails', 'not there', 'not tried'];
const ANSWERS = ['yes', 'no', 'not reached', 'not visible'];
export const KINDS = ['visual', 'functional', 'non-functional', 'security', 'regression', 'performance'];
export const SIZES = ['interface', 'server', 'none'];
export const RESULTS = ['holds', 'broken', 'not reached'];
export const POINT_ID = /^[0-9a-f]{12}$/;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v, max = MAX.text) => typeof v === 'string' && v.trim() !== '' && v.length <= max;
const steps = (v) => Array.isArray(v) && v.length <= 20 && v.every((n) => Number.isInteger(n) && n > 0);
const list = (v, max) => v === undefined || (Array.isArray(v) && v.length <= max && v.every(isObj));
const shotOk = (v) => v === undefined || (Number.isInteger(v) && v > 0 && v <= 99);

function seenErrors(p, at) {
  const e = [];
  if (!Array.isArray(p.how) || !p.how.length || p.how.length > MAX.how || !p.how.every((h) => text(h, 120))) e.push(`${at}: "how" must list 1 to ${MAX.how} actions of at most 120 characters, from opening the page`);
  if (!text(p.expected)) e.push(`${at}: "expected" must be one sentence of at most ${MAX.text} characters`);
  if (!text(p.happened)) e.push(`${at}: "happened" must be one sentence of at most ${MAX.text} characters`);
  if (!BASES.includes(p.base)) e.push(`${at}: "base" must be one of ${BASES.join(', ')}`);
  if (!steps(p.baseSteps ?? [])) e.push(`${at}: "baseSteps" must list step numbers`);
  if (!shotOk(p.shot)) e.push(`${at}: "shot" is not valid`);
  return e;
}

export function planErrors(p) {
  if (!isObj(p)) return ['the plan must be an object'];
  if (!SIZES.includes(p.size)) return [`"size" must be one of ${SIZES.join(', ')}`];
  if (!text(p.area)) return [`"area" must say in at most ${MAX.text} characters what a person uses that this change reaches${p.size === 'none' ? ', or why it reaches nothing in the app' : ''}`];
  if (p.size === 'none') return [];
  if (!Array.isArray(p.cases) || !p.cases.length || p.cases.length > MAX.cases || !p.cases.every(isObj)) return [`"cases" must list 1 to ${MAX.cases} cases`];
  return p.cases.flatMap((c, i) => [
    ...(KINDS.includes(c.kind) ? [] : [`case ${i + 1}: "kind" must be one of ${KINDS.join(', ')}`]),
    ...(text(c.what) && text(c.right) ? [] : [`case ${i + 1}: "what" and "right" must each be one sentence of at most ${MAX.text} characters`]),
  ]);
}

export function resultErrors(results, plan) {
  if (!Array.isArray(results) || !results.every(isObj)) return ['"results" must be a list with one result for every planned case'];
  const e = plan.cases.map((_, i) => i + 1).filter((n) => results.filter((r) => r.case === n).length !== 1).map((n) => `case ${n} of your plan needs exactly one entry in "results"`);
  for (const r of results) {
    const at = `result of case ${r.case}`;
    if (!plan.cases[r.case - 1]) e.push(`${at}: there is no such case`);
    if (!RESULTS.includes(r.result)) e.push(`${at}: "result" must be one of ${RESULTS.join(', ')}`);
    if (!text(r.saw)) e.push(`${at}: "saw" must be one sentence of at most ${MAX.text} characters`);
    if (!steps(r.steps ?? []) || (r.result !== 'not reached' && !r.steps?.length)) e.push(`${at}: "steps" must list the step numbers that show it`);
  }
  return e;
}

export function resultProofErrors(r, plan, log) {
  return r.results.flatMap((x) => {
    const at = `result of case ${x.case}`;
    const e = (x.steps ?? []).filter((n) => !log.has(n)).map((n) => `${at}: there is no step ${n}`);
    if (x.result === 'broken' && !r.problems?.length && !r.earlier?.some((p) => !p.works)) e.push(`${at}: what is broken belongs under "problems" too`);
    if (x.result !== 'not reached' && plan.cases[x.case - 1].kind === 'performance' && !(x.steps ?? []).some((n) => log.get(n)?.speed)) e.push(`${at}: speed is judged with "measure", so name the step of a measurement`);
    return e;
  });
}

export function reportErrors(r) {
  if (!isObj(r)) return ['the report must be an object'];
  const e = [];
  if (typeof r.needed !== 'boolean') e.push('"needed" must be true or false');
  if (r.needed === false) return text(r.why) ? e : [...e, `"why" must say in at most ${MAX.text} characters why nothing had to be tried`];
  for (const k of ['tried', 'problems', 'notReached', 'earlier', 'pictures']) if (!list(r[k], MAX[k])) e.push(`"${k}" must be a list of at most ${MAX[k]} objects`);
  if (e.length) return e;
  if (!text(r.summary, 320)) e.push('"summary" must say in at most 320 characters what the change does for people and whether it does that');
  if (!r.tried?.length && !r.problems?.length && !r.notReached?.length) e.push('"tried" must say what you tried, or "notReached" what you could not reach');
  r.tried?.forEach((t, i) => { if (!text(t.saw)) e.push(`tried ${i + 1}: "saw" must be text of at most ${MAX.text} characters`); if (!steps(t.steps) || !t.steps.length) e.push(`tried ${i + 1}: "steps" must list the step numbers`); });
  r.problems?.forEach((p, i) => {
    const at = `problem ${i + 1}`;
    if (!text(p.title, 200)) e.push(`${at}: "title" must be text of at most 200 characters`);
    if (!text(p.consequence, 160)) e.push(`${at}: "consequence" must be one plain sentence of at most 160 characters`);
    if (!text(p.detail, MAX.detail)) e.push(`${at}: "detail" must be text of at most ${MAX.detail} characters`);
    if (!text(p.next, 200) || !p.next.trim().endsWith('?')) e.push(`${at}: "next" must be a question of at most 200 characters`);
    if (p.kind !== undefined && !KINDS.includes(p.kind)) e.push(`${at}: "kind" must be one of ${KINDS.join(', ')}`);
    if (!SEVERITIES.includes(p.severity)) e.push(`${at}: "severity" must be one of ${SEVERITIES.join(', ')}`);
    if (!text(p.location, 300)) e.push(`${at}: "location" must be the changed file, with its line where you know it`);
    if (!TIMES.includes(p.times)) e.push(`${at}: "times" must be always or sometimes`);
    if (!steps(p.steps) || !p.steps.length) e.push(`${at}: "steps" must list the step numbers on this pull request that show it`);
    if (p.earlier !== undefined && !POINT_ID.test(p.earlier)) e.push(`${at}: "earlier" must be the id of an earlier point`);
    e.push(...seenErrors(p, at));
  });
  r.notReached?.forEach((n, i) => { if (!text(n.what) || !text(n.why)) e.push(`notReached ${i + 1}: "what" and "why" must be text of at most ${MAX.text} characters`); });
  r.earlier?.forEach((p, i) => { if (!POINT_ID.test(p.id ?? '') || typeof p.works !== 'boolean' || !text(p.saw) || !steps(p.steps) || !p.steps.length) e.push(`earlier ${i + 1}: needs "id", "works" (true or false), "saw" and the "steps" that show it`); });
  r.pictures?.forEach((p, i) => { if (!Number.isInteger(p.step) || !text(p.caption, 160)) e.push(`picture ${i + 1}: needs "step" and a "caption" of at most 160 characters`); });
  return e;
}

// Why: a step number says little, so "twice" counts the times the page was opened anew before a step that shows the fault.
const PICTURED = { pictured: true };
const runsOf = (log, ns) => new Set(ns.map((n) => log.get(n)?.run)).size;
export const seenTwice = (log, ns, { pictured = false } = {}) => ns.some((n) => log.get(n)?.side === 'head' && log.get(n).speed) || runsOf(log, ns.filter((n) => log.get(n)?.side === 'head' && (!pictured || (log.get(n).picture && log.get(n).opened)))) >= 2;

function placesErrors(at, p, log, { baseGone, over }) {
  const e = [];
  const known = (ns, want) => ns.forEach((n) => { if (log.get(n)?.side !== want) e.push(`${at}: step ${n} is not a step on ${want === 'head' ? 'the pull request' : 'the version before it'}`); });
  known(p.steps, 'head');
  known(p.baseSteps ?? [], 'base');
  if (p.picture !== undefined && !log.get(p.picture)?.picture) e.push(`${at}: step ${p.picture} has no picture`);
  if (p.base === 'not tried' && !baseGone && !over) e.push(`${at}: do the same on the version before this change first (side "base")`);
  if (p.base !== undefined && p.base !== 'not tried' && !(p.baseSteps ?? []).length) e.push(`${at}: "baseSteps" must name the steps on the version before this change`);
  return e;
}

export function proofErrors(r, log, { baseGone = false, over = false } = {}) {
  if (r.needed === false) return [];
  const e = [];
  r.tried?.forEach((t, i) => t.steps.forEach((n) => { if (!log.has(n)) e.push(`tried ${i + 1}: there is no step ${n}`); }));
  r.problems?.forEach((p, i) => {
    const at = `problem ${i + 1}`;
    e.push(...placesErrors(at, p, log, { baseGone, over }));
    if (p.kind === 'performance') {
      const speed = p.steps.map((n) => log.get(n)?.speed).find((s) => s?.worse.length);
      if (!speed) e.push(`${at}: "measure" showed no clear difference, so this is not a problem. Leave it out`);
      else if (['critical', 'major'].includes(p.severity) && !speed.hardlyUsable) e.push(`${at}: a part that is slower but can still be used is "minor"`);
    }
    if (!over && p.times === 'always' && !seenTwice(log, p.steps)) e.push(`${at}: open the page again and do it a second time from the start, then name the steps of both times`);
  });
  r.earlier?.forEach((p, i) => {
    e.push(...placesErrors(`earlier ${i + 1}`, p, log, { baseGone, over }));
    if (p.works && !seenTwice(log, p.steps, PICTURED)) e.push(`earlier ${i + 1}: open the page again and see it work a second time, or leave it out`);
  });
  r.pictures?.forEach((p, i) => { if (!log.get(p.step)?.picture) e.push(`picture ${i + 1}: step ${p.step} has no picture`); });
  return e;
}

// Why: only a fault that shows every time here and not before is held against the pull request.
export function kindOf(p) {
  if (p.base === 'fails') return 'before';
  return p.times === 'always' && p.twice === true && ['works', 'not there'].includes(p.base) && (p.baseSteps ?? []).length ? 'new' : 'unsure';
}

export function answerErrors(r, ids) {
  if (!isObj(r) || !Array.isArray(r.points) || !r.points.every(isObj)) return ['"points" must be a list with one answer for every point'];
  const e = ids.filter((id) => r.points.filter((p) => p.id === id).length !== 1).map((id) => `point ${id} needs exactly one answer`);
  r.points.forEach((p) => {
    const at = `point ${String(p.id).slice(0, 12)}`;
    if (!ids.includes(p.id)) e.push(`${at}: there is no such point`);
    if (!ANSWERS.includes(p.answer)) e.push(`${at}: "answer" must be yes, no, not reached or not visible`);
    if (!text(p.saw)) e.push(`${at}: "saw" must be one sentence of at most ${MAX.text} characters`);
    if (!steps(p.steps ?? [])) e.push(`${at}: "steps" must list step numbers`);
    else if (['yes', 'no'].includes(p.answer) && !p.steps?.length) e.push(`${at}: "steps" must name the steps that show it`);
    if (p.answer === 'yes') {
      if (!text(p.consequence, 160)) e.push(`${at}: "consequence" must be one plain sentence of at most 160 characters`);
      if (p.worse !== undefined && !text(p.worse)) e.push(`${at}: "worse" must be one plain sentence of at most ${MAX.text} characters`);
      e.push(...seenErrors(p, at));
    }
  });
  return e;
}

export function answerProofErrors(r, log, { baseGone = false, over = false, headGone = false } = {}) {
  return r.points.flatMap((p) => {
    if (p.answer === 'not visible') return [];
    const at = `point ${p.id}`;
    const others = new Set(r.points.filter((o) => o !== p).flatMap((o) => o.steps ?? []));
    if (p.answer === 'not reached' && (over || headGone)) return [];
    if (p.answer === 'not reached' && (p.steps ?? []).filter((n) => !others.has(n)).length < 3) return [`${at}: you did not really try to reach it. Bring the app into that state step by step, then name those steps`];
    const e = placesErrors(at, p, log, { baseGone, over });
    const speeds = (p.steps ?? []).map((n) => log.get(n)?.speed).filter(Boolean);
    if (p.answer === 'yes' && speeds.length && !speeds.some((s) => s.worse.length)) e.push(`${at}: "measure" showed no clear difference, so the answer is no`);
    if (p.worse && speeds.length && !speeds.some((s) => s.hardlyUsable)) e.push(`${at}: a part that is slower but can still be used stays as it is rated. Leave "worse" out`);
    if (p.answer === 'no' && !seenTwice(log, p.steps, PICTURED)) e.push(`${at}: open the page again and try it a second time before you answer no, or answer "not reached"`);
    if (p.answer === 'yes' && p.worse && !over && (!['works', 'not there'].includes(p.base) || !seenTwice(log, p.steps))) e.push(`${at}: "worse" needs the fault seen twice, each time from opening the page, and not on the version before this change. Show that, or leave "worse" out`);
    return e;
  });
}

const NO_ROOM = /\b(time|steps?|limit|longer|budget)\b/i;
const SET_UP = /\b(mock|test app|empty app|no chats?|no runs?|no live)\b/i;

// Why: "no time left" is taken only when it is true, so nothing is left out quietly while there is room to look.
export function excuseErrors(r, { left }) {
  const said = [...(r.notReached ?? []).map((n) => [n.what, n.why]), ...(r.results ?? []).filter((x) => x.result === 'not reached').map((x) => [`case ${x.case}`, x.saw]), ...(r.points ?? []).filter((p) => p.answer === 'not reached').map((p) => [`point ${p.id}`, p.saw])];
  return said.flatMap(([what, why]) => {
    if (left < 0.3) return [];
    if (NO_ROOM.test(why)) return [`${String(what).slice(0, 80)}: there is room left. Go and look, or give the real reason`];
    return SET_UP.test(why) ? [`${String(what).slice(0, 80)}: bring the app into that state through the app itself first (make the entries it needs). If you tried and could not, say what a person would have to have, without naming the test app`] : [];
  });
}

function read(raw, head) {
  if (typeof raw !== 'string' || Buffer.byteLength(raw) > TRYOUT_MAX_BYTES) throw new Error('the browser report is not text or too large');
  let t;
  try { t = JSON.parse(raw); } catch { throw new Error('the browser report is not valid JSON'); }
  if (!isObj(t) || t.version !== TRYOUT_VERSION) throw new Error('the browser report has an unknown form');
  if (head !== undefined && t.head !== head) throw new Error('the browser report is for another commit');
  return t;
}

export const kindsSeen = (plan, results) => KINDS.filter((k) => results.some((r) => r.result !== 'not reached' && plan.cases[r.case - 1].kind === k));

export function parseTryout(raw, { head } = {}) {
  const bad = (error) => ({ ok: false, error });
  let t;
  try { t = read(raw, head); } catch (e) { return bad(e.message); }
  if (!STATUSES.includes(t.status)) return bad('the browser report has an unknown form');
  if (t.status === 'stopped') return text(t.why) ? { ok: true, tryout: { status: 'stopped', why: t.why } } : bad('the browser report does not say why it stopped');
  const errors = reportErrors(t.report);
  if (errors.length || t.report.needed !== (t.status === 'done')) return bad(`the browser report is not valid: ${errors[0] ?? 'its status does not fit'}`);
  if (t.plan !== undefined) {
    const wrong = planErrors(t.plan)[0] ?? (t.status === 'done' ? resultErrors(t.report.results, t.plan)[0] : undefined);
    if (wrong) return bad(`the browser report is not valid: ${wrong}`);
  }
  if (t.status === 'not-needed') return { ok: true, tryout: { status: 'not-needed', why: t.report.why } };
  const { summary, tried = [], problems = [], notReached = [], earlier = [] } = t.report;
  return { ok: true, tryout: { status: 'done', summary, tried, problems: problems.map((p) => ({ ...p, kind: kindOf(p) })), notReached, earlier, ...(t.plan ? { size: t.plan.size, area: t.plan.area, kinds: kindsSeen(t.plan, t.report.results) } : {}), pictures: Number.isInteger(t.pictures) ? t.pictures : 0 } };
}

export function parseAnswers(raw, { head } = {}) {
  let t;
  try { t = read(raw, head); } catch (e) { return { ok: false, error: e.message }; }
  if (!Array.isArray(t.points)) return { ok: false, error: 'the browser answered no point' };
  const errors = answerErrors(t, t.points.map((p) => p?.id));
  return errors.length ? { ok: false, error: errors[0] } : { ok: true, points: t.points };
}
