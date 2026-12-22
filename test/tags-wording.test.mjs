// test/tags-wording.test.mjs — one name on the surface: run tags are "Tags" (a key with a value) and "free tags", never
// "cost tags" or "Labels". Scans the feature docs and every script and page under ui/public for the old names, then reads
// the words of the free-tag screens off the screens themselves.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { openLabelPicker } from '../ui/public/label-picker.mjs';
import { lastToast } from './helpers/feedback.mjs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

const FILES = [
  'docs/runs.md', 'docs/runs-list.md', 'docs/costs.md', 'docs/feature-flags.md', 'docs/statistics.md', 'docs/team-metrics.md', 'docs/README.md',
  ...readdirSync(new URL('../ui/public/', import.meta.url), { recursive: true }).map((p) => `ui/public/${String(p).replaceAll('\\', '/')}`)
    .filter((p) => /\.(mjs|js|html)$/.test(p) && !p.startsWith('ui/public/vendor/')),
];
const BAD = [/cost tags?\b(?!-)/i, /labels? & cost/i, /Run labels/];

test('no "cost tag", "Labels & cost tags" or "Run labels" in the docs and UI that name run tags', () => {
  assert.ok(FILES.includes('ui/public/runs/runs.html') && FILES.includes('ui/public/tag-picker.mjs'), 'the scan reaches the sources');
  const hits = [];
  for (const f of FILES) {
    readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').split('\n').forEach((line, i) => {
      if (/^\s*(\/\/|\/\*|\*|<!--)/.test(line)) return;   // comments name history, not words on a screen
      if (/\balts:/.test(line)) return;   // the search index keeps the old words so they still find Tags
      for (const re of BAD) if (re.test(line)) hits.push(`${f}:${i + 1}: ${line.trim().slice(0, 100)}`);
    });
  }
  assert.deepEqual(hits, []);
});

const json = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
const KEY = 'proj-0000abcd';
const run = (id, extra = {}) => ({ id, projectKey: KEY, projectName: 'proj', projectDir: '/tmp/proj', title: id, status: 'done', startedAt: '2026-09-29T07:00:00Z', mtime: 1, labels: [], ...extra });
const app = useSharedApp({ before, beforeEach, after }, { flags: { runLabels: true }, fetchHandler: (url, opts) => {
  if (url.endsWith('/api/runs/bulk/labels') && opts.method === 'POST') return json({ error: 'the store is locked' }, 500);
  if (url.endsWith('/api/labels')) return json({ labels: [{ label: 'hotfix', count: 2 }] });
  if (url.endsWith('/api/projects')) return json({ projects: [{ key: KEY, name: 'proj', path: '/tmp/proj', exists: true }] });
  if (url.endsWith('/api/history')) return json({ pipelines: [run('llll0001'), run('llll0002')], ghAvailable: false });
  return null;
} });

test('the picker says "tag": its search field and its empty lines', () => {
  const words = (opts) => {
    const { window } = new JSDOM('<!doctype html><button id="a">Tag</button>');
    const { el } = openLabelPicker({ doc: window.document, anchor: window.document.getElementById('a'), used: [], onToggle: () => {}, ...opts });
    const q = el.querySelector('.lp-search');
    q.value = 'nothing is called this';
    q.dispatchEvent(new window.Event('input', { bubbles: true }));
    return [q.placeholder, q.getAttribute('aria-label'), el.querySelector('.lp-empty').textContent];
  };
  assert.deepEqual(words({}), ['Find or create a tag', 'Find or create a tag', 'No tags yet.']);
  assert.deepEqual(words({ allowCreate: false, used: [{ label: 'hotfix', count: 2 }] }), ['Find a tag', 'Find a tag', 'No tags match.']);
});

test('Settings › Tags: Delete asks "Delete tag", and says from how many runs', async () => {
  app.go('settings/tags');
  await app.settle(8);
  const { document: doc } = app;
  doc.querySelector('#labelsSettingsList .lbl-set-more').click();
  [...doc.querySelectorAll('.wfv-menu [role="menuitem"]')].find((i) => i.textContent.trim() === 'Delete').click();
  await app.settle();
  assert.deepEqual([doc.querySelector('#confirm-title').textContent, doc.querySelector('#confirm-message').textContent, doc.querySelector('#confirm-ok').textContent],
    ['Delete tag', 'Remove “hotfix” from 2 runs?', 'Delete tag']);
  doc.querySelector('#confirm-cancel').click();
  await app.settle();
});

test('the Runs bar: a refused tag says so; runs that cannot be tagged say why', async () => {
  app.recv({ type: 'hello', flags: { runLabels: true }, runs: [{ runId: 'r-new', title: 'Starting', projectDir: '/tmp/proj', status: 'running', kind: 'run', startedAt: '2026-09-29T09:00:00Z' }] });
  app.go('runs');
  await app.settle(8);
  const { window, document: doc } = app;
  const tick = async (title) => {
    const box = [...doc.querySelectorAll('#runs-list .runs-item')].find((i) => i.querySelector('.runs-row-title')?.textContent === title).querySelector('.runs-check');
    box.checked = !box.checked;
    box.dispatchEvent(new window.Event('change', { bubbles: true }));
    await app.settle();
  };
  const button = () => doc.querySelector('#runs-bulk [data-bulk="label"]');
  await tick('Starting');                                   // no pipeline id yet: nothing to tag
  assert.deepEqual([button().disabled, button().title], [true, 'None of the selected runs can be tagged yet']);
  await tick('llll0001');
  assert.deepEqual([button().disabled, button().title], [false, '']);
  button().click();
  await app.settle(8);
  const tag = doc.querySelector('.label-picker .lp-row[data-label="hotfix"] .lp-check');
  tag.checked = true;
  tag.dispatchEvent(new window.Event('change', { bubbles: true }));
  await app.settle(8);
  assert.match(lastToast(doc).title, /tag the selected runs/);
});
