import { SCAN_WORDS } from '../../../src/shared/hindsight.mjs';
import { makeButton } from '../button.mjs';
import { hx, setHidden, setText } from '../dom.mjs';
import { announce, withButton } from '../feedback.mjs';
import { DONE_CHECK, renderStatusDot } from '../status-dot.mjs';
import { MONTHS, countOf, dateOf } from './memory-list.mjs';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const STEPS = ['scan', 'judge', 'save'];
const DOING = { state: 'running', dot: 'peach', pulse: true };
const TO_DO = { state: 'waiting', dot: 'todo', pulse: false };
const JUST_NOW_MS = 3_600_000;

const midnight = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
const daysBetween = (from, to) => Math.round((midnight(to) - midnight(from)) / 86_400_000);

function dayName(date, now = new Date()) {
  const days = daysBetween(now, date);
  if (days >= -1 && days <= 1) return ['yesterday', 'today', 'tomorrow'][days + 1];
  if (Math.abs(days) < 7) return WEEKDAYS[date.getDay()];
  const day = `${date.getDate()} ${MONTHS[date.getMonth()]}`;
  return date.getFullYear() === now.getFullYear() ? day : `${day} ${date.getFullYear()}`;
}
const timeOf = (date) => `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;

function resultOf({ added, corrected }) {
  const parts = [added && `${added} added`, corrected && `${corrected} corrected`].filter(Boolean);
  return parts.join(', ') || 'nothing to change';
}

function stepWords({ scanning, fresh }) {
  const runs = countOf(scanning, 'finished run');
  return [fresh === scanning ? `Scanning ${runs}` : `Scanning ${runs}, ${fresh} of them new`, 'Judging what is wrong and what is missing', 'Checking and saving'];
}

export function createHindsightCard(doc, { start, runHref }) {
  let facts = null;
  let chosen = null;
  let refused = '';
  let seenScan = null;
  let isUnfinished = false;
  let wantsFocus = false;
  let shownSteps = '';

  const title = hx(doc, 'h2', { class: 'section-title', tabindex: '-1', text: 'Hindsight' });
  const about = hx(doc, 'p', { class: 'hint', text: 'Scans your finished runs, corrects memories that are wrong and adds new ones that matter.' });
  const sizes = hx(doc, 'div', { class: 'seg', role: 'group', 'aria-label': 'Runs to scan' });
  const scanButton = makeButton(doc, { label: 'Scan runs and update memory', shape: 'pill', variant: 'primary', tone: 'accent', data: { act: 'scan' }, onClick: () => { void scan(); } });
  const result = hx(doc, 'p', { class: 'hint memory-result', role: 'status' });
  const openRun = makeButton(doc, { label: 'Open the run', shape: 'pill', href: '' });
  const next = hx(doc, 'p', { class: 'hint' });
  const full = hx(doc, 'p', { class: 'hint', text: 'Your own lines fill this list, so Hindsight can only correct. Forget one to make room.' });
  const idle = hx(doc, 'div', { class: 'memory-idle' }, hx(doc, 'div', { class: 'memory-sizes' }, hx(doc, 'span', { 'aria-hidden': 'true', text: 'Runs to scan' }), sizes), scanButton);
  const steps = hx(doc, 'ol', { class: 'memory-steps' });
  const el = hx(doc, 'section', { class: 'card memory-card', 'aria-label': 'Hindsight' }, title, about, idle, steps, result, openRun, next, full);

  const sizeNow = () => chosen ?? facts.preselected;

  function paintSizes() {
    if (sizes.children.length !== facts.sizes.length) {
      sizes.replaceChildren(...facts.sizes.map((size) => hx(doc, 'button', { type: 'button', text: size, 'data-size': size, onClick: () => { chosen = size; paintSizes(); } })));
    }
    for (const button of sizes.children) button.setAttribute('aria-pressed', String(Number(button.dataset.size) === sizeNow()));
  }

  function paintSteps() {
    const at = STEPS.indexOf(facts.running.step);
    if (JSON.stringify(facts.running) === shownSteps) return;
    shownSteps = JSON.stringify(facts.running);
    steps.replaceChildren(...stepWords(facts.running).map((words, n) => {
      const dot = renderStatusDot(doc, n < at ? DONE_CHECK : n === at ? DOING : TO_DO);
      return hx(doc, 'li', { 'aria-current': n === at ? 'step' : null }, dot, hx(doc, 'span', { text: words }));
    }));
  }

  function resultText() {
    const { paused, last, first, waiting } = facts;
    if (paused) return SCAN_WORDS.SCAN_PAUSED;
    if (refused) return refused;
    if (isUnfinished) return 'The scan did not finish.';
    if (!last) return first && waiting ? `Not scanned yet. ${countOf(waiting, 'finished run')} ${waiting === 1 ? 'is' : 'are'} waiting.` : SCAN_WORDS.NO_RUNS;
    const isJustNow = last.runId === seenScan && Date.now() - Date.parse(last.at) < JUST_NOW_MS;
    return isJustNow ? `Just now: ${resultOf(last)}.` : `Last scan, ${dayName(dateOf(last.at))}: ${resultOf(last)}.`;
  }

  function takeNews(news) {
    const before = facts;
    facts = news;
    if (!before) return;
    const isEnded = news.last?.runId !== before.last?.runId;
    if (isEnded) seenScan = news.last?.runId;
    if (isEnded || before.running) chosen = null;
    if (isEnded || news.running || before.waiting !== news.waiting || before.paused !== news.paused) refused = '';
    if (before.running || news.running) isUnfinished = !isEnded && !news.running && !news.paused;
    if (news.running && before.running?.step !== news.running.step) announce(stepWords(news.running)[STEPS.indexOf(news.running.step)], doc);
  }

  function paint(news) {
    takeNews(news);
    seenScan = news.running?.runId ?? seenScan;
    const focused = doc.activeElement;
    const { running, paused } = facts;
    paintSizes();
    setHidden(idle, running);
    setHidden(steps, !running);
    if (running) paintSteps();
    setHidden(result, running);
    if (!running) setText(result, resultText());
    const runId = running?.runId ?? paused ?? (isUnfinished ? seenScan : null);
    const href = runId && runHref(runId);
    setHidden(openRun, !href);
    if (href) openRun.setAttribute('href', href);
    setHidden(next, !facts.next);
    if (facts.next) {
      const at = new Date(facts.next.at);
      setText(next, `Next scan: ${dayName(at)}, ${timeOf(at)}`);
    }
    setHidden(full, !facts.full);
    const isLost = !focused || focused === doc.body ? wantsFocus : el.contains(focused) && focused.closest('[hidden]');
    if (isLost && running) title.focus();
    if (running) wantsFocus = false;
  }

  async function scan() {
    wantsFocus = doc.activeElement === scanButton;
    await withButton(scanButton, async () => {
      const { ok, say } = await start(sizeNow());
      refused = ok ? '' : say;
      wantsFocus &&= ok;
      if (facts && !facts.running) setText(result, resultText());
      return { ok };
    }, { busy: 'Starting…', done: 'Started' });
  }

  return { el, paint };
}
