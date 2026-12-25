// test/json-file.test.mjs — reading JSON that may be missing, broken or of another shape (src/core/json-file.mjs), and the
// read that must not take a broken file for an empty one, because a write follows (src/core/json-store.mjs).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs, { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { patchFs } from './helpers/fs-gate.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { parseJsonOr, readJsonFile, readJsonFileSync } from '../src/core/json-file.mjs';
import { jsonFileProblem, readJsonToChange, rewriteJson } from '../src/core/json-store.mjs';
import { readPluginState, writePluginState } from '../src/core/plugin-config.mjs';
import { pluginDataDir } from '../src/core/plugins-lock.mjs';

useTempHome(after);

const BOM = String.fromCharCode(0xfeff);
const ELSE = Object.freeze({ else: true });

// [the text, what it holds, and which `accept` words let it through]
const TEXTS = [
  ['{"a":1}', { a: 1 }, ['any', 'value', 'object', 'record']],
  [`${BOM}{"a":1}`, { a: 1 }, ['any', 'value', 'object', 'record']],
  [' {"a":1}\n', { a: 1 }, ['any', 'value', 'object', 'record']],
  ['[1]', [1], ['any', 'value', 'object']],
  ['7', 7, ['any', 'value']],
  ['0', 0, ['any', 'value']],
  ['false', false, ['any', 'value']],
  ['""', '', ['any', 'value']],
  ['null', null, ['any']],
];
// Nothing to read, or no JSON: the fallback, whatever is accepted.
const NOTHING = ['', ' ', '{', '{"a":1}}', 'undefined', `${BOM}${BOM}{}`, null, undefined, 7, true, { a: 1 }, ['{}']];
const WORDS = ['any', 'value', 'object', 'record'];

test('parseJsonOr: the value when it is of the accepted shape, else the fallback', () => {
  for (const [text, value, accepts] of TEXTS) {
    for (const accept of WORDS) {
      assert.deepEqual(parseJsonOr(text, ELSE, { accept }), accepts.includes(accept) ? value : ELSE, `${JSON.stringify(text)} as ${accept}`);
    }
    assert.deepEqual(parseJsonOr(text, ELSE), value, `${JSON.stringify(text)}: any value without the option`);
  }
  for (const text of NOTHING) {
    for (const accept of WORDS) assert.equal(parseJsonOr(text, ELSE, { accept }), ELSE, `${String(text)} as ${accept}`);
    assert.equal(parseJsonOr(text, undefined), undefined, 'the fallback is the one given, undefined too');
  }
});

test('readJsonFile, sync and async: the same rule over a file, and a missing or unreadable one is the fallback', async () => {
  const dir = tmpDir('worca-json-file-');
  const file = join(dir, 'a.json');
  for (const [form, read] of [['sync', async (...a) => readJsonFileSync(...a)], ['async', readJsonFile]]) {
    for (const [text, value, accepts] of TEXTS) {
      writeFileSync(file, text);
      for (const accept of WORDS) assert.deepEqual(await read(file, ELSE, { accept }), accepts.includes(accept) ? value : ELSE, `${form}: ${JSON.stringify(text)} as ${accept}`);
    }
    writeFileSync(file, '{ half');
    assert.equal(await read(file, ELSE), ELSE, `${form}: broken`);
    writeFileSync(file, '');
    assert.equal(await read(file, ELSE), ELSE, `${form}: empty`);
    mkdirSync(join(dir, form));
    for (const gone of [join(dir, 'none.json'), join(dir, form), null, undefined, '']) {
      assert.equal(await read(gone, ELSE), ELSE, `${form}: ${gone}`);
    }
  }
});

test('a plugin file that holds no record is an empty one, and one an editor saved with a byte-order mark is read, so the next write keeps its keys', () => {
  writePluginState('bom', { seen: 1 });
  const file = join(pluginDataDir('bom'), 'state.json');
  const saved = readFileSync(file, 'utf8');
  for (const text of ['null', '[1]', '7', '{']) {
    writeFileSync(file, text);
    assert.deepEqual(readPluginState('bom'), {}, text);
  }
  writeFileSync(file, BOM + saved);
  assert.deepEqual(readPluginState('bom'), { seen: 1 });
  writePluginState('bom', { next: 2 });
  assert.deepEqual(readPluginState('bom'), { seen: 1, next: 2 });
});

const POSIX = process.platform !== 'win32';
const refusal = (what) => (err) => {
  assert.equal(err.name, 'UnreadableJsonError', err.stack);
  assert.deepEqual([err.code, err.status, err.expose], ['JSON_UNREADABLE', 409, true]);
  assert.match(err.message, what);
  assert.match(err.message, /does not write over it, so nothing in it is lost/);
  return true;
};

test('readJsonToChange: what the file holds, an empty object for none or a blank one, and a refusal for one that cannot be used', () => {
  const file = join(tmpDir('worca-json-store-'), 'a.json');
  assert.deepEqual(readJsonToChange(file), {});
  for (const [text, value] of [['', {}], [' \n', {}], [BOM, {}], ['{}', {}], ['{"a":[1]}\n', { a: [1] }], [`${BOM}{"a":1}`, { a: 1 }]]) {
    writeFileSync(file, text);
    assert.deepEqual(readJsonToChange(file), value, JSON.stringify(text));
    assert.equal(jsonFileProblem(file), null, JSON.stringify(text));
  }
  for (const text of ['{"a":1,}', '{"a":1', '{"a":1}}', '{a:1}', '// note\n{}', `${BOM}{"a":`, '\u0000\u0000', 'undefined']) {
    writeFileSync(file, text);
    assert.throws(() => readJsonToChange(file), refusal(/a\.json is not valid JSON/), JSON.stringify(text));
    assert.match(jsonFileProblem(file), /is not valid JSON/);
  }
  for (const text of ['[]', 'null', '7', '"x"']) {
    writeFileSync(file, text);
    assert.throws(() => readJsonToChange(file), refusal(/does not hold a JSON object/), text);
  }
  writeFileSync(file, '{"list":{}}');
  assert.throws(() => readJsonToChange(file, { holds: (v) => Array.isArray(v.list) }), refusal(/does not hold what Worca keeps in it/));
});

test('readJsonToChange: the refusal says where the error is and never what stands there', () => {
  const file = join(tmpDir('worca-json-store-'), 'a.json');
  // A missing comma, and a value without its quotes (JSON.parse quotes the text around that one, and names no line).
  for (const [text, says] of [
    ['{\n  "apiKey": "sk-secret-1"\n  "other": "sk-secret-2"\n}\n', /is not valid JSON \(line 3, column 3\)\./],
    ['{\n  "apiKey": "sk-secret-1"\n}}\n', /is not valid JSON \(line 3, column 2\)\./],
    ['{\n  "apiKey": "sk-secret-1",\n  "other": sk-secret-2\n}\n', /is not valid JSON\./],
  ]) {
    writeFileSync(file, text);
    assert.throws(() => readJsonToChange(file), (err) => {
      assert.ok(![err.message, err.stack, String(err.cause)].join().includes('sk-secret'), err.stack);
      return refusal(says)(err);
    });
  }
});

test('readJsonToChange: a folder, a pipe, a link that leads nowhere and a file nobody may read are not an empty file', { skip: !POSIX }, () => {
  const dir = tmpDir('worca-json-store-');
  const at = (name) => join(dir, name);
  mkdirSync(at('folder.json'));
  spawnSync('mkfifo', [at('pipe.json')]);
  symlinkSync(at('gone.json'), at('dangling.json'));
  writeFileSync(at('closed.json'), '{"a":1}');
  chmodSync(at('closed.json'), 0o000);
  const cases = [['folder.json', /is not a regular file/], ['pipe.json', /is not a regular file/], ['dangling.json', /is a link that leads nowhere/]];
  if (process.getuid() !== 0) cases.push(['closed.json', /cannot be read \(EACCES\)/]);
  for (const [name, what] of cases) {
    assert.throws(() => readJsonToChange(at(name)), refusal(what), name);
    assert.throws(() => rewriteJson(at(name), { b: 2 }), refusal(what), name);
  }
  assert.ok(lstatSync(at('dangling.json')).isSymbolicLink());
  assert.equal(existsSync(at('gone.json')), false);
  chmodSync(at('closed.json'), 0o600);
  assert.equal(readFileSync(at('closed.json'), 'utf8'), '{"a":1}');

  symlinkSync(at('closed.json'), at('linked.json'));
  assert.deepEqual(readJsonToChange(at('linked.json')), { a: 1 }, 'a link of the person\'s own is followed');
  assert.throws(() => readJsonToChange(at('linked.json'), { follow: false }), refusal(/is not a regular file/), 'unless an agent can write in the folder');
});

test('readJsonToChange: a file that cannot be read only for now is not called damaged', () => {
  const file = join(tmpDir('worca-json-store-'), 'a.json');
  writeFileSync(file, '{"a":1}');
  for (const [code, says] of [['EMFILE', /lost: try again in a moment$/], ['EIO', /lost: try again in a moment$/], ['EACCES', /lost: correct the file, or move it away to start with a new one$/]]) {
    const restore = patchFs('openSync', (orig) => (path, ...rest) => { if (path === file) throw Object.assign(new Error(code), { code }); return orig(path, ...rest); }, fs);
    try { assert.throws(() => readJsonToChange(file), (err) => refusal(new RegExp(`a\\.json cannot be read \\(${code}\\)`))(err) && says.test(err.message), code); } finally { restore(); }
  }
  assert.deepEqual(readJsonToChange(file), { a: 1 });
});

test('rewriteJson: writes over a good, a blank or a missing file with the mode given, never over a damaged one', () => {
  const file = join(tmpDir('worca-json-store-'), 'sub', 'a.json');
  const holds = (v) => Array.isArray(v.list ?? []);
  rewriteJson(file, { list: [1] }, { mode: 0o600, holds });
  assert.deepEqual(readJsonFileSync(file, null), { list: [1] });
  if (POSIX) assert.equal(statSync(file).mode & 0o777, 0o600);
  rewriteJson(file, { list: [2] }, { holds });
  for (const text of ['{"list":[1],}', '{"list":{"a":1}}', '[1]']) {
    writeFileSync(file, text);
    assert.throws(() => rewriteJson(file, { list: [3] }, { holds }), { code: 'JSON_UNREADABLE' }, text);
    assert.equal(readFileSync(file, 'utf8'), text);
  }
  rmSync(file);
  rewriteJson(file, { list: [4] }, { holds });
  assert.deepEqual(readJsonFileSync(file, null), { list: [4] });
});
