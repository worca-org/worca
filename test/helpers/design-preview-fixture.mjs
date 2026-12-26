import { after } from 'node:test';
import { mkdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpDir } from './tmp.mjs';

export function hostileMarkup(fire) {
  let n = 0;
  const F = () => fire(++n);
  return [
    `<script>${F()}</script>`,
    `<script nonce="guess">${F()}</script>`,
    `<svg><script>${F()}</script></svg>`,
    `<img src="missing.png" onerror="${F()}">`,
    `<svg onload="${F()}"></svg>`,
    `<a id="jsl" href="javascript:${F()}">x</a>`,
    `<a id="jsl2" href=" JaVa&#9;ScRiPt:${F()}">x</a>`,
    `<iframe srcdoc="<script>${F()}</script>"></iframe>`,
    `<object data="javascript:${F()}"></object>`,
    `<embed src="javascript:${F()}">`,
    `<svg><a id="jsl3" xlink:href="javascript:${F()}"><text>y</text></a></svg>`,
    `<form id="f" action="javascript:${F()}"><button id="b" formaction="javascript:${F()}">z</button></form>`,
    `<details open ontoggle="${F()}"></details>`,
  ].join('\n');
}

const HEAD = '<!doctype html><html><head><meta charset="utf-8">';
const HOSTILE_HEAD = '<meta http-equiv="refresh" content="0;url=https://example.invalid/"><base href="https://example.invalid/">';
const FINE_COUNT = 40;
const FINE_ROWS = 5;
const FINE_PER_ROW = 4;

function shellHtml({ hostile, rows }) {
  return `${HEAD}${hostile ? HOSTILE_HEAD : ''}<!--worca:head--></head>`
    + `<body${hostile ? ' onload="window.__pwn=1"' : ''}><header>H</header>${rows}`
    + '<main><!--worca:sections--></main><!--worca:foot--></body></html>';
}

export function writeDesignWork(work, { hostile = false, fine = false } = {}) {
  mkdirSync(join(work, 'sections', 'hero'), { recursive: true });
  let plan;
  let crew;
  let rows = '';
  if (fine) {
    const ids = Array.from({ length: FINE_COUNT }, (_, i) => `s${i}`);
    plan = { v: 1, kind: 'web', title: 'Fixture', canvas: { w: 1440 },
      sections: ids.map((id) => ({ id, job: `Job ${id}`, brief: 'b', parts: ['html'], estHeight: 100 })) };
    crew = ids.map((id) => ({ id, status: 'planned', summary: '' }));
    for (let r = 0; r < FINE_ROWS; r += 1) {
      const slots = ids.slice(r * FINE_PER_ROW, (r + 1) * FINE_PER_ROW).map((id) => `<div data-worca-slot="${id}"></div>`);
      rows += `<div class="row">${slots.join('')}</div>`;
    }
  } else {
    plan = { v: 1, kind: 'web', title: 'Fixture', canvas: { w: 1440 }, sections: [
      { id: 'hero', job: 'Hero', brief: 'b', parts: ['html', 'css'], estHeight: 600 },
      { id: 'price', job: 'Price', brief: 'b', parts: ['html'], estHeight: 400 },
    ] };
    crew = [{ id: 'hero', status: 'done', summary: 's' }, { id: 'price', status: 'planned', summary: '' }];
  }
  writeFileSync(join(work, 'plan.json'), JSON.stringify(plan));
  writeFileSync(join(work, '.crew.json'), JSON.stringify(crew));
  writeFileSync(join(work, 'shell.html'), shellHtml({ hostile, rows }));
  writeFileSync(join(work, 'tokens.css'), ':root{--ink:#111;--paper:#fff}');
  writeFileSync(join(work, 'global.css'), 'body{margin:0;color:var(--ink);background:var(--paper)}');
  const extra = hostile ? `\n${hostileMarkup((n) => 'window.__pwn=' + n)}\n` : '';
  writeFileSync(join(work, 'sections', 'hero', 'index.html'), `<section data-section="hero"><h1>Ship</h1>${extra}</section>`);
  writeFileSync(join(work, 'sections', 'hero', 'style.css'), '[data-section="hero"] h1{font-size:48px}');
  return plan;
}

export function tmpDesign({ hostile = false, fine = false, noPlan = false } = {}) {
  const root = tmpDir('dprev-');
  after(() => rmSync(root, { recursive: true, force: true }));
  const work = join(root, 'work');
  writeDesignWork(work, { hostile, fine });
  if (noPlan) unlinkSync(join(work, 'plan.json'));
  return { root, work };
}
