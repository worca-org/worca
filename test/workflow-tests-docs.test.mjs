import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { flagByKey } from '../src/shared/flags/registry.mjs';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const page = read('docs/workflow-tests.md');

test('the flag, the flags row and the docs index point at the page', () => {
  assert.equal(flagByKey('workflowTests').docs, 'docs/workflow-tests.md');
  const row = read('docs/feature-flags.md').split('\n').find((l) => l.startsWith('| `workflowTests` |'));
  assert.match(row, /\(\[docs\]\(workflow-tests\.md\)\)/);
  assert.doesNotMatch(row, /Part \d/, 'no internal part numbers in the flags row');
  assert.match(read('docs/README.md'), /\]\(workflow-tests\.md\)/);
  assert.match(read('docs/workflows.md'), /\]\(workflow-tests\.md\)/, 'workflows.md › Tests (Labs) points here');
});

const slug = (h) => h.trim().toLowerCase().replace(/[`*]/g, '').replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
const anchorsOf = (md) => new Set(md.split('\n').filter((l) => /^#{1,6}\s/.test(l)).map((l) => slug(l.replace(/^#+\s*/, ''))));

test('every relative link on the page, and every link to the page, lands on a file and a heading', () => {
  const sources = [['docs/workflow-tests.md', page], ['docs/changelog/unreleased.md', read('docs/changelog/unreleased.md')]];
  let n = 0;
  for (const [from, md] of sources) {
    for (const m of md.matchAll(/\]\(([^)\s#]*)(?:#([^)\s]*))?\)/g)) {
      const [, file, anchor] = m;
      if (/^[a-z]+:/i.test(file)) continue;
      const target = file ? new URL(file, new URL(`../${from}`, import.meta.url)) : new URL(`../${from}`, import.meta.url);
      if (from.endsWith('unreleased.md') && !/workflow-tests\.md$/.test(target.pathname)) continue;
      assert.ok(existsSync(target), `${from}: ${m[0]}`);
      if (anchor && target.pathname.endsWith('.md')) assert.ok(anchorsOf(readFileSync(target, 'utf8')).has(anchor), `${from}: ${m[0]}`);
      n += 1;
    }
  }
  assert.ok(n > 10, `the links were read (${n})`);
});

test('R-rel-1: the workflow docs describe the two node limit fields, empty means no limit, and that the former limits are gone', () => {
  const section = read('docs/workflows.md').split(/^### A full-screen editor$/m)[1].split(/^### /m)[0].replace(/\s+/g, ' ');
  for (const part of [/Time limit/i, /Idle limit/i, /empty means no limit/i, /minutes/i, /\bMore\b/, /600/, /300/, /workflow-wide/i,
    /WORCA_NODE_TIME_LIMIT_MIN/, /WORCA_NODE_IDLE_LIMIT_MIN/, /gone|removed|no longer/i]) assert.match(section, part);
  const row = read('docs/ui-levels.md').split('\n').find((l) => /time limit/i.test(l) && /idle limit/i.test(l));
  assert.ok(row, 'docs/ui-levels.md names the time limit and idle limit with the selection toolbar');
});
