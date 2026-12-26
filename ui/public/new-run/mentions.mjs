// ui/public/new-run/mentions.mjs — @project and @file mentions in a text field: the popup while one is typed, and the tint
// behind a finished one.

// The "@token" under the caret, or null. The "@" must start a word (begin of
// text or after whitespace/punctuation) and the token can't contain spaces.
function mentionTokenAt(ta) {
  const upToCaret = ta.value.slice(0, ta.selectionStart ?? 0);
  const at = upToCaret.lastIndexOf('@');
  if (at < 0) return null;
  if (at > 0 && !MENTION_LEFT_BOUNDARY.test(upToCaret[at - 1])) return null;
  const token = upToCaret.slice(at + 1);
  if (/\s/.test(token)) return null;
  return { start: at, token };
}

// Caret viewport coordinates via a hidden mirror div (textareas expose no
// caret rect). Best-effort: with no layout engine it degrades to the
// textarea's top-left corner, and the popup is clamped to the viewport.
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
  } catch { /* jsdom / measurement failure: anchor to the textarea itself */ }
  return { x, y };
}

// ---------------------------------------------------------------------------
// @-mention highlighting: a mention that names a currently-attached extra file
// renders blue; everything else stays normal ink. A textarea cannot colour part
// of its own text, so each one is wrapped in a `.ta-hl` and given a `.ta-hl-back`
// backdrop that mirrors the same characters. The textarea sits on top with
// transparent glyphs — it keeps the caret, selection, spellcheck, undo stack and
// `.value` semantics; only the colour comes from underneath.
// ---------------------------------------------------------------------------

// What may sit right before a mention's "@". The highlighter and the completion
// popup (mentionTokenAt) both read it, so "bob@example.com" is never a mention.
const MENTION_LEFT_BOUNDARY = /[\s([{'"`,;:]/;
// Punctuation that may TRAIL a mention — but only when it is itself terminal.
const MENTION_RIGHT_PUNCT = /[)\]}'"`,;:.!?]/;
// Past this, colouring is dropped and the backdrop becomes a plain mirror: a
// pasted novel must not turn every keystroke into a full re-layout.
const MENTION_HL_MAX_CHARS = 20000;

// A mention ends cleanly at end-of-text, at whitespace, or at trailing
// punctuation that is followed by end-of-text, whitespace, or more punctuation.
// Punctuation glued to more name characters belongs to a LONGER name, so with
// only "a.txt" attached, "@a.txt.bak" must light up nothing at all — it names a
// file that is not here, and painting its prefix blue is exactly the false claim
// this feature exists to prevent. The same test keeps "@a.txt.", "@a.txt,",
// "@a.txt...", "(@a.txt)" and '"@a.txt".' blue.
function mentionEndsCleanly(text, end) {
  if (end >= text.length) return true;
  const c = text[end];
  if (/\s/.test(c)) return true;
  if (!MENTION_RIGHT_PUNCT.test(c)) return false;
  const n = text[end + 1];
  return n === undefined || /\s/.test(n) || MENTION_RIGHT_PUNCT.test(n);
}

// Resolved through `window.` like the window.ResizeObserver sites in this
// file: a bare lookup would miss a window-only test stub, and
// jsdom 29.1.1 has no rAF at all (measured) — hence the macrotask fallback.
const mentionRaf = (fn) =>
  (typeof window.requestAnimationFrame === 'function'
    ? window.requestAnimationFrame(fn)
    : setTimeout(fn, 0));

// `marks` is a flat [start, end, start, end, ...] list of ranges to paint blue,
// each range including its leading "@".
function paintMentionBackdrop(back, text, marks) {
  const nodes = [];
  let at = 0;
  for (let k = 0; k < marks.length; k += 2) {
    if (marks[k] > at) nodes.push(document.createTextNode(text.slice(at, marks[k])));
    const span = document.createElement('span');
    span.className = 'mention-ok';
    span.textContent = text.slice(marks[k], marks[k + 1]);   // textContent, never innerHTML
    nodes.push(span);
    at = marks[k + 1];
  }
  if (at < text.length) nodes.push(document.createTextNode(text.slice(at)));
  // A textarea reserves a line box for the caret position after a trailing
  // newline, and shows one line when empty; a `white-space:pre-wrap` div drops
  // the line box that would follow its LAST forced break. Add <br> in exactly
  // those two cases and NOT otherwise: an unconditional <br> makes the backdrop
  // one line-height TALLER than the textarea for every prompt that does not end
  // in a newline, which breaks `ta.scrollHeight === back.scrollHeight` — the
  // only reliable metric-drift detector this feature has. One <br> is enough
  // for any number of trailing newlines, because only the final break's line
  // box is dropped. <br> contributes nothing to textContent, so
  // `back.textContent === ta.value` stays exactly true either way.
  if (!text || text.endsWith('\n')) nodes.push(document.createElement('br'));
  // Spread bound: the 20 000-char cap and a minimum mention length of
  // 2 chars ("@" + a 1-char name) cap `marks` at 6 667 pairs, so `nodes` peaks
  // near 13 335 — an order of magnitude under V8's ~65 535 argument limit.
  back.replaceChildren(...nodes);
}

// The backdrop is `overflow:hidden`, which is still programmatically scrollable.
function syncMentionScroll(ta) {
  const st = ta._mentionHl;
  if (st.back.scrollTop !== ta.scrollTop) st.back.scrollTop = ta.scrollTop;
  if (st.back.scrollLeft !== ta.scrollLeft) st.back.scrollLeft = ta.scrollLeft;
}

// An overflowing textarea grows a scrollbar out of its own content width
// (::-webkit-scrollbar is 10px here, and the rule is unqualified
// so it applies to textareas). The backdrop does not scroll and so keeps that
// strip, wrapping a column later than the textarea — a full line of divergence,
// not a nudge. Hand it back the same width: with the shared field rule's padding
// 8px 10px, a 1px border and paddingRight = 10 + 10, the backdrop's content box is
// borderBox - 2 - 10 - 20 = borderBox - 32, and the textarea's is
// clientWidth - 20 = (borderBox - 2 - 10) - 20 = borderBox - 32. Identical.
//
// offsetWidth and clientWidth are INTEGER-ROUNDED, so when the box's edges fall
// on fractional pixels their difference for one and the same box can read a pixel
// more than the borders alone. Taking that literally
// writes a phantom 1px gutter with no scrollbar present, narrowing the
// backdrop's content box and moving a wrap point — exactly the drift this
// function exists to stop. The real scrollbar is 10px, so anything under 4px is
// rounding noise. Under jsdom every geometry read is 0, `raw` is negative, and
// nothing is written.
function syncMentionGutter(ta) {
  const st = ta._mentionHl;
  const raw = ta.offsetWidth - ta.clientWidth - st.borderX;
  const gutter = raw >= 4 ? Math.round(raw) : 0;
  if (gutter !== st.gutter) {
    st.gutter = gutter;
    st.back.style.paddingRight = `${st.padRight + gutter}px`;
  }
}

// Geometry-only refresh: no scan, no DOM rebuild. The metrics can change with
// no `input` and no hook — dragging the resize grip, or a window resize adding
// or removing the scrollbar. (.grid.single is minmax(0,864px),
// so the column really does narrow below an 864px viewport.)
function syncMentionMetrics(ta) {
  if (!ta || !ta._mentionHl) return;
  syncMentionGutter(ta);
  syncMentionScroll(ta);
}

export function createMentions({ host: el, deps }) {
  const { shownExtrasNames, newRunHashInput } = deps;

  // ---------------------------------------------------------------------------
  // @-mention autocomplete: typing "@" in a prompt textarea pops up the attached
  // extra files; pick by mouse or ArrowUp/Down + Enter/Tab. One shared popup
  // serves both the prompt and the markdown textareas.
  // ---------------------------------------------------------------------------
  const mentionPopup = document.createElement('div');

  // Popup state: which textarea it serves, the candidate names, the highlighted
  // row, and where the "@token" being completed starts in the textarea value.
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
    // Prefix matches first, then substring matches — both case-insensitive.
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
      if (e.isComposing) return;   // an IME's Enter confirms its text; it must not attach
      if (deps.newRunHash.get(ta)?.handleKey(e)) return;   // an open `#` search claims Enter, Tab, arrows and Esc first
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

  // Rebuilt only when the attachment set changes — never on the keystroke path.
  // Buckets are keyed by first character and sorted longest-first so the greedy
  // match is the first hit, not a search.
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

  // Flat [start, end, start, end, ...] ranges of valid mentions, each including
  // the leading "@". One left-to-right pass: indexOf skips ordinary text at native
  // speed and real work happens only at an "@", bounded by the number of attached
  // names sharing the next character. Progress is guaranteed: a match sets
  // i = end - 1 where end >= i + 2, so the next indexOf starts strictly ahead.
  function scanMentions(text) {
    const marks = [];
    const { byFirstChar } = mentionIndex;
    if (!byFirstChar.size || !text) return marks;
    let i = text.indexOf('@');
    while (i >= 0) {
      if (i === 0 || MENTION_LEFT_BOUNDARY.test(text[i - 1])) {
        const bucket = byFirstChar.get(text[i + 1]);       // undefined when "@" is last
        if (bucket) {
          for (const name of bucket) {                    // longest first
            const end = i + 1 + name.length;
            if (text.startsWith(name, i + 1) && mentionEndsCleanly(text, end)) {
              marks.push(i, end);
              i = end - 1;                                // resume past the match
              break;
            }
          }
        }
      }
      i = text.indexOf('@', i + 1);
    }
    return marks;
  }

  // One repaint per frame per textarea, at most.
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
    // Compared, never concatenated: a redundant trigger (a pane revealed, extras
    // re-rendered with an unchanged set) must not allocate a copy of the prompt
    // just to decide to do nothing.
    if (text !== st.text || marksKey !== st.marksKey) {
      paintMentionBackdrop(st.back, text, marks);
      st.text = text;
      st.marksKey = marksKey;
    }
    syncMentionGutter(ta);
    syncMentionScroll(ta);
  }

  function attachMentionHighlight(ta) {
    if (!ta || ta._mentionHl) return;                       // idempotent
    const cs = window.getComputedStyle(ta);                 // window.* — bare throws under jsdom
    const num = (v) => parseFloat(v) || 0;                  // jsdom returns "0" / "medium" / ""
    const wrap = document.createElement('div');
    wrap.className = 'ta-hl';
    const back = document.createElement('div');
    back.className = 'ta-hl-back';
    back.setAttribute('aria-hidden', 'true');               // the textarea is the accessible copy
    // The margin must ride on the wrapper, or the textarea starts 11px below the
    // backdrop's top edge (the backdrop is inset:0 on the wrapper's PADDING box,
    // which excludes margins). `cs` is LIVE in a browser, so this loop must run
    // BEFORE `ta.style.margin = '0px'` below — do not reorder. (jsdom snapshots
    // it, so jsdom would not catch the mistake.) The wrapper is inline-block (see
    // the CSS block), so this margin does not collapse away the way a block
    // wrapper's would.
    for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
      wrap.style[`margin${side}`] = cs[`margin${side}`] || '0px';
    }
    // In place: #markdown-pane keeps a sibling ".md file" row after its textarea,
    // and the accordion suite pins the prompt's position in the form.
    ta.parentNode.insertBefore(wrap, ta);
    wrap.append(back, ta);                                  // backdrop first: it stacks below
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
    // A ResizeObserver on the textarea covers the grip drag and every reflow that
    // changes its border box. Resolved through `window.` and typeof-guarded, like
    // the file's other ResizeObserver sites — jsdom 29.1.1 has none (measured), and the one
    // test that stubs it sets window.ResizeObserver only. (Full-page zoom is NOT
    // covered and does not need to be: it scales device pixels, not the CSS-px
    // boxes both layers are laid out in.)
    if (typeof window.ResizeObserver === 'function') {
      st.ro = new window.ResizeObserver(() => syncMentionMetrics(ta));
      st.ro.observe(ta);
    }
    scheduleMentionHighlight(ta);
  }

  // Both textareas at once: called whenever the answer changed for reasons other
  // than typing — files added or removed, a pane or the view revealed.
  function refreshMentionHighlights() {
    scheduleMentionHighlight(el.prompt);
    scheduleMentionHighlight(el.promptMarkdown);
  }

  /** The listeners of the page, put on once by app.js. */
  function wire() {
    mentionPopup.id = 'mention-popup';
    mentionPopup.className = 'mention-popup';
    mentionPopup.hidden = true;
    document.body.appendChild(mentionPopup);

    attachMentionAutocomplete(el.prompt);
    attachMentionAutocomplete(el.promptMarkdown);

    attachMentionHighlight(el.prompt);
    attachMentionHighlight(el.promptMarkdown);

    // A webfont swap changes the line count without changing the textarea's box, so
    // no ResizeObserver fires — but a scrollbar can appear or vanish. jsdom has no
    // document.fonts at all (measured), hence the truthiness guard before the
    // optional chain.
    if (document.fonts && typeof document.fonts.ready?.then === 'function') {
      document.fonts.ready.then(() => {
        syncMentionMetrics(el.prompt);
        syncMentionMetrics(el.promptMarkdown);
      }).catch(() => { /* font loading is best-effort; the next keystroke re-syncs */ });
    }
  }

  return {
    rebuildMentionIndex, scheduleMentionHighlight, refreshMentionHighlights, wire,
  };
}
