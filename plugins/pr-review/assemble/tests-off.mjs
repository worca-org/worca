import { areaName } from './merge.mjs';
import { lensesOf } from './score.mjs';
import { isGateFile, isCommentLine } from '../gate/scan.mjs';
import { matchesAny } from '../gate/glob.mjs';
import { parseLoc } from '../gate/earlier.mjs';

const TAKEN_BACK = 'This project does not review tests, so this point is taken back.';
const ABOUT_TESTS = /^\W*(?:tests are no criterion|the project asks for no tests)/i;

const lensWithoutTests = (issue) => [...new Set(lensesOf(issue).map((l) => (l === 'gates' ? 'core' : l)).filter((l) => l !== 'tests'))].join('+');

export function withoutTests(issues, gateSpots = []) {
  const spots = new Set(gateSpots);
  const kept = [];
  const dropped = [];
  for (const i of issues) {
    const lens = lensWithoutTests(i);
    const loc = parseLoc(i.location);
    if (lens) kept.push({ ...i, lens });
    else if (loc && (spots.has(loc.path) || spots.has(`${loc.path}:${loc.line}`))) kept.push({ ...i, lens: 'core' });
    else dropped.push({ title: i.title, lens: 'tests', location: i.location, reason: 'tests are no criterion in this project' });
  }
  return { kept, dropped };
}

export function notAboutTests(setAside, dropped) {
  const about = dropped.filter((d) => ABOUT_TESTS.test(d.reason));
  return setAside.filter((p) => !ABOUT_TESTS.test(p.reason) && !about.some((d) => d.title && p.reason.toLowerCase() === `duplicate of ${d.title}`.toLowerCase()));
}

function hitsGateRule({ path, line }, code, tripwires) {
  const prefix = `${line}: `;
  const text = code.split('\n').find((l) => l.startsWith(prefix))?.slice(prefix.length);
  return text !== undefined && tripwires.some((t) => t.lens === 'gates' && (!t.paths || matchesAny(path, t.paths)) && !(t.skipPaths && matchesAny(path, t.skipPaths))
    && (t.inComments || !isCommentLine(path, text)) && t.re.test(text) && !t.ignoreRe?.test(text));
}

export function pointsWithoutTests(points, { criteria, codeAt }) {
  const testPoints = [];
  const out = points.map((p) => {
    const rest = lensWithoutTests(p);
    const loc = parseLoc(p.location);
    if (!rest && !(loc && (isGateFile(loc.path, criteria) || hitsGateRule(loc, codeAt(loc), criteria.tripwires.tripwires)))) testPoints.push(p.id);
    const lens = rest || 'core';
    const names = (x) => `${lensesOf(x).map(areaName).join(' + ')} · `;
    const title = p.title.startsWith(names(p)) ? `${names({ lens })}${p.title.slice(names(p).length)}` : p.title;
    return { ...p, lens, title };
  });
  return { points: out, testPoints };
}

export const takeBack = (points, judged, ids = []) => points.map((p) => (ids.includes(p.id) && !judged.has(p.id) ? { ...p, status: 'withdrawn', why: TAKEN_BACK } : p));
