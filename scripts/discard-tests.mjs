import { existsSync, realpathSync } from 'node:fs';
import { mkdtemp, readdir, rm, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { gitState } from '../src/core/git-available.mjs';
import { folderFiles } from '../src/core/project-kind.mjs';
import { inRealFolder } from '../src/core/real-folder.mjs';
import { copyRegularFile, readRegularText } from '../src/core/regular-file.mjs';
import { changesIn, gitFor, provenPatch } from './discard-git.mjs';

const { basename, dirname, extname } = posix;
const PROSE = /\.(md|rst|adoc)$/;
const MANIFEST = new RegExp([
  String.raw`(^|/)(package\.json|pyproject\.toml|requirements[^/]*\.txt|setup\.(py|cfg)|Pipfile|Cargo\.toml|go\.mod|mix\.exs|pubspec\.yaml)$`,
  String.raw`(^|/)(pom\.xml|[^/]+\.(gradle(\.kts)?|csproj|sln)|Gemfile|composer\.json|Package\.swift|CMakeLists\.txt|Makefile)$`,
].join('|'));
const NOT_THE_PRODUCT = new RegExp([PROSE.source, MANIFEST.source,
  String.raw`(^|/)(docs?|__pycache__|\.github)/|\.(mdx|pbxproj|lock|lockb|sum)$|(^|/)(vite|vitest|jest|playwright|cypress|karma)\.(config|conf|setup|workspace)\.\w+$`,
  String.raw`(^|/)(\.mocharc.*|(pytest|tox)\.ini|\.coveragerc|phpunit\.xml.*|\.rspec|\.gitignore|\.gitlab-ci\.yml|tsconfig[^/]*\.json|(package|pnpm)-(lock|workspace)\.(json|yaml))$`,
].join('|'));
const MAY_SERVE_TESTS = /(^|\/)(\.|Jenkinsfile$|(codecov|angular|turbo|nx|(azure|bitbucket)-pipelines)\.(json|ya?ml)$)|\.(config|conf)\.\w+$|((?<![A-Za-z])t|T)est(s|ing|utils?|helpers?)?(?![a-z])/;
const TEST_BY_NATURE = /\.(snap|bats)$|_test\.go$|(^|\/)conftest\.py$/;
const SHOWS_A_TEST = new RegExp([
  String.raw`(^|[;{}])[ \t]*((describe|suite|it|test)(\.(each|only|skip|describe)\b|(\s{0,99}\(|[ \t])\s{0,99}['"\x60])|(await )?expect\()|^[ \t]*(RSpec\.)?describe .+ do\b`,
  String.raw`^[ \t]*(@|\[<?)(Fact|Theory|Test(Method|Case|Class|Fixture)?)\b(?!:)|#\[(\w+::)*[Tt]est\b|\bTEST(_\w+)?\(|\bassert(\.(?!h(pp)?\b)\w|_?([Ee]q|[Tt]hat|[Tt]rue|[Ff]alse|[Ss]ame))`,
  String.raw`^(async )?def test_|^class Test([^\n]*\n(?!class )){1,999}?[ \t]+(async )?def test_|\bclass \w+\s*(extends|[(<:])\s*[\w.:\\]*TestCase\b`,
  String.raw`^[ \t]*(import|from|use|using|open|require|#include)\b.*(([JjNnXx]|PHP|Ex)[Uu]nit|MSTest|XCTest|[Mm]initest|(spec|test|rails)_helper|testng|pytest|scalatest|spock|kotest|gtest|catch2)\b`,
].join('|'), 'm');

const literal = (s) => s.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&');
const stem = (path) => basename(path, extname(path));
const plural = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;
const inFolder = (dir, path, fn) => inRealFolder(dir, join(dir, dirname(path)), (folder) => fn(folder.at(basename(path))), { create: false });
const listed = (title, rows) => (rows.length ? ['', `## ${title}`, '', ...rows.map((row) => `- ${row}`)] : []);

async function testsAmong(patterns, { old, files }, read) {
  const one = (p) => literal(p).replace(/(\\\*)+/g, (stars) => (stars.length > 2 ? '.*' : '[^/]*'))
    .replace(/\\\{(.*?)\\\}/g, (_, list) => `(${list.replaceAll(',', '|')})`) + (p.endsWith('/') ? '' : '$');
  const matcher = (start, wanted) => new RegExp(`${start}(${patterns.trim().split(/\s+/).filter(wanted).map(one).join('|') || '(?!)'})`);
  const name = matcher('(^|/)', (p) => !p.includes('/'));
  const always = matcher('(^|/)', (p) => p.endsWith('/**'));
  const maybe = matcher('^', (p) => p.includes('/') && !p.endsWith('/**'));
  const foldersOf = (path) => [...path.matchAll(/\//g)].map((slash) => path.slice(0, slash.index))
    .filter((folder) => maybe.test(path.slice(folder.length - basename(folder).length)));
  const showsATest = async (path) => TEST_BY_NATURE.test(path) || SHOWS_A_TEST.test(await read(path));

  const paths = [...old, ...files.map((f) => f.path)];
  const packages = new Set(['.', ...paths.filter((path) => MANIFEST.test(path)).map(dirname)]);
  const real = new Set();
  for (const path of paths) for (const folder of foldersOf(path)) {
    const provesIt = !real.has(folder) && basename(dirname(folder)) === 'src' && name.test(path) && await showsATest(path);
    if (provesIt || packages.has(dirname(folder))) real.add(folder);
  }
  const tests = new Set(paths.filter((path) => always.test(path) || foldersOf(path).some((folder) => real.has(folder)) || (old.has(path) && name.test(path))));
  for (const path of paths) if (name.test(path) && !tests.has(path) && await showsATest(path)) tests.add(path);
  return { hasName: (path) => name.test(path), isTest: (path) => tests.has(path), looksLikeOne: (path) => tests.has(path) || name.test(path) || foldersOf(path).length > 0 };
}

function projectsOf(ctx) {
  const several = ctx.repos?.length > 0;
  const repos = several ? ctx.repos : [{ dir: ctx.cwd, checkpointRef: ctx.checkpointRef, workMode: ctx.workMode }];
  const isProject = (r) => r.workMode === 'folder' || (r.workMode !== 'none' && (!ctx.bench || existsSync(join(r.dir, '.git'))));
  return Promise.all(repos.filter(isProject).map(async (r) => {
    const project = { ...r, dir: realpathSync.native(r.dir), copyName: `discarded-tests${several ? `-${r.key}` : ''}`,
      shown: (path) => `\`${several ? `${r.key}/` : ''}${path}\`` };
    if (r.workMode !== 'folder') return project;
    const { manifest } = folderFiles(several ? join(ctx.pipelineDir, 'members', r.key) : ctx.pipelineDir);
    const original = several ? ctx.workspace.members.find((m) => m.key === r.key).projectDir : ctx.projectDir;
    return { ...project, original, oldFiles: Object.keys(JSON.parse(await readRegularText(manifest)).files) };
  }));
}

const title = (path) => basename(path).split('.')[0].toLowerCase();
const linesOf = (text) => new Set(text.split('\n').map((line) => line.trim()).filter((line) => /\w{3}/.test(line)));

function namesOf(path, { hasName, isTest }, isNewFolder) {
  const [name, folder] = [stem(path), basename(dirname(path))].map((text) => `(?<![\\w-])${text.split(/[_-]+/).map(literal).join('[_-]?')}(?![\\w-])`);
  const importing = `([/.\\\\]|\\b(from|import|use|using|require\\w*${stem(path) === 'mod' ? '|mod' : ''})[\\s('"\`]+)`;
  const wholeFolder = `${importing}${folder}(/?['"\`;)]|\\.\\*|\\s+(import|as)\\b|\\s*$)|${folder}[/\\\\](?![\\w.-])`;
  const [alone, withFolder, asFolder] = [name, dirname(path) === '.' ? name : `${folder}.{0,200}${name}`, wholeFolder].map((r) => new RegExp(r, 'im'));
  return (reader, text) => {
    const isSetup = NOT_THE_PRODUCT.test(reader);
    const isEnough = !/^(index|mod|__init__)$/.test(stem(path)) && (hasName(path) || isTest(reader) || isSetup);
    return (isEnough ? alone : withFolder).test(text) || (isNewFolder && !hasName(path) && !isSetup && asFolder.test(text))
      || [stem(path), basename(dirname(path)).replace(/-snapshots$/, '')].includes(basename(reader));
  };
}

async function sort(project, { old, was, files }, patterns) {
  const read = (path) => inFolder(project.dir, path, (at) => readRegularText(at, { maxBytes: 16 * 1024 * 1024 })).catch(() => '');
  const { hasName, isTest, looksLikeOne } = await testsAmong(patterns, { old, files }, read);
  const fresh = files.filter((f) => f.isNew && isTest(f.path));
  const gone = files.flatMap((f) => (f.kind === 'D' ? [f.path] : f.kind === 'R' ? [f.from] : [])).filter(isTest);
  const kin = (path) => `${dirname(path)}/*${extname(path)}`;
  const left = new Map(fresh.filter((f) => f.from).map((f) => [kin(f.from), new Set()]));
  for (const path of old) if (left.has(kin(path))) for (const line of linesOf(await read(path))) left.get(kin(path)).add(line);
  const tookLines = async ({ from, path }) => {
    const here = linesOf(await read(path));
    return [...linesOf(await was(from))].some((line) => here.has(line) && !left.get(kin(from)).has(line));
  };
  const stays = new Map();
  for (const f of fresh) {
    const before = gone.find((path) => title(path) === title(f.path));
    if (before) stays.set(f.path, `the old test ${project.shown(before)} is gone, and this one has its name`);
    else if (f.from && await tookLines(f)) stays.set(f.path, `it has lines that were in ${project.shown(f.from)} before`);
  }

  const named = fresh.map(({ path }) => [path, namesOf(path, { hasName, isTest }, !old.has(dirname(path)))]);
  const readers = files.filter((f) => f.kind !== 'D' && !fresh.includes(f) && !PROSE.test(f.path)).map((f) => f.path).concat(...stays.keys());
  for (const reader of readers) {
    const text = await read(reader);
    for (const [path, isNamedBy] of named) {
      if (stays.has(path) || !isNamedBy(reader, text)) continue;
      stays.set(path, `${project.shown(reader)} names it`);
      readers.push(path);
    }
  }
  const going = fresh.map((f) => f.path).filter((path) => !stays.has(path));
  for (const f of files) if (f.isNew && !isTest(f.path) && looksLikeOne(f.path)) stays.set(f.path, 'nothing in it or its folder shows that it is a test');
  return { ...project, old, files, isTest, looksLikeOne, stays, going };
}

async function save(project, pipelineDir) {
  const patch = join(project.git.scratch, 'patch');
  await provenPatch(project.git, project.going, patch);
  await inRealFolder(pipelineDir, join(pipelineDir, 'discarded'), async (folder) => {
    for (let n = 1; ; n++) {
      try { return await copyRegularFile(patch, folder.at(`${project.copyName}${n > 1 ? `-${n}` : ''}.patch`), { exclusive: true }); }
      catch (err) { if (err?.code !== 'EEXIST') throw err; }
    }
  });
}

async function remove({ dir, going, old }) {
  for (const path of going) await inFolder(dir, path, unlink);
  for (const path of going) {
    for (let at = dirname(path); at !== '.' && !old.has(at); at = dirname(at)) if (!await inFolder(dir, at, rmdir).then(() => true, () => false)) break;
  }
}

export default async function ({ params, ctx }) {
  const answer = (summary, ...lines) => ({ outputs: { report: { value: `# Discarded tests\n\n${lines.join('\n')}\n` } }, summary });
  const found = await projectsOf(ctx);
  if (!found.length) return answer('No project', 'This run has no project, so there are no test files to remove.');
  if (!(await gitState()).available) return answer('Tests stay: no git here', 'Git is not installed here, so the new test files cannot be told from the old ones. Nothing was removed.');

  const scratch = await mkdtemp(join(tmpdir(), 'worca-discard-'));
  try {
    const projects = [];
    for (const p of found) {
      const git = gitFor(p, await mkdtemp(join(scratch, 'project-')));
      projects.push({ ...await sort(p, await changesIn(p, git), params.patterns), git });
    }
    const rows = (of) => projects.flatMap((p) => of(p));
    const going = rows((p) => p.going.map(p.shown));
    const stayed = listed('New files that stay', rows((p) => [...p.stays].map(([path, why]) => `${p.shown(path)}: ${why}`)));
    const longer = rows((p) => p.files.filter((f) => !f.isNew && f.grew > 0 && p.isTest(f.path)).map((f) => `${p.shown(f.path)}: ${plural(f.grew, 'more line')}`));
    const grown = listed('Old tests that grew', longer);

    const isProduct = (p, path) => !p.looksLikeOne(path) && !NOT_THE_PRODUCT.test(path) && !MAY_SERVE_TESTS.test(path);
    if (going.length && !projects.some((p) => p.files.some((f) => isProduct(p, f.path) || (f.kind === 'R' && isProduct(p, f.from))))) {
      return answer('Tests were the task: all stay', 'This run changed nothing but tests and what belongs to them, so they all stay.', ...grown);
    }
    if (ctx.bench) return answer(`${plural(going.length, 'test file')} would go`, 'On the bench nothing is removed.', ...listed('A run would remove', going), ...stayed, ...grown);

    const busy = projects.filter((p) => p.going.length);
    try { for (const p of busy) await save(p, ctx.pipelineDir); }
    catch (err) { throw new Error(`The new tests could not be saved, so none was removed: ${err.message}`); }
    try { for (const p of busy) await remove(p); }
    catch (err) { throw new Error(`Not every new test could be removed. The copy of all of them is in ${join(ctx.pipelineDir, 'discarded')}: ${err.message}`); }

    const folder = join(ctx.pipelineDir, 'discarded');
    const copies = (await readdir(folder).catch(() => [])).sort().map((name) => `    git apply --whitespace=nowarn "${join(folder, name)}"`);
    return answer(going.length ? `${plural(going.length, 'test file')} removed` : stayed.length ? 'No test files removed' : 'No new tests',
      going.length ? 'This run wrote tests to work with. They are removed from the project.' : 'There was no new test file to remove.',
      ...(copies.length ? ['', 'What this run removed is saved. In the project, this brings it back:', '', ...copies] : []),
      ...listed('Removed', going), ...stayed, ...grown);
  } finally { await rm(scratch, { recursive: true, force: true }); }
}
