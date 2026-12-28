import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, rmSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { evaluateWrite } from '../src/core/design/write-guard.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const POSIX = { skip: process.platform === 'win32' ? 'symlinks are POSIX' : false };
const W = (file_path, tool_name = 'Write') => ({ tool_name, tool_input: { file_path } });
const same = (p) => p;
const o = { platform: 'linux', real: same, lstat: () => ({}) };
const NO = /^design write guard: /;
const WORK = '/h/design/d_0123456789ab/work';
const HERO = `${WORK}/sections/hero`; const ASKS = `${WORK}/.asks`;

test('builder dirs: inside passes for every write tool; everything else is refused', () => {
  for (const p of [`${HERO}/index.html`, `${HERO}/assets/a.svg`, `${HERO}/./style.css`, `${ASKS}/a_1f2e3d4c.json`]) assert.equal(evaluateWrite(W(p), [HERO, ASKS], o), null, p);
  for (const t of ['Edit', 'MultiEdit']) assert.equal(evaluateWrite(W(`${HERO}/a.html`, t), [HERO], o), null, t);
  assert.equal(evaluateWrite({ tool_name: 'NotebookEdit', tool_input: { notebook_path: `${HERO}/n.ipynb` } }, [HERO], o), null);
  for (const p of [`${WORK}/sections/hero-2/index.html`, `${WORK}/sections/pricing/index.html`, `${WORK}/tokens.css`, HERO, `${HERO}/../pricing/x`,
    'index.html', './index.html', '/etc/passwd', '', null, 7]) assert.match(evaluateWrite(W(p), [HERO, ASKS], o), NO, String(p));
  assert.match(evaluateWrite({ tool_name: 'NotebookEdit', tool_input: { notebook_path: '/etc/x.ipynb', file_path: `${HERO}/a` } }, [HERO], o), NO, 'every path field must pass');
  for (const t of ['Bash', 'Read', '', 'write']) assert.match(evaluateWrite(W(`${HERO}/a`, t), [HERO], o), NO, t);
  for (const bad of [null, 'x', {}, { tool_name: 'Write' }, { tool_name: 'Write', tool_input: {} }]) assert.match(evaluateWrite(bad, [HERO], o), NO);
  for (const dirs of [[], null, undefined, ['relative/a']]) assert.match(evaluateWrite(W(`${HERO}/a`), dirs, o), NO);
});

test('new files and links: a new file in new folders passes; a link out and a dangling link are refused', POSIX, () => {
  const d = realpathSync.native(tmpDir('dwg-'));
  const allowed = join(d, 'allowed'); const outside = join(d, 'outside');
  mkdirSync(allowed); mkdirSync(outside);
  symlinkSync(outside, join(allowed, 'out'));
  symlinkSync(join(outside, 'not-there'), join(allowed, 'dangling.html'));
  assert.equal(evaluateWrite(W(join(allowed, 'assets', 'icons', 'a.svg')), [allowed]), null);
  assert.equal(evaluateWrite(W(join(allowed, 'new.html')), [allowed]), null);
  assert.match(evaluateWrite(W(join(allowed, 'out', 'new.html')), [allowed]), NO);
  assert.match(evaluateWrite(W(join(allowed, 'out', 'deep', 'new.html')), [allowed]), NO);
  assert.match(evaluateWrite(W(join(allowed, 'dangling.html')), [allowed]), NO);
  assert.match(evaluateWrite(W(join(d, 'gone', 'a')), [join(d, 'gone')]), NO, 'an allowed dir that does not exist allows nothing');
  symlinkSync(allowed, join(outside, 'in'));
  assert.match(evaluateWrite(W(join(outside, 'in', 'a.html')), [allowed]), NO, 'a link outside that points into the dir: the path must be inside as written first');
  rmSync(d, { recursive: true, force: true });
});
