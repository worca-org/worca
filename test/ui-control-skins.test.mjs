import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const PUBLIC = new URL('../ui/public/', import.meta.url);
const NATIVE_LEFT = { 'requirements-view.mjs': 3, 'requirements/files-card.mjs': 2, 'requirements/helper-panel.mjs': 1, 'requirements/brief-page.mjs': 1 };

test('no new window.confirm / window.prompt call sites', () => {
  const files = readdirSync(PUBLIC, { recursive: true }).map((p) => String(p).replaceAll('\\', '/'))
    .filter((p) => /\.(mjs|js)$/.test(p) && !p.startsWith('vendor/'));
  assert.ok(files.includes('requirements-view.mjs'), 'the scan reaches the sources');
  const over = files.map((f) => [f, (readFileSync(new URL(f, PUBLIC), 'utf8').match(/window\.(confirm|prompt)\s*\(/g) || []).length])
    .filter(([f, n]) => n > (NATIVE_LEFT[f] || 0));
  assert.deepEqual(over, [], 'use confirmModal() / promptModal()');
});
