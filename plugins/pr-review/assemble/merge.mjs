import { createHash } from 'node:crypto';
import { SEVERITIES, lensesOf } from './lenses.mjs';
import { cleanText } from '../reply/template.mjs';

export { cleanText };

const MAX_ISSUES = 50;
const MAX_TITLE = 300;
const MAX_DETAIL = 3000;
const MAX_EVIDENCE = 500;
const AREAS = { security: 'Security', core: 'Core', tests: 'Tests and gates', design: 'Design' };

export const areaName = (lens) => AREAS[lens] ?? `${lens.charAt(0).toUpperCase()}${lens.slice(1)}`;

const line = (v, max) => cleanText(typeof v === 'string' ? v.replace(/\s+/g, ' ') : '').trim().slice(0, max);
const norm = (s) => s.toLowerCase().replace(/\s+/g, ' ').trim();
const CONSEQUENCE = /^Consequence:[ \t]*(\S.*)$/gim;
const TRAILING = /(^|\n|(?<=[.!?):])[ \t]+)Consequence:[ \t]*([^\n]*)$/i;
const FENCE = /^ {0,3}(`{3,}|~{3,})([^]*)$/;
const opens = (m) => m[1][0] === '~' || !m[2].includes('`');
const closes = (m, open) => m[1][0] === open[0] && m[1].length >= open.length && /^[ \t]*$/.test(m[2]);

function openFence(s) {
  let open = '';
  for (const l of s.split('\n')) {
    const m = FENCE.exec(l);
    if (!m) continue;
    if (!open) { if (opens(m)) open = m[1]; }
    else if (closes(m, open)) open = '';
  }
  return open;
}

function cleanDetail(detail) {
  const out = [];
  let open = '';
  let closed = false;
  for (const l of detail.replace(/\r\n?/g, '\n').trim().split('\n')) {
    const m = FENCE.exec(l);
    if (open) {
      if (m && closes(m, open)) { out.push(m[1]); open = ''; closed = true; } else out.push(l === '' ? ' ' : l.replace(/<!--/g, '<\u200b!--'));
    } else if (m && opens(m)) {
      while (out.at(-1) === '') out.pop();
      if (!out.length) out.push('\u200b');
      out.push(`${m[1]}${cleanText(m[2])}`);
      open = m[1];
    } else if (l !== '' || !closed) { out.push(cleanText(l)); closed = false; }
  }
  return out.join('\n');
}

function fitDetail(s, room) {
  const longest = Math.max(0, ...(s.match(/`{3,}|~{3,}/g) || []).map((r) => r.length + 1));
  const cut = s.slice(0, Math.max(0, room - longest)).trimEnd();
  const fence = openFence(cut);
  return fence ? `${cut}\n${fence}` : cut;
}

const AT_LINE = /^(.+?):(\d+)(?:-(\d+))?(?::\d+)*(?=$|[\s,;.)])/;
const UNSAFE = /^[/~]|^[A-Za-z]:|[\\`\u0000-\u001f\u007f]/;
function repoLocation(value, inRepo) {
  const s = value.replace(/\s+/g, ' ').trim().slice(0, 300).replace(/^`+|`+$/g, '');
  const m = AT_LINE.exec(s);
  const path = (m ? m[1] : s.split(/[,;]/)[0]).trim();
  if (!path || UNSAFE.test(path) || path.split('/').includes('..') || (inRepo && !inRepo(path))) return '';
  return m ? `${path}:${m[2]}${m[3] ? `-${m[3]}` : ''}` : path;
}

const BLOCKING = ['critical', 'major'];

export function mergeIssues(challengeVerdict, { minSeverity, inRepo } = {}) {
  const list = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
  const dropped = list(challengeVerdict?.dropped).map((d) => ({ title: line(d.title, MAX_TITLE), lens: line(d.lens, 80), location: line(d.location, 300), reason: line(d.reason, 300) }));
  const floor = SEVERITIES.includes(minSeverity) ? SEVERITIES.indexOf(minSeverity) : SEVERITIES.length - 1;
  const kept = [];
  for (const raw of list(challengeVerdict?.issues)) {
    const lens = String(raw.lens ?? '').toLowerCase().replace(/[^a-z0-9+_-]/g, '').slice(0, 80) || 'core';
    const area = lensesOf({ lens }).map(areaName).join(' + ');
    const title = line(raw.title, MAX_TITLE - area.length - 3);
    const given = line(raw.location, 300);
    const severity = String(raw.severity ?? '').toLowerCase();
    const detail = typeof raw.detail === 'string' ? raw.detail.replace(/\r\n?/g, '\n').trim() : '';
    const inDetail = [...detail.matchAll(CONSEQUENCE)].pop();
    const trailing = TRAILING.exec(detail);
    const blocks = BLOCKING.includes(severity);
    const consequence = (line(raw.consequence) || (trailing ? line(trailing[2]) : '') || (inDetail ? line(inDetail[1]) : '') || (blocks ? title : '')).slice(0, 1000);
    const drop = (reason) => dropped.push({ title, lens, location: given, reason });
    if (!title) drop('no title');
    else if (!SEVERITIES.includes(severity)) drop('unknown severity');
    else if (!given && !blocks) drop('no location');
    else if (!consequence) drop('no consequence');
    else if (SEVERITIES.indexOf(severity) > floor) drop('below minSeverity');
    else {
      const location = repoLocation(typeof raw.location === 'string' ? raw.location : '', inRepo);
      const twin = kept.findIndex((k) => norm(k.location) === norm(location) && norm(k.plain) === norm(title));
      const mine = { severity, lens, area, plain: title, location, consequence, evidence: line(raw.evidence, MAX_EVIDENCE), next: typeof raw.next === 'string' ? raw.next.slice(0, 400) : '', body: cleanDetail(detail.replace(TRAILING, '')) };
      if (twin < 0) kept.push(mine);
      else if (SEVERITIES.indexOf(severity) < SEVERITIES.indexOf(kept[twin].severity)) {
        dropped.push({ title: kept[twin].plain, lens: kept[twin].lens, location: cleanText(kept[twin].location), reason: `duplicate of ${title}` });
        kept[twin] = mine;
      } else drop(`duplicate of ${kept[twin].plain}`);
    }
  }
  kept.sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || (a.location < b.location ? -1 : a.location > b.location ? 1 : 0));
  for (const k of kept.splice(MAX_ISSUES)) dropped.push({ title: k.plain, lens: k.lens, location: cleanText(k.location), reason: 'over the limit' });
  const issues = kept.map((k) => {
    const id = createHash('sha256').update(`${k.lens}|${k.location}|${k.plain}`).digest('hex').slice(0, 12);
    const tail = `\n\nConsequence: ${k.consequence}\n\n<!-- pr-review:issue ${id} -->`;
    const body = fitDetail(k.body, MAX_DETAIL - tail.length);
    const last = FENCE.exec(body.slice(body.lastIndexOf('\n') + 1));
    return {
      id, severity: k.severity, lens: k.lens, title: `${k.area} · ${k.plain}`,
      detail: `${body}${last && /^[ \t]*$/.test(last[2]) ? tail.slice(1) : tail}`.trimStart(),
      location: k.location, consequence: k.consequence, evidence: k.evidence, next: k.next,
    };
  });
  return { issues, dropped };
}
