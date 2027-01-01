export const HERO_SENTENCE = 'What should worca do?';
export const HERO_VERBS = Object.freeze(['create', 'design', 'research', 'fix', 'analyse', 'test']);
export const VERB_HOLD_MS = 4000;
export const FADE_MS = 500;

const graphemes = (s) => (typeof Intl !== 'undefined' && Intl.Segmenter ? Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s), (x) => x.segment) : Array.from(s));

export function createHeroTitle({ doc, win, clock = win, name: initialName = '' }) {
  const make = (cls, text) => { const n = doc.createElement('span'); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const title = doc.createElement('h1');
  title.className = 'chat-home-title';
  let name = typeof initialName === 'string' ? initialName : '';
  let fixed = null;
  const labelFor = () => `${name ? `${name}, what` : 'What'} should worca ${fixed ?? 'do'}?`;
  title.setAttribute('aria-label', labelFor());
  const lead = make('');
  lead.setAttribute('aria-hidden', 'true');
  const paintLead = () => {
    const parts = [];
    if (name) {
      const chars = graphemes(name);
      const end = chars.splice(-3).join('');
      const holder = make('chat-home-name', chars.join(''));
      holder.append(make('chat-home-name-end', `${end},`), doc.createTextNode(' '));
      parts.push(holder);
    }
    parts.push(doc.createTextNode(name ? 'what should worca ' : 'What should worca '));
    lead.replaceChildren(...parts);
  };
  paintLead();
  const slot = make('chat-home-verb');
  slot.setAttribute('aria-hidden', 'true');
  const widest = HERO_VERBS.reduce((a, w) => (w.length > a.length ? w : a), '');
  const sizer = make('chat-home-verb-size', `${widest}?`);
  const line = make('chat-home-verb-line');
  const word = make('chat-home-verb-word');
  line.append(word, make('chat-home-q', '?'));
  slot.append(sizer, line);
  title.append(lead, slot);

  const reduced = () => !!win.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  let i = 0, timer = null, running = false;
  const later = (fn, ms) => { timer = clock.setTimeout(() => { timer = null; if (title.isConnected) fn(); }, ms); };
  const plain = () => { word.textContent = 'do'; line.classList.remove('is-out'); };
  function show(n) {
    i = n;
    word.textContent = HERO_VERBS[i];
    line.classList.remove('is-out');
    later(fadeOut, VERB_HOLD_MS);
  }
  function fadeOut() {
    if (reduced()) { plain(); return; }
    line.classList.add('is-out');
    later(() => show((i + 1) % HERO_VERBS.length), FADE_MS);
  }
  function stop() { if (timer != null) { clock.clearTimeout(timer); timer = null; } }
  plain();
  return {
    el: title,
    start() {
      stop();
      running = true;
      if (fixed != null) { word.textContent = fixed; return; }
      if (reduced()) { plain(); return; }
      show(0);
    },
    stop() { running = false; stop(); },
    setName(next) {
      name = typeof next === 'string' ? next : '';
      paintLead();
      title.setAttribute('aria-label', labelFor());
    },
    setVerb(v) {
      stop();
      line.classList.remove('is-out');
      if (typeof v === 'string' && v) {
        fixed = v;
        word.textContent = v;
        title.setAttribute('aria-label', labelFor());
        return;
      }
      fixed = null;
      title.setAttribute('aria-label', labelFor());
      if (running && !reduced()) show(0); else plain();
    },
  };
}
