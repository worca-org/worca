import { areaName } from './merge.mjs';
import { lensesOf } from './score.mjs';
import { parseLoc } from '../gate/earlier.mjs';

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
    else dropped.push({ title: i.title, lens: 'tests', location: i.location, reason: 'the lens tests is not used in this project' });
  }
  return { kept, dropped };
}

export function notAboutTests(setAside, dropped) {
  const about = dropped.filter((d) => ABOUT_TESTS.test(d.reason));
  return setAside.filter((p) => !ABOUT_TESTS.test(p.reason) && !about.some((d) => d.title && p.reason.toLowerCase() === `duplicate of ${d.title}`.toLowerCase()));
}

export const pointsWithoutTests = (points) => points.map((p) => {
  const names = (x) => `${lensesOf(x).map(areaName).join(' + ')} · `;
  const lens = lensWithoutTests(p) || 'core';
  const title = p.title.startsWith(names(p)) ? `${names({ lens })}${p.title.slice(names(p).length)}` : p.title;
  return { ...p, lens, title };
});
