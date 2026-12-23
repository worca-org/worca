// test/ui-new-run-copy.test.mjs — the page that starts a run is "New run" wherever a user (or Ask
// Worca) reads its name: the project page's button, the Ask card's hand-off, the hints and empty
// states that point at it, the policy help and Ask's own prompt. "pipeline" as a noun stays
// ("New pipelines are blocked until …" is about runs, not the page).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { INDEX_HTML, readIndexHtml } from '../src/core/read-index-html.mjs';
import { ASK_SYSTEM_RULES } from '../src/core/ask/prompt.mjs';
import { fieldMeta } from '../src/core/policy/registry.mjs';
import { renderEngineSection } from '../ui/public/engine-settings-view.mjs';
import { WORK_GUIDES } from '../ui/public/how-it-works/guides/work.mjs';
import { renderStatsBody } from '../ui/public/stats-view.mjs';
import { LEVEL_INFO } from '../ui/public/ui-level.mjs';

const read = (p) => (p === INDEX_HTML ? readIndexHtml() : readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));

// The Statistics model of a machine that has not run anything yet, over all time.
const NO_RUNS_EVER = {
  range: 'all', bucket: 'day', windowStartMs: 1, windowEndMs: 5, prev: null, series: [],
  totals: { spentUsd: 0, pipelineSpendUsd: 0, ask: { spendUsd: 0, sessions: 0, turns: 0 }, workedMs: 0, humanHours: 0, savedUsd: 0,
    runs: 0, finished: 0, stopped: 0, failed: 0, paused: 0, running: 0 },
};

test('every string that names the page reads "New run"', () => {
  const page = new JSDOM('<!doctype html><body><div id="engine"></div></body>').window.document;
  renderEngineSection(page.getElementById('engine'), { level: 'user', roles: [], catalog: [], fields: {} });
  assert.equal(page.querySelector('[data-setting="run.engine"] .hint').textContent, 'New run starts on this engine. You can still switch per run.');
  assert.deepEqual([...renderStatsBody(NO_RUNS_EVER, { doc: page }).querySelectorAll('.chart-empty')].map((n) => n.textContent),
    Array(2).fill('No pipelines yet. Run one from New run.'));
  assert.match(WORK_GUIDES.chat.steps.find((s) => s.id === 'cards').paras.join(' '), /Advanced to change it in New run first\./);
  assert.match(LEVEL_INFO.simple.adds, /^Shows: New run, Runs, /);
  assert.match(ASK_SYSTEM_RULES, /The team's default guardrail set only preselects the New run picker\./);
  assert.match(fieldMeta('guardrails.default').help, /^What the New run picker starts on\./);
  const doc = new JSDOM(readIndexHtml()).window.document;
  const find = (sel) => [doc, ...[...doc.querySelectorAll('template')].map((t) => t.content)].map((r) => r.querySelector(sel)).find(Boolean);
  assert.equal(find('.pd-new').textContent.trim(), 'New run', 'the project page\'s button');
  assert.match(find('#getting-started-card .gs-settings-text').textContent, /^The Getting started checklist walks through the first nine things/);
});

// Reads the sources on purpose: a name that must not come back anywhere has no one behaviour to look at.
test('no user-visible "New pipeline" is left in the UI, Ask\'s prompt or the policy help (comments aside)', () => {
  const files = [
    INDEX_HTML,
    ...['ui/public', 'src/shared'].flatMap((dir) => readdirSync(new URL(`../${dir}/`, import.meta.url), { recursive: true }).filter((f) => /\.(m?js)$/.test(f)).map((f) => `${dir}/${f}`)),
    ...['src/core/ask', 'src/core/design/chat'].flatMap((dir) => readdirSync(new URL(`../${dir}/`, import.meta.url)).filter((f) => f.endsWith('.mjs')).map((f) => `${dir}/${f}`)),
    'src/core/policy/registry.mjs',
  ];
  assert.ok(files.length > 40, `${files.length} files`);
  // A comment starts a line or follows code and a space (`f(); // …`); `//` or `/*` inside a string (a URL,
  // `origin/*`) does not, so the strings around it are still read.
  const bare = (src) => src.replace(/(^|[\s;,(){}[\]])\/\*[\s\S]*?\*\//g, '$1').replace(/<!--[\s\S]*?-->/g, '')
    .replace(/(^\s*|[;,(){}[\]]\s+)\/\/.*$/gm, '$1');
  const left = files.flatMap((f) => [...bare(read(f)).matchAll(/.{0,40}\bNew[ -][Pp]ipeline(?!s)\b.{0,20}/g)].map((m) => `${f}: ${m[0].trim()}`));
  assert.deepEqual(left, []);
});
