export const HERO_SENTENCE = 'What should worca do?';
export const HERO_VERBS = Object.freeze(['create', 'design', 'research', 'fix', 'analyse', 'test']);
export const VERB_HOLD_MS = 4000;
export const FADE_MS = 500;

export function createHeroTitle({ doc, win, clock = win }) {
  const make = (cls, text) => { const n = doc.createElement('span'); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const title = doc.createElement('h1');
  title.className = 'chat-home-title';
  title.setAttribute('aria-label', HERO_SENTENCE);
  const lead = make('', 'What should worca ');
  lead.setAttribute('aria-hidden', 'true');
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
  let i = 0, timer = null, fixed = null, running = false;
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
    setVerb(v) {
      stop();
      line.classList.remove('is-out');
      if (typeof v === 'string' && v) {
        fixed = v;
        word.textContent = v;
        title.setAttribute('aria-label', `What should worca ${v}?`);
        return;
      }
      fixed = null;
      title.setAttribute('aria-label', HERO_SENTENCE);
      if (running && !reduced()) show(0); else plain();
    },
  };
}
