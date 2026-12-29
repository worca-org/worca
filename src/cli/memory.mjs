import { resolve } from 'node:path';
import process from 'node:process';
import { shellQuote } from '../core/actions/launcher.mjs';
import { changeBack, forgetLine, readList } from '../core/memory/list.mjs';
import { detectVcs } from '../core/project-kind.mjs';
import { isDir } from '../core/project-registry.mjs';
import { enclosingRepoOf, getProjectByPath, listProjects } from '../core/projects.mjs';
import { isNoProjectWorkDir, projectKey } from '../core/store.mjs';
import { MEMORY_MAX_CHARS } from '../shared/memory-list.mjs';
import { flagArgs } from './args.mjs';

const MEMORY_HELP = `worca memory: what every agent gets at its start, in two short lists

  worca memory [--project <dir>] [--json]                     Print the lines of this project and of Everywhere,
                                                              each with its id and its tag
  worca memory forget <id> [--project <dir>] [--everywhere]   Take a line out of the list
  worca memory back <id> [--project <dir>] [--everywhere]     Bring a forgotten or removed line back, or change
                                                              a fixed line back

  --project <dir>   Target project directory (default: cwd)
  --everywhere      Change the list Everywhere, not the one of this project
  --json            Machine-readable output, with the lines that were forgotten or removed

Tags: Fixed = an agent corrected the line. Hindsight = a scan of finished runs added it. Removed = an agent took it
out in the last 30 days. Let Hindsight scan your runs: worca hindsight
Exit codes: 0 ok · 1 failure · 2 usage.
`;

const EVERYWHERE = 'everywhere';
const YOU = 'you';
const DAYS_IN_SIGHT = 30;
const DAY_MS = 24 * 3_600_000;
const TAG_WIDTH = 'Hindsight'.length;

const WHY_NOT_LOADED = {
  past: (max) => `the list holds ${max}.`,
  long: () => `it is longer than ${MEMORY_MAX_CHARS} characters.`,
  secret: () => 'it looks like a key or password.',
};

function tagOf({ from, was }) {
  if (was && was.by !== YOU) return 'Fixed';
  return from === 'hindsight' ? 'Hindsight' : null;
}

const isInSight = ({ by, at }) => by !== YOU && Date.now() - Date.parse(at) < DAYS_IN_SIGHT * DAY_MS;

const row = ({ id, text }, tag) => `  ${id}  ${(tag ?? '').padEnd(TAG_WIDTH)}  ${text}`;

function notLoaded({ left, max }) {
  return Object.entries(WHY_NOT_LOADED).flatMap(([why, words]) => {
    const n = left.filter((line) => line.why === why).length;
    return n ? [`  ${n} line${n === 1 ? ' is' : 's are'} not loaded: ${words(max)}`] : [];
  });
}

function listText(name, list, c) {
  const { lines, removed, max, damaged } = list;
  return [
    c('bold', `${name}, ${lines.length} of ${max}${lines.length >= max ? ', full' : ''}`),
    ...(lines.length ? lines.map((line) => row(line, tagOf(line))) : ['  Nothing yet.']),
    ...removed.filter(isInSight).map((line) => row(line, 'Removed')),
    ...notLoaded(list),
    ...(damaged ? [`  The memory file ${damaged} cannot be read. Repair or delete it.`] : []),
  ].join('\n');
}

const lineForMachines = ({ rev, proof, ...line }) => ({ tag: tagOf(line), ...line });

const listForMachines = ({ lines, removed, max, left, damaged }) => ({
  lines: lines.map(lineForMachines),
  removed: removed.map(({ rev, ...line }) => line),
  max,
  left: left.map(({ text, why }) => (why === 'secret' ? { why } : { text, why })),
  damaged,
});

export async function projectAt(dir) {
  if (isNoProjectWorkDir(dir)) return null;
  const byPath = getProjectByPath(dir);
  if (byPath) return byPath;
  if (!isDir(dir) || (detectVcs(dir) !== 'git' && !enclosingRepoOf(dir))) return null;
  const key = projectKey(dir);
  return (await listProjects()).find((project) => project.key === key) ?? { key, name: null, path: dir };
}

function printLists(project, { json, out, c }) {
  const everywhere = readList(EVERYWHERE);
  const own = project && readList(project.key);
  if (json) {
    out(JSON.stringify({ project: own && { key: project.key, name: project.name, ...listForMachines(own) }, everywhere: listForMachines(everywhere) }, null, 2));
  } else {
    out([...(own ? [listText('This project', own, c)] : []), listText('Everywhere', everywhere, c)].join('\n\n'));
  }
  return 0;
}

const findIn = (where, id) => {
  const { lines, removed } = readList(where);
  const isIt = (line) => line.id === id;
  const line = lines.find(isIt) ?? removed.find(isIt);
  return line ? { where, id, rev: line.rev, isRemoved: !lines.includes(line) } : null;
};

function whyNotFound(id, project, everywhere) {
  if (everywhere) {
    return project && findIn(project.key, id) ? `${id} is a line of this project. Leave out --everywhere.` : `Everywhere has no line ${id}. See: worca memory`;
  }
  if (findIn(EVERYWHERE, id)) return `${id} is a line of Everywhere. Add --everywhere.`;
  return project ? `This project has no line ${id}. See: worca memory` : 'This folder is no project. Add --project <dir> or --everywhere.';
}

function targetFlags({ project, everywhere }) {
  if (everywhere) return ' --everywhere';
  return project ? ` --project ${shellQuote(resolve(project))}` : '';
}

const VERBS = {
  async forget({ where, id, rev }, a) {
    const done = await forgetLine(where, id, { rev });
    return done.refused ? done : { words: [`Forgotten: ${done.line.text}`, `  Bring it back: worca memory back ${id}${targetFlags(a)}`] };
  },
  async back({ where, id, rev, isRemoved }) {
    const done = await changeBack(where, id, { rev });
    return done.refused ? done : { words: [`${isRemoved ? 'Brought' : 'Changed'} back: ${done.line.text}`] };
  },
};

async function changeLine(verb, id, project, a, { out, fail }) {
  const where = a.everywhere ? EVERYWHERE : project?.key;
  const found = where ? findIn(where, id) : null;
  if (!found) return fail(whyNotFound(id, project, a.everywhere));
  const done = await VERBS[verb](found, a);
  if (done.refused) return refusal(done.say);
  for (const words of done.words) out(words);
  return 0;
}

function refusal(say) {
  process.stderr.write(`worca: ${say}\n`);
  return 1;
}

function helpAsRefusal() {
  process.stderr.write(MEMORY_HELP);
  return 2;
}

export async function cmdMemory(argv, { out, c, fail }) {
  const wrong = [];
  const a = flagArgs(argv, { value: ['--project'], bool: ['--everywhere', '--json'] }, (problem) => { wrong.push(problem); });
  const [verb, id, ...more] = a._;
  if (verb === 'help' || argv.some((word) => word === '--help' || word === '-h')) { process.stdout.write(MEMORY_HELP); return 0; }
  const isChange = Object.hasOwn(VERBS, verb ?? '');
  if (verb && (!isChange || !id || more.length)) return helpAsRefusal();
  const [problem] = wrong;
  if (problem) fail(problem.kind === 'missing' ? `Flag ${problem.flag} requires a value.` : `Unknown flag: ${problem.word}`);
  if (isChange && a.json) fail('--json goes with worca memory alone.');
  if (!isChange && a.everywhere) fail('--everywhere goes with forget and back.');

  const dir = resolve(a.project ?? process.cwd());
  const project = await projectAt(dir);
  if (!project && !isDir(dir)) fail(`The folder is missing: ${dir}`);
  try {
    return isChange ? await changeLine(verb, id, project, a, { out, fail }) : printLists(project, { json: a.json, out, c });
  } catch (err) {
    if (!err?.refused) throw err;
    return refusal(err.say);
  }
}
