import { boundedParser } from './html-scan.mjs';
import { escapeHtml } from '../../shared/html.mjs';

export const PAGE_SIZES = Object.freeze({
  A4: Object.freeze({ w: 794, css: 'A4' }),
  Letter: Object.freeze({ w: 816, css: 'letter' }),
});

export function pageWidth(page) {
  return (typeof page === 'string' && Object.hasOwn(PAGE_SIZES, page) ? PAGE_SIZES[page] : PAGE_SIZES.A4).w;
}

const CSS_SAFE = /[A-Za-z0-9 .,:;!?'()&+\-_/]/;
const MAX_TITLE = 120;

export function cssString(s) {
  let out = '';
  for (const ch of [...String(s ?? '')].slice(0, MAX_TITLE)) {
    out += CSS_SAFE.test(ch) ? ch : `\\${ch.codePointAt(0).toString(16).toUpperCase().padStart(6, '0')} `;
  }
  return `"${out}"`;
}

export function documentCss({ page, numbered = false, title = '' } = {}) {
  const size = (typeof page === 'string' && Object.hasOwn(PAGE_SIZES, page) ? PAGE_SIZES[page] : PAGE_SIZES.A4).css;
  const hasTitle = typeof title === 'string' && title.trim() !== '';
  const rules = [
    `@page{size:${size};margin:18mm 16mm 20mm;@bottom-right{content:counter(page);font-size:9pt}${hasTitle ? `@top-left{content:${cssString(title.trim())};font-size:9pt}` : ''}}`,
    hasTitle ? '@page:first{@top-left{content:none}}' : '',
    '@media print{:root{color-scheme:light!important;-webkit-print-color-adjust:exact;print-color-adjust:exact}'
      + 'h1,h2,h3,h4{break-after:avoid;page-break-after:avoid}'
      + 'figure,tr,.callout,pre,svg,blockquote{break-inside:avoid;page-break-inside:avoid}'
      + 'p,li{orphans:3;widows:3}'
      + '.doc-toc{break-after:page}}',
    '.doc-toc ol{list-style:none;margin:0;padding:0}',
    '.doc-toc ol ol{padding-left:1.5em}',
    '.doc-toc li{margin:.25em 0}',
    '.doc-toc-num{display:inline-block;min-width:2.5em;font-variant-numeric:tabular-nums}',
  ];
  if (numbered === true) {
    rules.push(
      'body{counter-reset:worca-h2 worca-h3}',
      '[data-section] h2{counter-increment:worca-h2;counter-set:worca-h3 0}',
      '[data-section] h3{counter-increment:worca-h3}',
      '[data-section] h2::before{content:counter(worca-h2) ". "}',
      '[data-section] h3::before{content:counter(worca-h2) "." counter(worca-h3) " "}',
    );
  }
  return rules.filter(Boolean).join('\n');
}

const HEADINGS = new Map([['h2', 2], ['h3', 3]]);
const SKIP = new Set(['svg', 'template', 'math']);
const MAX_HEADING_TEXT = 160;
const MAX_ENTRIES = 200;

export function scanHeadings(html, sectionId) {
  const idRe = new RegExp(`^${String(sectionId).replace(/[.*+?^${}()|[\]\\]/g, (c) => `\\${c}`)}-[A-Za-z0-9_-]{1,64}$`);
  const out = [];
  let skip = 0;
  let open = null;
  const { read } = boundedParser(String(html ?? ''), {
    onopentag(name, attrs) {
      if (SKIP.has(name)) { skip += 1; return; }
      if (skip > 0 || open || !HEADINGS.has(name)) return;
      open = { name, level: HEADINGS.get(name), id: typeof attrs.id === 'string' && idRe.test(attrs.id) ? attrs.id : null, text: '' };
    },
    ontext(text) {
      if (open && skip === 0 && open.text.length <= MAX_HEADING_TEXT * 4) open.text += text;
    },
    onclosetag(name) {
      if (SKIP.has(name)) { skip = Math.max(0, skip - 1); return; }
      if (!open || name !== open.name) return;
      const text = open.text.replace(/\s+/g, ' ').trim().slice(0, MAX_HEADING_TEXT).trim();
      if (text !== '') out.push({ level: open.level, text, id: open.id });
      open = null;
    },
  });
  read();
  return out;
}

function tocEntry({ text, id }, num) {
  const label = id ? `<a href="#${escapeHtml(id)}">${escapeHtml(text)}</a>` : `<span>${escapeHtml(text)}</span>`;
  return `${num ? `<span class="doc-toc-num">${num}</span>` : ''}${label}`;
}

export function tocHtml({ sections, numbered = false } = {}) {
  const items = [];
  let entries = 0;
  let h2 = 0;
  for (const { id, html } of Array.isArray(sections) ? sections : []) {
    let current = null;
    for (const head of scanHeadings(html, id)) {
      if (entries >= MAX_ENTRIES) break;
      if (head.level === 2) {
        h2 += 1;
        current = { head, num: String(h2), children: [] };
        items.push(current);
        entries += 1;
      } else if (current) {
        current.children.push(tocEntry(head, numbered ? `${current.num}.${current.children.length + 1}` : ''));
        entries += 1;
      }
    }
  }
  if (items.length === 0) return '';
  const lis = items.map(({ head, num, children }) => {
    const sub = children.length ? `<ol>${children.map((c) => `<li>${c}</li>`).join('')}</ol>` : '';
    return `<li>${tocEntry(head, numbered ? num : '')}${sub}</li>`;
  }).join('');
  return `<nav class="doc-toc" data-worca-toc aria-label="Contents"><h2 class="doc-toc-title">Contents</h2><ol>${lis}</ol></nav>\n`;
}
