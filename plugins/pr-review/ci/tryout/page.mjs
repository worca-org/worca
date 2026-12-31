import { createInterface } from 'node:readline';
import { openAsUser } from '../evidence/user.mjs';

const base = process.env.PR_REVIEW_BASE_URL;
let page = null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const open = async () => { page ??= await openAsUser({ chrome: process.env.CHROME_BIN, timeout: 8000 }); return page; };
const within = (a) => (a.within ? { within: a.within } : {});

const ACTIONS = {
  async ready({ path, ms }) {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      try {
        const res = await fetch(new URL(path, base), { signal: AbortSignal.timeout(2000) });
        if (res.status >= 200 && res.status < 400) return true;
      } catch {}
      await sleep(400);
    }
    throw new Error('the app did not answer in time');
  },
  async open({ path, ...view }) {
    const url = new URL(path, base);
    if (url.origin !== new URL(base).origin) throw new Error('only the app itself can be opened');
    const p = await open();
    await p.view(view);
    await p.goto('about:blank');
    await p.goto(url.toString());
  },
  async view(v) { await (await open()).view(v); },
  async click(a) { const p = await open(); if (a.role) await p.click(a.role, a.name, { ...within(a), times: a.times }); else await p.clickAt(a.x, a.y, a.times); },
  async hover(a) { const p = await open(); if (a.role) await p.hover(a.role, a.name, within(a)); else await p.hoverAt(a.x, a.y); },
  async type({ text }) { await (await open()).type(text); },
  async press({ key, times }) { const p = await open(); for (let i = 0; i < times; i += 1) await p.press(key); },
  async scroll({ x, y, down, across }) { await (await open()).wheel(x, y, down, across); },
  async wait({ ms }) { await sleep(ms); },
  async back() { await (await open()).back(); },
  async reload() { await (await open()).reload(); },
  async timed({ action, args, until, ms }) { return (await open()).timed(() => ACTIONS[action](args), { until, ms, onLoad: ['open', 'reload'].includes(action) }); },
  async stored() { return (await open()).stored(); },
  async look({ region, settle }) {
    const p = await open();
    await sleep(settle ?? 350);
    const [place, list, scrollers, picture] = [await p.where(), await p.controls(), await p.scrollers(), await p.shot(region)];
    return { ...place, ...list, scrollers, notes: p.takeNotes(), picture };
  },
};

for await (const line of createInterface({ input: process.stdin })) {
  let req;
  try { req = JSON.parse(line); } catch { continue; }
  let answer;
  try { answer = { id: req.id, ok: true, value: (await ACTIONS[req.action](req.args ?? {})) ?? null }; } catch (e) { answer = { id: req.id, ok: false, error: String(e?.message ?? e).slice(0, 1500) }; }
  process.stdout.write(`${JSON.stringify(answer)}\n`);
}
await page?.close();
