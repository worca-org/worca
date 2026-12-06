// test/ui-design-studio.test.mjs — a design chat on the Chat page (ui/public/design/studio.mjs, docs/design.md "In the
// chat"): the dock in the chat column with its bar (kind, All designs, More), the stage in the tool panel's Design tab
// (attachStage / detachStage), the frames' route to both, pins, the plan list's Retry, Export, pictures, and the new
// design's start. The rig is a JSDOM page holding the chat slot and the tab's host, its window on the fake clock (as
// test/helpers/design-stage-rig.mjs), and a fake `fetch` by route.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { fakeClock } from './helpers/design-clock.mjs';
import { DID, BID, A1, build, plan, agent, snapshot } from './helpers/design-stage-frames.mjs';
import { createDesignStudio, createDesignStartPage } from '../ui/public/design/studio.mjs';
import { takeStart } from '../ui/public/design/library.mjs';
import { createDesignMemory, DESIGN_KEY } from '../ui/public/design/design-memory.mjs';
import { createDesignStartSettings, _resetDesignStartSettings } from '../ui/public/design/start-settings.mjs';

const trackDom = useDomRelease(afterEach);
const mounted = [];
afterEach(() => { while (mounted.length) mounted.pop().destroy(); _resetDesignStartSettings(); });

const NS = 'worca-design';
const NEW_ID = 'd_0000000000aa';
const flush = () => new Promise((resolve) => setImmediate(resolve));
const reply = (status, body) => {
  const text = JSON.stringify(body);
  return { ok: status >= 200 && status < 300, status, json: async () => JSON.parse(text), text: async () => text };
};
const DETAIL = { design: { id: DID, kind: 'web', title: 'Apsida landing page', version: 0, threadId: 'ask_1' }, plan: null, build: null, sections: [], versions: [] };
const ROW = { id: BID, designId: DID, round: 1, kind: 'first', status: 'building', reason: null, agentsTotal: 1, layers: 0, costUsd: 0, costKnown: true, startedAt: '2026-11-05T10:00:00Z', endedAt: null };

/**
 * @param {{detail?: object, detailStatus?: number, createChat?: Function, promptAnswers?: Array<object|null>,
 *   confirmAnswers?: boolean[], pictures?: object[], attach?: boolean, designId?: string, start?: boolean}} [o]
 *   `attach` (default true) mounts the Design tab at once; `showStage` attaches it on demand otherwise. `start` mounts
 *   the new design's start page instead of a studio, with `all` and `onAll` passed to it. `list` is the answer of
 *   GET /api/design (default `[]`); `limits` of GET /api/design/limits (absent: the 404); `images` of GET /api/images
 *   (absent: the 404). `creates` is a queue of [status, body] answers to POST /api/design, one per post; past its end
 *   (or with none) the post gets the 201.
 */
function rig({ detail = DETAIL, detailStatus, createChat, promptAnswers = [], confirmAnswers = [], pictures, attach = true, designId = DID, start = false, setComposer, onCards,
  list = [], limits, all = false, onAll, images, creates = [], designs, onSwitch, memory } = {}) {
  // `hold.on` makes every GET of the design's detail wait for `hold.release()`.
  const hold = { on: false, p: null, release: () => {} };
  hold.p = new Promise((res) => { hold.release = res; });
  const clock = fakeClock();
  const dom = trackDom(new JSDOM('<!doctype html><html><body><header id="head"><span id="hs"></span></header><div id="slot"></div><div id="tab"></div></body></html>', { url: 'http://localhost/' }));
  const win = dom.window;
  const doc = win.document;
  win.Element.prototype.scrollIntoView = function scrollIntoView() {};
  Object.assign(win, { setTimeout: clock.set, clearTimeout: clock.clear, requestAnimationFrame: clock.raf, cancelAnimationFrame: clock.cancelRaf });
  Object.defineProperty(win, 'performance', { configurable: true, value: { now: () => clock.now, timeOrigin: 0 } });
  win.matchMedia = (query) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} });
  const posts = []; const gets = []; const sent = []; const ws = []; const nav = []; const titles = []; let shown = 0;
  async function fetch(url, init = {}) {
    const method = String(init.method ?? 'GET').toUpperCase();
    if (method === 'PATCH' || method === 'DELETE') {
      const body = init.body == null ? null : JSON.parse(init.body);
      sent.push({ method, url, ...(body ? { body } : {}) });
      return method === 'PATCH' ? reply(200, { ...detail?.design, ...body }) : reply(200, { ok: true });
    }
    if (method === 'POST') {
      const body = JSON.parse(init.body ?? '{}');
      posts.push({ url, body });
      if (url === '/api/design') {
        const next = creates.shift();
        if (next) return reply(...next);
        return reply(201, { design: { id: NEW_ID, kind: body.kind, title: 'Untitled design', version: 0, threadId: 'ask_2' }, threadId: 'ask_2' });
      }
      if (/\/preview-token$/.test(url)) return reply(200, { base: '/design-preview/TOK', expiresAt: clock.now + 43200000 });
      return reply(404, { error: 'not found' });
    }
    gets.push(url);
    if (url === '/api/design') return reply(200, list);
    if (url === '/api/design/limits' && limits !== undefined) return reply(200, limits);
    if (url === '/api/images' && images !== undefined) return reply(200, images);
    if (/^\/api\/design\/d_[0-9a-f]{12}$/.test(url)) { if (hold.on) await hold.p; }
    if (/^\/api\/design\/d_[0-9a-f]{12}$/.test(url)) return detailStatus ? reply(detailStatus, { error: 'Design not found' }) : reply(200, detail);
    if (url === `/api/design/${DID}/pictures` && pictures !== undefined) return reply(200, pictures);
    return reply(404, { error: 'not found' });
  }
  const slot = doc.getElementById('slot');
  const tab = doc.getElementById('tab');
  const deps = { doc, win, host: slot, fetch, navigate: (h) => nav.push(h), ...(setComposer ? { setComposer } : {}), ...(onCards ? { onCards } : {}) };
  if (start) {
    const page = createDesignStartPage({ ...deps, all, ...(onAll ? { onAll } : {}) });
    mounted.push(page);
    return { page, win, doc, clock, q: (s) => doc.querySelector(s), posts, gets, nav, tick: flush };
  }
  let studio = null;
  studio = createDesignStudio({
    ...deps, designId, headSlot: doc.getElementById('hs'), sendWs: (m) => ws.push(m), ...(designs ? { designs } : {}), ...(onSwitch ? { onSwitch } : {}), ...(memory ? { memory } : {}),
    // The real dock puts the plan list in its column; the stand-in does the same.
    createChat: createChat || ((o) => { o.host.append(o.planList.el); return { destroy() {} }; }),
    prompt: () => Promise.resolve(promptAnswers.shift() ?? null),
    confirm: () => Promise.resolve(confirmAnswers.shift() ?? false),
    showStage: () => { shown += 1; return studio.attachStage(tab); },
    setTitle: (t) => titles.push(t),
  });
  mounted.push(studio);
  if (attach) void studio.attachStage(tab);
  const q = (sel) => doc.querySelector(sel);
  const qa = (sel) => doc.querySelectorAll(sel);
  const readied = new WeakSet();
  const post = (f, data) => { win.dispatchEvent(Object.assign(new win.Event('message'), { source: f.contentWindow, origin: 'null', data })); };
  const fireStageMsg = (t, fields = {}) => {
    const f = [...doc.querySelectorAll('iframe')].find((x) => !x.classList.contains('is-next'));
    const n = /#n=([^&#]*)$/.exec(f.getAttribute('src'))[1];
    if (!readied.has(f)) {
      readied.add(f);
      f.contentWindow.postMessage = () => {};
      post(f, { ns: NS, v: 1, n, t: 'ready', mode: /\/(build|run)\/#n=/.exec(f.getAttribute('src'))[1], vw: 1440, vh: 900, dpr: 1 });
    }
    post(f, { ...fields, ns: NS, v: 1, n, t });
  };
  const settle = async () => { await studio.ready; for (let i = 0; i < 6; i += 1) await flush(); };
  return { hold, studio, win, doc, clock, q, qa, posts, gets, sent, ws, nav, titles, shown: () => shown, fireStageMsg, settle, paint: () => clock.frame(), tick: flush, slot, tab };
}

test('one head row: the kind and ⋯ sit beside the title, ⋯ leads to All designs; the dock is made with P5\'s names', async () => {
  const made = [];
  const { q, nav, settle } = rig({ createChat: (o) => { made.push(o); return { destroy() {} }; }, attach: false });
  await settle();
  assert.equal(q('#hs .chat-head-kind').textContent, 'Web page');
  assert.equal(q('#slot .dz-chat-bar'), null, 'no bar of its own over the dock');
  for (const k of ['confirm', 'design', 'doc', 'fetch', 'host', 'initial', 'onRestored', 'planList', 'renderMarkdown', 'sendWs', 'setPick', 'unpin', 'pictures']) assert.ok(k in made[0], k);
  assert.ok(made[0].host.classList.contains('dz-chat-slot'));
  q('#hs [data-dz-more]').click();
  q('.menu.dz-more .menu-item').click();
  assert.deepEqual([q('.menu.dz-more .menu-item').textContent, nav], ['All designs', ['#design']]);
  assert.equal(q('#tab').children.length, 0, 'no stage until the Design tab mounts');
});
test('a missing design says so with All designs; a failed load has Try again', async () => {
  let r = rig({ detailStatus: 404 });
  await r.settle();
  assert.match(r.q('#slot').textContent, /Design not found/);
  assert.equal(r.q('#slot [data-dz-retry]'), null);
  r = rig({ detailStatus: 500 });
  await r.settle();
  assert.match(r.q('#slot').textContent, /Could not load the design/);
  assert.ok(r.q('#slot [data-dz-retry]'));
});
test('the Design tab: attach builds the stage there and subscribes; detach leaves no timer, frame or window listener (review M9)', async () => {
  const live = new Map();
  const { studio, win, clock, q, ws, settle, fireStageMsg } = rig({ detail: { ...DETAIL, build: ROW }, attach: false });
  await settle();   // the chat column's own listeners (More's menu) stay with the chat: counted from here on
  const add = win.addEventListener.bind(win); const remove = win.removeEventListener.bind(win);
  win.addEventListener = (t, fn, o) => { live.set(fn, t); add(t, fn, o); };
  win.removeEventListener = (t, fn, o) => { live.delete(fn); remove(t, fn, o); };
  await studio.attachStage(q('#tab')); await settle();
  assert.ok(q('#tab > .dz-stage'));
  assert.ok(ws.some((m) => m.type === 'subscribe' && m.designBuildId === BID));
  fireStageMsg('rects', { scrollX: 0, scrollY: 0, vw: 1440, vh: 900, docH: 4000, sections: [] });
  studio.pushFrame(plan(['hero']));
  assert.ok(clock.pending() > 0);
  studio.detachStage();
  // focusin, keyup and mouseout are jsdom's selector engine's own (@asamuzakjp/dom-selector), registered on first use.
  const ours = [...live.values()].filter((t) => !['focusin', 'keyup', 'mouseout'].includes(t));
  assert.deepEqual([ours, clock.pending(), studio.hasStage()], [[], 0, false]);
  assert.ok(q('.dz-chat-slot'), 'the chat stays');
});
test('frames: only this design reaches the stage and the dock; the plan list follows; design-restored too; a pick becomes a labelled pin', async () => {
  const frames = []; const pins = [];
  const createChat = (o) => { o.host.append(o.planList.el); return { pushDesignFrame: (f) => frames.push(f), addPin: (p) => pins.push(p), destroy() {} }; };
  const { studio, q, settle, paint, fireStageMsg } = rig({ detail: { ...DETAIL, design: { ...DETAIL.design, version: 1 } }, createChat });
  await settle();
  studio.pushFrame(build('building', { designId: 'd_other' }));
  assert.equal(frames.length, 0);
  studio.pushFrame(build('building'));
  studio.pushFrame(plan(['hero', 'price'])); paint();
  assert.equal(q('.dz-plan .dz-meta').textContent, '2 sections');
  studio.pushFrame({ type: 'design-restored', designId: DID, version: 3, restoredFrom: 1, ts: 1 });
  assert.equal(frames.at(-1).type, 'design-restored');
  fireStageMsg('picked', { id: 'hero', path: 'p', tag: 'h1', text: 'Ship it', html: 'h', rect: [1, 2, 3, 4] });
  assert.equal(pins[0].id, 'hero');
  assert.match(pins[0].label, /"Ship it"/);
});
test('Point at the page with the Design tab away opens it first; unpin and onRestored reach the stage', async () => {
  let chat = null;
  const { studio, qa, settle, shown, tick } = rig({ detail: { ...DETAIL, design: { ...DETAIL.design, version: 1 } }, createChat: (o) => { chat = o; return { destroy() {} }; }, attach: false });
  await settle();
  chat.setPick(true); await settle();
  assert.equal(shown(), 1, 'the Design tab opens');
  assert.equal(studio.stage().model().wantPick, true);
  chat.unpin('hero', 'p');
  assert.deepEqual(studio.stage().model().pins, []);
  const docs = qa('iframe').length;
  chat.onRestored(); await tick();
  assert.equal(qa('iframe').length, docs + 1, 'onRestored loads the run doc again');
});
test('More: Rename PATCHes and repaints the Chat head; Delete is off while the build is open, paused too, and leads to the design start', async () => {
  const { studio, q, qa, sent, nav, titles, settle, tick } = rig({ detail: { ...DETAIL, design: { ...DETAIL.design, status: 'building' } }, promptAnswers: [{ title: 'Ship radar' }], confirmAnswers: [true] });
  await settle();
  const btn = q('#hs [data-dz-more]');
  assert.equal(btn.getAttribute('aria-label'), 'More');
  const items = () => [...qa('.menu.dz-more .menu-item')].slice(1);   // after All designs: Rename, Delete
  btn.click();
  assert.equal(items()[1].getAttribute('aria-disabled'), 'true', 'building');
  btn.click();
  studio.pushFrame(build('paused'));
  btn.click();
  assert.equal(items()[1].getAttribute('aria-disabled'), 'true', 'paused');
  btn.click();
  studio.pushFrame(build('stopped'));
  btn.click();
  assert.equal(items()[1].hasAttribute('aria-disabled'), false, 'stopped');
  items()[0].click(); await tick(); await tick();
  assert.deepEqual(sent.at(-1), { method: 'PATCH', url: `/api/design/${DID}`, body: { title: 'Ship radar' } });
  assert.deepEqual(titles, ['Ship radar']);
  btn.click(); items()[1].click(); await tick(); await tick();
  assert.deepEqual(sent.at(-1), { method: 'DELETE', url: `/api/design/${DID}` });
  assert.equal(nav.at(-1), '#design');
});
test('the Plan list\'s Retry posts continue once and shows the refusal', async () => {
  const { studio, win, q, posts, settle, tick, paint } = rig({ detail: { ...DETAIL, build: ROW } });
  await settle();
  studio.pushFrame(plan(['hero'])); studio.pushFrame(build('stopped'));
  studio.pushFrame({ type: 'design-section', designId: DID, buildId: BID, seq: 9000, ts: 1, sectionId: 'hero', status: 'stopped', agentId: null, summary: '' });
  paint();
  const b = q('.dz-retry-row button');
  b.click(); b.dispatchEvent(new win.Event('click'));
  await tick();
  assert.deepEqual(posts.filter((p) => p.url.endsWith('/continue')).map((p) => p.body), [{ sections: ['hero'] }]);
  await tick(); await tick();
  assert.equal(q('.dz-retry-row small').textContent, 'Could not retry');
  assert.equal(b.disabled, false);
});
test('Export follows the round: hidden until done, shown by a done frame or a restore; the HUD Export opens its menu', async () => {
  const { studio, win, q, settle, paint } = rig({ detail: { ...DETAIL, build: ROW } });
  await settle();
  const head = q('.dz-stage-head .dz-menu-anchor > button');
  assert.equal(head.hidden, true);
  studio.pushFrame(build('done')); paint();
  assert.equal(head.hidden, false);
  const hudExport = [...win.document.querySelectorAll('.dz-hud button')].find((b) => b.textContent === 'Export');
  hudExport.dispatchEvent(new win.MouseEvent('click', { bubbles: true, detail: 1 }));
  assert.equal(q('.menu.dz-export').hidden, false);
  studio.pushFrame(build('building', { round: 2, kind: 'change' }));
  assert.equal(head.hidden, true, 'a new round: nothing to export');
  studio.pushFrame({ type: 'design-restored', designId: DID, version: 1, restoredFrom: 1, ts: 1 });
  assert.equal(head.hidden, false);
});
test('a snapshot moves Export as a design-build frame does; another design\'s or an older round\'s moves nothing', async () => {
  const { studio, q, settle, paint } = rig({ detail: { ...DETAIL, design: { ...DETAIL.design, status: 'building' }, build: ROW } });
  await settle();
  const head = q('.dz-stage-head .dz-menu-anchor > button');
  studio.pushFrame(snapshot({ build: { ...snapshot().build, status: 'done' } })); paint();
  assert.equal(head.hidden, false, 'the round ended while the socket was down');
  studio.pushFrame({ ...snapshot({ build: { ...snapshot().build, status: 'building' } }), designId: 'd_0000000000bb' }); paint();
  assert.equal(head.hidden, false);
  studio.pushFrame(build('building', { buildId: 'b_000000000002', round: 2, kind: 'change' })); paint();
  studio.pushFrame(snapshot({ build: { ...snapshot().build, status: 'done' } })); paint();
  assert.equal(head.hidden, true);
});
test('the chat composer: a chat\'s design lends it its pins, Point, gear and payload, nothing more; a new design\'s kind buttons pick the kind its send makes, its first message reaching the dock once (takeStart)', async () => {
  const handed = [];
  const own = { lead: 'pins', nodes: ['point', 'gear'], payload: () => ({}), sent: () => {} };
  const docks = [];
  let cards = 0;
  const lend = (o) => { docks.push(o); return { composer: own, destroy() {} }; };
  await rig({ createChat: lend, attach: false, setComposer: (e) => { handed.push(e); return null; }, onCards: () => { cards += 1; } }).settle();
  assert.equal(docks[0].inline, true, 'inline: the chat draws the messages and the composer');
  assert.deepEqual(handed.map((e) => [e.lead, e.nodes, e.payload, e.send, e.scope, e.sets, e.placeholder]),
    [['pins', ['point', 'gear'], own.payload, undefined, undefined, undefined, undefined]], 'the chat keeps its scope, Sets and placeholder');
  assert.ok(cards >= 1, 'the transcript\'s design cards are drawn once the dock is up');
  await rig({ createChat: lend, attach: false }).settle();
  assert.equal(docks[1].inline, false, 'with no chat composer to lend, the dock keeps its own');
  let ext = null;
  const s = rig({ start: true, setComposer: (e) => { ext = e; return { refresh() {}, restore() {} }; } });
  assert.equal(s.q('.dz-input'), null, 'no composer of its own');
  assert.equal(ext.composerSlot, s.q('.dz-start-composer'), 'the chat composer goes under the heading');
  assert.deepEqual([ext.sets, ext.nodes, ext.endNodes.map((n) => n.className)], [false, undefined, ['dz-set']], 'the gear joins the row; Sets do not');
  // The kind: the Design page's row of buttons under the composer (not a pill in it).
  assert.equal(ext.pills, undefined, 'no Kind pill in the composer');
  const btn = (k) => s.q(`.dz-kinds .dz-kind-btn[data-kind="${k}"]`);
  assert.deepEqual([...s.q('.dz-kinds').querySelectorAll('.dz-kind-btn')].map((b) => b.dataset.kind), ['web', 'presentation', 'pitch', 'video', 'document']);
  assert.equal(btn('web').getAttribute('aria-pressed'), 'true');
  btn('video').click();
  assert.deepEqual([btn('video').getAttribute('aria-pressed'), btn('web').getAttribute('aria-pressed')], ['true', 'false']);
  const r = await ext.send({ text: 'A launch page', files: [], projectKey: null });
  assert.deepEqual(r, { ok: true });
  assert.deepEqual(s.posts.map((p) => p.url), ['/api/design']);
  assert.deepEqual([s.posts[0].body.kind, s.posts[0].body.title, s.posts[0].body.fast], ['video', 'A launch page', true]);
  assert.equal(s.nav.at(-1), `#design/${NEW_ID}`, 'the 201 opens the new design (its chat)');
  assert.deepEqual([s.q('[data-dz-all]'), s.q('.dz-start-foot')], [null, null], 'no All designs button under the kinds');
  const made = [];
  const createChat = (o) => { made.push(o); return { destroy() {} }; };
  const detail = { ...DETAIL, design: { ...DETAIL.design, id: NEW_ID } };
  await rig({ designId: NEW_ID, detail, createChat, attach: false }).settle();
  await rig({ designId: NEW_ID, detail, createChat, attach: false }).settle();
  assert.deepEqual(made.map((o) => o.initial), [{ text: 'A launch page', files: [] }, null]);
});
test('pictures: one GET at open and one at hello; a design-picture frame is in the log before the dock hears it; a hello starts the quiet tiles over', async () => {
  const seen = []; let log = null;
  const createChat = (o) => { log = o.pictures; return { pushDesignFrame: (fr) => seen.push([fr.type, o.pictures.tally(1).made]), destroy() {} }; };
  const row = { id: 1, buildId: BID, round: 1, name: 'a', shape: 'wide', state: 'made', prompt: 'p', file: 'assets/made/a.png', w: 384, h: 256, model: 'm', costUsd: 0.04, ms: 1, reason: null, createdAt: '2026-11-11T10:00:01.000Z' };
  const { studio, gets, settle } = rig({ createChat, pictures: [row], attach: false });
  await settle();
  const n = () => gets.filter((u) => u === `/api/design/${DID}/pictures`).length;
  assert.equal(n(), 1);
  const { createdAt, ...fields } = row;
  studio.pushFrame({ ...fields, type: 'design-picture', designId: DID, id: 2, name: 'b', file: 'assets/made/b.png' });
  assert.deepEqual(seen.at(-1), ['design-picture', 2]);
  const making = { type: 'design-picture', designId: DID, buildId: BID, round: 1, name: 'c', shape: 'wide', state: 'making', prompt: 'p' };
  studio.pushFrame(making);
  const makingNow = () => log.shown(1, { live: true }).filter((p) => p.state === 'making').map((p) => p.name);
  assert.deepEqual(makingNow(), ['c']);
  studio.onHello({ rebooted: false }); await settle();
  assert.equal(n(), 2);
  assert.deepEqual(makingNow(), [], 'a gap may have missed its finished frame');
});
test('pictures reach the stage too: the Agents popover ends with the round\'s pictures', async () => {
  const row = { id: 1, buildId: BID, round: 1, name: 'a', shape: 'wide', state: 'made', prompt: 'p', file: 'assets/made/a.png', w: 384, h: 256, model: 'm', costUsd: 0.04, ms: 1, reason: null, createdAt: '2026-11-11T10:00:01.000Z' };
  const { studio, q, settle, paint } = rig({ detail: { ...DETAIL, build: ROW }, pictures: [row] });
  await settle();
  studio.pushFrame(build('building')); studio.pushFrame(plan(['hero'])); studio.pushFrame(agent(A1, 'writing')); paint();
  const { createdAt, ...fields } = row;
  studio.pushFrame({ ...fields, type: 'design-picture', designId: DID, id: 2, name: 'b', file: 'assets/made/b.png' });
  studio.stage().showAgent(A1);
  assert.deepEqual([q('.dz-arow-pics .dz-aact')?.textContent, q('.dz-arow-pics .dz-acost')?.textContent], ['2 made', '$0.08']);
});
const TEN = Array.from({ length: 10 }, (_, i) => ({ id: `d_${String(i + 1).padStart(12, '0')}`, title: `Design ${i + 1}`, kind: 'web',
  status: 'done', updatedAt: '2026-11-05T10:00:00Z', costUsd: 0, costKnown: true, thumb: null }));
const tileCount = (s) => s.doc.querySelectorAll('.dz-designs a.dz-tile').length;

test('a new design\'s start: the newest nine designs under the kinds, then Show all designs', async () => {
  const alls = [];
  const s = rig({ start: true, list: TEN, onAll: (on) => alls.push(on), setComposer: () => null });
  await s.tick(); await s.tick();
  assert.deepEqual([...s.q('.dz-start-in-chat').children].map((n) => n.className), ['chat-hero-slot dz-start-hero', 'dz-designs']);
  assert.deepEqual([...s.q('.dz-start-hero').children].map((n) => n.classList[0]), ['chat-home-title', 'dz-start-composer', 'dz-kinds']);
  assert.equal(tileCount(s), 9);
  s.q('[data-dz-show-all]').click();
  assert.deepEqual([tileCount(s), alls], [10, [true]]);
  s.q('.dz-designs a.dz-tile').click();
  assert.equal(s.nav.at(-1), `#design/${TEN[0].id}`);
  const open = rig({ start: true, list: TEN, all: true, setComposer: () => null });
  await open.tick(); await open.tick();
  assert.equal(tileCount(open), 10, 'all: true starts with every design');
});
test('the start\'s tiles take the design frames; a hello loads the list again; destroy stops both', async () => {
  const s = rig({ start: true, list: TEN, setComposer: () => null });
  await s.tick(); await s.tick();
  const listed = () => s.gets.filter((u) => u === '/api/design').length;
  s.page.pushFrame({ type: 'design-build', designId: TEN[0].id, status: 'paused', stats: {} });
  assert.equal(s.q('.dz-designs a.dz-tile .dz-tile-m').textContent, 'Web page · Paused');
  const n = listed();
  s.page.onHello({ rebooted: false }); await s.tick();
  assert.equal(listed(), n + 1);
  s.page.pushFrame({ type: 'design-restored', designId: TEN[0].id });
  s.page.destroy();
  s.clock.tick(250); await s.tick();
  assert.deepEqual([s.q('.dz-designs'), listed()], [null, n + 1]);
});
test('the start\'s Build fast label reads the server\'s cap', async () => {
  let ext = null;
  const s = rig({ start: true, limits: { fast: 6, calm: 3 }, setComposer: (e) => { ext = e; return null; } });
  const cap = () => ext.endNodes[0].querySelector('.dz-fast-cap');
  assert.equal(cap().textContent, 'up to 12', 'until the answer comes');
  await s.tick(); await s.tick();
  assert.equal(cap().textContent, 'up to 6');
  assert.equal(s.gets.filter((u) => u === '/api/design/limits').length, 1, 'asked once');
  for (const bad of [undefined, { fast: '6', calm: 3 }, { fast: 6 }, { fast: 6.5, calm: 3 }, [6, 3]]) {   // undefined: the 404
    let e2 = null;
    const b = rig({ start: true, limits: bad, setComposer: (e) => { e2 = e; return null; } });
    await b.tick(); await b.tick();
    assert.equal(e2.endNodes[0].querySelector('.dz-fast-cap').textContent, 'up to 12', JSON.stringify(bad));
  }
  // jsdom fires `change` only on an attached checkbox: Build fast off hides the cap.
  s.doc.body.append(ext.endNodes[0]);
  ext.endNodes[0].querySelector('.dz-fast-input').click();
  assert.equal(cap().hidden, true);
});
test('a pick made on another start-settings instance shows on the start\'s gear, and the start sends it', async () => {
  const other = rig({ start: true, setComposer: () => null });
  const gear = createDesignStartSettings({ doc: other.doc, win: other.win, fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }) });
  other.doc.body.append(gear.el);
  const box = gear.el.querySelector('.dz-fast-input');
  box.click();                                       // Build fast off, on the Chat home's gear
  let ext = null;
  const s = rig({ start: true, setComposer: (e) => { ext = e; return null; } });
  await s.tick();
  assert.equal(ext.endNodes[0].querySelector('.dz-fast-input').checked, false, 'the start\'s gear shows the pick');
  await ext.send({ text: 'A page', files: [], projectKey: null });
  assert.equal(s.posts.find((p) => p.url === '/api/design').body.fast, false);
});
const READY = { configured: true, settable: true, keyMissing: false, model: 'gpt-image-2.6-flare' };
const gated = [409, { error: 'Codex runs unguarded.', code: 'engine-gated', overridable: true, engine: 'codex', label: 'Codex', reasons: ['Codex runs unguarded.'], notes: [] }];

test('the start\'s send: Pictures off is sent as off, on as on, and nothing while the service is not set up; a Document is a document', async () => {
  let ext = null;
  const s = rig({ start: true, images: READY, setComposer: (e) => { ext = e; return null; } });
  await s.tick(); await s.tick();
  const sw = ext.endNodes[0].querySelector('.dz-pics-on input[role=switch]');
  assert.equal(sw.checked, true);
  await ext.send({ text: 'A tea shop page', files: [], projectKey: null });
  assert.equal(s.posts.at(-1).body.pictures, true);
  sw.click();
  s.q('.dz-kind-btn[data-kind="document"]').click();
  await ext.send({ text: 'A Q3 review', files: [], projectKey: null });
  assert.deepEqual([s.posts.at(-1).body.pictures, s.posts.at(-1).body.kind], [false, 'document']);
  s.doc.body.append(ext.endNodes[0]);
  ext.endNodes[0].querySelector('.dz-set-btn').click(); await s.tick();   // studio.mjs:268: the gear asks again
  assert.equal(s.gets.filter((u) => u === '/api/images').length, 2, 'once at the start, again at each gear open');
  let e2 = null;
  const off = rig({ start: true, images: { configured: false, settable: true, model: '' }, setComposer: (e) => { e2 = e; return null; } });
  await off.tick(); await off.tick();
  await e2.send({ text: 'A page', files: [], projectKey: null });
  assert.equal('pictures' in off.posts.at(-1).body, false);
});
test('the start\'s send meets the engine gate: Cancel is quiet, a refusal is the server\'s words, leaving takes an open dialog', async () => {
  let ext = null;
  const s = rig({ start: true, creates: [gated, [409, { error: 'That design is busy.', code: 'conflict' }], gated], setComposer: (e) => { ext = e; return null; } });
  const press = (name) => [...s.doc.querySelectorAll('.viewer-modal button')].find((b) => b.textContent === name).click();
  const first = ext.send({ text: 'A landing page', files: [], projectKey: null });
  await s.tick(); await s.tick();
  press('Cancel');
  assert.deepEqual(await first, { ok: false, error: '', quiet: true });
  assert.deepEqual(await ext.send({ text: 'A landing page', files: [], projectKey: null }), { ok: false, error: 'That design is busy.', quiet: false });
  void ext.send({ text: 'A landing page', files: [], projectKey: null });
  await s.tick(); await s.tick();
  assert.ok(s.doc.querySelector('.viewer-modal'));
  s.page.destroy();
  assert.equal(s.doc.querySelector('.viewer-modal'), null, 'no dialog left on document.body');
  assert.deepEqual(s.nav, []);
});
test('the start\'s send answered after the page was left navigates nowhere and keeps no message', async () => {
  takeStart(NEW_ID);   // the start store is module-level: earlier rows left their message under the same id
  let ext = null;
  const s = rig({ start: true, setComposer: (e) => { ext = e; return null; } });
  await s.tick(); await s.tick();
  const sent = ext.send({ text: 'A tea shop page', files: [], projectKey: null });   // the POST is in flight
  s.page.destroy();
  assert.deepEqual(await sent, { ok: false, quiet: true });
  assert.equal(s.posts.length, 1, 'precondition: the POST went out and was answered');
  assert.deepEqual(s.nav, [], 'the person is not pulled to the design');
  assert.equal(takeStart(NEW_ID), null, 'no start message was kept for it');
});

// Several designs per chat: the head's switch between the chat's designs.
const OTHER = { id: 'd_00000000beef', title: 'Launch deck', kind: 'presentation' };
const TWO = [{ id: DID, title: 'Apsida landing page', kind: 'web' }, OTHER];
test('a one-design studio\'s head is the kind word and ⋯, with no switch', async () => {
  const { q, qa, settle } = rig({ designs: [TWO[0]], onSwitch: () => {} });
  await settle();
  assert.deepEqual([...qa('#hs > :not(.menu)')].map((n) => n.className), ['chat-head-kind', 'btn btn-sm btn-quiet btn-icon chat-head-btn']);
  assert.equal(q('#hs [data-dz-switch]'), null);
});
test('with two designs the head has a switch named after the active design; its menu lists both, the active one checked; picking the other switches, the active one does nothing', async () => {
  const picked = [];
  const { q, qa, settle } = rig({ designs: TWO, onSwitch: (id) => picked.push(id) });
  await settle();
  const sw = q('#hs > [data-dz-switch]');
  assert.ok(sw, 'the switch');
  assert.equal(q('#hs').firstElementChild, sw, 'before the kind word');
  assert.deepEqual([sw.textContent, sw.getAttribute('aria-label'), sw.getAttribute('aria-haspopup')], ['Apsida landing page', 'Switch design: Apsida landing page', 'menu']);
  sw.click();
  const items = () => [...qa('.wfv-menu [role="menuitemradio"]')];
  assert.deepEqual(items().map((b) => [b.textContent, b.getAttribute('aria-checked')]), [['Apsida landing pageWeb page', 'true'], ['Launch deckPresentation', 'false']]);
  assert.equal(q('.wfv-menu').getAttribute('aria-label'), 'Designs in this chat');
  items()[0].click();
  assert.deepEqual(picked, [], 'the active one: nothing');
  sw.click();
  items()[1].click();
  assert.deepEqual(picked, [OTHER.id]);
});
test('setDesigns repaints the switch', async () => {
  const { studio, q, settle } = rig({ designs: [TWO[0]], onSwitch: () => {} });
  await settle();
  assert.equal(q('#hs [data-dz-switch]'), null);
  studio.setDesigns(TWO);
  assert.ok(q('#hs > [data-dz-switch]'), 'a second design: the switch shows');
  q('#hs [data-dz-more]').click();
  assert.ok(q('.menu.dz-more'), 'the ⋯ menu still opens from its own button');
  studio.setDesigns([TWO[0]]);
  assert.equal(q('#hs [data-dz-switch]'), null, 'back to one: gone');
});
test('a rename updates the switch label', async () => {
  const { q, qa, settle, tick } = rig({ designs: TWO, onSwitch: () => {}, promptAnswers: [{ title: 'Ship radar' }] });
  await settle();
  q('#hs [data-dz-more]').click();
  [...qa('.menu.dz-more .menu-item')][1].click();   // after All designs: Rename
  await tick(); await tick();
  const sw = q('#hs [data-dz-switch]');
  assert.deepEqual([sw.textContent, sw.getAttribute('aria-label')], ['Ship radar', 'Switch design: Ship radar']);
  sw.click();
  assert.equal(q('.wfv-menu [role="menuitemradio"]').textContent, 'Ship radarWeb page', 'the menu too');
});
test('an other design\'s title is text, not markup', async () => {
  const { q, qa, settle } = rig({ designs: [TWO[0], { ...OTHER, title: '<img src=x onerror=alert(1)>' }], onSwitch: () => {} });
  await settle();
  q('#hs [data-dz-switch]').click();
  assert.equal(q('.wfv-menu img'), null);
  assert.match([...qa('.wfv-menu [role="menuitemradio"]')][1].textContent, /^<img src=x onerror=alert\(1\)>/);
});
test('the active design\'s title is text in the switch label, not markup', async () => {
  const title = '<img src=x onerror=alert(1)>';
  const { q, settle } = rig({ detail: { ...DETAIL, design: { ...DETAIL.design, title } }, designs: [{ ...TWO[0], title }, OTHER], onSwitch: () => {} });
  await settle();
  const label = q('#hs [data-dz-switch] .chat-head-switch-label');
  assert.deepEqual([label.textContent, label.childElementCount, q('#hs img')], [title, 0, null]);
});
test('an open switch menu closes with the studio', async () => {
  const { studio, q, settle } = rig({ designs: TWO, onSwitch: () => {} });
  await settle();
  q('#hs [data-dz-switch]').click();
  assert.ok(q('.wfv-menu'), 'precondition: the menu is open');
  studio.destroy();
  assert.equal(q('.wfv-menu'), null);
});

// The view the person left comes back (design-memory.mjs): saved on detach, destroy and pagehide, restored after open.
const memStore = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), map: m }; };
const FINISHED = { ...DETAIL, design: { ...DETAIL.design, version: 2 }, plan: { canvas: { w: 1280 }, sections: [{ id: 'a', job: 'A', estHeight: 600 }] }, build: { ...ROW, status: 'done', endedAt: '2026-11-05T10:06:14Z' } };
const RECTS = { scrollX: 0, scrollY: 640, vw: 1440, vh: 900, docH: 6000, sections: [] };

test('memory: detach saves the stage view, and the next attach restores it', async () => {
  const store = memStore();
  const memory = createDesignMemory({ storage: store });
  const r = rig({ detail: FINISHED, memory });
  await r.settle();
  r.studio.stage().setViewport('phone');
  r.fireStageMsg('rects', RECTS);
  r.studio.detachStage();
  const saved = JSON.parse(store.map.get(DESIGN_KEY)).views[DID];
  assert.deepEqual([saved.viewport, saved.y, saved.sig.version], ['phone', 640, 2]);
  await r.studio.attachStage(r.tab); await r.settle();
  assert.equal(r.studio.stage().model().view.viewport, 'phone');
});

test('memory: a detach before the detail answered writes nothing; destroy and pagehide save', async () => {
  const store = memStore();
  const memory = createDesignMemory({ storage: store });
  const r = rig({ detail: FINISHED, memory, attach: false });
  await r.settle();
  r.hold.on = true;
  const pending = r.studio.attachStage(r.tab);
  for (let i = 0; i < 4; i += 1) await r.tick();
  assert.equal(r.studio.hasStage(), true, 'the stage is built and waits for its GET');
  r.studio.detachStage();
  r.hold.release(); await pending; await r.settle();
  assert.equal(store.map.has(DESIGN_KEY), false, 'a stage that never opened saves nothing');
  r.hold.on = false;
  await r.studio.attachStage(r.tab); await r.settle();
  r.studio.stage().setViewport('tablet');
  r.fireStageMsg('rects', RECTS);
  r.win.dispatchEvent(new r.win.Event('pagehide'));
  assert.equal(JSON.parse(store.map.get(DESIGN_KEY)).views[DID].viewport, 'tablet', 'pagehide writes the view');
  r.studio.stage().setViewport('phone');
  r.studio.destroy();
  assert.equal(JSON.parse(store.map.get(DESIGN_KEY)).views[DID].viewport, 'phone', 'destroy (a chat switch) saves');
});

test('memory: pagehide is listened to only while the stage is attached', async () => {
  const memory = createDesignMemory({ storage: memStore() });
  const r = rig({ detail: FINISHED, memory, attach: false });
  await r.settle();
  const live = new Set();
  const add = r.win.addEventListener.bind(r.win); const remove = r.win.removeEventListener.bind(r.win);
  r.win.addEventListener = (t, fn, o) => { if (t === 'pagehide') live.add(fn); add(t, fn, o); };
  r.win.removeEventListener = (t, fn, o) => { if (t === 'pagehide') live.delete(fn); remove(t, fn, o); };
  await r.studio.attachStage(r.tab); await r.settle();
  assert.equal(live.size, 1);
  r.studio.detachStage();
  assert.equal(live.size, 0);
});

test('memory: a 404 detail forgets the design, and a stored view of a changed design is dropped', async () => {
  const store = memStore();
  const memory = createDesignMemory({ storage: store });
  memory.markSeen('ask_0000000a', DID);
  memory.saveView(DID, { sig: { kind: 'web', canvasW: 1280, sections: 1, version: 1 }, viewport: 'phone', scale: null, y: 10, hud: false, slide: null, filmT: null });
  const gone = rig({ detailStatus: 404, memory });
  await gone.settle();
  assert.equal(memory.seen('ask_0000000a', DID), false);
  assert.equal(memory.viewOf(DID), null);
  memory.saveView(DID, { sig: { kind: 'web', canvasW: 1280, sections: 1, version: 1 }, viewport: 'phone', scale: null, y: 10, hud: false, slide: null, filmT: null });
  const r = rig({ detail: FINISHED, memory });   // version 2 now
  await r.settle();
  assert.equal(memory.viewOf(DID), null, 'dropped');
  assert.equal(r.studio.stage().model().view.viewport, 'desktop');
});

test('memory: Delete in the studio forgets the design', async () => {
  const memory = createDesignMemory({ storage: memStore() });
  memory.markSeen('ask_0000000a', DID);
  const r = rig({ detail: FINISHED, memory, confirmAnswers: [true] });
  await r.settle();
  const btn = r.q('#hs [data-dz-more]');
  btn.click();
  const del = [...r.qa('.menu.dz-more .menu-item')][2];
  del.click(); await r.tick(); await r.tick();
  assert.equal(r.sent.at(-1).method, 'DELETE');
  assert.equal(memory.seen('ask_0000000a', DID), false);
});

test('memory: a detach between stage.open and the restore keeps the saved view and leaks no pagehide listener', async () => {
  const memory = createDesignMemory({ storage: memStore() });
  memory.saveView(DID, { sig: { kind: 'web', canvasW: 1280, sections: 1, version: 2 }, viewport: 'phone', scale: null, y: 10, hud: false, slide: null, filmT: null });
  const r = rig({ detail: FINISHED, memory, attach: false });
  await r.settle();
  const live = new Set();
  const add = r.win.addEventListener.bind(r.win); const remove = r.win.removeEventListener.bind(r.win);
  r.win.addEventListener = (t, fn, o) => { if (t === 'pagehide') live.add(fn); add(t, fn, o); };
  r.win.removeEventListener = (t, fn, o) => { if (t === 'pagehide') live.delete(fn); remove(t, fn, o); };
  r.hold.on = true;
  const pending = r.studio.attachStage(r.tab);
  for (let i = 0; i < 4; i += 1) await r.tick();
  const stage = r.studio.stage();
  const open = stage.open.bind(stage);
  stage.open = async (d) => { await open(d); r.studio.detachStage(); };
  r.hold.release(); await pending; await r.settle();
  assert.notEqual(memory.viewOf(DID), null, 'the saved view survives');
  assert.equal(live.size, 0, 'no pagehide listener left behind');
});
