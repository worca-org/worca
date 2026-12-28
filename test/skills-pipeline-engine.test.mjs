import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync, existsSync, mkdirSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { checkRows } from './helpers/rows.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { scratchGitDir as gitDir } from './helpers/skill-sets.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { readPipelineForResume } from '../src/core/artifacts.mjs';
import { projectKey } from '../src/core/store.mjs';

useTempHome(after);

const WIN_SYMLINK = { skip: process.platform === 'win32' };
const AGENTS = join('.agents', 'skills');

const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'core.quotePath=false', ...args], { encoding: 'utf8' });
const skillText = (name, body = 'ours') => `---\nname: ${name}\ndescription: d\n---\n${body}\n`;
function shipsSkills(skills, { local, link = null }) {
  const dir = gitDir('skills-own');
  const put = (at, name) => { mkdirSync(join(dir, at), { recursive: true }); writeFileSync(join(dir, at, 'SKILL.md'), skillText(name)); };
  for (const at of skills) put(at, at.split('/').pop());
  if (link) { mkdirSync(join(dir, '.claude'), { recursive: true }); symlinkSync(link, join(dir, '.claude', 'skills')); }
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'skills');
  put(local, 'local');
  return dir;
}

test('a finished run keeps the project\'s own skills in its commit, wherever a link leads worca\'s mounts to', WIN_SYMLINK, async () => {
  const finished = async (dir, engine, act, { pause = false } = {}) => {
    let acted = false; let mounted = null; let hang = pause;
    const step = (orch) => async (ctx) => {
      const wt = orch().workDirs.get(projectKey(dir));
      mounted ??= existsSync(join(wt, '.claude', 'skills', 'local')) || existsSync(join(wt, AGENTS, 'local'));
      if (!acted) { acted = true; act(wt); writeFileSync(join(wt, 'work.txt'), 'the work\n'); }
      if (!hang) return { status: 'ok', summary: 'ok', issues: [], review: { issues: [] } };
      hang = false;
      queueMicrotask(() => orch().pause());
      return new Promise((_r, rej) => { ctx.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true }); });
    };
    const make = (opts) => { let o = null; const run = step(() => o); o = createOrchestrator({ projectDir: dir, prompt: 'x', auto: true, guardrailsId: 'permissive', claude: { mock: true, engine }, runners: { producer: run, verifier: run }, ...opts }); return o; };
    let orch = make({});
    if (pause) {
      assert.equal((await orch.run()).status, 'paused');
      orch = make({ resume: readPipelineForResume(orch.state.id) });
      assert.equal((await orch.resume()).status, 'done');
    } else assert.equal((await orch.run()).status, 'done');
    assert.ok(mounted, 'worca mounted the skill the project does not commit');
    const { branch } = orch.getState();
    assert.ok(!branch.commitFailed && branch.commit, `the work is committed: ${JSON.stringify(branch.commitFailed ?? null)}`);
    return { files: git(dir, 'ls-tree', '-r', '--name-only', branch.feature).trim().split('\n'), kept: join(orch.pipeline.dir, 'stray'), read: (p) => git(dir, 'show', `${branch.feature}:${p}`) };
  };
  const relink = (wt) => { rmSync(join(wt, '.agents', 'skills'), { recursive: true }); symlinkSync('../.claude/skills', join(wt, '.agents', 'skills')); };
  const OWN = ['.claude/skills/own/SKILL.md', '.claude/skills/tool/SKILL.md'];
  await checkRows([
    { name: 'the project keeps them at its top and links .claude/skills there', run: async () => {
      const dir = shipsSkills(['own', 'tool', 'größe'], { local: 'local', link: '..' });
      const { files, read } = await finished(dir, 'claude', (wt) => writeFileSync(join(wt, 'tool', 'SKILL.md'), skillText('tool', 'the agent\'s edit')));
      assert.deepEqual(files, ['.claude/skills', 'größe/SKILL.md', 'own/SKILL.md', 'tool/SKILL.md', 'work.txt'].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))));
      assert.match(read('tool/SKILL.md'), /the agent's edit/);
    } },
    { name: 'on codex the agent links .agents/skills to them, and what it changes there is no change to a mount', run: async () => {
      const { files, read, kept } = await finished(shipsSkills(OWN.map((p) => p.slice(0, -9)), { local: '.claude/skills/local' }), 'codex', (wt) => {
        relink(wt);
        writeFileSync(join(wt, OWN[1]), skillText('tool', 'the agent\'s edit'));
      });
      assert.deepEqual(files, ['.agents/skills', ...OWN, 'work.txt']);
      assert.match(read(OWN[1]), /the agent's edit/);
      assert.ok(!existsSync(kept), 'no copy of it is kept beside the run');
    } },
    { name: 'the same, and the run is paused and resumed after it', run: async () => {
      const { files } = await finished(shipsSkills(OWN.map((p) => p.slice(0, -9)), { local: '.claude/skills/local' }), 'codex', relink, { pause: true });
      assert.deepEqual(files, ['.agents/skills', ...OWN, 'work.txt']);
    } },
    { name: 'the agent moves them to a shared folder and links both there', run: async () => {
      const { files } = await finished(shipsSkills(OWN.map((p) => p.slice(0, -9)), { local: '.claude/skills/local' }), 'codex', (wt) => {
        renameSync(join(wt, '.claude', 'skills'), join(wt, 'skills'));
        rmSync(join(wt, '.agents', 'skills'), { recursive: true });
        for (const at of ['.claude', '.agents']) symlinkSync('../skills', join(wt, at, 'skills'));
      });
      assert.deepEqual(files, ['.agents/skills', '.claude/skills', 'skills/own/SKILL.md', 'skills/tool/SKILL.md', 'work.txt']);
    } },
  ]);
});
