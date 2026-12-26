import { runsLineLabels } from '../../src/shared/run-group-words.mjs';
import { h as el, setText, setAttr, setHidden } from './dom.mjs';

const DONE_TONES = new Set(['done', 'review', 'merged']);
const setStyle = (e, k, v) => {
  if (k.startsWith('--')) { if (e.style.getPropertyValue(k) !== v) e.style.setProperty(k, v); } else if (e.style[k] !== v) e.style[k] = v;
};
const pct = (x) => `${Math.round(x * 10000) / 100}%`;

function build(doc, total, flags) {
  const root = el(doc, 'div', 'rl-runs');
  root.setAttribute('role', 'img');
  const track = el(doc, 'span', 'rl-runs-track');
  track.append(el(doc, 'span', 'rl-runs-fill'));
  root.append(track);
  for (let i = 0; i < total; i += 1) root.append(el(doc, 'span', 'rl-runs-dot'));
  if (flags.bubble) {
    const bubble = el(doc, 'span', 'rl-runs-bubble');
    const pill = el(doc, 'span', 'rl-runs-pill');
    pill.append(el(doc, 'span', 'rl-runs-badge'), el(doc, 'span', 'rl-runs-name'), el(doc, 'span', 'rl-runs-word'));
    bubble.append(pill);
    root.append(bubble);
  }
  if (flags.numbers) {
    const ol = el(doc, 'ol', 'rl-runs-nums');
    for (let i = 0; i < total; i += 1) { const li = el(doc, 'li', 'rl-runs-num'); li.textContent = String(i + 1); ol.append(li); }
    root.append(ol);
  }
  return root;
}

export function paintRunsLine(host, line, { size = 'card', numbers = size === 'card', bubble = size === 'card', width } = {}) {
  if (!host) return;
  host.__rlLast = { line, opts: { size, numbers, bubble, width } };
  if (!line || !(line.total > 0)) { setHidden(host, true); return; }
  setHidden(host, false);
  const total = line.total;
  const cur = line.current > 0 ? line.current : 0;
  const done = DONE_TONES.has(line.tone);
  const showBubble = bubble && cur > 0 && !done && size === 'card';
  const flags = { bubble: bubble && size === 'card', numbers: numbers && size === 'card' };
  let root = host.__rl;
  const key = `${size}|${total}|${flags.bubble}|${flags.numbers}`;
  if (!root || root.dataset.key !== key) {
    root = build(host.ownerDocument, total, flags);
    root.dataset.key = key;
    root.dataset.size = size;
    host.__rl = root;
    host.replaceChildren(root);
  }
  setAttr(root, 'data-tone', line.tone);
  setAttr(root, 'data-bubble', showBubble ? 'on' : 'off');
  if (line.aria) setAttr(root, 'aria-label', line.aria);
  const fill = root.querySelector('.rl-runs-fill');
  setStyle(fill, 'width', done ? '100%' : cur > 0 ? pct((cur - 0.5) / total) : '0%');
  const dots = root.querySelectorAll('.rl-runs-dot');
  dots.forEach((d, i) => {
    const k = i + 1;
    setStyle(d, 'left', pct((k - 0.5) / total));
    d.classList.toggle('is-done', done || (cur > 0 && k < cur));
    d.classList.toggle('is-cur', cur > 0 && !done && k === cur);
  });
  const w = Number.isFinite(width) ? width : host.clientWidth;
  const slot = w > 0 ? w / total : Infinity;
  const shown = new Set(runsLineLabels(total, cur, slot));
  if (flags.numbers) {
    const lis = root.querySelectorAll('.rl-runs-num');
    lis.forEach((li, i) => {
      const k = i + 1;
      setStyle(li, 'left', pct((k - 0.5) / total));
      setHidden(li, !shown.has(k));
      li.classList.toggle('is-done', done || (cur > 0 && k < cur));
      li.classList.toggle('is-cur', cur > 0 && !done && k === cur);
    });
    if (shown.size < total) setAttr(root, 'data-thin', ''); else root.removeAttribute('data-thin');
  }
  const b = root.querySelector('.rl-runs-bubble');
  if (b) {
    setHidden(b, !showBubble);
    if (showBubble) {
      setStyle(b, '--at', pct((cur - 0.5) / total));
      let align = total > 1 && cur === 1 ? 'start' : total > 1 && cur === total ? 'end' : 'center';
      if (align === 'center' && w > 0) {
        const half = (b.offsetWidth || 0) / 2;
        const mid = ((cur - 0.5) / total) * w;
        if (half && mid - half < 0) align = 'start'; else if (half && mid + half > w) align = 'end';
      }
      setAttr(b, 'data-align', align);
      setText(b.querySelector('.rl-runs-badge'), String(cur));
      setText(b.querySelector('.rl-runs-name'), line.name || '');
      const word = b.querySelector('.rl-runs-word');
      setText(word, line.word || '');
      setHidden(word, !line.word);
    }
  }
}

export function watchRunsLine(host) {
  const RO = host && host.ownerDocument.defaultView && host.ownerDocument.defaultView.ResizeObserver;
  if (!RO) return () => {};
  let last = -1;
  const ro = new RO(() => {
    const w = host.clientWidth;
    if (w === last || !host.__rlLast) return;
    last = w;
    const { line, opts } = host.__rlLast;
    paintRunsLine(host, line, { ...opts, width: undefined });
  });
  ro.observe(host);
  return () => ro.disconnect();
}
