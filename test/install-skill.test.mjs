// test/install-skill.test.mjs
// tools/install.mjs rewrites the <WORCA_REPO> placeholder in the copied SKILL.md. The
// source once named the placeholder in its own prose, so the installed copy read
// "`/opt/.../@worca/app` below is the absolute path ... rewrites `/opt/.../@worca/app`".
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpDir } from './helpers/tmp.mjs';
import { COMMENT_RULE } from '../src/core/comment-rule.mjs';

const ROOT = resolve(fileURLToPath(import.meta.url), '..', '..');
const scratch = [];
after(() => Promise.all(scratch.map((d) => rm(d, { recursive: true, force: true }))));

function install() {
  const dir = tmpDir('worca-cc-skill-target-');
  scratch.push(dir);
  const r = spawnSync(process.execPath, [join(ROOT, 'tools', 'install.mjs'), dir], { encoding: 'utf8' });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  return join(dir, '.claude');
}

const installedSkill = () => readFileSync(join(install(), 'skills', 'worca', 'SKILL.md'), 'utf8');

test('installed SKILL.md has no leftover placeholder and never names the repo path twice in a line', () => {
  const md = installedSkill();
  assert.equal(md.includes('<WORCA_REPO>'), false, 'placeholder left in the installed copy');
  for (const line of md.split('\n')) {
    assert.ok(line.split(ROOT).length - 1 <= 1, `repo path appears twice in: ${line}`);
  }
  assert.ok(md.includes(`node ${ROOT}/src/cli/worca-cc.mjs`), 'the PATH fallback points at this install');
});

test('installed SKILL.md calls worca from PATH first', () => {
  const md = installedSkill();
  assert.match(md, /command -v worca/);
  assert.match(md, /^worca --project "\$PWD" --prompt "<args>"$/m);
  assert.match(md, /^worca --ui$/m);
  assert.match(md, /^worca --install "<targetDir>"$/m);
});

test('installed agents: one that edits code brings the rule on comments with it, the others are copied as they are', () => {
  const agents = join(install(), 'agents');
  const names = readdirSync(join(ROOT, 'agents')).filter((name) => name.endsWith('.md'));
  assert.deepEqual(readdirSync(agents).sort(), names.sort());
  const changed = names.filter((name) => readFileSync(join(agents, name), 'utf8') !== readFileSync(join(ROOT, 'agents', name), 'utf8'));
  assert.deepEqual(changed, ['worca-cc-implementer.md', 'worca-cc-test-writer.md']);
  for (const name of changed) assert.equal(readFileSync(join(agents, name), 'utf8').split(COMMENT_RULE).length, 2, name);
});
