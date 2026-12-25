function mentionTokenAt(ta) {
  const upToCaret = ta.value.slice(0, ta.selectionStart ?? 0);
  const at = upToCaret.lastIndexOf('@');
  if (at < 0) return null;
  if (at > 0 && !MENTION_LEFT_BOUNDARY.test(upToCaret[at - 1])) return null;
  const token = upToCaret.slice(at + 1);
  if (/\s/.test(token)) return null;
  return { start: at, token };
}

export function mentionAnchor(ta, tokenStart) {
  const rect = ta.getBoundingClientRect();
  let x = rect.left, y = rect.bottom;
  try {
    const cs = window.getComputedStyle(ta);
    const mirror = document.createElement('div');
    for (const p of ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing',
      'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderWidth', 'boxSizing']) {
      mirror.style[p] = cs[p];
    }
    mirror.style.position = 'fixed';
    mirror.style.visibility = 'hidden';
    mirror.style.whiteSpace = 'pre-wrap';
    mirror.style.overflowWrap = 'break-word';
    mirror.style.width = `${rect.width}px`;
    mirror.textContent = ta.value.slice(0, tokenStart);
    const marker = document.createElement('span');
    marker.textContent = '@';
    mirror.appendChild(marker);
    document.body.appendChild(mirror);
    const lineH = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4 || 18;
    x = rect.left + marker.offsetLeft - ta.scrollLeft;
    y = rect.top + marker.offsetTop + lineH - ta.scrollTop;
    mirror.remove();
  } catch {}
  return { x, y };
}

const MENTION_LEFT_BOUNDARY = /[\s([{'"`,;:]/;
const MENTION_RIGHT_PUNCT = /[)\]}'"`,;:.!?]/;
const MENTION_HL_MAX_CHARS = 20000;
const WIDTH_ROUNDING_PX = 4;

function mentionEndsCleanly(text, end) {
  if (end >= text.length) return true;
  const c = text[end];
  if (/\s/.test(c)) return true;
  if (!MENTION_RIGHT_PUNCT.test(c)) return false;
  const n = text[end + 1];
  return n === undefined || /\s/.test(n) || MENTION_RIGHT_PUNCT.test(n);
}

const mentionRaf = (fn) =>
  (typeof window.requestAnimationFrame === 'function'
    ? window.requestAnimationFrame(fn)
    : setTimeout(fn, 0));

function paintMentionBackdrop(back, text, marks) {
  const nodes = [];
  let at = 0;
  for (let k = 0; k < marks.length; k += 2) {
    if (marks[k] > at) nodes.push(document.createTextNode(text.slice(at, marks[k])));
    const span = document.createElement('span');
    span.className = 'mention-ok';
    span.textContent = text.slice(marks[k], marks[k + 1]);
    nodes.push(span);
    at = marks[k + 1];
  }
  if (at < text.length) nodes.push(document.createTextNode(text.slice(at)));
  if (!text || text.endsWith('\n')) nodes.push(document.createElement('br'));
  back.replaceChildren(...nodes);
}

function syncMentionScroll(ta) {
  const st = ta._mentionHl;
  if (st.back.scrollTop !== ta.scrollTop) st.back.scrollTop = ta.scrollTop;
  if (st.back.scrollLeft !== ta.scrollLeft) st.back.scrollLeft = ta.scrollLeft;
}

function syncMentionGutter(ta) {
  const st = ta._mentionHl;
  const raw = ta.offsetWidth - ta.clientWidth - st.borderX;
  const gutter = raw >= WIDTH_ROUNDING_PX ? Math.round(raw) : 0;
  if (gutter !== st.gutter) {
    st.gutter = gutter;
    st.back.style.paddingRight = `${st.padRight + gutter}px`;
  }
}

function syncMentionMetrics(ta) {
  if (!ta || !ta._mentionHl) return;
  syncMentionGutter(ta);
  syncMentionScroll(ta);
}

export function createMentions({ host: el, deps }) {
  const { shownExtrasNames, newRunHashInput } = deps;

  const mentionPopup = document.createElement('div');

  const mention = { ta: null, items: [], sel: 0, start: 0 };

  function closeMentionPopup() {
    mention.ta = null;
    mention.items = [];
    mentionPopup.hidden = true;
    mentionPopup.textContent = '';
  }

  function renderMentionPopup() {
    mentionPopup.textContent = '';
    mention.items.forEach((name, i) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'mention-item' + (i === mention.sel ? ' sel' : '');
      item.textContent = name;
      // Why: By the time of a click, the textarea has lost focus and its blur has closed this list: no pick.
      item.addEventListener('mousedown', (e) => {
        e.preventDefault();
        applyMention(name);
      });
      mentionPopup.appendChild(item);
    });
    mentionPopup.hidden = mention.items.length === 0;
    if (mention.items.length) {
      const { x, y } = mentionAnchor(mention.ta, mention.start);
      const maxX = Math.max(0, (window.innerWidth || 0) - 330);
      mentionPopup.style.left = `${Math.min(x, maxX)}px`;
      mentionPopup.style.top = `${y + 4}px`;
    }
  }

  function applyMention(name) {
    const ta = mention.ta;
    const caret = ta.selectionStart ?? ta.value.length;
    const before = ta.value.slice(0, mention.start);
    const after = ta.value.slice(caret);
    const inserted = `@${name} `;
    ta.value = before + inserted + after;
    const pos = before.length + inserted.length;
    ta.setSelectionRange(pos, pos);
    closeMentionPopup();
    ta.focus();
    scheduleMentionHighlight(ta);
  }

  function refreshMentionPopup(ta) {
    const tok = mentionTokenAt(ta);
    const names = shownExtrasNames();
    if (!tok || !names.length) return closeMentionPopup();
    const q = tok.token.toLowerCase();
    const starts = names.filter((n) => n.toLowerCase().startsWith(q));
    const contains = q ? names.filter((n) => !n.toLowerCase().startsWith(q) && n.toLowerCase().includes(q)) : [];
    const items = [...starts, ...contains];
    if (!items.length) return closeMentionPopup();
    mention.ta = ta;
    mention.start = tok.start;
    mention.sel = Math.min(mention.sel, items.length - 1);
    if (mention.items.join('\n') !== items.join('\n')) mention.sel = 0;
    mention.items = items;
    renderMentionPopup();
  }

  function attachMentionAutocomplete(ta) {
    ta.addEventListener('input', () => { refreshMentionPopup(ta); newRunHashInput(ta); });
    ta.addEventListener('click', () => refreshMentionPopup(ta));
    ta.addEventListener('blur', () => { if (mention.ta === ta) closeMentionPopup(); deps.newRunHash.get(ta)?.close(); });
    ta.addEventListener('keydown', (e) => {
      // Why: An input method's Enter only confirms the typed text: handled here, it would insert a mention.
      if (e.isComposing) return;
      if (deps.newRunHash.get(ta)?.handleKey(e)) return;
      if (mentionPopup.hidden || mention.ta !== ta) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = mention.items.length;
        mention.sel = (mention.sel + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
        renderMentionPopup();
      } else if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        applyMention(mention.items[mention.sel]);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeMentionPopup();
      }
    });
  }

  let mentionIndex = { byFirstChar: new Map() };

  function rebuildMentionIndex() {
    const byFirstChar = new Map();
    for (const n of shownExtrasNames()) {
      if (!n) continue;
      const bucket = byFirstChar.get(n[0]);
      if (bucket) bucket.push(n); else byFirstChar.set(n[0], [n]);
    }
    for (const bucket of byFirstChar.values()) bucket.sort((a, b) => b.length - a.length);
    mentionIndex = { byFirstChar };
  }

  function scanMentions(text) {
    const marks = [];
    const { byFirstChar } = mentionIndex;
    if (!byFirstChar.size || !text) return marks;
    let i = text.indexOf('@');
    while (i >= 0) {
      if (i === 0 || MENTION_LEFT_BOUNDARY.test(text[i - 1])) {
        const bucket = byFirstChar.get(text[i + 1]);
        if (bucket) {
          for (const name of bucket) {
            const end = i + 1 + name.length;
            if (text.startsWith(name, i + 1) && mentionEndsCleanly(text, end)) {
              marks.push(i, end);
              i = end - 1;
              break;
            }
          }
        }
      }
      i = text.indexOf('@', i + 1);
    }
    return marks;
  }

  function scheduleMentionHighlight(ta) {
    const st = ta && ta._mentionHl;
    if (!st || st.queued) return;
    st.queued = true;
    mentionRaf(() => { st.queued = false; repaintMentionHighlight(ta); });
  }

  function repaintMentionHighlight(ta) {
    const st = ta._mentionHl;
    if (!st) return;
    const text = ta.value;
    const marks = text.length > MENTION_HL_MAX_CHARS ? [] : scanMentions(text);
    const marksKey = marks.length ? marks.join(',') : '';
    if (text !== st.text || marksKey !== st.marksKey) {
      paintMentionBackdrop(st.back, text, marks);
      st.text = text;
      st.marksKey = marksKey;
    }
    syncMentionGutter(ta);
    syncMentionScroll(ta);
  }

  function attachMentionHighlight(ta) {
    if (!ta || ta._mentionHl) return;
    const cs = window.getComputedStyle(ta);
    const num = (v) => parseFloat(v) || 0;
    const wrap = document.createElement('div');
    wrap.className = 'ta-hl';
    const back = document.createElement('div');
    back.className = 'ta-hl-back';
    back.setAttribute('aria-hidden', 'true');
    for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
      wrap.style[`margin${side}`] = cs[`margin${side}`] || '0px';
    }
    ta.parentNode.insertBefore(wrap, ta);
    wrap.append(back, ta);
    ta.style.margin = '0px';
    const st = ta._mentionHl = {
      back,
      queued: false,
      text: null,
      marksKey: null,
      gutter: 0,
      padRight: num(cs.paddingRight),
      borderX: num(cs.borderLeftWidth) + num(cs.borderRightWidth),
    };
    ta.addEventListener('input', () => scheduleMentionHighlight(ta));
    ta.addEventListener('scroll', () => syncMentionScroll(ta));
    if (typeof window.ResizeObserver === 'function') {
      st.ro = new window.ResizeObserver(() => syncMentionMetrics(ta));
      st.ro.observe(ta);
    }
    scheduleMentionHighlight(ta);
  }

  function refreshMentionHighlights() {
    scheduleMentionHighlight(el.prompt);
    scheduleMentionHighlight(el.promptMarkdown);
  }

  function wire() {
    mentionPopup.id = 'mention-popup';
    mentionPopup.className = 'mention-popup';
    mentionPopup.hidden = true;
    document.body.appendChild(mentionPopup);

    attachMentionAutocomplete(el.prompt);
    attachMentionAutocomplete(el.promptMarkdown);

    attachMentionHighlight(el.prompt);
    attachMentionHighlight(el.promptMarkdown);

    if (document.fonts && typeof document.fonts.ready?.then === 'function') {
      document.fonts.ready.then(() => {
        syncMentionMetrics(el.prompt);
        syncMentionMetrics(el.promptMarkdown);
      }).catch(() => {});
    }
  }

  return {
    rebuildMentionIndex, scheduleMentionHighlight, refreshMentionHighlights, wire,
  };
}
