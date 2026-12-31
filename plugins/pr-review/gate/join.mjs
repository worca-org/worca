import { areaOf, isGateFile, testsOff } from './scan.mjs';
import { matchesAny } from './glob.mjs';

export const DEFAULT_RECHECK_MODE = 'light';
export const CORE_LINES = 200;
export const CORE_FILES = 8;

const LENSES = ['security', 'core', 'tests', 'design'];
const isList = (v) => Array.isArray(v);
const plain = (s) => Array.from(String(s).replace(/\p{Cc}/gu, '?').replaceAll('`', "'")).slice(0, 200).join('');

function doubtOf({ scan, criteria, files, warnings }) {
  if (scan === null || typeof scan !== 'object') return 'the scan could not be read';
  if (scan.diffCut) return 'the diff since the earlier review was cut';
  if (scan.hitsCapped) return 'there are more checks hit than the scan keeps';
  if (isList(warnings) && warnings.length > 0) return "a project's criteria file was refused";
  const sound = isList(files) && isList(scan.hits) && isList(scan.questions) && isList(scan.sensitive)
    && Number.isFinite(scan.addedLines) && Number.isFinite(scan.removedLines)
    && typeof scan.reviewers === 'object' && scan.reviewers !== null
    && isList(criteria?.areas?.areas) && isList(criteria?.tripwires?.tripwires) && isList(criteria?.gate?.questions);
  return sound ? '' : 'the scan or the criteria lack a field the rules read';
}

function securityWhy({ scan, criteria, files }) {
  const s = scan.sensitive[0];
  if (s) return `${s.path} is a sensitive path (${s.why})`;
  const h = scan.hits.find((x) => x?.lens === 'security');
  if (h) return `${h.path} hits the check ${h.id}`;
  const q = scan.questions.find((x) => x?.lens === 'security');
  if (q) return `${q.paths?.[0] ?? 'a changed file'} raises the security question ${q.id}`;
  for (const t of criteria.tripwires.tripwires) {
    if (t.lens !== 'security' || !isList(t.paths)) continue;
    const hit = files.find((f) => matchesAny(f, t.paths) && !(isList(t.skipPaths) && matchesAny(f, t.skipPaths)));
    if (hit) return `${hit} is on the path of the security check ${t.id}`;
  }
  return '';
}

const inFolder = (f, dir) => { const d = String(dir || '').replace(/\/+$/, ''); return Boolean(d) && f.startsWith(`${d}/`); };

function coreWhy({ scan, criteria, files, criteriaDir }) {
  const lines = scan.addedLines + scan.removedLines;
  if (lines > CORE_LINES) return `${lines} changed lines, more than ${CORE_LINES}`;
  if (files.length > CORE_FILES) return `${files.length} changed files, more than ${CORE_FILES}`;
  const loose = files.find((f) => areaOf(f, criteria.areas.areas) === 'code');
  if (loose) return `${loose} is in no area`;
  const gate = testsOff(criteria.gate) && files.find((f) => inFolder(f, criteriaDir) || isGateFile(f, criteria));
  return gate ? `${gate} is a CI or gate file` : '';
}

function testsWhy({ criteria, files, criteriaDir }) {
  const hit = files.find((f) => areaOf(f, criteria.areas.areas) === 'tests' || inFolder(f, criteriaDir) || isGateFile(f, criteria));
  return hit ? `${hit} is a test, CI or gate file` : '';
}

const NO_MATCH = {
  security: 'no changed file is a sensitive path, a security check\'s path or a security hit',
  core: `at most ${CORE_LINES} changed lines, at most ${CORE_FILES} files, and every file is in an area`,
  tests: 'no changed file is a test, CI or gate file',
  design: 'no changed file is one the design rule names',
};

export function decideJoin({ scan, criteria, files, criteriaDir, warnings }) {
  const mode = criteria?.gate?.recheck?.mode ?? DEFAULT_RECHECK_MODE;
  const doubt = doubtOf({ scan, criteria, files, warnings });
  const need = scan?.reviewers ?? {};
  const rules = { security: securityWhy, core: coreWhy, tests: testsWhy };
  const lenses = {};
  for (const lens of LENSES) {
    const n = need[lens];
    let joins = true;
    let why;
    if (n?.needed === false) {
      joins = false;
      why = `not needed: ${n.why ?? 'nothing to read'}`;
    } else if (mode === 'full') why = 'full recheck: always reviewed';
    else if (doubt) why = `in doubt, every reviewer joins: ${doubt}`;
    else if (lens === 'design') why = `${n?.why ?? 'the design rule names a changed file'}`;
    else {
      why = rules[lens]({ scan, criteria, files, criteriaDir });
      joins = why !== '';
      if (!joins) why = NO_MATCH[lens];
    }
    lenses[lens] = { joins, why: plain(why) };
  }
  return { mode, lenses };
}
