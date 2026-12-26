import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { readIndexHtml } from '../src/core/read-index-html.mjs';

const root = new URL('../ui/public/', import.meta.url);
const files = readdirSync(root, { recursive: true }).map((f) => f.replaceAll('\\', '/')).filter((f) => /\.m?js$/.test(f) && !f.startsWith('vendor/'));
const app = files.map((f) => readFileSync(new URL(f, root), 'utf8')).join('\n');
const LOOKUP = /getElementById\(\s*['"]([\w-]+)['"]\s*\)|(?:querySelector(?:All)?|\$\$?|closest)\(\s*['"`]#([\w-]+)/g;
const MAPPED = [...app.matchAll(/const [A-Z_]+_IDS = \{([^}]*)\}/g)].flatMap((m) => [...m[1].matchAll(/:\s*'([\w-]+)'/g)].map((x) => x[1]));
const ids = [...new Set([...[...app.matchAll(LOOKUP)].map((m) => m[1] ?? m[2]), ...MAPPED])].sort();
const { document } = new JSDOM(readIndexHtml()).window;
const roots = [document, ...[...document.querySelectorAll('template')].map((t) => t.content)];
const exists = (id) => roots.some((r) => r.querySelector(`[id="${id}"]`));
const RUNTIME = new Map([
  ['pd-tab-team', /btn\.id = `\$\{idPrefix\}-tab-\$\{t\.key\}`/],
  ['runs-new', /b\.id = 'runs-new'/],
  ['copy-live', /r\.id = 'copy-live'/],
  ['flag-row-', /id="flag-row-\$\{f\.key\}"/],
  ['req-new-files-privacy', /privacyNote\(interview, 'req-new-files-privacy'\)/],
  ['setup-modal', /modal\.id = 'setup-modal'/],
  ['sx-done', /id: 'sx-done'/],
  ['tp-known-plugins', /dl\.id = `tp-known-\$\{kind\}`/],
  ['wft-busy', /busy\.id = 'wft-busy'/],
  ['wft-pg-cap', /capInput\.id = 'wft-pg-cap'/],
]);

test('every id a browser module looks up by literal exists in index.html or a <template> (or is listed as runtime-created)', () => {
  assert.ok(ids.length > 580, `found ${ids.length} literal id lookups (lookup pattern wrong?)`);
  assert.ok(MAPPED.length >= 8, `found ${MAPPED.length} ids in *_IDS name maps (map pattern wrong?)`);
  assert.deepEqual(ids.filter((id) => !exists(id) && !RUNTIME.has(id)), [], 'looked up, but neither in the page nor created at runtime');
  assert.deepEqual([...RUNTIME].filter(([id, creator]) => exists(id) || !ids.includes(id) || !creator.test(app)).map(([id]) => id), [],
    'a RUNTIME entry that is now in the page, no longer looked up, or whose creator is gone');
});
