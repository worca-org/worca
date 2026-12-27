import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateMetaV2 } from '../src/shared/graph/agent-meta.mjs';
import { MOCK_WRITER_ROLES } from '../src/core/claude-runner.mjs';

const AGENTS_DIR = fileURLToPath(new URL('../agents/', import.meta.url));
const rawSidecars = () => readdirSync(AGENTS_DIR).filter((f) => f.endsWith('.meta.json'))
  .map((f) => JSON.parse(readFileSync(join(AGENTS_DIR, f), 'utf8')));

test('every agent that ships with Worca is valid and has a stand-in for tests', () => {
  const raws = rawSidecars();
  assert.ok(raws.length > 0);
  for (const raw of raws) {
    assert.equal(raw.metaVersion, 2, `${raw.key} declares metaVersion 2`);
    assert.deepEqual(validateMetaV2(raw, { mockWriterRoles: MOCK_WRITER_ROLES }).errors, [], raw.key);
    assert.equal(MOCK_WRITER_ROLES.has(raw.mockRole), true, `${raw.key} names a real mock role`);
  }
});
