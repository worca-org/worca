import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildManifest } from '../extension/src/manifest.mjs';

test('the released extension asks for its few permissions and for no website', () => {
  for (const [browser, own] of [['chrome', ['sidePanel']], ['edge', ['sidePanel']], ['firefox', []]]) {
    const m = buildManifest(browser, { version: '1.10.0' });
    assert.deepEqual([...m.permissions].sort(), ['activeTab', 'contextMenus', 'scripting', ...own, 'storage'], browser);
    for (const k of ['optional_permissions', 'host_permissions', 'optional_host_permissions', 'web_accessible_resources', 'externally_connectable', 'content_scripts']) assert.equal(m[k], undefined, `${browser} ${k}`);
  }
});

