// test/ui-control-skins.test.mjs — the browser's own controls, skinned.
//
// Dialogs go through confirmModal() / promptModal(). A native one is only seen when its own click handler runs, so the
// calls are counted in the sources: the Requirements pages still have some, and no other file may start.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const PUBLIC = new URL('../ui/public/', import.meta.url);
const NATIVE_LEFT = { 'requirements-view.mjs': 3, 'requirements/files-card.mjs': 2, 'requirements/helper-panel.mjs': 1, 'requirements/brief-page.mjs': 1 };   // may only go down

test('no new window.confirm / window.prompt call sites', () => {
  const files = readdirSync(PUBLIC, { recursive: true }).map((p) => String(p).replaceAll('\\', '/'))
    .filter((p) => /\.(mjs|js)$/.test(p) && !p.startsWith('vendor/'));
  assert.ok(files.includes('requirements-view.mjs'), 'the scan reaches the sources');
  // Comments may still mention them; a CALL is what counts.
  const over = files.map((f) => [f, (readFileSync(new URL(f, PUBLIC), 'utf8').match(/window\.(confirm|prompt)\s*\(/g) || []).length])
    .filter(([f, n]) => n > (NATIVE_LEFT[f] || 0));
  assert.deepEqual(over, [], 'use confirmModal() / promptModal()');
});
