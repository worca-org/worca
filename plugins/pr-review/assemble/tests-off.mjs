import { areaName } from './merge.mjs';
import { lensesOf } from './score.mjs';
import { isGateFile, isCommentLine } from '../gate/scan.mjs';
import { matchesAny } from '../gate/glob.mjs';
import { parseLoc } from '../gate/earlier.mjs';

const TAKEN_BACK = 'This project does not review tests, so this point is taken back.';
const ABOUT_TESTS = /^(?:tests are no criterion|the project asks for no tests)/i;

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

export const isAboutTests = (point) => ABOUT_TESTS.test(point.reason);

function hitsGateRule(path, lines, tripwires) {
  return tripwires.some((t) => t.lens === 'gates' && (!t.paths || matchesAny(path, t.paths)) && !(t.skipPaths && matchesAny(path, t.skipPaths))
    && lines.some((l) => (t.inComments || !isCommentLine(path, l)) && t.re.test(l) && !t.ignoreRe?.test(l)));
}

export function pointsWithoutTests(points, { criteria, linesAt }) {
  const testPoints = [];
  const out = points.map((p) => {
    const rest = lensWithoutTests(p);
    const loc = parseLoc(p.location);
    if (!rest && !(loc && (isGateFile(loc.path, criteria) || hitsGateRule(loc.path, linesAt(loc), criteria.tripwires.tripwires)))) testPoints.push(p.id);
    const lens = rest || 'core';
    const names = (x) => `${lensesOf(x).map(areaName).join(' + ')} · `;
    const title = p.title.startsWith(names(p)) ? `${names({ lens })}${p.title.slice(names(p).length)}` : p.title;
    return { ...p, lens, title };
  });
  return { points: out, testPoints };
}

export const takeBack = (points, ids = []) => points.map((p) => (ids.includes(p.id) ? { ...p, status: 'withdrawn', why: TAKEN_BACK } : p));
