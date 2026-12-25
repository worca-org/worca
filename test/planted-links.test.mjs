// test/planted-links.test.mjs
// Where agents run as another OS user, they can write in a run's folders, its checkout and the repository's git folder
// while Worca writes there as the server's user. A link planted at a name Worca writes must never carry the write to
// another file, and a pipe there must never hold the server. One row per kind of write, then a register of every plain
// write in the server's code: a new one needs a place in it.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { createRunLogWriter, appendRunLog } from '../src/core/run-log.mjs';
import { persistResults, persistDiffPatch } from '../src/core/results.mjs';
import { appendDirection } from '../src/core/directions.mjs';
import { writeTryExcludes } from '../src/core/workflow-tests/try-excludes.mjs';
import { saveSpecToCheckout, specFileName } from '../src/core/requirements/save.mjs';
import { appendGitExclude, gitExcludeFile, writeProjectFiles } from '../src/core/engines/project-files.mjs';
import { materializeSkillMount } from '../src/core/skills-registry/mount.mjs';
import { approveCommittedMcp } from '../src/core/mcpjson-approval.mjs';
import { agentIdentityFor } from '../src/core/agent-pool.mjs';
import { awayPeopleFile, setPersonNightModeToggle } from '../src/core/settings.mjs';

useTempHome(after);
const POSIX = { skip: process.platform === 'win32' };
const mkfifo = (p) => assert.equal(spawnSync('mkfifo', [p]).status, 0);
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const repoIn = (dir) => { git(dir, 'init', '-q'); return realpathSync(dir); };
/** A file of the server's own, and the promise that it is as it was. */
function privateFile() {
  const file = join(tmpDir('worca-private-'), 'settings.json');
  writeFileSync(file, 'mine');
  return { file, untouched: (what) => assert.equal(readFileSync(file, 'utf8'), 'mine', what) };
}

const RUN_WRITES = [
  ['live-log.ndjson', async (dir) => { const w = createRunLogWriter(); w.bind(dir); w.push({ text: 'x' }); await w.close(); }],
  ['live-log.ndjson', (dir) => appendRunLog(dir, { text: 'x' })],
  ['results.json', (dir) => persistResults(dir, { summary: {} })],
  ['diff-patch.patch', (dir) => persistDiffPatch(dir, 'patch')],
  ['directions.ndjson', (dir) => appendDirection(dir, { text: 'x' })],
  ['try-excludes.json', (dir) => writeTryExcludes(dir, { setup: ['x'] })],
];

test('a file Worca writes into a run folder goes past no link an agent planted at its name, and waits on no pipe', POSIX, async () => {
  for (const [name, write] of RUN_WRITES) {
    const mine = privateFile();
    const linked = tmpDir('worca-run-');
    symlinkSync(mine.file, join(linked, name));
    await Promise.resolve(write(linked)).catch(() => {});
    mine.untouched(name);
    const piped = tmpDir('worca-run-');
    mkfifo(join(piped, name));
    let timer;
    const settled = Promise.resolve(write(piped)).then(() => 'settled', () => 'settled');
    assert.equal(await Promise.race([settled, new Promise((r) => { timer = setTimeout(r, 3000, 'waited'); })]), 'settled', name);
    clearTimeout(timer);
  }
});

test('a spec saved over an older one replaces the file, never what a link swapped in for specs/ leads to', POSIX, async () => {
  const project = realpathSync(tmpDir('worca-spec-'));
  const feature = { id: 'FEAT-1', title: 'One' };
  assert.equal((await saveSpecToCheckout({ projectDir: project, feature, markdown: 'a' })).ok, true);
  assert.equal((await saveSpecToCheckout({ projectDir: project, feature, markdown: 'b', overwrite: true })).ok, true);
  const file = join(project, 'specs', specFileName(feature));
  assert.equal(readFileSync(file, 'utf8'), 'b');
  const mine = privateFile();
  rmSync(file);
  symlinkSync(mine.file, file);
  assert.equal((await saveSpecToCheckout({ projectDir: project, feature, markdown: 'c', overwrite: true })).ok, false);
  mine.untouched('specs');
});

// The two places Worca adds lines to the repository's info/exclude: an engine's own config files, and the approval of a
// project's MCP servers. The first refuses to go on without its line, the second goes on without it.
const EXCLUDES = [
  ['project files', 'refuses', async (dir) => writeProjectFiles('cursor', dir, { '.cursor/cli.json': '{}' })],
  ['mcp approval', 'goes on', (dir) => approveCommittedMcp(dir, ['a'])],
];
const projectRepo = () => {
  const dir = repoIn(tmpDir('worca-exclude-'));
  writeFileSync(join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { a: { command: 'a' } } }));
  mkdirSync(join(dir, '.git', 'info'), { recursive: true });
  rmSync(join(dir, '.git', 'info', 'exclude'), { force: true });
  return dir;
};

/** The links that lead info/exclude out of the repository, each with the file beside `outside` it leads to. */
const EXCLUDE_LINKS = [
  ['settings.json', (dir, outside) => symlinkSync(outside, join(dir, '.git', 'info', 'exclude'))],                        // the file
  ['none', (dir, outside) => symlinkSync(join(dirname(outside), 'none'), join(dir, '.git', 'info', 'exclude'))],          // a link that leads nowhere
  ['exclude', (dir, outside) => { rmSync(join(dir, '.git', 'info'), { recursive: true }); symlinkSync(dirname(outside), join(dir, '.git', 'info')); }],   // the folder
];
/** `fn` with agents set to run as another OS user. */
async function asAgentUser(fn) {
  const user = { WORCA_AGENT_USER: 'worca-agent', WORCA_AGENT_HOME: '/nonexistent-agent-home' };
  const before = Object.fromEntries(Object.keys(user).map((k) => [k, process.env[k]]));
  Object.assign(process.env, user);
  try { return await fn(); } finally {
    for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

test('where agents run as another OS user, the lines Worca adds to info/exclude never land in a file a link there leads to', POSIX, () => asAgentUser(async () => {
  for (const [name, then, add] of EXCLUDES) {
    for (const [, plant] of EXCLUDE_LINKS) {
      const mine = privateFile();
      const dir = projectRepo();
      plant(dir, mine.file);
      if (then === 'refuses') await assert.rejects(add(dir), /worca will not write .* config where git would stage it: .*Add \/\.cursor\/cli\.json to .*exclude yourself/s, name);
      else await add(dir);
      mine.untouched(name);
      assert.deepEqual(readdirSync(dirname(mine.file)), ['settings.json'], `${name}: nothing made beside it`);
    }
  }
}));

test('on a person\'s own machine an info/exclude they link out of the repository gets its line there', POSIX, async () => {
  for (const [name, , add] of EXCLUDES) {
    for (const [at, plant] of EXCLUDE_LINKS) {
      const mine = privateFile();
      const dir = projectRepo();
      plant(dir, mine.file);
      await add(dir);
      const had = at === 'settings.json' ? 'mine\n' : '';
      assert.match(readFileSync(join(dirname(mine.file), at), 'utf8'), new RegExp(`^${had}\\n?# worca: .*\\n/\\.(?:cursor/cli|claude/settings\\.local)\\.json\\n$`), `${name}: ${at}`);
      assert.deepEqual(git(dir, 'status', '--porcelain', '-uall').split('\n'), ['?? .mcp.json'], `${name}: ${at}: git leaves worca's file out`);
    }
    const none = projectRepo();
    symlinkSync('/dev/null', join(none, '.git', 'info', 'exclude'));
    await add(none);
    assert.notDeepEqual(git(none, 'status', '--porcelain', '-uall').split('\n'), ['?? .mcp.json'], `${name}: linked to the null device, worca's file is there and git shows it`);
  }
});

test('an info/exclude in the repository\'s own git folder gets its line, whoever runs the agents: a link inside it, none yet, a linked worktree', POSIX, async () => {
  const lines = async () => {
    for (const [name, , add] of EXCLUDES) {
      const dir = projectRepo();
      writeFileSync(join(dir, '.git', 'shared-exclude'), '# ours\n');
      symlinkSync('../shared-exclude', join(dir, '.git', 'info', 'exclude'));
      await add(dir);
      assert.match(readFileSync(join(dir, '.git', 'shared-exclude'), 'utf8'), /^# ours\n[\s\S]*\/\.(?:cursor|claude)\//, name);
      const bare = projectRepo();
      rmSync(join(bare, '.git', 'info'), { recursive: true });
      await add(bare);
      assert.match(readFileSync(join(bare, '.git', 'info', 'exclude'), 'utf8'), /\/\.(?:cursor|claude)\//, `${name}: no info folder yet`);
    }
    // A linked worktree's lines go to the repository's one info/exclude.
    const main = projectRepo();
    git(main, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x');
    const wt = join(tmpDir('worca-exclude-wt-'), 'wt');
    git(main, 'worktree', 'add', '-q', '--detach', wt);
    appendGitExclude(wt, gitExcludeFile(wt), '/x\n');
    assert.equal(readFileSync(join(main, '.git', 'info', 'exclude'), 'utf8'), '/x\n');
  };
  await lines();
  await asAgentUser(lines);
});

// These run in the server's own thread, so a wait would stop Worca for everybody: each in a child that must end, and none
// may take the 10 s a git call is given before it is killed (SYNC_GIT_LIMIT). Loading the modules is not counted.
test('a pipe in place of a file of git\'s, of an engine\'s config, of the project\'s MCP servers, package.json or lockfile holds nothing up', POSIX, () => {
  const src = (m) => JSON.stringify(new URL(`../src/core/${m}`, import.meta.url).href);
  const piped = () => { const dir = projectRepo(); mkfifo(join(dir, '.git', 'info', 'exclude')); return dir; };
  const home = tmpDir('worca-pipe-home-');
  const pipe = join(home, 'pipe');
  mkfifo(pipe);
  const config = projectRepo();
  mkdirSync(join(config, '.cursor'));
  mkfifo(join(config, '.cursor', 'cli.json'));
  const mcp = tmpDir('worca-pipe-mcp-');
  mkfifo(join(mcp, '.mcp.json'));
  // What git fetched last, and a `git gc` at work, are read off the main thread: four stuck reads hold every file thread.
  const fetched = projectRepo();
  mkfifo(join(fetched, '.git', 'FETCH_HEAD'));
  mkfifo(join(fetched, '.git', 'gc.pid'));
  const [checkout, installed] = [tmpDir('worca-pipe-checkout-'), tmpDir('worca-pipe-project-')];
  mkfifo(join(checkout, 'package.json'));
  mkfifo(join(checkout, 'package-lock.json'));
  mkdirSync(join(installed, 'node_modules'));
  writeFileSync(join(installed, 'package-lock.json'), '{}');
  const code = `
    const say = async (name, fn) => { const at = performance.now(); try { await fn(); } catch { /* a refusal is an answer */ } console.log(name + ' ' + Math.round(performance.now() - at)); };
    const { writeProjectFiles } = await import(${src('engines/project-files.mjs')});
    const { approveCommittedMcp } = await import(${src('mcpjson-approval.mjs')});
    const { readMcpFile } = await import(${src('run-context.mjs')});
    const { projectCopilotMcpNames } = await import(${src('engines/copilot.mjs')});
    await say('exclude', () => writeProjectFiles('cursor', ${JSON.stringify(piped())}, { '.cursor/cli.json': '{}' }));
    await say('approval', () => approveCommittedMcp(${JSON.stringify(piped())}, ['a']));
    await say('config', () => writeProjectFiles('cursor', ${JSON.stringify(config)}, { '.cursor/cli.json': '{}' }));
    await say('mcp.json', () => readMcpFile(${JSON.stringify(join(mcp, '.mcp.json'))}));
    await say('copilot', () => projectCopilotMcpNames(${JSON.stringify(mcp)}));
    const { lastFetchedAt } = await import(${src('git-sync.mjs')});
    const { releaseVersionHint } = await import(${src('draft-release.mjs')});
    const { seedRefusal } = await import(${src('dep-seed.mjs')});
    const { readHouseBrief } = await import(${src('house-brief.mjs')});
    const { projectStorePath } = await import(${src('store.mjs')});
    const { mkdirSync } = await import('node:fs');
    const { readFile } = await import('node:fs/promises');
    mkdirSync(projectStorePath('piped-00000000'), { recursive: true });
    const { execFileSync } = await import('node:child_process');
    execFileSync('mkfifo', [projectStorePath('piped-00000000') + '/house-brief.json']);
    await say('FETCH_HEAD', () => Promise.all([1, 2, 3, 4, 5].map(() => lastFetchedAt(${JSON.stringify(fetched)}, { info: { ok: true, name: 'origin', fetchUrls: ['x'] } }))));
    await say('package.json', () => releaseVersionHint(${JSON.stringify(checkout)}));
    await say('lockfile', () => seedRefusal(${JSON.stringify(installed)}, ${JSON.stringify(checkout)}));
    await say('house brief', () => readHouseBrief('piped-00000000'));
    await say('a file', () => readFile(${JSON.stringify(join(installed, 'package-lock.json'))}));
    process.exit(0);`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, WORCA_HOME: home, HOME: home, GIT_CONFIG_GLOBAL: '/dev/null' } });
  const took = r.stdout.trim().split('\n').map((l) => /^(.*) (\d+)$/.exec(l).slice(1));
  assert.deepEqual(took.map(([name]) => name), ['exclude', 'approval', 'config', 'mcp.json', 'copilot', 'FETCH_HEAD', 'package.json', 'lockfile', 'house brief', 'a file'], `waited after the last line; ${r.stderr}`);
  assert.deepEqual(took.filter(([, ms]) => ms > 3000), [], 'held for seconds');
});

test('the skill mount refuses a link planted at its folder right after the old one was removed', POSIX, () => {
  const run = tmpDir('worca-skills-run-');
  const skill = tmpDir('worca-skill-');
  writeFileSync(join(skill, 'SKILL.md'), '---\nname: a\ndescription: d\n---\n');
  const away = tmpDir('worca-skills-away-');
  const base = join(run, 'skills');
  mkdirSync(base);
  const fs = createRequire(import.meta.url)('node:fs');
  const real = fs.rmdirSync;
  let planted = 0;
  fs.rmdirSync = (p) => { real(p); if (basename(p) === 'skills') { planted++; symlinkSync(away, base); } };
  syncBuiltinESMExports();
  try {
    assert.throws(() => materializeSkillMount({ base, result: { plugins: [{ setId: 's', setName: 'S', pluginName: 'worca-s' }], mounted: [{ setId: 's', pluginName: 'worca-s', name: 'a', dir: skill }] } }), { code: 'EEXIST' });
  } finally { fs.rmdirSync = real; syncBuiltinESMExports(); }
  assert.deepEqual([planted, readdirSync(away)], [1, []]);
});

test('an engine\'s config folder swapped for a link is not written or cleared through', POSIX, () => {
  const mine = privateFile();
  const dir = projectRepo();
  symlinkSync(dirname(mine.file), join(dir, '.cursor'));
  assert.throws(() => writeProjectFiles('cursor', dir, { '.cursor/cli.json': '{}' }), /symlink/);
  writeProjectFiles('cursor', dir, {});
  assert.deepEqual(readdirSync(dirname(mine.file)), ['settings.json']);
  assert.ok(lstatSync(join(dir, '.cursor')).isSymbolicLink());
});

test('an engine\'s config is not written or cleared through a checkout swapped for a link', POSIX, () => {
  for (const swap of ['repos/app', 'repos']) {
    const base = realpathSync(tmpDir('worca-planted-'));
    const cwd = join(base, 'runs', 'r1', 'repos', 'app');
    mkdirSync(cwd, { recursive: true });
    writeProjectFiles('cursor', cwd, { '.cursor/cli.json': '{}' }, { git: false });
    assert.equal(readFileSync(join(cwd, '.cursor', 'cli.json'), 'utf8'), '{}');
    const victim = join(base, 'victim', swap === 'repos' ? 'app' : '');
    mkdirSync(join(victim, '.cursor'), { recursive: true });
    writeFileSync(join(victim, '.cursor', 'cli.json'), '{}');           // the text Worca wrote: its ledger takes it for Worca's
    renameSync(join(base, 'runs', 'r1', swap), join(base, 'moved'));
    symlinkSync(join(base, 'victim'), join(base, 'runs', 'r1', swap));
    assert.throws(() => writeProjectFiles('cursor', cwd, {}, { git: false }), { code: 'ENOTDIR' }, swap);
    assert.throws(() => writeProjectFiles('cursor', cwd, { '.cursor/cli.json': '{"a":1}' }, { git: false }), { code: 'ENOTDIR' }, swap);
    assert.equal(readFileSync(join(victim, '.cursor', 'cli.json'), 'utf8'), '{}', swap);
  }
});

test('who is away and which agent user a person has are for the server\'s own user to read', POSIX, async () => {
  const home = tmpDir('worca-owner-only-');
  const env = { HOME: home, USERPROFILE: home, WORCA_AWAY_PER_PERSON: '1' };
  const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  const umask = process.umask(0o002);   // the hosted server's group may write
  try {
    Object.assign(process.env, env);
    assert.equal(await setPersonNightModeToggle('ada@acme.dev', 'on'), true);
    const pool = join(home, 'agent-pool.json');
    agentIdentityFor('ada@acme.dev', { WORCA_AGENT_USER: 'worca-agent', WORCA_AGENT_HOME: '/data/agent-home', WORCA_AGENT_GID: '1001',
      WORCA_AGENT_POOL: 'worca-agent-01', WORCA_AGENT_HOMES: '/data/agent-homes' }, { file: pool });
    assert.deepEqual(JSON.parse(readFileSync(awayPeopleFile(), 'utf8')), { 'ada@acme.dev': { toggle: 'on' } });
    assert.deepEqual(JSON.parse(readFileSync(pool, 'utf8')), { people: { 'ada@acme.dev': 'worca-agent-01' } });
    for (const file of [awayPeopleFile(), pool]) assert.equal(statSync(file).mode & 0o777, 0o600, basename(file));
  } finally {
    process.umask(umask);
    for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

// ── every plain write ────────────────────────────────────────────────────────
// A plain write follows a link and waits on a pipe. Into a folder an agent can write in, Worca writes with fs-atomic.mjs
// (a file made whole beside the old one), appendRegularFile, or in inRealFolder. This lists every plain write that is
// left, by file, with why it is safe there. A new one fails here: write it one of those ways, or add it with its reason.
const PLAIN_WRITES = {
  'a folder of this call alone, under a random name (mkdtemp or the like)': {
    'src/cli/container-build.mjs': 1, 'src/core/automation-github.mjs': 1, 'src/core/chat-links.mjs': 1, 'src/core/design/assemble.mjs': 1,
    'src/core/design/deck-standalone.mjs': 2, 'src/core/design/export.mjs': 3, 'src/core/design/film-mp4.mjs': 4, 'src/core/design/thumb.mjs': 2,
    'src/core/engines/chat-selftest.mjs': 2, 'src/core/engines/claude.mjs': 1, 'src/core/engines/codex-files-mcp.mjs': 1, 'src/core/engines/codex.mjs': 4,
    'src/core/engines/copilot.mjs': 4, 'src/core/engines/cursor.mjs': 1, 'src/core/engines/gemini.mjs': 1, 'src/core/engines/goose.mjs': 1,
    'src/core/engines/opencode.mjs': 2, 'src/core/engines/qwen.mjs': 1, 'src/core/exec-env/git-transfer.mjs': 1, 'src/core/exec-env/remote-env.mjs': 2,
    'src/core/git-info.mjs': 2, 'src/core/marketplace-publish.mjs': 1, 'src/core/office-preview.mjs': 1,
    'src/core/requirements/attachment-job.mjs': 3, 'src/core/run-inherit.mjs': 1, 'src/core/run-plan.mjs': 1, 'src/core/script-bench.mjs': 2,
    'src/core/skills-registry/import.mjs': 3, 'src/core/workflow-tests/project-copy.mjs': 3,
    'src/core/workflow-tests/result.mjs': 1, 'ui/routes/models/export-plugin.mjs': 2,
  },
  'Worca\'s own home, where no agent writes': {
    'src/cli/container-hardened.mjs': 1, 'src/cli/container-mounts.mjs': 2, 'src/cli/container.mjs': 3, 'src/core/agent-gen.mjs': 1,
    'src/core/ask/web-deps.mjs': 1, 'src/core/design/read-bundle.mjs': 1, 'src/core/engines/project-files.mjs': 1, 'src/core/exec-env/box-image.mjs': 1,
    'src/core/git-free/plugin-repo.mjs': 5, 'src/core/git-free/team-branch.mjs': 2,
    'src/core/memory-store.mjs': 2, 'src/core/memory-team.mjs': 1, 'src/core/metrics/ledger.mjs': 1,
    'src/core/metrics/shared-actors.mjs': 1, 'src/core/metrics/sync.mjs': 6, 'src/core/migrate-fs-to-db.mjs': 1, 'src/core/nogit-stub.mjs': 1,
    'src/core/policy/sync.mjs': 3, 'src/core/run-slots.mjs': 1,
    'src/core/skills-registry/library.mjs': 1, 'src/core/speech-assets.mjs': 1, 'src/core/terminal/shell.mjs': 1, 'src/core/workflow-tests/before-run.mjs': 2,
    'src/core/workflow-tests/connectors.mjs': 1, 'src/core/workflow-tests/try-guard-env.mjs': 1,
  },
  'a file the person at the terminal named, or a folder they chose to save into': { 'src/cli/plugin.mjs': 2, 'src/cli/workflow.mjs': 1, 'src/core/workflow-export.mjs': 2 },
  'runs as the agent, not as the server': {
    'src/core/engines/chat-probe-mcp.mjs': 1, 'src/core/file-read-guard-cli.mjs': 1, 'src/core/memory-usage-hook.mjs': 2, 'src/core/workflow-tests/settings-canary.mjs': 1,
    'src/core/workflow-tests/try-guard.mjs': 1,
  },
  'a template\'s text': { 'src/shared/graph/script-templates.mjs': 2 },
  'into a folder reached past no link, or a file just made or opened there': {
    'src/core/ask/turn.mjs': 1, 'src/core/fs-atomic.mjs': 2, 'src/core/no-project-work.mjs': 1, 'src/core/regular-file.mjs': 1, 'src/core/run-assets.mjs': 1,
    'src/core/run-context.mjs': 1, 'src/core/skills-registry/mount.mjs': 2, 'src/core/skills.mjs': 1,
  },
};

test('every plain write in the server\'s code is on the register, with why it is safe', () => {
  const WRITE = /(?<![\w$])(?:fsp?\.)?(?:writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|copyFile|copyFileSync|cp|cpSync)\(|(?<![\w$.])(?:open|openSync)\([^\n]*['"][wa]\+?['"]/;
  const SAFE = /flag:\s*['"]wx['"]|COPYFILE_EXCL|O_EXCL/;
  const HANDLE = /(?:fh|handle|to|client|res)\.(?:writeFile|appendFile)\(/;
  const root = new URL('../', import.meta.url);
  const files = ['src/', 'ui/routes/', 'ui/server/'].flatMap((top) => readdirSync(new URL(top, root), { recursive: true }).filter((f) => f.endsWith('.mjs')).map((f) => top + f)).concat('ui/server.mjs')
    .filter((f) => !/(?:^|[/-])(?:mock[^/]*|e2b-fake)\.mjs$/.test(f));   // stand-ins for an engine or a service: no server runs them
  const found = {};
  for (const f of files) {
    const n = readFileSync(new URL(f, root), 'utf8').split('\n').filter((l) => !/^\s*(?:\/\/|\*|\/\*)|^import\b/.test(l) && WRITE.test(l) && !SAFE.test(l) && !HANDLE.test(l)).length;
    if (n) found[f] = n;
  }
  const sorted = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
  assert.deepEqual(sorted(found), sorted(Object.assign({}, ...Object.values(PLAIN_WRITES))));
});

// The modules whose every read is of a folder an agent can write in: none of them reads plainly.
test('the modules that read a run\'s folder or a checkout read through the guarded readers only', () => {
  const store = readdirSync(new URL('../src/core/runs/', import.meta.url)).map((f) => `runs/${f.replace(/\.mjs$/, '')}`);
  assert.ok(store.length > 1, 'the run store was listed');
  for (const m of [...store, 'graph/exec-io', 'graph/executor', 'graph/script-runner', 'protocol', 'orchestrator', 'ask-forms', 'design/chat-actions', 'design/routes', 'design/chat/design-deps',
    'engines/try-log-redaction', 'run-log', 'directions', 'results', 'overview-agent',
    'run-context', 'store', 'workspaces', 'worktree', 'git-pointer', 'git-lock', 'in-base', 'checkout', 'git-info', 'git-sync', 'draft-release', 'dep-seed',
    'house-brief', 'human-backfill', 'migrate-fs-to-db', 'script-bench', 'chat-links', 'tool-folder', 'dev-server', 'workspace-import', 'workflow-export',
    'auto/fingerprint', 'git-free/team-repo', 'repo-readiness/facts', 'requirements/save', 'engines/turn', 'engines/qwen', 'exec-env/git-transfer', 'exec-env/remote-env',
    'workflow-tests/project-copy', 'workflow-tests/project-claude-settings', 'workspace-map/files', 'workspace-map/extract', 'workspace-map/start',
    'node-pick', 'run-code-graph', 'run-engine-gate', 'run-folder-members', 'run-git-setup', 'run-memory', 'run-merge-bases', 'run-start-checks', 'run-teardown', 'run-text',
    'night/harness-night', 'exec-env/harness-exec']) {
    const plain = readFileSync(new URL(`../src/core/${m}.mjs`, import.meta.url), 'utf8').split('\n').filter((l) => !/^\s*(?:\/\/|\*)/.test(l) && /(?<![\w$.])(?:fsp?\.)?(?:readFile|copyFile)(?:Sync)?\(/.test(l));
    assert.deepEqual(plain, [], m);
  }
});
