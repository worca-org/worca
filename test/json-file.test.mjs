import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { readJsonToChange } from '../src/core/json-store.mjs';

useTempHome(after);

const refusal = (what) => (err) => {
  assert.equal(err.name, 'UnreadableJsonError', err.stack);
  assert.deepEqual([err.code, err.status, err.expose], ['JSON_UNREADABLE', 409, true]);
  assert.match(err.message, what);
  return true;
};

test('readJsonToChange: the refusal says where the error is and never what stands there', () => {
  const file = join(tmpDir('worca-json-store-'), 'a.json');
  for (const [text, says] of [
    ['{\n  "apiKey": "sk-secret-1"\n  "other": "sk-secret-2"\n}\n', /line 3, column 3/],
    ['{\n  "apiKey": "sk-secret-1"\n}}\n', /line 3, column 2/],
    ['{\n  "apiKey": "sk-secret-1",\n  "other": sk-secret-2\n}\n', /JSON/],
  ]) {
    writeFileSync(file, text);
    assert.throws(() => readJsonToChange(file), (err) => {
      assert.ok(![err.message, err.stack, String(err.cause)].join().includes('sk-secret'), err.stack);
      return refusal(says)(err);
    });
  }
});

