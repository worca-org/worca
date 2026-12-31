import { createHeroTitle } from './home-verbs.mjs';
import { createFeatureBlock } from './home-features.mjs';
import { createHeroFlip } from './home-flip.mjs';
import { createHomePresets } from './home-presets.mjs';

export const FOLLOW_SCAN_MAX = 8;

export async function findFollowingThread(fetchFn, ref, { max = FOLLOW_SCAN_MAX } = {}) {
  const runId = ref && ref.runId;
  const pipelineId = ref && ref.pipelineId;
  if (!runId && !pipelineId) return null;
  let threads = [];
  try {
    const res = await fetchFn('/api/ask/threads?limit=50');
    if (!res || !res.ok) return null;
    const body = await res.json();
    threads = Array.isArray(body && body.threads) ? body.threads : [];
  } catch { return null; }
  const rank = (t) => (t.waiting ? 2 : t.tracking ? 1 : 0);
  const candidates = threads
    .filter((t) => t && typeof t.id === 'string' && Number(t.runLinks) > 0)
    .sort((a, b) => rank(b) - rank(a))
    .slice(0, Math.max(0, max));
  for (const t of candidates) {
    try {
      const res = await fetchFn(`/api/ask/threads/${encodeURIComponent(t.id)}`);
      if (!res || !res.ok) continue;
      const body = await res.json();
      const links = Array.isArray(body && body.runLinks) ? body.runLinks : [];
      if (links.some((l) => l && ((runId && l.runId === runId) || (pipelineId && l.pipelineId === pipelineId)))) return t.id;
    } catch {}
  }
  return null;
}

const arr = (v) => (Array.isArray(v) ? v.filter(Boolean) : []);

export function createChatHome({ doc, host, heroSlot = null, deps, timers = null, storage = null }) {
  const win = doc.defaultView || globalThis;
  const clock = timers && typeof timers.setInterval === 'function' ? timers : win;
  const page = host.closest('[data-chat-page]');
  const section = host.closest('section[data-view="chat"]');
  const st = { visiting: false, visit: 0 };

  const hero = createHeroTitle({ doc, win, clock, name: (typeof deps.greetingName === 'function' && deps.greetingName()) || '' });
  const title = hero.el;
  host.insertBefore(title, heroSlot && heroSlot.parentNode === host ? heroSlot : host.firstChild);

  const features = createFeatureBlock({
    doc, storage, timers: clock,
    deps,
    getRuns: () => {
      let r = null;
      try { r = typeof deps.runs === 'function' ? deps.runs() : null; } catch { r = null; }
      return { live: arr(r && r.live), finished: arr(r && r.finished) };
    },
  });
  const body = doc.createElement('div');
  body.className = 'chat-home-body';
  const presetsUi = createHomePresets({
    doc, onUse: (id) => { if (typeof deps.usePreset === 'function') deps.usePreset(id); },
    onMore: () => deps.navigate((typeof deps.level === 'function' ? deps.level() : 'expert') === 'simple' ? '#new' : '#settings/presets'),
  });
  body.append(features.el, presetsUi.el);
  host.appendChild(body);
  const flip = createHeroFlip({ doc, win, page, parts: () => [title, features.el, presetsUi.el] });
  const onHomeScroll = () => features.closeMenu();
  host.addEventListener('scroll', onHomeScroll, { passive: true });

  let presets = null;
  function paintPresets() { presetsUi.render({ presets: presets?.presets || [], target: presets?.target || null, workflowNames: presets?.workflowNames ?? null }); }
  async function loadPresets(token) {
    let got = null;
    try { got = typeof deps.presets === 'function' ? await deps.presets() : null; } catch { got = null; }
    if (token !== st.visit) return;
    presets = got && Array.isArray(got.presets) ? got : { presets: [], target: null };
    paintPresets();
  }
  async function loadFlags(token) {
    let got = null;
    try { got = typeof deps.flags === 'function' ? await deps.flags() : null; } catch { got = null; }
    if (token !== st.visit || !got) return;
    features.setFlags(got);
  }
  async function loadPins(token) {
    let pins = null;
    let list = null;
    try { pins = typeof deps.pins === 'function' ? await deps.pins() : null; } catch { pins = null; }
    try { list = typeof deps.workflows === 'function' ? await deps.workflows() : null; } catch { list = null; }
    if (token !== st.visit) return;
    features.setPins({ ...(Array.isArray(pins) ? { pins } : {}), ...(list && Array.isArray(list.list) ? { workflows: list.list.filter((w) => w && typeof w.id === 'string') } : {}) });
  }

  function visible() {
    if (page && page.dataset.view !== 'home') return false;
    if (section && (section.hidden || section.classList.contains('hidden'))) return false;
    return true;
  }
  function visit() {
    st.visiting = true;
    hero.start();
    const token = ++st.visit;
    presets = null;
    void loadFlags(token);
    void loadPins(token);
    void loadPresets(token);
    features.loadDesigns();
  }
  function leave() {
    st.visiting = false;
    hero.stop();
    st.visit += 1;
    features.closeMenu();
  }
  function sync() {
    const v = visible();
    if (v && !st.visiting) visit();
    else if (!v && st.visiting) leave();
  }
  const mo = typeof win.MutationObserver === 'function' ? new win.MutationObserver(sync) : null;
  if (mo && page) mo.observe(page, { attributes: true, attributeFilter: ['data-view'] });
  if (mo && section) mo.observe(section, { attributes: true, attributeFilter: ['class', 'hidden'] });
  sync();

  return {
    update(data) {
      if (!data || typeof data !== 'object') return;
      if (data.flags) features.setFlags(data.flags);
      if (typeof deps.designOn === 'function') features.setDesignOn(deps.designOn());
      if (st.visiting) features.loadDesigns();
    },
    showDesign(opts) {
      features.showDesign(opts);
      if (st.visiting) features.loadDesigns();
    },
    pushDesignFrame(f) { if (st.visiting) features.pushDesignFrame(f); },
    onHello() { if (st.visiting) features.loadDesigns(); },
    armFlip() { return !!page && page.dataset.view === 'home' && flip.arm(); },
    setName(n) { hero.setName(n); },
    setDesignVerb(on) { hero.setVerb(on ? 'design' : null); },
    destroy() {
      if (mo) mo.disconnect();
      host.removeEventListener('scroll', onHomeScroll);
      leave();
      flip.destroy();
      features.destroy();
      title.remove();
      body.remove();
    },
  };
}
