import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { buildOne } from '../tools/build-extension.mjs';
import { tmpDir } from './helpers/tmp.mjs';

test('production builds (chrome, edge, firefox) contain no test hooks', async () => {
  const dist = tmpDir('wx-build-');
  try {
    for (const b of ['chrome', 'edge', 'firefox']) {
      const { out } = await buildOne(b, { dist });
      for (const f of ['background.js', 'content.js', 'sidebar.js']) {
        const js = readFileSync(join(out, f), 'utf8');
        assert.doesNotMatch(js, /__worcaTest|__worcaSidebarTest|__WORCA_EXT_TEST__|__WORCA_EXT_DEMO__|worca-demo-build/, `${b}/${f}`);
      }
    }
  } finally { rmSync(dist, { recursive: true, force: true }); }
});

