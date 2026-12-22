import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve, dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isolatedHomeEnv, applyIsolatedHome } from '../src/core/isolated-home.mjs';
import { settingsFile } from '../src/core/settings.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('isolated-home', () => {
  test('isolatedHomeEnv: full mode sets the four variables', () => {
    assert.deepEqual(isolatedHomeEnv('/x/h'), { HOME: resolve('/x/h'), USERPROFILE: resolve('/x/h'), WORCA_HOME: resolve('/x/h'),
      WORCA_SETTINGS_FILE: join(resolve('/x/h'), '.worca-cc', 'settings.json') });
    assert.equal(isolatedHomeEnv('rel').HOME, resolve('rel'));
    assert.throws(() => isolatedHomeEnv('  '), TypeError);
    assert.throws(() => isolatedHomeEnv(undefined), TypeError);
  });

  test('isolatedHomeEnv: keepHome sets WORCA_HOME and the settings file only', () => {
    assert.deepEqual(isolatedHomeEnv('/x/h', { keepHome: true }),
      { WORCA_HOME: resolve('/x/h'), WORCA_SETTINGS_FILE: join(resolve('/x/h'), '.worca-cc', 'settings.json') });
  });

  test('applyIsolatedHome: restore puts back or deletes', () => {
    const env = { HOME: '/real' };
    const { restore } = applyIsolatedHome('/x/h', { env });
    assert.equal(env.HOME, resolve('/x/h'));
    assert.equal(env.WORCA_HOME, resolve('/x/h'));
    restore();
    assert.deepEqual(env, { HOME: '/real' });
  });

  test('settingsFile follows WORCA_SETTINGS_FILE', () => {
    const saved = process.env.WORCA_SETTINGS_FILE;
    const before = settingsFile();
    try {
      process.env.WORCA_SETTINGS_FILE = isolatedHomeEnv('/x/h', { keepHome: true }).WORCA_SETTINGS_FILE;
      assert.equal(settingsFile(), join(resolve('/x/h'), '.worca-cc', 'settings.json'));
      process.env.WORCA_SETTINGS_FILE = '  ';
      assert.equal(settingsFile(), before);
    } finally {
      if (saved === undefined) delete process.env.WORCA_SETTINGS_FILE; else process.env.WORCA_SETTINGS_FILE = saved;
    }
  });

  test('isolated-home imports only node:path', () => {
    const src = readFileSync(join(ROOT, 'src/core/isolated-home.mjs'), 'utf8');
    assert.deepEqual([...src.matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1]), ['node:path']);
  });
});

// ---- the source scan -------------------------------------------------------------------------------------------

const SETTER = /\bWORCA_HOME\s*(?:=(?!=)|:)/;
const HOME_SETTER = /(?<![\w.])(?:process\.env\.)?HOME\s*(?:=(?!=)|:)/;
const isComment = (l) => /^\s*(\/\/|\*)/.test(l);
const MESSAGE = (p) => `${p}: sets WORCA_HOME without HOME; use applyIsolatedHome() from src/core/isolated-home.mjs (npm scripts: node --import ./tools/isolated-home-preload.mjs)`;

function toolOffender(path, text) {
  const lines = text.split('\n').filter((l) => !isComment(l));
  if (!lines.some((l) => SETTER.test(l))) return null;
  if (lines.some((l) => /\b(?:applyIsolatedHome|isolatedHomeEnv)\b|isolated-home-preload/.test(l)) || lines.some((l) => HOME_SETTER.test(l))) return null;
  return MESSAGE(path);
}
function scriptOffender(name, text) {
  if (!SETTER.test(text)) return null;
  if (/isolated-home-preload/.test(text) || /(?<!\w)HOME=/.test(text)) return null;
  return MESSAGE(`package.json script ${name}`);
}
function walk(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? (n === 'node_modules' ? [] : walk(p)) : p.endsWith('.mjs') ? [p] : [];
  });
}

describe('source scan', () => {
  test('source scan: a tool setting WORCA_HOME without HOME is named', () => {
    assert.match(toolOffender('tools/x.mjs', 'process.env.WORCA_HOME = x;'), /tools\/x\.mjs: .*applyIsolatedHome/);
    assert.match(scriptOffender('s', 'WORCA_HOME=x node y'), /applyIsolatedHome/);
    assert.equal(toolOffender('t', 'applyIsolatedHome(h);\nprocess.env.WORCA_HOME = x;'), null);
    assert.equal(toolOffender('t', 'process.env.HOME = h;\nprocess.env.WORCA_HOME = h;'), null);
    assert.equal(toolOffender('t', 'if (process.env.WORCA_HOME === x) {}'), null);
    assert.equal(toolOffender('t', '// WORCA_HOME = x'), null);
    assert.equal(scriptOffender('s', 'HOME=h WORCA_HOME=h node y'), null);
    assert.equal(scriptOffender('s', 'WORCA_HOME=x node --import ./tools/isolated-home-preload.mjs y'), null);
  });

  test('source scan: no tool or npm script sets WORCA_HOME without isolation', () => {
    const offenders = walk(join(ROOT, 'tools')).map((f) => toolOffender(relative(ROOT, f).split(sep).join('/'), readFileSync(f, 'utf8'))).filter(Boolean);
    const scripts = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts;
    for (const [n, t] of Object.entries(scripts)) { const o = scriptOffender(n, t); if (o) offenders.push(o); }
    assert.deepEqual(offenders, [], offenders.join('\n'));
  });
});
