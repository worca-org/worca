import { makeButton } from '../button.mjs';
import { hx, setHidden, setText } from '../dom.mjs';
import { jsonResult, refusalText } from '../http.mjs';
import { createHindsightCard } from './hindsight-card.mjs';
import { countOf, createMemoryList } from './memory-list.mjs';

const EMPTY = {
  project: 'Nothing yet. Add one, tell the chat "remember that…", or let Hindsight scan your runs.',
  everywhere: 'Nothing yet. Lines here go to every project.',
};
const TITLE = { project: 'This project', everywhere: 'Everywhere' };
const number = new Intl.NumberFormat('en');

let shownTexts = 0;

function createTextCard(doc) {
  shownTexts += 1;
  const words = hx(doc, 'p', { class: 'hint' });
  const block = hx(doc, 'pre', { class: 'memory-text-block', id: `memory-text-${shownTexts}`, tabindex: '0', role: 'region', 'aria-label': 'What agents get', hidden: true });
  const toggle = makeButton(doc, { label: 'Show', size: 'small', data: { act: 'show' }, onClick: () => show(block.hidden) });
  toggle.setAttribute('aria-controls', block.id);
  const el = hx(doc, 'section', { class: 'card memory-card memory-agents', 'aria-label': 'What agents get' }, hx(doc, 'h2', { class: 'section-title', text: 'What agents get' }), words, toggle, block);

  function show(isShown) {
    setHidden(block, !isShown);
    setText(toggle.querySelector('span'), isShown ? 'Hide' : 'Show');
    toggle.setAttribute('aria-expanded', String(isShown));
    if (isShown) block.scrollIntoView?.({ block: 'nearest' });
  }
  function paint({ text, size }) {
    setText(words, text ? `${countOf(size.lines, 'line')}, about ${number.format(size.tokens)} tokens. This is all of it.` : 'Nothing. With empty lists, agents get no memory text at all.');
    setText(block, text);
    setHidden(toggle, !text);
    if (!text) show(false);
  }
  show(false);
  return { el, paint };
}

function linesText(lines) {
  if (lines === null) return 'The file cannot be read';
  return lines ? countOf(lines, 'line') : 'Nothing yet';
}

function createProjectTable(doc) {
  const rows = hx(doc, 'tbody');
  const headRow = hx(doc, 'tr', {}, ['Project', 'Memory'].map((text) => hx(doc, 'th', { scope: 'col', text })), hx(doc, 'th', { scope: 'col' }, hx(doc, 'span', { class: 'sr-only', text: 'Open' })));
  const table = hx(doc, 'table', { class: 'table' }, hx(doc, 'thead', {}, headRow), rows);
  const card = hx(doc, 'div', { class: 'card memory-projects' }, table);
  const jump = hx(doc, 'button', { class: 'row-btn memory-jump', type: 'button', text: 'Projects' });
  const head = hx(doc, 'div', { class: 'memory-head' }, hx(doc, 'h2', { class: 'section-title' }, jump));
  let shown = '';

  function paint(projects) {
    setHidden(head, !projects.length);
    setHidden(card, !projects.length);
    if (JSON.stringify(projects) === shown) return;
    shown = JSON.stringify(projects);
    const focused = rows.contains(doc.activeElement) ? doc.activeElement.getAttribute('href') : null;
    rows.replaceChildren(...projects.map(({ key, name, lines }) => {
      const open = makeButton(doc, { label: 'Open', ariaLabel: `Open the memory of ${name}`, size: 'small', href: `#projects/${encodeURIComponent(key)}/memory` });
      return hx(doc, 'tr', {}, hx(doc, 'td', { class: 'table-main', text: name }), hx(doc, 'td', { text: linesText(lines) }), hx(doc, 'td', { class: 'num' }, open));
    }));
    if (focused) [...rows.querySelectorAll('a')].find((link) => link.getAttribute('href') === focused)?.focus();
  }
  return { head, card, jump, paint };
}

export function createMemoryPage(host, { project = null, runs = () => [], drafts = new Map() } = {}) {
  const doc = host.ownerDocument;
  const life = new AbortController();
  let reads = 0;
  let writes = 0;
  let writing = 0;
  let isShown = false;

  const problemText = hx(doc, 'span');
  const again = makeButton(doc, { label: 'Try again', size: 'small', onClick: () => { void load(); } });
  const problem = hx(doc, 'div', { class: 'hint err memory-problem', role: 'status', hidden: true }, problemText, again);
  const scroller = hx(doc, 'div', { class: 'memory-lists' });
  const side = hx(doc, 'div', { class: 'memory-side' });
  const page = hx(doc, 'div', { class: 'memory-page' }, problem, hx(doc, 'div', { class: 'memory-cols', hidden: true }, scroller, side));
  const [, cols] = page.children;

  const runHref = (runId) => {
    if (!project) return null;
    const live = [...runs()].find((run) => run.pipelineId === runId && !run.settled);
    return live ? `#running/${encodeURIComponent(live.runId)}` : `#history/${encodeURIComponent(project)}/${encodeURIComponent(runId)}`;
  };

  const refused = (answer, method) => ({ ...answer, say: refusalText(answer.status, answer.data, method) });
  async function tracked(send) {
    writes += 1;
    writing += 1;
    try { return await send(); } finally {
      writing -= 1;
      writes += 1;
      void load();
    }
  }
  const writeTo = (where) => (method, path, body) => tracked(async () => {
    const answer = await jsonResult(method, `/api/memory/lines${path}`, { where, ...(where === 'project' && { project }), ...body });
    return answer.ok ? answer : refused(answer, method);
  });

  const onAction = () => { for (const list of Object.values(lists)) list.dropUndo(); };
  const lists = Object.fromEntries((project ? ['project', 'everywhere'] : ['everywhere']).map((where) => [where, createMemoryList(doc, {
    where, title: TITLE[where], emptyText: EMPTY[where], write: writeTo(where), runHref, onAction,
  })]));
  const jumpTo = (head, first) => () => { scroller.scrollTop = first.offsetTop - head.offsetHeight; };
  for (const { head, status, body, jump } of Object.values(lists)) {
    jump.addEventListener('click', jumpTo(head, status));
    scroller.append(head, status, body);
  }

  const table = project ? null : createProjectTable(doc);
  if (table) {
    table.jump.addEventListener('click', jumpTo(table.head, table.card));
    scroller.append(table.head, table.card);
  }
  const card = project ? createHindsightCard(doc, { start: startScan, runHref }) : null;
  const textCard = createTextCard(doc);
  if (card) side.append(card.el);
  side.append(textCard.el);
  host.replaceChildren(page);

  function startScan(scanRuns) {
    return tracked(async () => {
      const answer = await jsonResult('POST', '/api/memory/scan', { project, scanRuns });
      if (!answer.ok) return refused(answer, 'POST');
      onAction();
      return answer;
    });
  }

  function restoreDrafts() {
    for (const [where, kept] of Object.entries(drafts.get(project) ?? {})) lists[where]?.restore(kept);
    drafts.delete(project);
  }

  function paint({ lists: read, hindsight, projects, ...text }) {
    for (const [where, list] of Object.entries(read)) lists[where]?.paint(list);
    card?.paint(hindsight);
    table?.paint(projects);
    textCard.paint(text);
    setHidden(problem, true);
    setHidden(cols, false);
    if (!isShown) restoreDrafts();
    isShown = true;
  }

  async function load() {
    const mine = reads += 1;
    const stamp = writes;
    const { ok, status, data, aborted } = await jsonResult('GET', project ? `/api/memory?project=${encodeURIComponent(project)}` : '/api/memory', null, { signal: life.signal, aborted: true });
    if (aborted || life.signal.aborted || mine !== reads || writing || stamp !== writes) return;
    if (ok && data.lists) { paint(data); return; }
    setText(problemText, refusalText(status, data, 'GET'));
    setHidden(problem, false);
  }

  function destroy() {
    life.abort();
    const kept = Object.entries(lists).map(([where, list]) => [where, list.drafts()]).filter(([, texts]) => texts.length);
    if (kept.length) drafts.set(project, Object.fromEntries(kept));
  }

  return {
    load,
    isTyped: () => Object.values(lists).some((list) => list.isTyped()),
    discard: () => { for (const list of Object.values(lists)) list.discard(); },
    destroy,
  };
}
