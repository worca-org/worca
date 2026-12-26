import { icon } from './icons.mjs';

export const RUN_FACTS = Object.freeze([['project', 'Project'], ['branch', 'Branch'], ['group', 'Group']]);
export const GROUP_FACTS = Object.freeze([['project', 'Project'], ['runs', 'Runs'], ['cost', 'Total cost'], ['labels', 'Tags']]);

export function groupKindWord(row) {
  const k = row && row.groupKind;
  return k === 'user' ? 'Group' : k === 'sequence' ? 'Run sequence' : 'Chain';
}

export const groupHrefOf = (row) => `#group/${encodeURIComponent(row.groupId)}`;

export function pageModel(m) {
  const n = m && m.pr && m.pr.number;
  if (n == null || !m.line || !m.line.includes(` · PR #${n}`)) return m;
  return { ...m, line: m.line.split(` · PR #${n}`).join('') };
}

export function runCrumbs(home) {
  if (!home || !home.row) return [];
  const of = home.row.groupKind === 'sequence' && home.total != null ? ` of ${home.total}` : '';
  const last = home.planning ? 'Planning' : home.position != null ? `Run ${home.position}${of}` : 'Run';
  return [{ label: 'Runs', href: '#runs' }, { label: home.row.title, href: groupHrefOf(home.row) }, { label: last }];
}

export function paintCrumbs(nav, crumbs) {
  if (!nav) return;
  const sig = JSON.stringify(crumbs);
  nav.hidden = crumbs.length < 2;
  if (nav.dataset.sig === sig) return;
  nav.dataset.sig = sig;
  const doc = nav.ownerDocument;
  const kids = [];
  crumbs.forEach((c, i) => {
    if (i) {
      const s = doc.createElement('span');
      s.className = 'rd-crumb-sep';
      s.setAttribute('aria-hidden', 'true');
      s.append(icon(doc, 'chevron', 12));
      kids.push(s);
    }
    const last = i === crumbs.length - 1;
    const e = doc.createElement(!last && c.href ? 'a' : 'span');
    e.className = 'rd-crumb';
    e.textContent = c.label;
    e.title = c.label;
    if (last) e.setAttribute('aria-current', 'page'); else if (c.href) e.setAttribute('href', c.href);
    if (c.href === '#runs') e.dataset.crumb = 'runs';
    kids.push(e);
  });
  nav.replaceChildren(...kids);
}

export function buildFacts(doc, rows) {
  const dl = doc.createElement('dl');
  dl.className = 'rd-kv';
  for (const [key, label] of rows) {
    const row = doc.createElement('div');
    row.className = 'rd-kv-row';
    row.dataset.fact = key;
    row.hidden = true;
    const dt = doc.createElement('dt');
    dt.className = 'rd-kv-k';
    dt.textContent = label;
    const dd = doc.createElement('dd');
    dd.className = 'rd-kv-v';
    row.append(dt, dd);
    dl.append(row);
  }
  return dl;
}

export const factRow = (kv, key) => (kv ? kv.querySelector(`:scope > .rd-kv-row[data-fact="${key}"]`) : null);

export function setFactText(kv, key, text, label = '') {
  const row = factRow(kv, key);
  if (!row) return;
  if (label) row.querySelector('.rd-kv-k').textContent = label;
  const v = row.querySelector('.rd-kv-v');
  if (v.textContent !== text) v.textContent = text;
}

const filled = (dd) => [...dd.childNodes].some((n) => (n.nodeType === 3 ? n.data.trim() !== '' : n.nodeType === 1 && !n.hidden));
export function syncFacts(kv) {
  if (!kv) return;
  for (const row of kv.querySelectorAll(':scope > .rd-kv-row')) row.hidden = !filled(row.querySelector('.rd-kv-v'));
}
