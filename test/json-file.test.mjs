// test/json-file.test.mjs — reading JSON that may be missing, broken or of another shape (src/core/json-file.mjs).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { parseJsonOr, readJsonFile, readJsonFileSync } from '../src/core/json-file.mjs';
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
