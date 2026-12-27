import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedDone } from './helpers/design-export-seed.mjs';
import { BRIDGE_MARKER } from '../src/core/design/assemble.mjs';
import { exportHtml } from '../src/core/design/export.mjs';

useTempHome(after);
test('standalone: no bridge, the page stands alone, problems come back', async () => {
  const r = await exportHtml(seedDone());
  assert.equal(r.name, 'ship-radar.html');
  assert.equal(r.html.includes(BRIDGE_MARKER), false);
  assert.ok(r.html.includes('src="data:image/png;base64,'));
  assert.deepEqual(r.problems, [{ ref: 'https://x.dev/a.png', why: 'remote' }]);
});
