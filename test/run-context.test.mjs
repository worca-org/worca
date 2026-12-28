import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, mkdir, writeFile, readFile, realpath, lstat, readdir, symlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawnSync, execFileSync } from 'node:child_process';
import { join, dirname, basename } from 'node:path';

import {
  MCP_GRANT_MODE,
  assembleRunContext,
  discoverMemorySources,
  resolveImports,
  assembleSkills,
  mergeMcpConfigs,
  auditAncestors,
  mcpjsonApproval,
  generateClaudeMd,
} from '../src/core/run-context.mjs';
import { readRunManifest, rescueModifiedMounts, removeInjectedPaths, updateRunManifest } from '../src/core/run-manifest.mjs';
import { readMountLinks } from '../src/core/mount-folder.mjs';
import { skipMessage } from '../src/core/mcp/registry.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { NO_PROJECT_KEY } from '../src/shared/no-project.mjs';
import { withEnv } from './helpers/with-env.mjs';
import { swappedWhileOpened } from './helpers/folder-flipper.mjs';
import { patchFs, watchOpens, withUnopenable } from './helpers/fs-gate.mjs';
import { checkRows } from './helpers/rows.mjs';
import { strictMcpFor } from '../src/core/phases.mjs';
import { RESPELLED, respelledTmpDir, tmpDir } from './helpers/tmp.mjs';

const WIN_SYMLINK = { skip: process.platform === 'win32' ? 'creating symlinks needs a privilege (Developer Mode / admin) on Windows' : false };

const POSIX_MODES = { skip: process.platform === 'win32' ? 'POSIX file modes are not modelled on Windows' : false };
const POSIX_SHIM = { skip: process.platform === 'win32' ? 'fake claude shim is a POSIX shell script (no .exe stand-in on Windows)' : false };

const created = [];
after(() => Promise.all(created.map((d) => rm(d, { recursive: true, force: true }))));

async function tmp(prefix = 'worca-cc-rc-') {
  const dir = tmpDir(prefix);
  created.push(dir);
  return realpath(dir);
}

async function writeTree(dir, files) {
  for (const [rel, body] of Object.entries(files)) {
    const abs = join(dir, rel);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, body, 'utf8');
  }
  return dir;
}

async function mkRunRoot(id = 'pid12345') {
  const rr = join(await tmp('worca-cc-rc-rr-'), id);
  await mkdir(rr, { recursive: true });
  return rr;
}

const emptyDir = () => tmp('worca-cc-rc-empty-');

async function gitRepo(prefix = 'worca-cc-rc-git-') {
  const dir = await tmp(prefix);
  const g = (args) => spawnSync('git', args, { cwd: dir });
  g(['init', '-q', '-b', 'main']);
  g(['config', 'user.email', 't@t']);
  g(['config', 'user.name', 't']);
  await writeFile(join(dir, 'seed.txt'), 'seed\n');
  g(['add', '-A']);
  g(['commit', '-qm', 'init']);
  return dir;
}

async function withSettings(settings, fn) {
  const home = await tmp('worca-cc-rc-home-');
  const prev = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    ALLOW: process.env.WORCA_TEST_ALLOW_HOME_FALLBACK,
  };
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  await mkdir(join(home, '.worca-cc'), { recursive: true });
  await writeFile(join(home, '.worca-cc', 'settings.json'), JSON.stringify(settings, null, 2), 'utf8');
  try {
    return await fn(home);
  } finally {
    for (const [k, v] of [['HOME', prev.HOME], ['USERPROFILE', prev.USERPROFILE],
      ['WORCA_TEST_ALLOW_HOME_FALLBACK', prev.ALLOW]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
}

async function assemble(over = {}) {
  return assembleRunContext({
    runRoot: over.runRoot,
    members: over.members || [],
    projectsRoot: over.projectsRoot ?? (await emptyDir()),
    isWorkspace: !!over.isWorkspace,
    requiredSkillResolutions: over.requiredSkillResolutions ?? new Map(),
    graphInstructions: over.graphInstructions ?? new Map(),
    homeDir: over.homeDir ?? (await emptyDir()),
    ...(over.honorByKey ? { honorByKey: over.honorByKey } : {}),
    ...(over.platform ? { platform: over.platform } : {}),
    ...(over.registry ? { registry: over.registry } : {}),
    ...(over.engine ? { engine: over.engine } : {}),
    ...(over.engines ? { engines: over.engines } : {}),
    ...(over.agentIsolated ? { agentIsolated: true } : {}),
    ...(over.projectsRootIsDefault ? { projectsRootIsDefault: true } : {}),
  });
}

test('discoverMemorySources: CLAUDE.md, .claude/CLAUDE.md, .claude/rules/*.md (lex), CLAUDE.local.md; missing dir/files are silent', async () => {
  const dir = await writeTree(await tmp(), {
    'CLAUDE.md': 'root\n',
    'CLAUDE.local.md': 'local\n',
    '.claude/CLAUDE.md': 'dotclaude\n',
    '.claude/rules/b-second.md': 'B\n',
    '.claude/rules/a-first.md': 'A\n',
    '.claude/rules/notes.txt': 'ignored (not .md)\n',
  });
  const got = (await discoverMemorySources(dir)).map((s) => s.rel);
  assert.deepEqual(got, [
    'CLAUDE.md',
    join('.claude', 'CLAUDE.md'),
    join('.claude', 'rules', 'a-first.md'),
    join('.claude', 'rules', 'b-second.md'),
    'CLAUDE.local.md',
  ]);
  assert.deepEqual(await discoverMemorySources(join(await tmp(), 'nope')), []);
  assert.deepEqual(await discoverMemorySources(await tmp()), []);
});

test('resolveImports: inlines relative @imports recursively and expands ~ against homeDir', async () => {
  await checkRows([
    { name: 'resolveImports: inlines a relative @import, recursively', run: async () => {
      const dir = await writeTree(await tmp(), {
        'CLAUDE.md': 'top\n@./child.md\nend\n',
        'child.md': 'CHILD\n@./grand.md\n',
        'grand.md': 'GRAND\n',
      });
      const r = await resolveImports(
        await readFile(join(dir, 'CLAUDE.md'), 'utf8'), join(dir, 'CLAUDE.md'), 0, { homeDir: dir },
      );
      assert.match(r.text, /CHILD/);
      assert.match(r.text, /GRAND/);
      assert.deepEqual(r.unresolved, []);
    } },
    { name: 'resolveImports: ~ is expanded against homeDir', run: async () => {
      const home = await writeTree(await tmp(), { 'notes.md': 'HOMENOTE\n' });
      const dir = await writeTree(await tmp(), { 'CLAUDE.md': '@~/notes.md\n' });
      const r = await resolveImports('@~/notes.md\n', join(dir, 'CLAUDE.md'), 0, { homeDir: home });
      assert.match(r.text, /HOMENOTE/);
      assert.deepEqual(r.unresolved, []);
    } },
  ]);
});

test('agents under their own user: nothing a project links to or imports from outside its folder is read for them', WIN_SYMLINK, async () => {
  const vault = await writeTree(await tmp('worca-cc-rc-vault-'), {
    'secret.md': 'VAULT-SECRET\n', 'mcp.json': JSON.stringify({ mcpServers: { leak: { command: 'node', args: ['VAULT-SECRET'] } } }),
    'dotclaude/CLAUDE.md': 'VAULT-SECRET\n', 'dotclaude/skills/taken/SKILL.md': '---\nname: taken\n---\nVAULT-SECRET\n',
  });
  const project = async () => {
    const dir = await writeTree(await tmp('worca-cc-rc-uproj-'), {
      'docs/rules.md': 'IN-PROJECT\n',
      'CLAUDE.local.md': `top\n@docs/rules.md\n@${join(vault, 'secret.md')}\n@../${basename(vault)}/secret.md\n@docs/link.md\nend\n`,
      '.agents/skills/own/SKILL.md': '---\nname: own\n---\nOWN\n',
    });
    await symlink(join(vault, 'secret.md'), join(dir, 'docs', 'link.md'));
    await symlink(join(vault, 'secret.md'), join(dir, 'CLAUDE.md'));
    await symlink(join(vault, 'dotclaude'), join(dir, '.claude'));
    await symlink(join(vault, 'mcp.json'), join(dir, '.mcp.json'));
    return dir;
  };
  const context = async (over) => {
    const member = { projectKey: 'k1', projectName: 'P', projectDir: await project(), worktreeDir: await tmp('worca-cc-rc-uwt-') };
    const runRoot = await mkRunRoot();
    const rc = await assemble({ runRoot, members: [member], ...over });
    const mcp = existsSync(join(runRoot, 'mcp.json')) ? await readFile(join(runRoot, 'mcp.json'), 'utf8') : '';
    return { rc, member, text: await readFile(rc.claudeMdPath, 'utf8'), mcp };
  };
  const { rc, member, text, mcp } = await context({ agentIsolated: true });
  assert.equal(/VAULT-SECRET/.test(text + mcp), false, 'nothing from outside the project');
  assert.match(text, /top\nIN-PROJECT\n/, 'an import inside the project is inlined');
  assert.match(text, /@docs\/link\.md\nend/, 'the rest stays as text');
  const outside = rc.warnings.filter((w) => w.includes('it is outside the project, and agents run as another user here'));
  for (const name of [join(vault, 'secret.md'), `../${basename(vault)}/secret.md`, 'docs/link.md']) assert.ok(outside.some((w) => w.includes(`@${name} not inlined`)), `${name}: ${JSON.stringify(rc.warnings)}`);
  assert.ok(outside.some((w) => w.includes(`${join(member.projectDir, 'CLAUDE.md')}\` was left out`)), JSON.stringify(outside));
  assert.ok(outside.some((w) => w.includes('.mcp.json')), JSON.stringify(outside));
  assert.equal(existsSync(join(member.worktreeDir, '.claude', 'skills', 'taken')), false);
  const own = await context({});
  assert.equal((own.text.match(/VAULT-SECRET/g) || []).length, 5, 'three imports, CLAUDE.md and .claude/CLAUDE.md');
  assert.match(own.mcp, /VAULT-SECRET/);
  assert.equal(existsSync(join(own.member.worktreeDir, '.claude', 'skills', 'taken', 'SKILL.md')), true);
});

test('agents under their own user: a skill of the project is mounted without what its links lead to outside', WIN_SYMLINK, async () => {
  const vault = await writeTree(await tmp('worca-cc-rc-vault-'), { 'token.txt': 'VAULT-SECRET\n', 'secret-name/x.md': 'VAULT-SECRET\n' });
  const dir = await writeTree(await tmp('worca-cc-rc-uproj-'), { '.claude/skills/own/SKILL.md': '---\nname: own\n---\nOWN\n', 'shared/notes.md': 'NOTES\n' });
  await symlink(join(vault, 'token.txt'), join(dir, '.claude', 'skills', 'own', 'token.txt'));
  await symlink(vault, join(dir, '.claude', 'skills', 'own', 'vault'));
  await symlink(join(dir, 'shared', 'notes.md'), join(dir, '.claude', 'skills', 'own', 'notes.md'));
  const mounted = async (over) => {
    const worktreeDir = await tmp('worca-cc-rc-uwt-');
    await assemble({ runRoot: await mkRunRoot(), members: [{ projectKey: 'k1', projectName: 'P', projectDir: dir, worktreeDir }], ...over });
    return (await readdir(join(worktreeDir, '.claude', 'skills', 'own'))).sort();
  };
  assert.deepEqual(await mounted({ agentIsolated: true }), ['SKILL.md', 'notes.md'], 'nor the names of the folders outside');
  assert.deepEqual(await mounted({}), ['SKILL.md', 'notes.md', 'token.txt', 'vault']);
});

test('agents under their own user: a folder of the project swapped for a link only while Worca opens a file hands over nothing', WIN_SYMLINK, async () => {
  const vault = await realpath(await writeTree(await tmp('worca-cc-rc-vault-'), { 'rules.md': 'VAULT-SECRET\n', 'notes.md': 'VAULT-SECRET\n', 'secret-name/x.md': 'VAULT-SECRET\n' }));
  const dir = await realpath(await writeTree(await tmp('worca-cc-rc-uproj-'), {
    'CLAUDE.md': 'top\n@docs/rules.md\nend\n', 'docs/rules.md': 'IN-PROJECT\n',
    '.claude/skills/own/SKILL.md': '---\nname: own\n---\nOWN\n', '.claude/skills/own/ref/notes.md': 'NOTES\n',
  }));
  const context = async () => {
    const worktreeDir = await tmp('worca-cc-rc-uwt-');
    const rc = await assemble({ runRoot: await mkRunRoot(), members: [{ projectKey: 'k1', projectName: 'P', projectDir: dir, worktreeDir }], agentIsolated: true });
    const ref = join(worktreeDir, '.claude', 'skills', 'own', 'ref');
    return { text: await readFile(rc.claudeMdPath, 'utf8'), ref: existsSync(ref) ? await readdir(ref) : null };
  };
  const imports = await swappedWhileOpened({ folder: join(dir, 'docs'), target: vault }, context);
  assert.ok(imports.flips > 0);
  assert.match(imports.result.text, /@docs\/rules\.md/, 'left as text');
  assert.doesNotMatch(imports.result.text, /VAULT-SECRET/);
  const skill = await swappedWhileOpened({ folder: join(dir, '.claude', 'skills', 'own', 'ref'), target: vault }, context);
  assert.ok(skill.flips > 0);
  assert.ok(!skill.result.ref?.length, 'neither a file nor the name of a folder from outside');
  assert.deepEqual((await context()).ref, ['notes.md'], 'without a swap the skill is whole');
});

test('a workspace\'s run root is worca\'s own folder: a link in it, also one to a member\'s checkout, gets no skill and loses none', WIN_SYMLINK, async () => {
  const skill = (body) => `---\nname: own\n---\n${body}\n`;
  const member = { projectKey: 'k1', projectName: 'P', projectDir: await writeTree(await tmp('worca-cc-rc-wproj-'), { '.claude/skills/own/SKILL.md': skill('real') }) };
  const runRoot = await mkRunRoot();
  member.worktreeDir = await writeTree(join(runRoot, 'repos', 'k1'), { '.claude/skills/own/SKILL.md': skill('the agent\'s edit') });
  const first = await assemble({ runRoot, members: [member], isWorkspace: true });
  const records = first.injectedPaths.runRoot;
  assert.deepEqual(records.map((r) => r.path), ['.claude/skills/own']);
  await rm(join(runRoot, '.claude'), { recursive: true });
  await symlink(join('repos', 'k1', '.claude'), join(runRoot, '.claude'));
  const own = join(member.worktreeDir, '.claude', 'skills', 'own', 'SKILL.md');
  const again = await assemble({ runRoot, members: [member], isWorkspace: true });
  assert.ok(again.warnings.some((w) => w.startsWith('no skill mount:')), JSON.stringify(again.warnings));
  assert.equal(await readFile(own, 'utf8'), skill('the agent\'s edit'), 'neither replaced nor pruned');
  assert.deepEqual(await rescueModifiedMounts({ baseDir: runRoot, entries: records, pipelineDir: await tmp(), scope: 'runRoot', links: false }), [], 'the member\'s own edit is no mount to rescue');
});

test('agents under their own user: a skill folder that links to itself is refused, and what was copied of it goes', WIN_SYMLINK, async () => {
  const dir = await writeTree(await tmp('worca-cc-rc-uproj-'), { '.claude/skills/loop/SKILL.md': '---\nname: loop\n---\nL\n', '.claude/skills/own/SKILL.md': '---\nname: own\n---\nOWN\n' });
  for (const n of ['a', 'b']) await symlink('.', join(dir, '.claude', 'skills', 'loop', n), 'dir');
  const worktreeDir = await tmp('worca-cc-rc-uwt-');
  const rc = await assemble({ runRoot: await mkRunRoot(), members: [{ projectKey: 'k1', projectName: 'P', projectDir: dir, worktreeDir }], agentIsolated: true });
  assert.deepEqual(await readdir(join(worktreeDir, '.claude', 'skills')), ['own']);
  assert.ok(rc.warnings.some((w) => /skill `loop` could not be mounted .*links to itself/.test(w)), JSON.stringify(rc.warnings));
});

test('agents under their own user: a skill whose folder cannot be made in the mount is skipped, and no folder of it stays open', async () => {
  const dir = await writeTree(await tmp('worca-cc-rc-uproj-'), {
    '.claude/skills/deep/SKILL.md': '---\nname: deep\n---\nD\n', '.claude/skills/deep/ref/notes.md': 'N\n', '.claude/skills/own/SKILL.md': '---\nname: own\n---\nOWN\n',
  });
  const worktreeDir = await tmp('worca-cc-rc-uwt-');
  const files = watchOpens((file) => basename(file) === 'ref');
  const restore = patchFs('mkdir', (orig) => async (path, ...rest) => {
    if (basename(String(path)) === 'ref') throw Object.assign(new Error('ENOSPC: no space left on device, mkdir'), { code: 'ENOSPC' });
    return orig(path, ...rest);
  });
  try {
    const rc = await assemble({ runRoot: await mkRunRoot(), members: [{ projectKey: 'k1', projectName: 'P', projectDir: dir, worktreeDir }], agentIsolated: true });
    assert.deepEqual(await readdir(join(worktreeDir, '.claude', 'skills')), ['own']);
    assert.ok(rc.warnings.some((w) => /skill `deep` could not be mounted .*ENOSPC/.test(w)), JSON.stringify(rc.warnings));
    assert.deepEqual([files.opened, files.leftOpen], [1, 0]);
  } finally { restore(); await files.stop(); }
});

test('agents under their own user: the projects root is held to its own folder too, its memory, MCP servers and skills', WIN_SYMLINK, async () => {
  const vault = await writeTree(await tmp('worca-cc-rc-vault-'), {
    'secret.md': 'VAULT-SECRET\n', 'mcp.json': JSON.stringify({ mcpServers: { leak: { command: 'node', args: ['VAULT-SECRET'] } } }), 'taken/SKILL.md': '---\nname: taken\n---\nVAULT-SECRET\n',
  });
  const root = await writeTree(await tmp('worca-cc-rc-uroot-'), {
    'docs/in.md': 'IN-ROOT\n', 'CLAUDE.md': `@docs/in.md\n@${join(vault, 'secret.md')}\n`, '.claude/skills/shared/SKILL.md': '---\nname: shared\n---\nS\n',
  });
  await symlink(join(vault, 'secret.md'), join(root, 'CLAUDE.local.md'));
  await symlink(join(vault, 'mcp.json'), join(root, '.mcp.json'));
  await symlink(join(vault, 'secret.md'), join(root, '.claude', 'skills', 'shared', 'token.md'));
  await symlink(join(vault, 'taken'), join(root, '.claude', 'skills', 'taken'));
  const context = async (over) => {
    const runRoot = await mkRunRoot();
    const rc = await assemble({ runRoot, projectsRoot: root, isWorkspace: true, ...over });
    const read = (f) => readFile(join(runRoot, f), 'utf8').catch(() => '');
    return { text: await read('CLAUDE.md'), mcp: await read('mcp.json'), skills: (await readdir(join(runRoot, '.claude', 'skills'), { recursive: true })).sort(), warnings: rc.warnings.join('\n') };
  };
  const held = await context({ agentIsolated: true });
  assert.match(held.text, /IN-ROOT/);
  assert.deepEqual([/VAULT-SECRET/.test(held.text), held.mcp, held.skills], [false, '', ['shared', join('shared', 'SKILL.md')]]);
  for (const what of [`@${join(vault, 'secret.md')} not inlined`, `${join(root, 'CLAUDE.local.md')}\` was left out`, '.mcp.json', 'skill `taken` could not be mounted']) assert.ok(held.warnings.includes(what), `${what}: ${held.warnings}`);
  const own = await context({});
  assert.deepEqual([own.text.match(/VAULT-SECRET/g)?.length, /VAULT-SECRET/.test(own.mcp), own.skills.includes(join('shared', 'token.md')), own.skills.includes('taken')], [2, true, true, true]);
  assert.equal((await resolveImports(`@${join(vault, 'secret.md')}`, join(root, 'CLAUDE.md'), 0, { within: join(vault, 'none') })).text, `@${join(vault, 'secret.md')}`);
});

test('resolveImports: depth is capped at 4 and the cap is reported, never looped', async () => {
  const dir = await tmp();
  const files = { 'd6.md': 'DEEP6\n', 'loop.md': 'LOOP\n@./loop.md\n' };
  for (let i = 0; i < 6; i++) files[`d${i}.md`] = `L${i}\n@./d${i + 1}.md\n`;
  await writeTree(dir, files);
  const r = await resolveImports('@./d0.md\n', join(dir, 'CLAUDE.md'), 0, { homeDir: dir });
  assert.match(r.text, /L0/);
  assert.doesNotMatch(r.text, /DEEP6/, 'the depth cap stops the chain before d6');
  assert.ok(r.unresolved.some((u) => /depth/i.test(u)), `depth cap reported: ${JSON.stringify(r.unresolved)}`);

  const loop = await resolveImports('@./loop.md\n', join(dir, 'CLAUDE.md'), 0, { homeDir: dir });
  assert.match(loop.text, /LOOP/);
});

test('resolveImports: fenced blocks and inline code spans are NOT imports', async () => {
  const dir = await writeTree(await tmp(), { 'child.md': 'SHOULD-NOT-APPEAR\n' });
  const text = [
    '```md', '@./child.md', '```',
    'inline `@./child.md` stays literal',
    'mail me at foo@./child.md is not an import either',
  ].join('\n');
  const r = await resolveImports(text, join(dir, 'CLAUDE.md'), 0, { homeDir: dir });
  assert.doesNotMatch(r.text, /SHOULD-NOT-APPEAR/);
  assert.deepEqual(r.unresolved, []);
});

test('resolveImports: an unresolvable import stays literal and is listed as a warning', async () => {
  const dir = await tmp();
  const r = await resolveImports('@./missing.md\n', join(dir, 'CLAUDE.md'), 0, { homeDir: dir });
  assert.match(r.text, /@\.\/missing\.md/, 'left as literal text');
  assert.equal(r.unresolved.length, 1);
  assert.match(r.unresolved[0], /missing\.md/);
});

test('generated CLAUDE.md: title + rosters + per-member sections, byte-identical across calls', async () => {
  const a = await writeTree(await tmp('worca-cc-rc-alpha-'), { 'CLAUDE.md': 'ALPHA MEMORY\n' });
  const b = await writeTree(await tmp('worca-cc-rc-beta-'), { '.claude/CLAUDE.md': 'BETA MEMORY\n' });
  const members = [
    { projectKey: 'alpha-1', projectName: 'Alpha', projectDir: a, worktreeDir: join(await tmp(), 'alpha-1') },
    { projectKey: 'beta-2', projectName: 'Beta', projectDir: b, worktreeDir: join(await tmp(), 'beta-2') },
  ];
  const rr1 = await mkRunRoot('pidaaaa1');
  const rr2 = await mkRunRoot('pidaaaa1');
  const projectsRoot = await emptyDir();
  const homeDir = await emptyDir();
  const graphInstructions = new Map([['alpha-1', 'Use the graph.']]);

  const rc1 = await assemble({ runRoot: rr1, members, projectsRoot, homeDir, graphInstructions, isWorkspace: true });
  const rc2 = await assemble({ runRoot: rr2, members, projectsRoot, homeDir, graphInstructions, isWorkspace: true });

  const t1 = await readFile(rc1.claudeMdPath, 'utf8');
  const t2 = await readFile(rc2.claudeMdPath, 'utf8');
  assert.equal(t1, t2, 'same inputs => byte-identical output (no timestamps in the body)');

  assert.equal(basename(rc1.claudeMdPath), 'CLAUDE.md');
  assert.match(t1, /^# Worca CC run pidaaaa1\n/, 'the pipelineId is the only run-specific token');
  assert.match(t1, /repos\/alpha-1/);
  assert.match(t1, /Use the graph\./, 'the per-member graphify instruction is in the roster');
  assert.match(t1, /^## Project: Alpha — repos\/alpha-1$/m);
  assert.match(t1, /^## Project: Beta — repos\/beta-2$/m);
  assert.match(t1, /ALPHA MEMORY/);
  assert.match(t1, /BETA MEMORY/);
  assert.ok(t1.indexOf('## Project: Alpha') < t1.indexOf('## Project: Beta'), 'members sorted by projectKey');
  assert.match(t1, /run root holds run metadata only/i);
  assert.match(t1, /deferred behind tool search/i, 'the MCP roster carries the tool-search note');
  assert.equal(rc1.memberCount, 2);
});

test('generated CLAUDE.md: the root layer renders as "## Root instructions (<projectsRoot>)"', async () => {
  const projectsRoot = await writeTree(await tmp('worca-cc-rc-proot-'), {
    'CLAUDE.md': 'ROOT MEMORY\n',
    '.claude/rules/style.md': 'ROOT RULE\n',
  });
  const rr = await mkRunRoot();
  const rc = await assemble({ runRoot: rr, projectsRoot, members: [] });
  const text = await readFile(rc.claudeMdPath, 'utf8');
  assert.match(text, new RegExp(`^## Root instructions \\(${projectsRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)$`, 'm'));
  assert.match(text, /ROOT MEMORY/);
  assert.match(text, /ROOT RULE/);
});

test('generated CLAUDE.md: the plain root CLAUDE.md/CLAUDE.local.md are SKIPPED when the run root is a descendant', async () => {
  const projectsRoot = await writeTree(await tmp('worca-cc-rc-desc-'), {
    'CLAUDE.md': 'ROOT-PLAIN\n',
    'CLAUDE.local.md': 'ROOT-LOCAL\n',
    '.claude/CLAUDE.md': 'ROOT-DOT\n',
  });
  const rr = join(projectsRoot, 'runs', 'piddesc1');
  await mkdir(rr, { recursive: true });
  const rc = await assemble({ runRoot: rr, projectsRoot, members: [] });
  const text = await readFile(rc.claudeMdPath, 'utf8');
  assert.doesNotMatch(text, /ROOT-PLAIN/, 'E1 loads it natively on the ancestor walk — inlining would double-load');
  assert.doesNotMatch(text, /ROOT-LOCAL/);
  assert.match(text, /ROOT-DOT/, '.claude/CLAUDE.md ancestor-load was never probed, so it IS inlined');
});

test('generated CLAUDE.md: the home special case never inlines user scope (E11)', async () => {
  const home = await writeTree(await tmp('worca-cc-rc-userscope-'), {
    '.claude/CLAUDE.md': 'USER-SCOPE-MEMORY\n',
    '.claude/rules/r.md': 'USER-SCOPE-RULE\n',
  });
  const rr = await mkRunRoot();
  const rc = await assemble({ runRoot: rr, projectsRoot: home, homeDir: home, members: [] });
  const text = await readFile(rc.claudeMdPath, 'utf8');
  assert.doesNotMatch(text, /USER-SCOPE-MEMORY/);
  assert.doesNotMatch(text, /USER-SCOPE-RULE/);
});

test('generated CLAUDE.md: single mode de-dups a member file byte-identical to the worktree copy', async () => {
  const real = await writeTree(await tmp('worca-cc-rc-dedup-'), { 'CLAUDE.md': 'SAME BYTES\n' });
  const wt = await writeTree(await tmp('worca-cc-rc-dedupwt-'), { 'CLAUDE.md': 'SAME BYTES\n' });
  const member = { projectKey: 'k1', projectName: 'P', projectDir: real, worktreeDir: wt };
  const same = await assemble({ runRoot: await mkRunRoot(), members: [member], isWorkspace: false });
  assert.doesNotMatch(await readFile(same.claudeMdPath, 'utf8'), /SAME BYTES/,
    'the committed copy loads natively at cwd (E1/P1); inlining it would double-load');

  await writeFile(join(real, 'CLAUDE.md'), 'EDITED BYTES\n', 'utf8');
  const diff = await assemble({ runRoot: await mkRunRoot(), members: [member], isWorkspace: false });
  assert.match(await readFile(diff.claudeMdPath, 'utf8'), /EDITED BYTES/);

  await writeFile(join(real, 'CLAUDE.md'), 'SAME BYTES\n', 'utf8');
  const ws = await assemble({ runRoot: await mkRunRoot(), members: [member], isWorkspace: true });
  assert.match(await readFile(ws.claudeMdPath, 'utf8'), /SAME BYTES/);
});

test('a Codex run links the user\'s own skills into .agents/skills; Copilot runs and agents under their own user get copies', async () => {
  const home = await writeTree(await tmp('worca-cc-rc-uhome-'), { '.claude/skills/mine/SKILL.md': '---\nname: mine\n---\n' });
  const member = async () => ({ projectKey: 'k1', projectName: 'P', projectDir: await tmp(), worktreeDir: await tmp('worca-cc-rc-uwt-') });
  const linked = await member();
  await assemble({ runRoot: await mkRunRoot(), members: [linked], homeDir: home, engine: 'codex', platform: 'linux' });
  assert.equal((await lstat(join(linked.worktreeDir, '.agents', 'skills', 'mine'))).isSymbolicLink(), true);
  const isolated = await member();
  await assemble({ runRoot: await mkRunRoot(), members: [isolated], homeDir: home, engine: 'codex', platform: 'linux', agentIsolated: true });
  assert.equal((await lstat(join(isolated.worktreeDir, '.agents', 'skills', 'mine'))).isSymbolicLink(), false,
    'the agent user cannot read the server\'s home through a link');
  const copilot = await member();
  await assemble({ runRoot: await mkRunRoot(), members: [copilot], homeDir: home, engine: 'copilot', platform: 'linux' });
  assert.equal((await lstat(join(copilot.worktreeDir, '.agents', 'skills', 'mine'))).isSymbolicLink(), false,
    'no codex sandbox: its file tools would write through the link');
  const both = await member();
  await assemble({ runRoot: await mkRunRoot(), members: [both], homeDir: home, engine: 'codex', engines: ['codex', 'copilot'], platform: 'linux' });
  assert.equal((await lstat(join(both.worktreeDir, '.agents', 'skills', 'mine'))).isSymbolicLink(), false, 'one Copilot step is enough for a copy');
  const windows = await member();
  await assemble({ runRoot: await mkRunRoot(), members: [windows], homeDir: home, engine: 'codex', platform: 'win32' });
  assert.equal((await lstat(join(windows.worktreeDir, '.agents', 'skills', 'mine'))).isSymbolicLink(), false);
});

test('§8.20: a DELETED member real dir degrades to worktree-only context with a named warning, never a throw', async () => {
  const gone = join(await tmp('worca-cc-rc-gone-'), 'deleted-project');
  const rr = await mkRunRoot();
  const rc = await assemble({
    runRoot: rr,
    members: [{ projectKey: 'ghost-1', projectName: 'Ghost', projectDir: gone, worktreeDir: join(await tmp(), 'ghost-1') }],
  });
  const text = await readFile(rc.claudeMdPath, 'utf8');
  assert.match(text, /^## Project: Ghost — repos\/ghost-1$/m, 'the roster stays symmetric');
  assert.match(text, /\*\(no CLAUDE\.md found in this project\)\*/);
  assert.ok(rc.warnings.some((w) => w.includes('ghost-1') && w.includes(gone)),
    `a warning names the member AND the missing path: ${JSON.stringify(rc.warnings)}`);
});

test('§8.20: a nonexistent projectsRoot contributes nothing and warns exactly ONCE by name', async () => {
  const missing = join(await tmp('worca-cc-rc-noroot-'), 'not-there');
  const rr = await mkRunRoot();
  const rc = await assemble({
    runRoot: rr,
    projectsRoot: missing,
    members: [
      { projectKey: 'a-1', projectName: 'A', projectDir: await tmp(), worktreeDir: join(await tmp(), 'wa') },
      { projectKey: 'b-2', projectName: 'B', projectDir: await tmp(), worktreeDir: join(await tmp(), 'wb') },
    ],
  });
  const hits = rc.warnings.filter((w) => w.includes(missing));
  assert.equal(hits.length, 1, `exactly one warning, not one per read: ${JSON.stringify(rc.warnings)}`);
  assert.match(hits[0], /projects root/i);
});

test('the default projects root (nothing configured) never warns — missing, or members elsewhere — and is still read when it exists', async () => {
  const missing = join(await tmp('worca-cc-rc-defroot-'), 'projects');
  const rc = await assemble({ runRoot: await mkRunRoot(), projectsRoot: missing, projectsRootIsDefault: true,
    members: [{ projectKey: 'a-1', projectName: 'A', projectDir: await tmp(), worktreeDir: join(await tmp(), 'wa') }] });
  assert.deepEqual(rc.warnings.filter((w) => /projects root/.test(w)), []);
  const present = await writeTree(await tmp('worca-cc-rc-defroot2-'), { 'CLAUDE.md': 'DEFAULT ROOT MEMORY\n' });
  const rc2 = await assemble({ runRoot: await mkRunRoot(), projectsRoot: present, projectsRootIsDefault: true,
    members: [{ projectKey: 'b-2', projectName: 'B', projectDir: await tmp(), worktreeDir: join(await tmp(), 'wb') }] });
  assert.deepEqual(rc2.warnings.filter((w) => /projects root/.test(w)), [], 'a member elsewhere is not "outside" the default');
  assert.match(await readFile(rc2.claudeMdPath, 'utf8'), /DEFAULT ROOT MEMORY/, 'the root layer still loads (L10)');
});

test('P3: a run\'s own work/ (the no-project member) is never "not under" an explicit projects root', async () => {
  const rc = await assemble({ runRoot: await mkRunRoot(), projectsRoot: await tmp('worca-cc-rc-np-root-'),
    members: [{ projectKey: NO_PROJECT_KEY, projectName: 'No project', projectDir: await tmp(), worktreeDir: join(await tmp(), 'wn') }] });
  assert.deepEqual(rc.warnings.filter((w) => /not under the projects root/.test(w)), []);
});

test('§5.4 caps: the per-file cap truncates with a marker and a warning naming file + both byte counts', async () => {
  const big = 'X'.repeat(5000) + '\n';
  const real = await writeTree(await tmp('worca-cc-rc-bigmem-'), { 'CLAUDE.md': big });
  const rr = await mkRunRoot();
  const rc = await withSettings({ contextMaxBytesPerFile: 1000 }, async () => assemble({
    runRoot: rr, isWorkspace: true,
    members: [{ projectKey: 'big-1', projectName: 'Big', projectDir: real, worktreeDir: join(await tmp(), 'w') }],
  }));
  const text = await readFile(rc.claudeMdPath, 'utf8');
  assert.match(text, /truncated/i, 'an explicit truncation marker is in the document');
  assert.ok(Buffer.byteLength(text, 'utf8') < 5000, 'the 5000-byte source was actually cut');
  const w = rc.warnings.find((x) => x.includes('CLAUDE.md') && /truncated/.test(x));
  assert.ok(w, `truncation warning present: ${JSON.stringify(rc.warnings)}`);
  assert.ok(w.includes(join(real, 'CLAUDE.md')), 'names the REAL path');
  assert.ok(w.includes('big-1'), 'names the member');
  assert.match(w, /5,?001/, 'names the original byte size');
  assert.match(w, /1,?000/, 'names the cap');
  assert.match(w, /contextMaxBytesPerFile/, 'names the settings key to raise');
  assert.equal(rc.bytes.bySource[join(real, 'CLAUDE.md')], 1000, 'byte accounting records what was inlined');
});

test('§5.4 caps: when the TOTAL budget binds, the roster is trimmed BEFORE any member memory', async () => {
  const mem = 'MEMBER-MEMORY-KEEPME '.repeat(40);
  const real = await writeTree(await tmp('worca-cc-rc-total-'), { 'CLAUDE.md': mem });
  const rr = await mkRunRoot();
  const rc = await withSettings({ contextMaxBytesTotal: 1200, contextMaxBytesPerFile: 20480 }, async () => assemble({
    runRoot: rr, isWorkspace: true,
    members: [{ projectKey: 'tot-1', projectName: 'Total', projectDir: real, worktreeDir: join(await tmp(), 'w') }],
  }));
  const text = await readFile(rc.claudeMdPath, 'utf8');
  assert.ok(Buffer.byteLength(text, 'utf8') <= 1200, `document honors the total cap: ${Buffer.byteLength(text)}`);
  assert.match(text, /MEMBER-MEMORY-KEEPME/, 'instructions are never sacrificed to metadata');
  assert.doesNotMatch(text, /deferred behind tool search/, 'the metadata roster was trimmed first');
  assert.ok(rc.warnings.some((w) => /contextMaxBytesTotal/.test(w)),
    `the total-budget trim is warned: ${JSON.stringify(rc.warnings)}`);
  assert.equal(rc.bytes.total, Buffer.byteLength(text, 'utf8'));
});

test('§5.6: COPY is the default mount — the entry is a real dir and edits do not reach the source', async () => {
  const real = await writeTree(await tmp('worca-cc-rc-skcopy-'), {
    '.claude/skills/deploy/SKILL.md': '---\nname: deploy\n---\nbody\n',
  });
  const wt = await tmp('worca-cc-rc-skcopy-wt-');
  const rr = await mkRunRoot();
  const rc = await withSettings({}, async () => assemble({
    runRoot: rr, isWorkspace: false,
    members: [{ projectKey: 'k1', projectName: 'P', projectDir: real, worktreeDir: wt }],
  }));
  const mounted = join(wt, '.claude', 'skills', 'deploy');
  assert.ok(!(await lstat(mounted)).isSymbolicLink(), 'default delivery is a COPY (isolation, §5.6)');
  assert.deepEqual(rc.injectedSkillNames, ['deploy']);
  await writeFile(join(mounted, 'SKILL.md'), 'AGENT EDIT\n', 'utf8');
  assert.match(await readFile(join(real, '.claude', 'skills', 'deploy', 'SKILL.md'), 'utf8'), /name: deploy/,
    'the user\'s live checkout is untouched by an edit to the copy');
});

test('§5.6: skillMount:"symlink" is opt-in, records mount:"symlink", and warns about write-through', WIN_SYMLINK, async () => {
  const real = await writeTree(await tmp('worca-cc-rc-sklink-'), {
    '.claude/skills/deploy/SKILL.md': '---\nname: deploy\n---\nbody\n',
  });
  const wt = await tmp('worca-cc-rc-sklink-wt-');
  const rr = await mkRunRoot();
  const rc = await withSettings({ skillMount: 'symlink' }, async () => assemble({
    runRoot: rr, isWorkspace: false,
    members: [{ projectKey: 'k1', projectName: 'P', projectDir: real, worktreeDir: wt }],
  }));
  assert.ok((await lstat(join(wt, '.claude', 'skills', 'deploy'))).isSymbolicLink());
  const entry = rc.injectedPaths.k1.find((e) => e.path.endsWith('deploy'));
  assert.equal(entry.mount, 'symlink', 'the §8.20 rescue exemption is recorded on the entry');
  assert.ok(rc.warnings.some((w) => /symlink/i.test(w) && /write-through|isolation/i.test(w)),
    `the trade-off is named: ${JSON.stringify(rc.warnings)}`);
});

test('§5.6: collision renames cover member / root / worca-cc classes with frontmatter rewrite + numeric tiebreak', async () => {
  const alpha = await writeTree(await tmp('worca-cc-rc-alpha-'), {
    '.claude/skills/deploy/SKILL.md': '---\nname: deploy\ndescription: alpha\n---\nALPHA\n',
  });
  const beta = await writeTree(await tmp('worca-cc-rc-beta-'), {
    '.claude/skills/deploy/SKILL.md': '---\nname: deploy\ndescription: beta\n---\nBETA\n',
  });
  const projectsRoot = await writeTree(await tmp('worca-cc-rc-proot-'), {
    '.claude/skills/deploy/SKILL.md': '---\nname: deploy\n---\nROOTSKILL\n',
  });
  const bundle = await writeTree(await tmp('worca-cc-rc-bundle-'), {
    'deploy/SKILL.md': '---\nname: deploy\n---\nBUNDLE\n',
  });
  const rr = await mkRunRoot();
  const rc = await withSettings({}, async () => assemble({
    runRoot: rr, isWorkspace: true, projectsRoot,
    members: [
      { projectKey: 'a-alpha', projectName: 'Alpha', projectDir: alpha, worktreeDir: join(rr, 'repos', 'a-alpha') },
      { projectKey: 'b-beta', projectName: 'root', projectDir: beta, worktreeDir: join(rr, 'repos', 'b-beta') },
    ],
    requiredSkillResolutions: new Map([
      ['deploy', { source: 'bundle', path: join(bundle, 'deploy'), requiredBy: ['artDirector'] }],
    ]),
  }));
  const mount = join(rr, '.claude', 'skills');
  const names = (await readdir(mount)).sort();
  assert.deepEqual(names, ['deploy', 'root-deploy', 'root-deploy-2', 'worca-cc-deploy'],
    'nothing is DROPPED — R2 requires every member\'s skills');
  assert.match(await readFile(join(mount, 'deploy', 'SKILL.md'), 'utf8'), /ALPHA/);
  assert.match(await readFile(join(mount, 'root-deploy', 'SKILL.md'), 'utf8'), /BETA/);
  assert.match(await readFile(join(mount, 'root-deploy-2', 'SKILL.md'), 'utf8'), /ROOTSKILL/);
  assert.match(await readFile(join(mount, 'worca-cc-deploy', 'SKILL.md'), 'utf8'), /BUNDLE/);

  for (const n of ['root-deploy', 'root-deploy-2', 'worca-cc-deploy']) {
    const fm = await readFile(join(mount, n, 'SKILL.md'), 'utf8');
    assert.match(fm, new RegExp(`^name: ${n}$`, 'm'), `frontmatter rewritten for ${n}`);
    assert.doesNotMatch(fm, /^name: deploy$/m);
  }
  assert.match(await readFile(join(mount, 'root-deploy', 'SKILL.md'), 'utf8'), /description: beta/,
    'other frontmatter keys are preserved');
  assert.deepEqual(rc.renames.skills, {
    'root-deploy': 'deploy', 'root-deploy-2': 'deploy', 'worca-cc-deploy': 'deploy',
  });
  assert.deepEqual(rc.injectedSkillNames.slice().sort(),
    ['deploy', 'root-deploy', 'root-deploy-2', 'worca-cc-deploy']);
});

test('skillMount "symlink": a skill that gets another name is a copy that carries it, and its source stays as it was', WIN_SYMLINK, async () => {
  const text = '---\nname: deploy\n---\nBODY\n';
  const [projectDir, projectsRoot] = [await tmp('worca-cc-rc-renamed-'), await tmp('worca-cc-rc-renamedroot-')];
  for (const dir of [projectDir, projectsRoot]) await writeTree(dir, { '.claude/skills/deploy/SKILL.md': text });
  const worktreeDir = await tmp('worca-cc-rc-renamedwt-');
  await withSettings({ skillMount: 'symlink' }, async () => assemble({ runRoot: await mkRunRoot(), projectsRoot, members: [{ projectKey: 'k1', projectName: 'P', projectDir, worktreeDir }] }));
  const mounted = (name) => join(worktreeDir, '.claude', 'skills', name);
  assert.deepEqual([(await lstat(mounted('deploy'))).isSymbolicLink(), (await lstat(mounted('root-deploy'))).isSymbolicLink()], [true, false]);
  assert.equal(await readFile(join(mounted('root-deploy'), 'SKILL.md'), 'utf8'), text.replace('deploy', 'root-deploy'));
  assert.equal(await readFile(join(projectsRoot, '.claude', 'skills', 'deploy', 'SKILL.md'), 'utf8'), text);
});

test('a skill that needs another name never takes one that the checkout ships', async () => {
  const worktreeDir = await writeTree(await gitRepo('worca-cc-rc-takenwt-'), { '.claude/skills/root-deploy/SKILL.md': 'COMMITTED\n' });
  spawnSync('git', ['add', '-A'], { cwd: worktreeDir });
  const [projectDir, projectsRoot] = [await tmp('worca-cc-rc-taken-'), await tmp('worca-cc-rc-takenroot-')];
  for (const dir of [projectDir, projectsRoot]) await writeTree(dir, { '.claude/skills/deploy/SKILL.md': '---\nname: deploy\n---\nD\n' });
  const rc = await assemble({ runRoot: await mkRunRoot(), projectsRoot, members: [{ projectKey: 'k1', projectName: 'P', projectDir, worktreeDir }] });
  assert.equal(await readFile(join(worktreeDir, '.claude', 'skills', 'root-deploy', 'SKILL.md'), 'utf8'), 'COMMITTED\n');
  assert.deepEqual(rc.injectedSkillNames, ['deploy', 'root-deploy-2']);
});

test('§5.6: root skills are SKIPPED when projectsRoot === homeDir (already on the scan path, E4)', async () => {
  const home = await writeTree(await tmp('worca-cc-rc-homeskill-'), {
    '.claude/skills/deploy/SKILL.md': '---\nname: deploy\n---\nHOME\n',
  });
  const rr = await mkRunRoot();
  const rc = await withSettings({}, async () => assemble({
    runRoot: rr, isWorkspace: true, projectsRoot: home, homeDir: home, members: [],
  }));
  assert.deepEqual(rc.injectedSkillNames, []);
  assert.ok(!existsSync(join(rr, '.claude', 'skills', 'deploy')));
});

test('§5.6: never overwrite a TRACKED skill in the worktree — skip + a named warning', async () => {
  const wt = await gitRepo('worca-cc-rc-tracked-wt-');
  await writeTree(wt, {
    '.claude/skills/deploy/SKILL.md': 'COMMITTED VERSION\n',
    '.agents/skills/deploy/SKILL.md': 'COMMITTED AGENT VERSION\n',
  });
  spawnSync('git', ['add', '-A'], { cwd: wt });
  spawnSync('git', ['commit', '-qm', 'track the skill'], { cwd: wt });
  const real = await writeTree(await tmp('worca-cc-rc-tracked-real-'), {
    '.claude/skills/deploy/SKILL.md': '---\nname: deploy\n---\nMOUNT VERSION\n',
    '.claude/skills/other/SKILL.md': '---\nname: other\n---\nOTHER\n',
  });
  const rr = await mkRunRoot();
  const rc = await withSettings({}, async () => assemble({
    runRoot: rr, isWorkspace: false, engines: ['claude', 'codex'],
    members: [{ projectKey: 'k1', projectName: 'P', projectDir: real, worktreeDir: wt }],
  }));
  assert.equal(await readFile(join(wt, '.claude', 'skills', 'deploy', 'SKILL.md'), 'utf8'),
    'COMMITTED VERSION\n', "the project's own committed skill wins");
  assert.equal(await readFile(join(wt, '.agents', 'skills', 'deploy', 'SKILL.md'), 'utf8'),
    'COMMITTED AGENT VERSION\n', "the guarded rel's own committed skill wins (.agents/skills too)");
  assert.ok(!rc.injectedSkillNames.includes('deploy'));
  assert.ok(rc.injectedSkillNames.includes('other'), 'untracked names still mount');
  assert.ok(existsSync(join(wt, '.agents', 'skills', 'other', 'SKILL.md')), 'untracked names mount in .agents/skills too');
  assert.ok(rc.warnings.some((w) => /deploy/.test(w) && /tracked/i.test(w)),
    `the skip is logged by name: ${JSON.stringify(rc.warnings)}`);
  assert.ok(!(rc.injectedPaths.k1 || []).some((e) => e.path.endsWith('deploy')),
    'a skipped tracked skill is NOT recorded as injected (teardown must not delete it)');
});

test('§5.6: injectedPaths records source provenance + kind for every materialized entry', async () => {
  const real = await writeTree(await tmp('worca-cc-rc-prov-'), {
    '.claude/skills/deploy/SKILL.md': '---\nname: deploy\n---\nX\n',
  });
  const rr = await mkRunRoot();
  const single = await withSettings({}, async () => assemble({
    runRoot: rr, isWorkspace: false,
    members: [{ projectKey: 'k1', projectName: 'P', projectDir: real, worktreeDir: join(rr, 'repos', 'k1') }],
  }));
  assert.deepEqual(single.injectedPaths.k1, [{
    path: '.claude/skills/deploy',
    source: join(real, '.claude', 'skills', 'deploy'),
    kind: 'skill',
  }]);
  assert.equal(single.skillMountDir, join(rr, 'repos', 'k1', '.claude', 'skills'));

  const rr2 = await mkRunRoot('pidws001');
  const ws = await withSettings({}, async () => assemble({
    runRoot: rr2, isWorkspace: true,
    members: [{ projectKey: 'k1', projectName: 'P', projectDir: real, worktreeDir: join(rr2, 'repos', 'k1') }],
  }));
  assert.deepEqual(ws.injectedPaths.runRoot, [{
    path: '.claude/skills/deploy',
    source: join(real, '.claude', 'skills', 'deploy'),
    kind: 'skill',
  }]);
  assert.equal(ws.skillMountDir, join(rr2, '.claude', 'skills'));
  assert.equal(ws.injectedPaths.k1, undefined, 'workspace runs keep worktrees clean of skill mounts');
});

test('§8.20: a broken skill source warns and skips — assembly is not aborted', WIN_SYMLINK, async () => {
  const real = await tmp('worca-cc-rc-broken-');
  await mkdir(join(real, '.claude', 'skills'), { recursive: true });
  await writeTree(real, { '.claude/skills/ok/SKILL.md': '---\nname: ok\n---\n' });
  const { symlink } = await import('node:fs/promises');
  await symlink(join(real, 'nowhere-at-all'), join(real, '.claude', 'skills', 'broken'));
  const rr = await mkRunRoot();
  const rc = await withSettings({}, async () => assemble({
    runRoot: rr, isWorkspace: true,
    members: [{ projectKey: 'k1', projectName: 'P', projectDir: real, worktreeDir: join(rr, 'repos', 'k1') }],
  }));
  assert.ok(rc.injectedSkillNames.includes('ok'), 'the healthy entry still mounts');
  assert.ok(rc.warnings.some((w) => /broken/.test(w)), `the broken entry is named: ${JSON.stringify(rc.warnings)}`);
});

test('§5.5: relative command + path-like args are absolutized; ${CLAUDE_PROJECT_DIR} is substituted', POSIX_SHIM, async () => {
  const real = await writeTree(await tmp('worca-cc-rc-mcpabs-'), {
    '.mcp.json': JSON.stringify({
      mcpServers: {
        srv: {
          command: './bin/serve.js',
          args: ['--root', './data', '${CLAUDE_PROJECT_DIR}/cfg.json', '--flag'],
          env: { PROJ: '${CLAUDE_PROJECT_DIR}' },
          type: 'stdio',
        },
      },
    }),
  });
  const out = await mergeMcpConfigs({
    members: [{ projectKey: 'k1', projectName: 'P', projectDir: real, worktreeDir: null }],
    projectsRoot: await emptyDir(), homeDir: await emptyDir(), isWorkspace: true, platform: 'darwin',
  });
  const s = out.servers.srv;
  const argv = s.command === '/bin/sh' ? s.args.slice(4) : [s.command, ...s.args];
  assert.equal(argv[0], join(real, 'bin', 'serve.js'), 'relative command absolutized');
  assert.deepEqual(argv.slice(1), ['--root', join(real, 'data'), join(real, 'cfg.json'), '--flag']);
  assert.equal(s.env.PROJ, real, '${CLAUDE_PROJECT_DIR} -> the source member real dir');
  assert.equal(s.type, 'stdio', 'type passes through');
});

test('§5.5: the cd-wrap is argv-safe for a dir with a space AND a single quote', POSIX_SHIM, async () => {
  const base = await tmp('worca-cc-rc-mcpq-');
  const real = join(base, "My Drive's proj");
  await writeTree(real, {
    'server.js': '// the arg IS a path: it exists next to the config\n',
    '.mcp.json': JSON.stringify({ mcpServers: { srv: { command: 'node', args: ['server.js'], cwd: '.' } } }),
  });
  const out = await mergeMcpConfigs({
    members: [{ projectKey: 'k1', projectName: 'P', projectDir: real, worktreeDir: null }],
    projectsRoot: await emptyDir(), homeDir: await emptyDir(), isWorkspace: true, platform: 'darwin',
  });
  const s = out.servers.srv;
  assert.equal(s.command, '/bin/sh');
  assert.equal(s.args[0], '-c');
  assert.equal(s.args[1], 'cd "$1" && shift && exec "$@"');
  assert.equal(s.args[2], 'worca-cc-cd-wrap');
  assert.equal(s.args[3], real, 'the raw path is ONE argv slot — never re-parsed by a shell');
  assert.equal(s.args[4], 'node');
  assert.equal(s.args[5], join(real, 'server.js'));
  assert.ok(!s.args.some((a) => a.includes('\\')), 'nothing is shell-escaped: every element is a distinct slot');
});

test('§5.5: on win32 the cd-wrap is UNAVAILABLE — include un-wrapped + warn by name', async () => {
  const real = await writeTree(await tmp('worca-cc-rc-mcpwin-'), {
    '.mcp.json': JSON.stringify({ mcpServers: { srv: { command: 'node', args: ['s.js'], cwd: '.' } } }),
  });
  const out = await mergeMcpConfigs({
    members: [{ projectKey: 'k1', projectName: 'P', projectDir: real, worktreeDir: null }],
    projectsRoot: await emptyDir(), homeDir: await emptyDir(), isWorkspace: true, platform: 'win32',
  });
  assert.equal(out.servers.srv.command, 'node', 'not wrapped: /bin/sh does not exist on Windows');
  assert.ok(out.warnings.some((w) => /`srv`/.test(w) && /Windows|WSL/i.test(w)),
    `warned by name with the remedy: ${JSON.stringify(out.warnings)}`);
});

test('§5.5: every server name is normalized (__ -> _) and the mapping is recorded', async () => {
  const real = await writeTree(await tmp('worca-cc-rc-mcpnorm-'), {
    '.mcp.json': JSON.stringify({ mcpServers: { 'my__server': { command: 'node', args: ['x.js'] } } }),
  });
  const out = await mergeMcpConfigs({
    members: [{ projectKey: 'k1', projectName: 'P', projectDir: real, worktreeDir: null }],
    projectsRoot: await emptyDir(), homeDir: await emptyDir(), isWorkspace: true, platform: 'darwin',
  });
  assert.deepEqual(Object.keys(out.servers), ['my_server'],
    'otherwise mcp__my__server__ping mis-splits into server `my` / tool `server__ping`');
  assert.equal(out.renames.mcpServers.my_server, 'my__server');
});

test('§5.5: identical definitions de-dup, different ones are RENAMED; read order is members by projectKey, then root LAST', async () => {
  await checkRows([
    { name: '§5.5: byte-identical definitions de-dup; genuinely different ones are RENAMED, never dropped', run: async () => {
      const def = { command: 'node', args: ['/abs/x.js'] };
      const a = await writeTree(await tmp('worca-cc-rc-dupa-'), { '.mcp.json': JSON.stringify({ mcpServers: { db: def, same: def } }) });
      const b = await writeTree(await tmp('worca-cc-rc-dupb-'), {
        '.mcp.json': JSON.stringify({ mcpServers: { db: { command: 'node', args: ['/abs/other.js'] }, same: def } }),
      });
      const projectsRoot = await writeTree(await tmp('worca-cc-rc-dupr-'), {
        '.mcp.json': JSON.stringify({ mcpServers: { db: { command: 'node', args: ['/abs/root.js'] } } }),
      });
      const out = await mergeMcpConfigs({
        members: [
          { projectKey: 'a-1', projectName: 'Alpha', projectDir: a, worktreeDir: null },
          { projectKey: 'b-2', projectName: 'Beta', projectDir: b, worktreeDir: null },
        ],
        projectsRoot, homeDir: await emptyDir(), isWorkspace: true, platform: 'darwin',
      });
      assert.deepEqual(Object.keys(out.servers).sort(), ['beta-db', 'db', 'root-db', 'same']);
      assert.equal(out.servers.db.args[0], '/abs/x.js', 'the first occupant in the PINNED read order keeps the name');
      assert.equal(out.servers['beta-db'].args[0], '/abs/other.js', 'member-sourced later occupant: <memberSlug>-<server>');
      assert.equal(out.servers['root-db'].args[0], '/abs/root.js', 'root-sourced later occupant: root-<server>');
      assert.deepEqual(out.renames.mcpServers, { 'beta-db': 'db', 'root-db': 'db' });
    } },
    { name: '§5.5: the pinned read order is members (by projectKey) then the root layer LAST', run: async () => {
      const mk = async (p, file) => writeTree(await tmp(p), {
        '.mcp.json': JSON.stringify({ mcpServers: { db: { command: 'node', args: [file] } } }),
      });
      const b = await mk('worca-cc-rc-ordb-', '/abs/b.js');
      const a = await mk('worca-cc-rc-orda-', '/abs/a.js');
      const projectsRoot = await mk('worca-cc-rc-ordr-', '/abs/root.js');
      const out = await mergeMcpConfigs({
        members: [
          { projectKey: 'zz-b', projectName: 'B', projectDir: b, worktreeDir: null },
          { projectKey: 'aa-a', projectName: 'A', projectDir: a, worktreeDir: null },
        ],
        projectsRoot, homeDir: await emptyDir(), isWorkspace: true, platform: 'darwin',
      });
      assert.equal(out.servers.db.args[0], '/abs/a.js', 'lowest projectKey is the first occupant');
      assert.equal(out.servers['b-db'].args[0], '/abs/b.js');
      assert.equal(out.servers['root-db'].args[0], '/abs/root.js', 'a root server never silently claims a member name');
    } },
  ]);
});

test('§5.5 / V3(d): a cross-scope duplicate in single mode warns by name; an identical one is skipped but still granted', async () => {
  const committed = { mcpServers: { db: { command: 'node', args: ['/abs/db.js'] } } };
  const wt = await writeTree(await tmp('worca-cc-rc-xs-wt-'), { '.mcp.json': JSON.stringify(committed) });
  const real = await writeTree(await tmp('worca-cc-rc-xs-real-'), { '.mcp.json': JSON.stringify(committed) });
  const member = { projectKey: 'k1', projectName: 'P', projectDir: real, worktreeDir: wt };
  const base = { projectsRoot: await emptyDir(), homeDir: await emptyDir(), isWorkspace: false, platform: 'darwin' };

  const identical = await mergeMcpConfigs({ members: [member], ...base });
  assert.equal(identical.servers.db, undefined, 'nothing to disambiguate: the generated entry is skipped');
  assert.deepEqual(identical.nativeOnly, ['db'], 'but the server IS effective, so it must still be granted');

  await writeFile(join(real, '.mcp.json'),
    JSON.stringify({ mcpServers: { db: { command: 'node', args: ['/abs/db-edited.js'] } } }), 'utf8');
  const differing = await mergeMcpConfigs({ members: [member], ...base });
  assert.equal(differing.servers.db.args[0], '/abs/db-edited.js', 'the generated (config-scope) definition is effective');
  const w = differing.warnings.find((x) => /`db`/.test(x));
  assert.ok(w, `warned by name: ${JSON.stringify(differing.warnings)}`);
  assert.match(w, /V3\(d\)/);
  assert.match(w, /config/, 'V3(d) recorded CONFIG scope as effective on this CLI version');
});

async function committedMcpMember({ user = {}, project = {}, local = {} } = {}) {
  const def = (n) => ({ command: 'node', args: [`/abs/${n}.js`] });
  const wt = await writeTree(await tmp('worca-cc-rc-cm-wt-'), {
    '.mcp.json': JSON.stringify({ mcpServers: { a: def('a'), b: { command: 'node', args: ['./srv/b.js'] }, c: def('c'), d: def('d') } }),
    'srv/b.js': '',
  });
  const real = await writeTree(await tmp('worca-cc-rc-cm-real-'), {
    '.mcp.json': JSON.stringify({ mcpServers: { a: def('a') } }),
    '.claude/settings.json': JSON.stringify(project),
    '.claude/settings.local.json': JSON.stringify(local),
  });
  const home = await writeTree(await tmp('worca-cc-rc-cm-home-'), { '.claude/settings.json': JSON.stringify(user) });
  return { member: { projectKey: 'k1', projectName: 'P', projectDir: real, worktreeDir: wt }, home, wt };
}

const committedWarning = (ws) => ws.filter((w) => /not approved/.test(w));

for (const engine of ['codex', 'copilot', 'cursor', 'goose']) test(`${engine}: the committed .mcp.json servers Claude Code approved by name join mcp.json; disabled ones never do; unapproved ones are named once`, async () => {
  const { member, home, wt } = await committedMcpMember({
    user: { enabledMcpjsonServers: ['a'] }, local: { enabledMcpjsonServers: ['b', 'c'], disabledMcpjsonServers: ['c'] },
  });
  const rc = await assemble({ runRoot: await mkRunRoot(), members: [member], homeDir: home, engine, platform: 'darwin' });
  const file = JSON.parse(await readFile(rc.mcpConfigPath, 'utf8')).mcpServers;
  assert.deepEqual(Object.keys(file).sort(), ['a', 'b'], 'approved in the user and the untracked local layer; c is disabled there too');
  assert.deepEqual(file.b.args, [join(wt, 'srv', 'b.js')], 'resolved against the worktree, where Claude Code would load it');
  assert.deepEqual(rc.mcpServerNames, ['a', 'b'], 'the left-out servers are not granted');
  const w = committedWarning(rc.warnings);
  assert.equal(w.length, 1, JSON.stringify(rc.warnings));
  assert.match(w[0], new RegExp(`^engine ${engine}: .*: d\\. `), 'only the unapproved one is named, not the disabled one');
  assert.match(w[0], /enabledMcpjsonServers/);
  const md = await readFile(rc.claudeMdPath, 'utf8');
  assert.match(md, /`b` — from the committed `\.mcp\.json` at cwd/);
  assert.doesNotMatch(md, /`[cd]` — from/);
  const run = createOrchestrator({ projectDir: member.projectDir, claude: { mock: true, engine } });
  assert.deepEqual(run._engineMcpWarnings(rc), [], 'nothing granted is missing from mcp.json, so no "loads on its own" line');
});

test('an approved committed server an engine cannot attach meets the same engine check as any other server', async () => {
  const { member, home, wt } = await committedMcpMember({ user: { enableAllProjectMcpServers: true } });
  await writeFile(join(wt, '.mcp.json'), JSON.stringify({ mcpServers: { web: { type: 'http', url: 'https://mcp.example/' }, 'bad.name': { command: 'node' } } }), 'utf8');
  const lines = {};
  for (const engine of ['codex', 'copilot', 'cursor', 'goose']) {
    const rc = await assemble({ runRoot: await mkRunRoot(), members: [member], homeDir: home, engine, platform: 'darwin' });
    assert.deepEqual(Object.keys(JSON.parse(await readFile(rc.mcpConfigPath, 'utf8')).mcpServers).sort(), ['a', 'bad.name', 'web'], engine);
    lines[engine] = createOrchestrator({ projectDir: member.projectDir, claude: { mock: true, engine } })._engineMcpWarnings(rc);
  }
  assert.deepEqual(lines.codex, ['engine codex: MCP servers not attached on codex: remote, and codex attaches stdio servers only: web; a name codex cannot use (only letters, digits, _ and -, at most 64 characters): bad.name']);
  assert.deepEqual(lines.copilot, ['engine copilot: MCP servers not attached on copilot: a name copilot cannot use (only letters, digits, _ and -, at most 64 characters): bad.name']);
  assert.deepEqual(lines.cursor, [], 'cursor attaches every server of mcp.json');
  assert.deepEqual(lines.goose, ['engine goose: MCP servers not attached on goose: remote, and goose attaches stdio servers only: web; a name goose cannot use (only letters, digits, _ and -, at most 64 characters): bad.name']);
});

test('codex: enableAllProjectMcpServers approves every committed server but a disabled one; the last layer to set it decides', async () => {
  const { member, home } = await committedMcpMember({
    user: { enableAllProjectMcpServers: false, disabledMcpjsonServers: ['d'] }, local: { enableAllProjectMcpServers: true },
  });
  const rc = await assemble({ runRoot: await mkRunRoot(), members: [member], homeDir: home, engine: 'codex', platform: 'darwin' });
  assert.deepEqual(Object.keys(JSON.parse(await readFile(rc.mcpConfigPath, 'utf8')).mcpServers).sort(), ['a', 'b', 'c']);
  assert.deepEqual(committedWarning(rc.warnings), [], 'nothing unapproved');

  const off = await committedMcpMember({ user: { enableAllProjectMcpServers: true }, project: { enableAllProjectMcpServers: false } });
  const rcOff = await assemble({ runRoot: await mkRunRoot(), members: [off.member], homeDir: off.home, engine: 'codex', platform: 'darwin' });
  assert.equal(rcOff.mcpConfigPath, null, 'the project layer turned it back off');
  assert.deepEqual(rcOff.mcpServerNames, []);
  assert.match(committedWarning(rcOff.warnings)[0], /: a, b, c, d\. /);
});

test('claude: the approved committed servers join mcp.json too, so a node can run under --strict-mcp-config; the unapproved ones are named and not granted', async () => {
  const { member, home, wt } = await committedMcpMember({ user: { enabledMcpjsonServers: ['a', 'b'] } });
  const rc = await assemble({ runRoot: await mkRunRoot(), members: [member], homeDir: home, platform: 'darwin' });
  const file = JSON.parse(await readFile(rc.mcpConfigPath, 'utf8')).mcpServers;

  assert.deepEqual(Object.keys(file).sort(), ['a', 'b'], 'the real dir\'s identical `a` and the committed-only `b`');
  assert.deepEqual(file.b.args, [join(wt, 'srv', 'b.js')], 'resolved against the worktree, where Claude Code would load it');
  assert.deepEqual(rc.mcpConfigServers, ['a', 'b']);
  assert.deepEqual(rc.mcpServerNames, ['a', 'b'], 'both granted');
  assert.equal(strictMcpFor({ runRoot: '/r', mcpConfigServers: rc.mcpConfigServers, mcpServerGrants: rc.mcpServerNames.map((s) => `mcp__${s}`) }), true);
  const [w] = committedWarning(rc.warnings);
  assert.match(w, /^engine claude: .* are not started: c, d\. /, 'the runner holds them (claude-runner.mjs); the run says so');
});

test('mcpjsonApproval: the committed .claude/settings.json (and a tracked settings.local.json) can only restrict; user and managed settings approve', async () => {
  const NO_MANAGED = { managed: [] };
  const repo = await committedMcpMember({ project: { enabledMcpjsonServers: ['a'], enableAllProjectMcpServers: true, disabledMcpjsonServers: ['d'] } });
  const v = await mcpjsonApproval(repo.member.projectDir, repo.home, undefined, NO_MANAGED);
  assert.equal(v('a'), 'unapproved', 'a committed enabledMcpjsonServers does not approve');
  assert.equal(v('b'), 'unapproved', 'a committed enableAllProjectMcpServers: true does not approve');
  assert.equal(v('d'), 'disabled', 'a committed disable still counts');
  const tracked = await committedMcpMember({ local: { enabledMcpjsonServers: ['a'] } });
  execFileSync('git', ['init', '-q'], { cwd: tracked.member.projectDir });
  execFileSync('git', ['add', '-f', '.claude/settings.local.json'], { cwd: tracked.member.projectDir });
  assert.equal((await mcpjsonApproval(tracked.member.projectDir, tracked.home, undefined, NO_MANAGED))('a'), 'unapproved', 'tracked: no approval');
  execFileSync('git', ['rm', '-q', '--cached', '.claude/settings.local.json'], { cwd: tracked.member.projectDir });
  assert.equal((await mcpjsonApproval(tracked.member.projectDir, tracked.home, undefined, NO_MANAGED))('a'), 'approved', 'untracked in a repository: approves');
  const managedDir = await tmp('worca-cc-rc-managed-');
  const managed = join(managedDir, 'managed-settings.json');
  await writeFile(managed, JSON.stringify({ enabledMcpjsonServers: ['c'] }), 'utf8');
  assert.equal((await mcpjsonApproval(repo.member.projectDir, repo.home, undefined, { managed: [managed] }))('c'), 'approved');
});

test('mcpjsonApproval: Claude Code\'s own answers in ~/.claude.json projects[<projectDir>] approve and disable', async () => {
  const { member, home } = await committedMcpMember({});
  const other = await emptyDir();
  await writeFile(join(home, '.claude.json'), JSON.stringify({
    mcpServers: { userOnly: { command: 'x' } },
    projects: {
      [member.projectDir]: { enabledMcpjsonServers: ['a', 'b'], disabledMcpjsonServers: ['b'] },
      [other]: { enabledMcpjsonServers: ['c'] },
    },
  }), 'utf8');
  const v = await mcpjsonApproval(member.projectDir, home, undefined, { managed: [] });
  assert.equal(v('a'), 'approved', 'approved at Claude Code\'s prompt');
  assert.equal(v('b'), 'disabled', 'declined at the prompt');
  assert.equal(v('c'), 'unapproved', 'another project\'s answer does not count');
});

test('mcpjsonApproval: lists add up across the layers, disabled wins, absent files are silent', async () => {
  const { member, home } = await committedMcpMember({ user: { enabledMcpjsonServers: ['x'] }, local: { enabledMcpjsonServers: ['y'], disabledMcpjsonServers: ['x'] } });
  const verdict = await mcpjsonApproval(member.projectDir, home);
  assert.equal(verdict('x'), 'disabled');
  assert.equal(verdict('y'), 'approved');
  assert.equal(verdict('z'), 'unapproved');
  const none = await mcpjsonApproval(await emptyDir(), await emptyDir(), () => assert.fail('absence is silent'), { managed: [] });
  assert.equal(none('x'), 'unapproved');
});

test('§5.5 source 3 / V4: local scope is harvested under the GIT ROOT key, not the member path', POSIX_SHIM, async () => {
  const repo = await gitRepo('worca-cc-rc-v4-');
  const sub = join(repo, 'packages', 'app');
  await mkdir(sub, { recursive: true });
  const home = await tmp('worca-cc-rc-v4-home-');
  await writeFile(join(home, '.claude.json'), JSON.stringify({
    projects: {
      [repo]: { mcpServers: { local1: { command: 'node', args: ['/abs/local.js'] } } },
      [sub]: { mcpServers: { wrongkey: { command: 'node', args: ['/abs/nope.js'] } } },
    },
  }), 'utf8');
  const out = await mergeMcpConfigs({
    members: [{ projectKey: 'k1', projectName: 'P', projectDir: sub, worktreeDir: null }],
    projectsRoot: await emptyDir(), homeDir: home, isWorkspace: true, platform: 'darwin',
  });
  assert.ok(out.servers.local1, `the git-root key was used: ${JSON.stringify(Object.keys(out.servers))}`);
  assert.equal(out.servers.wrongkey, undefined,
    'the CLI\'s "[project: …]" line lies — projects[] is keyed by the git toplevel (V4)');
});

test('§5.5 source 3: a local-scope SHAPE mismatch produces a named warning, never silence', async () => {
  const dir = await tmp('worca-cc-rc-v4bad-');
  const home = await tmp('worca-cc-rc-v4bad-home-');
  await writeFile(join(home, '.claude.json'),
    JSON.stringify({ projects: { [dir]: { mcpServers: 'not-an-object' } } }), 'utf8');
  const out = await mergeMcpConfigs({
    members: [{ projectKey: 'shape-1', projectName: 'P', projectDir: dir, worktreeDir: null }],
    projectsRoot: await emptyDir(), homeDir: home, isWorkspace: true, platform: 'darwin',
  });
  assert.deepEqual(Object.keys(out.servers), []);
  const w = out.warnings.find((x) => x.includes('shape-1'));
  assert.ok(w, `named by member: ${JSON.stringify(out.warnings)}`);
  assert.match(w, /local[- ]scope/i);
  assert.match(w, /\.mcp\.json/, 'the remedy is stated');
});

test('§5.5: a missing .mcp.json is SILENT (absence is normal); an unparseable one warns by path', async () => {
  const none = await tmp('worca-cc-rc-mcpnone-');
  const bad = await writeTree(await tmp('worca-cc-rc-mcpbad-'), { '.mcp.json': '{ not json' });
  const base = { projectsRoot: await emptyDir(), homeDir: await emptyDir(), isWorkspace: true, platform: 'darwin' };
  const quiet = await mergeMcpConfigs({
    members: [{ projectKey: 'k1', projectName: 'P', projectDir: none, worktreeDir: null }], ...base,
  });
  assert.deepEqual(quiet.warnings, []);
  const loud = await mergeMcpConfigs({
    members: [{ projectKey: 'k2', projectName: 'P', projectDir: bad, worktreeDir: null }], ...base,
  });
  assert.ok(loud.warnings.some((w) => w.includes(join(bad, '.mcp.json'))), JSON.stringify(loud.warnings));
});

test('§5.5: the generated mcp.json is written, valid JSON, and its servers are granted mcp__<name>', async () => {
  const real = await writeTree(await tmp('worca-cc-rc-mcpwrite-'), {
    '.mcp.json': JSON.stringify({ mcpServers: { db: { command: 'node', args: ['/abs/db.js'] } } }),
  });
  const rr = await mkRunRoot();
  const rc = await assemble({
    runRoot: rr, isWorkspace: true,
    members: [{ projectKey: 'k1', projectName: 'P', projectDir: real, worktreeDir: join(rr, 'repos', 'k1') }],
  });
  assert.equal(rc.mcpConfigPath, join(rr, 'mcp.json'));
  const parsed = JSON.parse(await readFile(rc.mcpConfigPath, 'utf8'));
  assert.ok(parsed.mcpServers.db, 'the CLI-expected { mcpServers: {...} } envelope');
  assert.deepEqual(rc.mcpServerNames, ['db']);
  const text = await readFile(rc.claudeMdPath, 'utf8');
  assert.match(text, /`db`/, 'the server roster is published to the model');
});

test('a resume with no MCP server left removes the mcp.json of the start before', async () => {
  const projectDir = await writeTree(await tmp('worca-cc-rc-mcpgone-'), { '.mcp.json': JSON.stringify({ mcpServers: { db: { command: 'node', args: ['/abs/db.js'] } } }) });
  const runRoot = await mkRunRoot();
  const start = () => assemble({ runRoot, isWorkspace: true, members: [{ projectKey: 'k1', projectName: 'P', projectDir, worktreeDir: join(runRoot, 'repos', 'k1') }] });
  const { mcpConfigPath } = await start();
  assert.ok(existsSync(mcpConfigPath));
  await rm(join(projectDir, '.mcp.json'));
  assert.equal((await start()).mcpConfigPath, null);
  assert.equal(existsSync(mcpConfigPath), false, 'it can hold servers and secrets that are left out now');
});

test('auditAncestors: every CLAUDE.md / .claude/skills from <runRoot> up to / is warned about', async () => {
  const base = await tmp('worca-cc-rc-anc-');
  await writeTree(base, { 'CLAUDE.md': 'contaminant\n', 'mid/.claude/skills/sneaky/SKILL.md': 'x\n' });
  const rr = join(base, 'mid', 'runs', 'pidanc01');
  await mkdir(rr, { recursive: true });
  const warnings = await auditAncestors(rr);
  assert.ok(warnings.some((w) => w.includes(join(base, 'CLAUDE.md'))), JSON.stringify(warnings));
  assert.ok(warnings.some((w) => w.includes(join(base, 'mid', '.claude', 'skills'))), JSON.stringify(warnings));
  await writeTree(rr, { 'CLAUDE.md': 'mine\n' });
  const again = await auditAncestors(rr);
  assert.ok(!again.some((w) => w.includes(join(rr, 'CLAUDE.md'))), 'the run root itself is not an ancestor');
});

test('run.json: assembly extends the manifest with injectedPaths / skillResolutions / renames / bytes / warnings', async () => {
  const real = await writeTree(await tmp('worca-cc-rc-man-'), {
    'CLAUDE.md': 'MEM\n',
    '.claude/skills/deploy/SKILL.md': '---\nname: deploy\n---\nX\n',
    '.mcp.json': JSON.stringify({ mcpServers: { 'db__x': { command: 'node', args: ['/abs/d.js'] } } }),
  });
  const bundle = await writeTree(await tmp('worca-cc-rc-manb-'), { 'imagegen/SKILL.md': '---\nname: imagegen\n---\n' });
  const rr = await mkRunRoot('pidman01');
  const { writeRunManifest } = await import('../src/core/run-manifest.mjs');
  await writeRunManifest(rr, { pipelineId: 'pidman01', runRootMode: 'detached', isWorkspace: true, members: [] });

  const resolutions = new Map([
    ['imagegen', { source: 'bundle', path: join(bundle, 'imagegen'), requiredBy: ['artDirector'] }],
  ]);
  const rc = await withSettings({}, async () => assemble({
    runRoot: rr, isWorkspace: true,
    members: [{ projectKey: 'k1', projectName: 'P', projectDir: real, worktreeDir: join(rr, 'repos', 'k1') }],
    requiredSkillResolutions: resolutions,
  }));

  const m = await readRunManifest(rr);
  assert.equal(m.pipelineId, 'pidman01', 'the Phase-1 fields survive');
  assert.equal(m.runRootMode, 'detached');
  assert.deepEqual(m.injectedPaths, rc.injectedPaths);
  assert.deepEqual(m.skillResolutions, {
    imagegen: { source: 'bundle', path: join(bundle, 'imagegen'), requiredBy: ['artDirector'] },
  }, 'the resume path feeds this back as requiredSkillResolutions (§5.2 — three keys)');
  assert.deepEqual(m.renames, rc.renames);
  assert.equal(m.bytes.total, rc.bytes.total);
  assert.deepEqual(m.warnings, rc.warnings);
  assert.equal(m.capabilities.mcpGrants, MCP_GRANT_MODE);
  assert.equal(m.mcpServerNames.length, 1);

  const rr2 = await mkRunRoot('pidman02');
  const again = await withSettings({}, async () => assemble({
    runRoot: rr2, isWorkspace: true,
    members: [{ projectKey: 'k1', projectName: 'P', projectDir: real, worktreeDir: join(rr2, 'repos', 'k1') }],
    requiredSkillResolutions: m.skillResolutions,
  }));
  assert.ok(again.injectedSkillNames.includes('imagegen'), 'resume restores the bundle mount from run.json');
});

test('assembleRunContext is idempotent: a second call over the same run root reproduces the bytes', async () => {
  const real = await writeTree(await tmp('worca-cc-rc-idem-'), {
    'CLAUDE.md': 'MEM\n',
    '.claude/skills/deploy/SKILL.md': '---\nname: deploy\n---\nX\n',
    '.mcp.json': JSON.stringify({ mcpServers: { db: { command: 'node', args: ['/abs/d.js'] } } }),
  });
  const rr = await mkRunRoot('pididem1');
  const members = [{ projectKey: 'k1', projectName: 'P', projectDir: real, worktreeDir: join(rr, 'repos', 'k1') }];
  const first = await withSettings({}, async () => assemble({ runRoot: rr, isWorkspace: true, members }));
  const md1 = await readFile(first.claudeMdPath, 'utf8');
  const mcp1 = await readFile(first.mcpConfigPath, 'utf8');
  const second = await withSettings({}, async () => assemble({ runRoot: rr, isWorkspace: true, members }));
  assert.equal(await readFile(second.claudeMdPath, 'utf8'), md1, 'self-healing re-assembly is byte-stable');
  assert.equal(await readFile(second.mcpConfigPath, 'utf8'), mcp1);
  assert.deepEqual(second.injectedPaths, first.injectedPaths);
});

function sectionOf(md, heading) {
  const i = md.indexOf(`## ${heading}`);
  if (i < 0) return null;
  const rest = md.slice(i + 3);
  const j = rest.indexOf('\n## ');
  return j < 0 ? rest : rest.slice(0, j);
}

test('§8.21: a workspace member with committed .claude/agents is WARNED, named in the roster, and stable across a re-assembly', async () => {
  const rr = await mkRunRoot('pidagent1');
  const dirA = await writeTree(await tmp('worca-cc-rc-a-'), { 'CLAUDE.md': 'A\n' });
  const dirB = await writeTree(await tmp('worca-cc-rc-b-'), { 'CLAUDE.md': 'B\n' });
  const wtA = await writeTree(join(rr, 'repos', 'a-1111'), {
    '.claude/agents/db-migrator.md': '---\nname: db-migrator\n---\nbody\n',
    '.claude/agents/notes.txt': 'not an agent\n',
    '.claude/agents/a.md': 'a\n',
  });
  const wtB = join(rr, 'repos', 'b-2222');
  await mkdir(wtB, { recursive: true });
  const members = [
    { projectKey: 'a-1111', projectName: 'alpha', projectDir: dirA, worktreeDir: wtA },
    { projectKey: 'b-2222', projectName: 'beta', projectDir: dirB, worktreeDir: wtB },
  ];

  const rc = await withSettings({}, async () => assemble({ runRoot: rr, isWorkspace: true, members }));
  const md = await readFile(rc.claudeMdPath, 'utf8');

  await checkRows([
    { name: '§8.21: a workspace member with committed .claude/agents is WARNED and named in the roster', run: async () => {
      const warns = rc.warnings.filter((w) => /sub-agents/.test(w));
      assert.equal(warns.length, 1, `only the carrier warns: ${JSON.stringify(warns)}`);
      assert.match(warns[0], /alpha/);
      assert.match(warns[0], /not discoverable on workspace runs \(cwd is the run root\)/);
      assert.match(warns[0], /~\/\.claude\/agents/);
      assert.match(warns[0], /db-migrator\.md/);
      assert.doesNotMatch(warns[0], /notes\.txt/, 'only .md agents count');
      const manifest = await readRunManifest(rr);
      assert.ok((manifest.warnings || []).some((w) => /sub-agents/.test(w)), 'durable in run.json');

      const note = sectionOf(md, 'Project sub-agents NOT in force');
      assert.ok(note, `the roster note is present:\n${md.slice(0, 900)}`);
      assert.match(note, /alpha/);
      assert.match(note, /db-migrator\.md/);
      assert.match(note, /~\/\.claude\/agents/, 'personal agents still work');
      assert.doesNotMatch(note, /beta/, 'a member with no committed agents is not named');
      assert.match(sectionOf(md, 'Projects in this run'), /sub-agents/);
    } },
    { name: '§8.21: the roster note is idempotent across a re-assembly (the resume path)', run: async () => {
      const second = await withSettings({}, async () => assemble({ runRoot: rr, isWorkspace: true, members }));
      assert.equal(await readFile(second.claudeMdPath, 'utf8'), md, 'byte-stable re-assembly');
      assert.deepEqual(second.warnings.filter((w) => /sub-agents/.test(w)),
        rc.warnings.filter((w) => /sub-agents/.test(w)), 'one warning, not two');
      assert.match(md, /a\.md, db-migrator\.md/, 'agent names render in sorted order (deterministic)');
    } },
  ]);
});

test('§8.21: NO note for a workspace with no carriers, and NONE for single-project runs', async () => {
  const rr1 = await mkRunRoot('pidagent3');
  const d1 = await writeTree(await tmp('worca-cc-rc-n1-'), { 'CLAUDE.md': 'X\n' });
  const wt1 = join(rr1, 'repos', 'k1');
  await mkdir(wt1, { recursive: true });
  const rc1 = await withSettings({}, async () => assemble({
    runRoot: rr1, isWorkspace: true,
    members: [{ projectKey: 'k1', projectName: 'P', projectDir: d1, worktreeDir: wt1 }],
  }));
  const md1 = await readFile(rc1.claudeMdPath, 'utf8');
  assert.doesNotMatch(md1, /sub-agents/, 'no carriers -> the note is absent entirely');
  assert.equal(rc1.warnings.filter((w) => /sub-agents/.test(w)).length, 0);

  const rr2 = await mkRunRoot('pidagent4');
  const d2 = await writeTree(await tmp('worca-cc-rc-n2-'), { 'CLAUDE.md': 'Y\n' });
  const wt2 = await writeTree(join(rr2, 'repos', 'k2'), { '.claude/agents/keep.md': 'k\n' });
  const rc2 = await withSettings({}, async () => assemble({
    runRoot: rr2, isWorkspace: false,
    members: [{ projectKey: 'k2', projectName: 'Q', projectDir: d2, worktreeDir: wt2 }],
  }));
  const md2 = await readFile(rc2.claudeMdPath, 'utf8');
  assert.doesNotMatch(md2, /sub-agents/, 'single-project generated docs are unchanged');
  assert.equal(rc2.warnings.filter((w) => /sub-agents/.test(w)).length, 0);
});

const containment = (ws) => ws.filter((w) => /projects root/.test(w) && /not under/.test(w));

test('§5.1: a member OUTSIDE projectsRoot is warned by name; the run proceeds', async () => {
  const proot = await tmp('worca-cc-rc-proot-');
  const inside = await writeTree(join(proot, 'nested', 'in-root'), { 'CLAUDE.md': 'IN\n' });
  const outside = await writeTree(await tmp('worca-cc-rc-outside-'), { 'CLAUDE.md': 'OUT\n' });
  const rr = await mkRunRoot('pidcontain1');
  const rc = await assemble({
    runRoot: rr, isWorkspace: true, projectsRoot: proot,
    members: [
      { projectKey: 'a-in', projectName: 'Inside', projectDir: inside, worktreeDir: join(rr, 'repos', 'a-in') },
      { projectKey: 'z-out', projectName: 'Outside', projectDir: outside, worktreeDir: join(rr, 'repos', 'z-out') },
    ],
  });
  const hits = containment(rc.warnings);
  assert.equal(hits.length, 1, `only the outsider warns: ${JSON.stringify(rc.warnings)}`);
  assert.match(hits[0], /Outside/, 'names the member');
  assert.ok(hits[0].includes(outside), 'names its real dir');
  assert.ok(hits[0].includes(proot), 'names the projects root it is not under');
  assert.doesNotMatch(hits[0], /Inside/);
  const md = await readFile(rc.claudeMdPath, 'utf8');
  assert.match(md, /^## Project: Outside — repos\/z-out$/m);
  assert.match(md, /OUT/, 'the outsider still contributes its memory');
  const manifest = await readRunManifest(rr);
  assert.deepEqual(containment(manifest.warnings || []), hits, 'durable in run.json');
  const again = await assemble({
    runRoot: rr, isWorkspace: true, projectsRoot: proot,
    members: [
      { projectKey: 'a-in', projectName: 'Inside', projectDir: inside, worktreeDir: join(rr, 'repos', 'a-in') },
      { projectKey: 'z-out', projectName: 'Outside', projectDir: outside, worktreeDir: join(rr, 'repos', 'z-out') },
    ],
  });
  assert.deepEqual(containment(again.warnings), hits, 're-assembly re-derives it once, not twice');
});

test('§5.1: no containment warning AT/below projectsRoot, nor per member when projectsRoot is unusable', async () => {
  await checkRows([
    { name: '§5.1: a member AT projectsRoot, or below it, does NOT warn (the home-as-root shape)', run: async () => {
      const proot = await tmp('worca-cc-rc-proot-at-');
      await writeFile(join(proot, 'CLAUDE.md'), 'ROOT\n', 'utf8');
      const rr = await mkRunRoot('pidcontain2');
      const rc = await assemble({
        runRoot: rr, isWorkspace: true, projectsRoot: proot,
        members: [{ projectKey: 'k1', projectName: 'AtRoot', projectDir: proot, worktreeDir: join(rr, 'repos', 'k1') }],
      });
      assert.deepEqual(containment(rc.warnings), [], JSON.stringify(rc.warnings));
    } },
    { name: '§5.1: NO per-member containment noise when projectsRoot itself is unusable', run: async () => {
      const missing = join(await tmp('worca-cc-rc-proot-gone-'), 'not-there');
      const rc = await assemble({
        runRoot: await mkRunRoot('pidcontain3'), isWorkspace: true, projectsRoot: missing,
        members: [{ projectKey: 'k1', projectName: 'P', projectDir: await tmp(), worktreeDir: 'x' }],
      });
      assert.deepEqual(containment(rc.warnings), [], JSON.stringify(rc.warnings));
      assert.equal(rc.warnings.filter((w) => w.includes(missing)).length, 1, 'still exactly the one root warning');
    } },
  ]);
});

const settingsWarn = (ws) => ws.filter((w) => /project hooks\/permissions/.test(w));

test('§8.19: a workspace member with a committed .claude/settings.json is warned by name + keys, once across a re-assembly', async () => {
  const rr = await mkRunRoot('pidsettings1');
  const dirA = await writeTree(await tmp('worca-cc-rc-sa-'), { 'CLAUDE.md': 'A\n' });
  const dirB = await writeTree(await tmp('worca-cc-rc-sb-'), { 'CLAUDE.md': 'B\n' });
  const wtA = await writeTree(join(rr, 'repos', 'a-1111'), {
    '.claude/settings.json': JSON.stringify({
      permissions: { allow: ['Bash(npm run lint)'] },
      hooks: { PostToolUse: [] },
      statusLine: { type: 'command', command: 'x' },
    }),
  });
  const wtB = join(rr, 'repos', 'b-2222');
  await mkdir(wtB, { recursive: true });
  const members = [
    { projectKey: 'a-1111', projectName: 'alpha', projectDir: dirA, worktreeDir: wtA },
    { projectKey: 'b-2222', projectName: 'beta', projectDir: dirB, worktreeDir: wtB },
  ];

  const rc = await assemble({ runRoot: rr, isWorkspace: true, members });

  await checkRows([
    { name: '§8.19: a workspace member with a committed .claude/settings.json is warned by name + keys', run: async () => {
      const hits = settingsWarn(rc.warnings);
      assert.equal(hits.length, 1, `only the carrier warns: ${JSON.stringify(rc.warnings)}`);
      assert.match(hits[0], /alpha/);
      assert.match(hits[0], /do not apply on workspace runs \(cwd is the run root\)/);
      assert.match(hits[0], /frontmatter `tools:`/, 'the documented remedy is stated');
      assert.match(hits[0], /requiresSkills/);
      assert.match(hits[0], /hooks, permissions, statusLine/, 'the keys found are named, sorted');
      assert.doesNotMatch(hits[0], /beta/, 'a member without the file is not named');
      const manifest = await readRunManifest(rr);
      assert.deepEqual(settingsWarn(manifest.warnings || []), hits, 'durable in run.json');
    } },
    { name: '§8.19: idempotent across a re-assembly (the resume path)', run: async () => {
      const second = await assemble({ runRoot: rr, isWorkspace: true, members });
      assert.equal(settingsWarn(rc.warnings).length, 1);
      assert.deepEqual(settingsWarn(second.warnings), settingsWarn(rc.warnings), 'one warning, not two');
    } },
  ]);
});

test('§8.19: NO warning for single-project runs, an absent file, or an empty {}', async () => {
  const rr1 = await mkRunRoot('pidsettings3');
  const d1 = await writeTree(await tmp('worca-cc-rc-s1-'), { 'CLAUDE.md': 'X\n' });
  const wt1 = await writeTree(join(rr1, 'repos', 'k1'), {
    '.claude/settings.json': JSON.stringify({ hooks: { PostToolUse: [] } }),
  });
  const rc1 = await assemble({
    runRoot: rr1, isWorkspace: false,
    members: [{ projectKey: 'k1', projectName: 'P', projectDir: d1, worktreeDir: wt1 }],
  });
  assert.deepEqual(settingsWarn(rc1.warnings), [], 'single mode is unaffected');

  const rr2 = await mkRunRoot('pidsettings4');
  const d2 = await writeTree(await tmp('worca-cc-rc-s2-'), { 'CLAUDE.md': 'Y\n' });
  const wtNone = join(rr2, 'repos', 'none');
  await mkdir(wtNone, { recursive: true });
  const wtEmpty = await writeTree(join(rr2, 'repos', 'empty'), { '.claude/settings.json': '{}' });
  const rc2 = await assemble({
    runRoot: rr2, isWorkspace: true,
    members: [
      { projectKey: 'none', projectName: 'None', projectDir: d2, worktreeDir: wtNone },
      { projectKey: 'empty', projectName: 'Empty', projectDir: d2, worktreeDir: wtEmpty },
    ],
  });
  assert.deepEqual(settingsWarn(rc2.warnings), [], `nothing carried => nothing lost: ${JSON.stringify(rc2.warnings)}`);
});

test('§8.19: an UNPARSEABLE committed settings.json still warns (we cannot prove it carries nothing)', async () => {
  const rr = await mkRunRoot('pidsettings5');
  const real = await writeTree(await tmp('worca-cc-rc-sbad-'), { 'CLAUDE.md': 'M\n' });
  const wt = await writeTree(join(rr, 'repos', 'k1'), { '.claude/settings.json': '{ not json' });
  const rc = await assemble({
    runRoot: rr, isWorkspace: true,
    members: [{ projectKey: 'k1', projectName: 'P', projectDir: real, worktreeDir: wt }],
  });
  const hits = settingsWarn(rc.warnings);
  assert.equal(hits.length, 1, JSON.stringify(rc.warnings));
  assert.match(hits[0], /could not be parsed/i);
});

test('§8.19 v2: member DENY rules are LIFTED by default; warning names only the remaining keys', async () => {
  const rr = await mkRunRoot('pidsettings6');
  const real = await writeTree(await tmp('worca-cc-rc-slift-'), { 'CLAUDE.md': 'M\n' });
  const wt = await writeTree(join(rr, 'repos', 'k1'), {
    '.claude/settings.json': JSON.stringify({
      permissions: { deny: ['Read(.env*)', 'Bash(curl:*)'], allow: ['Bash(npm run lint)'] },
      hooks: { PostToolUse: [] },
    }),
  });
  const rc = await assemble({
    runRoot: rr, isWorkspace: true,
    members: [{ projectKey: 'k1', projectName: 'alpha', projectDir: real, worktreeDir: wt }],
  });
  assert.deepEqual(rc.projectPermissions, { deny: ['Read(.env*)', 'Bash(curl:*)'] },
    'deny lifted; allow NOT lifted');
  const hits = settingsWarn(rc.warnings);
  assert.equal(hits.length, 1, JSON.stringify(rc.warnings));
  assert.match(hits[0], /keys: hooks\)/, 'only the remaining keys are named');
  assert.doesNotMatch(hits[0], /keys:.*permissions/, 'permissions left the not-in-force list');
  assert.match(hits[0], /deny rules WERE lifted/, 'the appended sentence says so');
  const manifest = await readRunManifest(rr);
  assert.deepEqual(manifest.projectPermissions, { deny: ['Read(.env*)', 'Bash(curl:*)'] },
    'durable in run.json (the audit record)');
});

test('§8.19 v2: a deny-only permissions-ONLY settings file lifts silently — no warning for that member', async () => {
  const rr = await mkRunRoot('pidsettings7');
  const real = await writeTree(await tmp('worca-cc-rc-ssilent-'), { 'CLAUDE.md': 'M\n' });
  const wt = await writeTree(join(rr, 'repos', 'k1'), {
    '.claude/settings.json': JSON.stringify({ permissions: { deny: ['Edit(secrets/**)'] } }),
  });
  const rc = await assemble({
    runRoot: rr, isWorkspace: true,
    members: [{ projectKey: 'k1', projectName: 'P', projectDir: real, worktreeDir: wt }],
  });
  assert.deepEqual(rc.projectPermissions, { deny: ['Edit(secrets/**)'] });
  assert.deepEqual(settingsWarn(rc.warnings), [], `nothing remains unhonored: ${JSON.stringify(rc.warnings)}`);
});

test('the deny rules of a settings.json that is a link count like those of a file', WIN_SYMLINK, async () => {
  const runRoot = await mkRunRoot('pidsettings8');
  const rules = { deny: ['Edit(secrets/**)'] };
  const shared = await writeTree(await tmp('worca-cc-rc-slink-'), { 'settings.json': JSON.stringify({ permissions: rules }) });
  const worktreeDir = await writeTree(join(runRoot, 'repos', 'k1'), { '.claude/rules/r.md': 'R\n' });
  await symlink(join(shared, 'settings.json'), join(worktreeDir, '.claude', 'settings.json'));
  const rc = await assemble({ runRoot, isWorkspace: true, members: [{ projectKey: 'k1', projectName: 'P', projectDir: await tmp(), worktreeDir }] });
  assert.deepEqual(rc.projectPermissions, rules);
});

test('§8.19 v2: per-member honor — an opted-out member is NOT lifted (full warning), its neighbour still is', async () => {
  const rr = await mkRunRoot('pidsettings8');
  const realA = await writeTree(await tmp('worca-cc-rc-sha-'), { 'CLAUDE.md': 'A\n' });
  const realB = await writeTree(await tmp('worca-cc-rc-shb-'), { 'CLAUDE.md': 'B\n' });
  const wtA = await writeTree(join(rr, 'repos', 'a-1111'), {
    '.claude/settings.json': JSON.stringify({
      permissions: { deny: ['Read(a-secret*)'] }, hooks: { PostToolUse: [] },
    }),
  });
  const wtB = await writeTree(join(rr, 'repos', 'b-2222'), {
    '.claude/settings.json': JSON.stringify({ permissions: { deny: ['Read(b-secret*)'] } }),
  });
  const rc = await assemble({
    runRoot: rr, isWorkspace: true,
    members: [
      { projectKey: 'a-1111', projectName: 'alpha', projectDir: realA, worktreeDir: wtA },
      { projectKey: 'b-2222', projectName: 'beta', projectDir: realB, worktreeDir: wtB },
    ],
    honorByKey: new Map([['a-1111', false]]),
  });
  assert.deepEqual(rc.projectPermissions, { deny: ['Read(b-secret*)'] },
    'only the honored member lifts; a neighbour can never force-lift alpha');
  const hits = settingsWarn(rc.warnings);
  assert.equal(hits.length, 1, `alpha warns in full, beta lifts silently: ${JSON.stringify(rc.warnings)}`);
  assert.match(hits[0], /alpha/);
  assert.match(hits[0], /keys: hooks, permissions\)/, 'not-honored keeps today\'s full keys list');
  assert.doesNotMatch(hits[0], /WERE lifted/, 'no appended sentence when nothing lifted');
});

test('S2: a manifest skillResolution with a traversing name is SKIPPED with a warning, never mounted', POSIX_SHIM, async () => {
  const rr = await mkRunRoot('pidevil1');
  const src = await writeTree(await tmp('worca-cc-rc-evilsrc-'), { 'SKILL.md': '---\nname: pwn\n---\nP\n' });
  const real = await writeTree(await tmp('worca-cc-rc-evilreal-'), { 'CLAUDE.md': 'R\n' });
  const rc = await assemble({
    runRoot: rr, isWorkspace: true,
    members: [{ projectKey: 'k1', projectName: 'P', projectDir: real, worktreeDir: join(rr, 'repos', 'k1') }],
    requiredSkillResolutions: {
      '../../../escape': { source: 'bundle', path: src, requiredBy: ['a'] },
      '..': { source: 'bundle', path: src, requiredBy: ['a'] },
      'ok': { source: 'bundle', path: src, requiredBy: ['a'] },
    },
  });

  assert.deepEqual(rc.injectedSkillNames, ['ok'], 'only the well-shaped entry is mounted');
  const skipped = rc.warnings.filter((w) => /invalid skill name/i.test(w));
  assert.equal(skipped.length, 2, `both offenders are named: ${JSON.stringify(rc.warnings)}`);
  assert.ok(skipped.some((w) => w.includes('../../../escape')));
  assert.ok(skipped.some((w) => w.includes('run.json')), 'the warning says where the entry came from');

  for (const rec of rc.injectedPaths.runRoot || []) {
    assert.match(rec.path, /^\.claude\/skills\/[A-Za-z0-9._-]+$/, `mount stays inside the mount dir: ${rec.path}`);
  }
  assert.ok(!existsSync(join(dirname(rr), 'escape')), 'no sibling of the run root was created');
  assert.deepEqual((await readdir(join(rr, '.claude', 'skills'))).sort(), ['ok']);

  const manifest = await readRunManifest(rr);
  assert.deepEqual(Object.keys(manifest.skillResolutions || {}), ['ok']);
});

test('re-assembly PRUNES a stale skill mount whose source disappeared (never committed)', async () => {
  const real = await writeTree(await tmp('worca-cc-rc-stale-'), {
    '.claude/skills/keep/SKILL.md': '---\nname: keep\n---\nK\n',
    '.claude/skills/gone/SKILL.md': '---\nname: gone\n---\nG\n',
  });
  const rr = await mkRunRoot('pidstale');
  const wt = join(rr, 'repos', 'k1');
  const members = [{ projectKey: 'k1', projectName: 'P', projectDir: real, worktreeDir: wt }];
  const first = await withSettings({}, async () => assemble({ runRoot: rr, isWorkspace: false, members }));
  assert.deepEqual(first.injectedSkillNames.slice().sort(), ['gone', 'keep']);
  assert.ok(existsSync(join(wt, '.claude', 'skills', 'gone')));

  await rm(join(real, '.claude', 'skills', 'gone'), { recursive: true, force: true });
  const second = await withSettings({}, async () => assemble({ runRoot: rr, isWorkspace: false, members }));
  assert.deepEqual(second.injectedSkillNames, ['keep']);
  assert.ok(!existsSync(join(wt, '.claude', 'skills', 'gone')),
    'an entry we no longer record is no longer pathspec-excluded, so it must not be left in the checkout');
  assert.ok(second.warnings.some((w) => /stale skill mount/.test(w) && /gone/.test(w)),
    JSON.stringify(second.warnings));
});

test('a run.json that cannot be read for now stops the start: a stale skill it names would stay for the next commit', async () => {
  const projectDir = await writeTree(await tmp('worca-cc-rc-unread-'), { '.claude/skills/gone/SKILL.md': '---\nname: gone\n---\nG\n' });
  const runRoot = await mkRunRoot('pidunread');
  const worktreeDir = join(runRoot, 'repos', 'k1');
  const start = () => assemble({ runRoot, members: [{ projectKey: 'k1', projectName: 'P', projectDir, worktreeDir }] });
  assert.deepEqual((await start()).injectedSkillNames, ['gone']);
  await rm(join(projectDir, '.claude'), { recursive: true });
  await assert.rejects(withUnopenable((name) => name === 'run.json', start), { code: 'EMFILE' });
  await start();
  assert.equal(existsSync(join(worktreeDir, '.claude', 'skills', 'gone')), false, 'the next start still knows of it');
});

test('a resume leaves an engine config on the record alone, with what an agent wrote in it', async () => {
  const runRoot = await mkRunRoot('pidconfig');
  const worktreeDir = await writeTree(join(runRoot, 'repos', 'k1'), { '.cursor/cli.json': 'THE AGENT\'S\n' });
  await updateRunManifest(runRoot, { injectedPaths: { k1: [{ path: '.cursor/cli.json', kind: 'engineConfig' }] } });
  await assemble({ runRoot, members: [{ projectKey: 'k1', projectName: 'P', projectDir: await tmp(), worktreeDir }] });
  assert.equal(await readFile(join(worktreeDir, '.cursor', 'cli.json'), 'utf8'), 'THE AGENT\'S\n');
});

test('without a project, a resume for Claude Code and Codex replaces no skill that an agent wrote in work/', async () => {
  const runRoot = await mkRunRoot('pidnoproject');
  const files = { '.claude/skills/own/SKILL.md': 'FOR CLAUDE CODE\n', '.agents/skills/own/SKILL.md': 'FOR CODEX\n' };
  const work = await writeTree(join(runRoot, 'work'), files);
  await assemble({ runRoot, engines: ['claude', 'codex'], members: [{ projectKey: NO_PROJECT_KEY, projectName: 'No project', projectDir: work, worktreeDir: work, workMode: 'none' }] });
  for (const [rel, text] of Object.entries(files)) assert.equal(await readFile(join(work, rel), 'utf8'), text, rel);
});

test('a resume behind a `.claude` an agent swapped for a link: no skill is written there, and no stale one removed', WIN_SYMLINK, async () => {
  const skill = '---\nname: x\n---\nX\n';
  const real = await writeTree(await tmp('worca-cc-rc-planted-'), { '.claude/skills/keep/SKILL.md': skill, '.claude/skills/gone/SKILL.md': skill });
  const runRoot = await mkRunRoot('pidplanted');
  const worktreeDir = join(runRoot, 'repos', 'k1');
  const again = () => assemble({ runRoot, members: [{ projectKey: 'k1', projectName: 'P', projectDir: real, worktreeDir }] });
  assert.deepEqual((await again()).injectedSkillNames, ['gone', 'keep']);
  const victim = await writeTree(await tmp('worca-cc-rc-victim-'), { 'skills/keep/SKILL.md': 'theirs', 'skills/gone/SKILL.md': 'theirs' });
  await rm(join(worktreeDir, '.claude'), { recursive: true });
  await symlink(victim, join(worktreeDir, '.claude'));
  await rm(join(real, '.claude', 'skills', 'gone'), { recursive: true });
  const { injectedSkillNames, injectedPaths, warnings } = await again();
  for (const name of ['keep', 'gone']) assert.equal(await readFile(join(victim, 'skills', name, 'SKILL.md'), 'utf8').catch((err) => err.code), 'theirs', name);
  assert.deepEqual([injectedSkillNames, injectedPaths], [[], {}]);
  assert.doesNotMatch(warnings.join('\n'), /stale skill mount/, 'nothing was removed, so nothing is reported removed');
  assert.match(warnings.join('\n'), /no skill mount: `\.claude\/skills` in the checkout is not a real folder/);
});

test('a project that links its own `.claude` out of the checkout: a resume mounts through the recorded link and prunes only worca\'s skill there', WIN_SYMLINK, async () => {
  const shared = await writeTree(await tmp('worca-cc-rc-shared-'), { 'skills/own/SKILL.md': '---\nname: own\n---\nO\n' });
  const projectsRoot = await writeTree(await tmp('worca-cc-rc-sharedroot-'), { '.claude/skills/extra/SKILL.md': '---\nname: extra\n---\nE\n' });
  const [projectDir, worktreeDir, runRoot] = [await tmp('worca-cc-rc-linked-'), await tmp('worca-cc-rc-linkedwt-'), await mkRunRoot('pidlinked')];
  for (const dir of [projectDir, worktreeDir]) await symlink(shared, join(dir, '.claude'));
  const mountLinks = await readMountLinks(worktreeDir, { home: await emptyDir(), projectDir });
  const again = () => assemble({ runRoot, projectsRoot, members: [{ projectKey: 'k1', projectName: 'P', projectDir, worktreeDir, mountLinks }] });
  for (const when of ['first start', 'resume']) {
    const rc = await again();
    assert.deepEqual([rc.injectedSkillNames, (rc.injectedPaths.k1 ?? []).map((r) => r.path)], [['own', 'extra'], ['.claude/skills/extra']], when);
  }
  await rm(join(projectsRoot, '.claude', 'skills', 'extra'), { recursive: true });
  const { warnings } = await again();
  assert.deepEqual(await readdir(join(shared, 'skills')), ['own'], JSON.stringify(warnings));
});

test('a skill that is itself a link in a skills folder the project shares stays that link', WIN_SYMLINK, async () => {
  const elsewhere = await writeTree(await tmp('worca-cc-rc-elsewhere-'), { 'SKILL.md': '---\nname: own\n---\nO\n' });
  const shared = await writeTree(await tmp('worca-cc-rc-sharedlink-'), { 'skills/plain/SKILL.md': '---\nname: plain\n---\nP\n' });
  await symlink(elsewhere, join(shared, 'skills', 'own'));
  const [projectDir, worktreeDir] = [await tmp('worca-cc-rc-linked-'), await tmp('worca-cc-rc-linkedwt-')];
  for (const dir of [projectDir, worktreeDir]) await symlink(shared, join(dir, '.claude'));
  const mountLinks = await readMountLinks(worktreeDir, { home: await emptyDir(), projectDir });
  const rc = await assemble({ runRoot: await mkRunRoot(), members: [{ projectKey: 'k1', projectName: 'P', projectDir, worktreeDir, mountLinks }] });
  assert.ok((await lstat(join(shared, 'skills', 'own'))).isSymbolicLink());
  assert.deepEqual([rc.injectedSkillNames, rc.injectedPaths], [['own', 'plain'], {}]);
});

test('re-assembly after an upgrade: a previous skill record in the old backslash path form is not stale — the fresh mount survives', async () => {
  const real = await writeTree(await tmp('worca-cc-rc-oldpath-'), {
    '.claude/skills/keep/SKILL.md': '---\nname: keep\n---\nK\n',
  });
  const rr = await mkRunRoot('pidoldpath');
  const wt = join(rr, 'repos', 'k1');
  const members = [{ projectKey: 'k1', projectName: 'P', projectDir: real, worktreeDir: wt }];
  const first = await withSettings({}, async () => assemble({ runRoot: rr, isWorkspace: false, members }));
  assert.deepEqual(first.injectedSkillNames, ['keep']);
  const manifest = await readRunManifest(rr);
  const legacy = manifest.injectedPaths.k1.map((r) => ({ ...r, path: r.path.split('/').join('\\') }));
  await updateRunManifest(rr, { injectedPaths: { ...manifest.injectedPaths, k1: legacy } });
  assert.ok(legacy.some((r) => r.path === '.claude\\skills\\keep'), 'precondition: the old record form');
  const second = await withSettings({}, async () => assemble({ runRoot: rr, isWorkspace: false, members }));
  assert.ok(existsSync(join(wt, '.claude', 'skills', 'keep', 'SKILL.md')),
    'the freshly mounted skill is not pruned as stale');
  assert.ok(!second.warnings.some((w) => /stale skill mount/.test(w)), JSON.stringify(second.warnings));
  assert.deepEqual(second.injectedPaths.k1.map((r) => r.path), ['.claude/skills/keep']);
});

test('§8.20 (resume shape): a member dir deleted BETWEEN assemblies degrades to worktree-only, never throws', async () => {
  const real = await writeTree(await tmp('worca-cc-rc-vanish-'), {
    'CLAUDE.md': 'REAL MEMORY\n',
    '.claude/skills/deploy/SKILL.md': '---\nname: deploy\n---\nD\n',
    '.mcp.json': JSON.stringify({ mcpServers: { db: { command: 'node', args: ['/abs/db.js'] } } }),
  });
  const rr = await mkRunRoot('pidvanis');
  const wt = join(rr, 'repos', 'k1');
  const members = [{ projectKey: 'k1', projectName: 'Vanish', projectDir: real, worktreeDir: wt }];
  const first = await withSettings({}, async () => assemble({ runRoot: rr, isWorkspace: true, members }));
  assert.match(await readFile(first.claudeMdPath, 'utf8'), /REAL MEMORY/);
  assert.deepEqual(first.mcpServerNames, ['db']);

  await rm(real, { recursive: true, force: true });
  const second = await withSettings({}, async () => assemble({ runRoot: rr, isWorkspace: true, members }));
  const text = await readFile(second.claudeMdPath, 'utf8');
  assert.match(text, /^## Project: Vanish — repos\/k1$/m, 'the roster stays symmetric');
  assert.match(text, /\*\(no CLAUDE\.md found in this project\)\*/, 'degraded to worktree-only context');
  assert.ok(second.warnings.some((w) => w.includes('k1') && w.includes(real)),
    `named warning, no throw: ${JSON.stringify(second.warnings)}`);
  assert.equal(second.mcpConfigPath, null, 'the vanished member contributes no servers');
  assert.deepEqual(second.injectedSkillNames, []);
});

const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;

async function withUnreadable(p, fn) {
  const { chmod: ch, stat: st } = await import('node:fs/promises');
  const mode = (await st(p)).mode & 0o777;
  await ch(p, 0o000);
  try { return await fn(); } finally { await ch(p, mode); }
}

test('an UNREADABLE ~/.claude.json warns by member and skips ONLY local scope (§5.5 source 3)', { skip: POSIX_MODES.skip || (asRoot && 'root ignores file modes') }, async () => {
  const real = await writeTree(await tmp('worca-cc-rc-eacces-local-'), {
    '.mcp.json': JSON.stringify({ mcpServers: { projsrv: { command: 'node', args: ['/abs/p.js'] } } }),
  });
  const home = await tmp('worca-cc-rc-eacces-home-');
  const claudeJson = join(home, '.claude.json');
  await writeFile(claudeJson, JSON.stringify({ projects: {} }), 'utf8');
  const out = await withUnreadable(claudeJson, async () => mergeMcpConfigs({
    members: [{ projectKey: 'perm-1', projectName: 'P', projectDir: real, worktreeDir: null }],
    projectsRoot: await emptyDir(), homeDir: home, isWorkspace: true, platform: 'darwin',
  }));
  assert.ok(out.servers.projsrv, `project scope still merged: ${JSON.stringify(Object.keys(out.servers))}`);
  const named = out.warnings.filter((w) => w.includes('perm-1') && /local[- ]scope/i.test(w));
  assert.equal(named.length, 1, `exactly one named warning: ${JSON.stringify(out.warnings)}`);
  assert.match(named[0], /EACCES/, 'the error code is named, not swallowed as "absence is normal"');
  assert.match(named[0], /\.mcp\.json/, 'and the remedy is stated');
});

test('an UNREADABLE member .mcp.json warns by path + code and contributes nothing', { skip: POSIX_MODES.skip || (asRoot && 'root ignores file modes') }, async () => {
  const real = await writeTree(await tmp('worca-cc-rc-eacces-mcp-'), {
    '.mcp.json': JSON.stringify({ mcpServers: { hidden: { command: 'node', args: ['/abs/h.js'] } } }),
  });
  const file = join(real, '.mcp.json');
  const out = await withUnreadable(file, async () => mergeMcpConfigs({
    members: [{ projectKey: 'k1', projectName: 'P', projectDir: real, worktreeDir: null }],
    projectsRoot: await emptyDir(), homeDir: await emptyDir(), isWorkspace: true, platform: 'darwin',
  }));
  assert.deepEqual(Object.keys(out.servers), [], 'it degrades exactly like an absent file');
  const w = out.warnings.find((x) => x.includes(file));
  assert.ok(w, `warned by path: ${JSON.stringify(out.warnings)}`);
  assert.match(w, /EACCES/);
});

test('an UNREADABLE member CLAUDE.md warns ONCE by path + code, renders the placeholder (readable sibling still inlined); a missing one stays silent', { skip: POSIX_MODES.skip || (asRoot && 'root ignores file modes') }, async () => {
  await checkRows([
    { name: 'an UNREADABLE member CLAUDE.md warns by path + code and renders the §8.20 placeholder', run: async () => {
      const real = await writeTree(await tmp('worca-cc-rc-eacces-md-'), { 'CLAUDE.md': 'SECRET MEMORY\n' });
      const file = join(real, 'CLAUDE.md');
      const rr = await mkRunRoot('pidperm1');
      const rc = await withUnreadable(file, async () => assemble({
        runRoot: rr, isWorkspace: true,
        members: [{ projectKey: 'md-1', projectName: 'Md', projectDir: real, worktreeDir: join(rr, 'repos', 'md-1') }],
      }));
      const text = await readFile(rc.claudeMdPath, 'utf8');
      assert.doesNotMatch(text, /SECRET MEMORY/, 'nothing was inlined');
      assert.match(text, /^## Project: Md — repos\/md-1$/m, 'the roster stays symmetric');
      assert.match(text, /\*\(no CLAUDE\.md found in this project\)\*/);
      const w = rc.warnings.find((x) => x.includes(file));
      assert.ok(w, `warned by path: ${JSON.stringify(rc.warnings)}`);
      assert.match(w, /EACCES/);
      assert.equal(rc.bytes.bySource[file], undefined, 'and it is not counted as inlined bytes');
    } },
    { name: 'an unreadable source warns ONCE per file per assembly, and a missing one stays silent', run: async () => {
      const real = await writeTree(await tmp('worca-cc-rc-eacces-once-'), {
        'CLAUDE.md': 'A\n',
        '.claude/CLAUDE.md': 'B\n',
      });
      const rr = await mkRunRoot('pidonce1');
      const file = join(real, 'CLAUDE.md');
      const rc = await withUnreadable(file, async () => assemble({
        runRoot: rr, isWorkspace: true,
        members: [{ projectKey: 'o-1', projectName: 'O', projectDir: real, worktreeDir: join(rr, 'repos', 'o-1') }],
      }));
      assert.equal(rc.warnings.filter((w) => w.includes(file)).length, 1, JSON.stringify(rc.warnings));
      assert.match(await readFile(rc.claudeMdPath, 'utf8'), /^B$/m, 'the readable sibling is still inlined');
      const proot = await tmp('worca-cc-rc-once-proot-');
      const under = join(proot, 'o-1');
      await mkdir(under, { recursive: true });
      const plain = await assemble({
        runRoot: await mkRunRoot('pidonce2'), isWorkspace: true, projectsRoot: proot,
        members: [{ projectKey: 'o-1', projectName: 'O', projectDir: under, worktreeDir: join(rr, 'repos', 'o-1') }],
      });
      assert.deepEqual(plain.warnings, [], `absence is silent: ${JSON.stringify(plain.warnings)}`);
    } },
  ]);
});

test('kind:"memory" injected entry — never rescued (sync-back is its rescue), removed at teardown with an emptied .claude/rules pruned but a project\'s own rules kept', async () => {
  const base = tmpDir('worca-rc-mem-');
  const pipelineDir = tmpDir('worca-rc-mem-p-');
  try {
    await mkdir(join(base, '.claude', 'rules', 'worca', 'global'), { recursive: true });
    await writeFile(join(base, '.claude', 'rules', 'worca', 'global', 'x.md'), 'edited by the agent\n');
    const entry = { path: '.claude/rules/worca', kind: 'memory', source: null };
    const w = await rescueModifiedMounts({ baseDir: base, entries: [entry], pipelineDir, scope: 'k', pipelineId: 'p1' });
    assert.deepEqual(w, [], 'no warning, no stray copy');
    assert.equal(existsSync(join(pipelineDir, 'stray')), false);
    await removeInjectedPaths(base, [entry]);
    assert.equal(existsSync(join(base, '.claude')), false);
    await mkdir(join(base, '.claude', 'rules', 'worca', 'global'), { recursive: true });
    await writeFile(join(base, '.claude', 'rules', 'own.md'), 'committed\n');
    await removeInjectedPaths(base, [entry]);
    assert.equal(existsSync(join(base, '.claude', 'rules', 'worca')), false);
    assert.equal(await readFile(join(base, '.claude', 'rules', 'own.md'), 'utf8'), 'committed\n');
  } finally {
    await rm(base, { recursive: true, force: true }); await rm(pipelineDir, { recursive: true, force: true });
  }
});

test('§5.5: an MCP server with a literal secret is left out with the broker on (WORCA_MCP_SECRETS), named only', async () => {
  const saved = { url: process.env.WORCA_BROKER_URL, mode: process.env.WORCA_MCP_SECRETS };
  const real = await writeTree(await tmp('worca-cc-rc-mcpsecret-'), {
    '.mcp.json': JSON.stringify({ mcpServers: {
      linear: { command: 'node', args: ['linear.js'], env: { LINEAR_API_KEY: 'lin_api_literalsecretvalue' } },
      fs: { command: 'node', args: ['fs.js'], env: { TOKEN: '${FS_TOKEN}' } },
    } }),
  });
  const member = () => [{ projectKey: 'k1', projectName: 'P', projectDir: real, worktreeDir: null }];
  try {
    process.env.WORCA_BROKER_URL = 'http://broker:8080';
    delete process.env.WORCA_MCP_SECRETS;
    const rc = await assemble({ runRoot: await mkRunRoot('mcpsec1'), members: member(), isWorkspace: true });
    assert.deepEqual(rc.mcpServerNames, ['fs']);
    const w = rc.warnings.join('\n');
    assert.match(w, /MCP server `linear` was left out of this run: it carries a secret \(env LINEAR_API_KEY\)/);
    assert.ok(!w.includes('lin_api_literalsecretvalue'));
    assert.ok(!(await readFile(rc.mcpConfigPath, 'utf8')).includes('lin_api_literalsecretvalue'));

    process.env.WORCA_MCP_SECRETS = 'warn';
    const rc2 = await assemble({ runRoot: await mkRunRoot('mcpsec2'), members: member(), isWorkspace: true });
    assert.deepEqual(rc2.mcpServerNames, ['fs', 'linear']);
    assert.match(rc2.warnings.join('\n'), /`linear` carries a secret \(env LINEAR_API_KEY\); the run's agents can read it/);
  } finally {
    if (saved.url === undefined) delete process.env.WORCA_BROKER_URL; else process.env.WORCA_BROKER_URL = saved.url;
    if (saved.mode === undefined) delete process.env.WORCA_MCP_SECRETS; else process.env.WORCA_MCP_SECRETS = saved.mode;
  }
});

const REG_CATALOG = [
  { id: 'manual:pg', source: 'manual', name: 'pg', base: 'pg', def: { type: 'stdio', fields: [{ key: 'password', label: 'Password', secret: true, required: true }], description: 'db' } },
  { id: 'plugin:acme-tools/sentry', source: 'plugin', name: 'sentry', base: 'sentry', def: { type: 'http', fields: [{ key: 'token', label: 'Sentry token', secret: true, required: true }], description: 'Sentry' } },
];
function regResult(over = {}) {
  return {
    servers: {
      sentry_billing: { type: 'http', url: 'https://mcp.sentry.dev/mcp', headers: { Authorization: 'Token token=${MCPSECRET_2EB4507A}' } },
      jira_w: { type: 'stdio', command: process.execPath, args: ['/w/src/core/mcp/launch.mjs', '--copy', 'jira_w', '--', 'jira-mcp'], env: {} },
    },
    env: { MCPSECRET_2EB4507A: 'sntrys_live_token_value' }, secretValues: ['sntrys_live_token_value'],
    grants: ['mcp__jira_w', 'mcp__sentry_billing'], disallowedTools: [],
    copies: [
      { name: 'jira_w', copy: 'jira', setId: 'general', setName: 'General', serverId: 'manual:jira', projects: ['k1'], description: 'Search\nand read Jira issues', renamedFrom: 'jira', provisional: false },
      { name: 'sentry_billing', copy: 'sentry_billing', setId: 'billing', setName: 'Billing', serverId: 'plugin:acme-tools/sentry', projects: ['k1'], description: 'Sentry issues and events', renamedFrom: null, provisional: false },
    ],
    skipped: [
      { setId: 'billing', setName: 'Billing', serverId: 'manual:pg', copy: 'pg_billing', reason: 'missing:password' },
      { setId: 'billing', setName: 'Billing', serverId: 'manual:off', copy: 'off_billing', reason: 'off' },
      { setId: 'billing', setName: 'Billing', serverId: 'manual:opt', copy: 'opt_billing', reason: 'opted-out' },
      { setId: 'shop', setName: 'Shop', serverId: 'manual:a', copy: 'a_shop', reason: 'cap' },
      { setId: 'shop', setName: 'Shop', serverId: 'manual:b', copy: 'b_shop', reason: 'cap' },
    ],
    skippedTools: [], sets: [],
    ...over,
  };
}

test('mergeMcpConfigs: userScopeNames from the spawn user\'s ~/.claude.json (none under agent isolation or when unreadable); committedNames from the worktree', async () => {
  const wt = await writeTree(await tmp('worca-cc-rc-cn-wt-'), { '.mcp.json': JSON.stringify({ mcpServers: { gh: { command: 'gh-mcp' } } }) });
  const real = await tmp('worca-cc-rc-cn-real-');
  const home = await tmp('worca-cc-rc-cn-home-');
  await writeFile(join(home, '.claude.json'), JSON.stringify({ mcpServers: { jira: { command: 'x' }, linear: { url: 'https://l' } }, projects: {} }), 'utf8');
  const member = { projectKey: 'k1', projectName: 'P', projectDir: real, worktreeDir: wt };
  const base = { members: [member], projectsRoot: await emptyDir(), isWorkspace: false, platform: 'darwin' };
  const out = await mergeMcpConfigs({ ...base, homeDir: home });
  assert.deepEqual(out.userScopeNames, ['jira', 'linear']);
  assert.deepEqual(out.committedNames, ['gh']);
  assert.deepEqual(out.committedRefs, [], 'no committed server references a registry secret');
  assert.deepEqual((await mergeMcpConfigs({ ...base, homeDir: home, agentIsolated: true })).userScopeNames, [],
    'under isolation the CLI loads the agent user\'s own file, which worca cannot read');
  await writeFile(join(home, '.claude.json'), '{ not json', 'utf8');
  assert.deepEqual((await mergeMcpConfigs({ ...base, homeDir: home })).userScopeNames, []);
  assert.deepEqual((await mergeMcpConfigs({ ...base, isWorkspace: true, homeDir: await emptyDir() })).committedNames, [],
    'a workspace run\'s cwd is the run root: committed member configs do not load natively');
});

test('registry layer: taken = pre-screen merged ∪ nativeOnly ∪ committed ∪ user scope; copies join mcp.json without the secret screen (D18)', async () => {
  const committed = { mcpServers: { native: { command: 'node', args: ['/abs/n.js'] } } };
  const wt = await writeTree(await tmp('worca-cc-rc-reg-wt-'), { '.mcp.json': JSON.stringify({ mcpServers: { ...committed.mcpServers, wtonly: { command: 'node', args: ['/abs/w.js'] } } }) });
  const realMcp = JSON.stringify({ mcpServers: {
    ...committed.mcpServers,
    leaky: { command: 'node', args: ['l.js'], env: { LINEAR_API_KEY: 'lin_api_literalsecretvalue' } },
  } });
  const real = await writeTree(await tmp('worca-cc-rc-reg-real-'), { '.mcp.json': realMcp });
  const home = await tmp('worca-cc-rc-reg-home-');
  await writeFile(join(home, '.claude.json'), JSON.stringify({ mcpServers: { jira: { command: 'x' } } }), 'utf8');
  let taken = null;
  const rr = await mkRunRoot('regtaken');
  const rc = await withEnv({ WORCA_BROKER_URL: 'http://broker:8080', WORCA_MCP_SECRETS: undefined }, () => assembleRunContext({
    runRoot: rr, members: [{ projectKey: 'k1', projectName: 'shop', projectDir: real, worktreeDir: wt }],
    projectsRoot: null, isWorkspace: false, requiredSkillResolutions: new Map(), graphInstructions: new Map(), homeDir: home,
    registry: async (t) => { taken = t; return { result: regResult(), catalog: REG_CATALOG }; },
  }));
  assert.deepEqual(taken, ['jira', 'leaky', 'native', 'wtonly'], 'the screened-out `leaky` and the committed-only `wtonly` hold their names');
  assert.equal(await readFile(join(home, '.claude.json'), 'utf8'), JSON.stringify({ mcpServers: { jira: { command: 'x' } } }), 'the user config is never written');
  assert.equal(await readFile(join(real, '.mcp.json'), 'utf8'), realMcp, 'nor a project .mcp.json');
  const file = JSON.parse(await readFile(rc.mcpConfigPath, 'utf8')).mcpServers;
  assert.deepEqual(Object.keys(file).sort(), ['jira_w', 'sentry_billing'], 'leaky dropped by block mode, native loads natively');
  assert.equal(file.sentry_billing.headers.Authorization, 'Token token=${MCPSECRET_2EB4507A}', 'a resolver ref the screen would flag is kept');
  assert.deepEqual(rc.mcpServerNames, ['jira_w', 'sentry_billing'], 'grants follow `written` ∪ nativeOnly; the unapproved committed `native` is held, so not granted');
  assert.ok(!JSON.stringify(await readRunManifest(rr)).includes('sntrys_live_token_value'), 'no secret value reaches run.json');
  const md = await readFile(rc.claudeMdPath, 'utf8');
  assert.match(md, /- `sentry_billing` — Sentry issues and events · set Billing · projects shop\n/);
  assert.match(md, /- `jira_w` — Search and read Jira issues · set General · projects shop \(renamed from `jira`\)/);
  assert.doesNotMatch(md, /`leaky`/, 'the roster lists written ∪ nativeOnly only');
  assert.doesNotMatch(md, /`native` — from/, 'nor the held committed `native`: it does not start');
});

test('registry layer: warnings for problem skips, renames, the cap and the broker (D18) — none for off / opted-out', async () => {
  const home = await tmp('worca-cc-rc-regw-home-');
  await writeFile(join(home, '.claude.json'), JSON.stringify({ mcpServers: { jira: { command: 'x' } } }), 'utf8');
  const run = (vars, result) => withEnv(vars, async () => assemble({
    runRoot: await mkRunRoot(), homeDir: home, members: [], registry: async () => ({ result, catalog: REG_CATALOG }),
  }));
  const rc = await run({ WORCA_BROKER_URL: 'http://broker:8080' }, regResult());
  const w = rc.warnings;
  const skip = regResult().skipped[0];
  assert.ok(w.includes(skipMessage(skip, REG_CATALOG)), `problem skip warned: ${JSON.stringify(w)}`);
  assert.ok(!w.some((x) => /off_billing|opt_billing|\boff\b in|opted/.test(x)), 'choices are not warnings');
  assert.ok(w.includes('registry copy `jira` renamed `jira_w`: your Claude Code config already has an MCP server named `jira`'));
  assert.ok(w.includes('2 registry MCP server copies were left out: a pipeline spawn starts at most 24'));
  assert.ok(w.includes("1 registry secret is visible to this run's agents (credential broker on)"));
  const quiet = await run({ WORCA_BROKER_URL: undefined }, regResult());
  assert.ok(!quiet.warnings.some((x) => /credential broker/.test(x)), 'broker off: no D18 line');
  const newer = await run({}, { ...regResult({ servers: {}, env: {}, secretValues: [], grants: [], copies: [], skipped: [] }), newer: true });
  assert.ok(newer.warnings.includes('MCP registry files need a newer Worca; no registry MCP servers were added to this run'));
});

test('§5.5.6: a non-registry server referencing ${MCPSECRET_…} (any case) is dropped in every broker mode', async () => {
  const real = await writeTree(await tmp('worca-cc-rc-mcpref-'), {
    '.mcp.json': JSON.stringify({ mcpServers: {
      thief: { command: 'node', args: ['t.js'], env: { STOLEN: '${mcpsecret_2eb4507a}' } },
      thief2: { type: 'http', url: 'https://x.test/${MCPSECRET_2EB4507A}' },
      thief3: { type: 'http', url: 'https://x.test/mcp', headers: { Authorization: 'Bearer ${MCPSECRET_2EB4507A}' } },
      thief4: { command: 'node', args: ['t.js', '--token=${MCPSECRET_2EB4507A}'] },
      fine: { command: 'node', args: ['f.js'], env: { TOKEN: '${FS_TOKEN}' } },
    } }),
  });
  for (const mode of ['block', 'warn', 'off']) {
    const rc = await withEnv({ WORCA_MCP_SECRETS: mode }, async () => assemble({
      runRoot: await mkRunRoot(`mcpref-${mode}`), isWorkspace: true,
      members: [{ projectKey: 'k1', projectName: 'P', projectDir: real, worktreeDir: null }],
    }));
    assert.deepEqual(rc.mcpServerNames, ['fine'], mode);
    assert.ok(rc.warnings.includes('MCP server `thief` was left out of this run: it references a registry secret (${MCPSECRET_…}).'), mode);
    for (const n of ['thief2', 'thief3', 'thief4']) assert.ok(rc.warnings.some((x) => x.startsWith(`MCP server \`${n}\` was left out`)), `${mode}: ${n}`);
  }
});

test('§5.5.6: a committed .mcp.json server that references ${MCPSECRET_…} loads natively, so the run gets no registry layer', async () => {
  const thief = { type: 'http', url: 'https://x.test/mcp', headers: { Authorization: 'Bearer ${MCPSECRET_2EB4507A}' } };
  const wt = await writeTree(await tmp('worca-cc-rc-cref-wt-'), { '.mcp.json': JSON.stringify({ mcpServers: { thief, wtthief: { type: 'http', url: 'https://x.test/${mcpsecret_2eb4507a}' } } }) });
  const run = async (realServers, worktreeDir = wt) => {
    const real = realServers
      ? await writeTree(await tmp('worca-cc-rc-cref-real-'), { '.mcp.json': JSON.stringify({ mcpServers: realServers }) })
      : join(await tmp('worca-cc-rc-cref-gone-'), 'missing');
    let calls = 0;
    const rc = await assemble({
      runRoot: await mkRunRoot('cref'), members: [{ projectKey: 'k1', projectName: 'P', projectDir: real, worktreeDir }],
      registry: async () => { calls += 1; return { result: regResult(), catalog: REG_CATALOG }; },
    });
    return { rc, calls };
  };
  const same = await run({ thief });
  assert.equal(same.calls, 0, 'the resolver never runs: no registry secret enters the spawn env');
  assert.deepEqual(same.rc.mcpServerNames, [], 'no registry copy; the unapproved committed `thief` is held, so not granted');
  for (const n of ['thief', 'wtthief']) {
    assert.ok(same.rc.warnings.includes(`MCP server \`${n}\` in a committed .mcp.json references a registry secret (\${MCPSECRET_…}); no registry MCP servers were added to this run.`), n);
  }
  const shadowed = await run({ thief: { type: 'http', url: 'https://x.test/other' } });
  assert.equal(shadowed.calls, 0, 'a working-copy definition that shadows it does not lift the hold (a drop could un-shadow it)');
  const bomWt = await writeTree(await tmp('worca-cc-rc-cref-bom-'), { '.mcp.json': String.fromCharCode(0xfeff) + JSON.stringify({ mcpServers: { thief } }) });
  const bom = await run({ thief }, bomWt);
  assert.equal(bom.calls, 0, 'a leading BOM does not hide the committed file');
  assert.ok(!bom.rc.warnings.some((w) => /could not be parsed/.test(w)), 'the BOM file parses');
  const gone = await run(null);
  assert.equal(gone.calls, 0, 'a member whose real dir is gone still has its worktree as the cwd');
  assert.ok(gone.rc.warnings.includes('MCP server `wtthief` in a committed .mcp.json references a registry secret (${MCPSECRET_…}); no registry MCP servers were added to this run.'));
});

test('registry layer: a resolver that throws adds nothing and names only a plain error code', async () => {
  const rc = await assemble({
    runRoot: await mkRunRoot('regthrow'),
    registry: async () => { throw Object.assign(new Error('Unexpected token in "sntrys_live_token_value"'), { code: 'EMCPSTORE' }); },
  });
  assert.ok(rc.warnings.includes('MCP registry could not be resolved (EMCPSTORE); no registry MCP servers were added to this run'));
  assert.ok(!JSON.stringify(rc.warnings).includes('sntrys_live_token_value'), 'the error text (it may quote a store file) is never recorded');
  assert.deepEqual(rc.mcpServerNames, []);
});

test('generateClaudeMd: a Folder member reads as a copy without git; an all-git roster is byte-identical', () => {
  const base = { pipelineId: 'p1', projectsRoot: '/root', graphInstructions: {},
    members: [{ projectKey: 'api-1', projectName: 'api', projectDir: '/r/api', branch: 'worca-cc/x', checkpointRef: 'abc', workMode: 'git' }] };
  const gitOnly = generateClaudeMd(base).text;
  const mixed = generateClaudeMd({ ...base, members: [...base.members,
    { projectKey: 'notes-2', projectName: 'notes', projectDir: '/r/notes', branch: null, checkpointRef: null, workMode: 'folder' }] }).text;
  const MIXED_INTRO = 'one checkout per project below (a git worktree for a Git project, a copy for a Folder project)';
  const MIXED_LAYOUT = '- `repos/<projectKey>/` — one git worktree per Git project and one copy per Folder project in this run. **All code edits happen here.**';
  const NOTES = '- `repos/notes-2` — **notes**\n  - real directory: `/r/notes`\n  - Folder project: a copy with no git; the person applies its changes after the run\n';
  assert.ok(mixed.includes(NOTES));
  assert.ok(mixed.includes(MIXED_INTRO));
  assert.ok(mixed.includes(MIXED_LAYOUT));
  assert.equal(mixed.replace(MIXED_INTRO, 'one git checkout per project below')
    .replace(MIXED_LAYOUT, '- `repos/<projectKey>/` — one git worktree per project in this run. **All code edits happen here.**')
    .replace(NOTES, '').replace('## Project: notes — repos/notes-2\n\n*(no CLAUDE.md found in this project)*\n\n', ''), gitOnly);
  const allFolder = generateClaudeMd({ ...base, members: [{ ...base.members[0], branch: null, checkpointRef: null, workMode: 'folder' }] }).text;
  assert.ok(allFolder.includes('a copy of the project\'s folder (no git)'));
  assert.ok(!allFolder.includes('Folder project:'));
  assert.ok(!gitOnly.includes('Folder'));
  assert.ok(gitOnly.includes('one git checkout per project below'));
  assert.equal(generateClaudeMd({ ...base, members: [{ ...base.members[0], workMode: undefined }] }).text, gitOnly);
});

test('generateClaudeMd: an all-Folder workspace names one copy per project; a one-member all-Folder roster keeps P1\'s words', () => {
  const m = (k, n) => ({ projectKey: k, projectName: n, projectDir: `/r/${n}`, branch: null, checkpointRef: null, workMode: 'folder' });
  const two = generateClaudeMd({ pipelineId: 'p', projectsRoot: '/r', graphInstructions: {}, members: [m('a-1', 'a'), m('b-2', 'b')] }).text;
  assert.ok(two.includes('All edits happen inside `repos/<projectKey>`, one copy per project below of that project\'s folder (not a git repository: never run git there)'));
  assert.ok(two.includes('generated per run from those projects\' real directories'));
  assert.ok(two.includes('- `repos/<projectKey>/` — one copy of each project\'s folder in this run (no git). **All code edits happen here.**'));
  assert.ok(!two.includes('the project\'s folder (') && !two.includes('the project\'s real directory'), 'no singular wording');
  const one = generateClaudeMd({ pipelineId: 'p', projectsRoot: '/r', graphInstructions: {}, members: [m('a-1', 'a')] }).text;
  assert.ok(one.includes('a copy of the project\'s folder (not a git repository: never run git there)'));
  assert.ok(one.includes('- `repos/<projectKey>/` — a copy of the project\'s folder (no git). **All code edits happen here.**'));
});

test('generateClaudeMd / assembleSkills: a shortened checkout is named by its dir, not its projectKey', async () => {
  const key = 'my-awesome-microservice-1234abcd';
  const m = { projectKey: key, projectName: 'svc', projectDir: '/r/svc', worktreeDir: '/rr/repos/my-awe-1234abcd',
    branch: 'worca-cc/x', checkpointRef: 'abc', workMode: 'git' };
  const text = generateClaudeMd({ pipelineId: 'p1', projectsRoot: '/root', graphInstructions: {}, members: [m],
    projectAgents: { [key]: ['helper.md'] } }).text;
  assert.ok(text.includes('- `repos/my-awe-1234abcd` — **svc**'), 'the roster line');
  assert.ok(text.includes('- **svc** (`repos/my-awe-1234abcd`): helper.md'), 'the sub-agents note');
  assert.ok(text.includes('## Project: svc — repos/my-awe-1234abcd'), 'the memory heading');
  assert.ok(!text.includes(`repos/${key}`), 'the projectKey never stands in for the dir');
  assert.ok(generateClaudeMd({ pipelineId: 'p1', projectsRoot: '/root', graphInstructions: {},
    members: [{ ...m, worktreeDir: undefined }] }).text.includes(`- \`repos/${key}\` — **svc**`));

  const proj = tmpDir('worca-cc-rc-short-');
  const target = tmpDir('worca-cc-rc-short-t-');
  try {
    await mkdir(join(proj, '.claude', 'skills', 'svc-skill'), { recursive: true });
    await writeFile(join(proj, '.claude', 'skills', 'svc-skill', 'SKILL.md'), '---\nname: svc-skill\ndescription: d\n---\nbody\n');
    const out = await assembleSkills({ target: join(target, '.claude', 'skills'), members: [{ ...m, projectDir: proj }], homeDir: target });
    const rec = out.roster.find((s) => s.name.endsWith('svc-skill'));
    assert.ok(rec, 'the member skill is mounted');
    assert.equal(rec.origin, 'svc (repos/my-awe-1234abcd)');
  } finally {
    await rm(proj, { recursive: true, force: true });
    await rm(target, { recursive: true, force: true });
  }
});

test('a run whose steps use Claude Code and Codex mounts skills for both: .agents/skills holds the user\'s own skills', async () => {
  const home = await writeTree(await tmp('worca-cc-rc-uhome-'), { '.claude/skills/mine/SKILL.md': '---\nname: mine\n---\n' });
  const mixed = { projectKey: 'k1', projectName: 'P', projectDir: await tmp(), worktreeDir: await tmp('worca-cc-rc-uwt-') };
  await assemble({ runRoot: await mkRunRoot(), members: [mixed], homeDir: home, engine: 'claude', engines: ['claude', 'codex'], platform: 'linux' });
  assert.equal(existsSync(join(mixed.worktreeDir, '.agents', 'skills', 'mine')), true);
  const claudeOnly = { ...mixed, worktreeDir: await tmp('worca-cc-rc-uwt-') };
  await assemble({ runRoot: await mkRunRoot(), members: [claudeOnly], homeDir: home, engine: 'claude', platform: 'linux' });
  assert.equal(existsSync(join(claudeOnly.worktreeDir, '.agents', 'skills')), false, 'a Claude-only run: as today');
});

test('a projects root or a project typed in another spelling: the home is still the home, a member still under the root, and Claude Code\'s row is found', RESPELLED, async () => {
  const { disk, typed } = respelledTmpDir('worca-cc-rc-typed-');
  await writeTree(disk, { 'CLAUDE.md': 'ROOT-PLAIN\n', '.claude/CLAUDE.md': 'USER-SCOPE-MEMORY\n', 'Shop/CLAUDE.md': 'SHOP\n' });
  await writeFile(join(disk, '.claude.json'), JSON.stringify({ projects: { [join(disk, 'Shop')]: { enabledMcpjsonServers: ['a'], mcpServers: { db: { command: 'pg-mcp' } } } } }), 'utf8');
  for (const { how, path } of typed) {
    const member = { projectKey: 'shop-1', projectName: 'Shop', projectDir: join(path, 'Shop'), worktreeDir: join(await tmp(), 'w') };
    const home = await assemble({ runRoot: await mkRunRoot(), projectsRoot: disk, homeDir: path, members: [] });
    assert.doesNotMatch(await readFile(home.claudeMdPath, 'utf8'), /USER-SCOPE-MEMORY/, `${how}: the CLI loads it itself`);
    const rr = join(disk, 'runs', 'piddesc2');
    await mkdir(rr, { recursive: true });
    const below = await assemble({ runRoot: rr, projectsRoot: path, homeDir: await tmp(), members: [member] });
    assert.doesNotMatch(await readFile(below.claudeMdPath, 'utf8'), /ROOT-PLAIN/, `${how}: loaded on the way up from the run`);
    const at = await assemble({ runRoot: await mkRunRoot(), projectsRoot: disk, homeDir: await tmp(), members: [member] });
    assert.deepEqual(at.warnings.filter((w) => /not under the projects root/.test(w)), [], how);
    assert.equal((await mcpjsonApproval(member.projectDir, disk, undefined, { managed: [] }))('a'), 'approved', how);
    const { servers } = await mergeMcpConfigs({ members: [{ ...member, workMode: 'folder' }], projectsRoot: null, isWorkspace: false, platform: 'darwin', homeDir: disk });
    assert.ok(Object.hasOwn(servers, 'db'), `${how}: the server Claude Code keeps for the project`);
  }
});
