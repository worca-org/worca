import { once } from 'node:events';
import { rmSync } from 'node:fs';
import { JSDOM, VirtualConsole } from 'jsdom';
import { gitDir } from './git-dir.mjs';
import { useDomRelease } from './jsdom-release.mjs';
import { useTempHomeUntilRunsStop } from './temp-home.mjs';
import { waitFor } from './wait.mjs';

const GLOBALS = ['window', 'document', 'location', 'localStorage', 'WebSocket', 'fetch', 'navigator', 'HTMLInputElement', 'HTMLSelectElement', 'FileReader'];
const ROLES = { button: 'button', link: 'a[href]', textbox: 'textarea, input:not([type]), input[type=text]', tab: '[role=tab]', menuitem: '[role=menuitem]', combobox: 'select', dialog: '[role=dialog], [role=alertdialog], dialog[open]' };
const nameOf = (n) => (n.getAttribute('aria-label') || n.labels?.[0]?.textContent || n.textContent || n.title || n.placeholder || '').replace(/\s+/g, ' ').trim();

export async function openServerPage(after) {
  let runs = null;
  useTempHomeUntilRunsStop(after, () => runs);
  process.env.WORCA_MOCK = '1';
  const { server, _testing } = await import('../../ui/server.mjs');
  runs = _testing.ctx.runs;
  const trackDom = useDomRelease(after);
  const project = gitDir('pages');
  const pageErrors = [];
  const sent = [];
  let asking = 0;
  const realFetch = globalThis.fetch;
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  after(() => { server.close(); server.closeAllConnections(); rmSync(project, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = async (path, body) => (await realFetch(`${base}${path}`, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
  await api('/api/projects', { name: 'shop', path: project });
  await api('/api/onboarding', { welcomeSeen: true });
  const virtualConsole = new VirtualConsole().on('jsdomError', (e) => pageErrors.push(e.message));
  const page = trackDom(new JSDOM(await (await realFetch(base)).text(), { url: `${base}/#runs`, virtualConsole })).window;
  page.fetch = async (url, opts) => {
    asking += 1;
    const answer = await realFetch(new URL(url, base), opts).finally(() => { asking -= 1; });
    if (opts?.method === 'POST' && answer.ok) sent.push({ url, body: opts.body });
    answer.blob = async () => new page.Blob([new Uint8Array(await answer.arrayBuffer())]);
    return answer;
  };
  page.Element.prototype.scrollIntoView = () => {};
  for (const k of GLOBALS) Object.defineProperty(globalThis, k, { value: page[k], configurable: true, writable: true });
  await import('../../ui/public/app.js');

  const every = (role, name, root = page.document) => [...root.querySelectorAll(ROLES[role])].filter((n) => !n.closest('[hidden], .hidden, [inert]') && !n.disabled && name.test(nameOf(n)));
  const until = (pred, more) => waitFor(pred, { timeout: 60_000, ...more });
  const find = (role, name, root) => until(() => every(role, name, root)[0]);
  return { runs, project, pageErrors, sent, page, api, every, until, find,
    saved: async () => (await api('/api/history')).pipelines,
    press: async (role, name, root) => (await find(role, name, root)).click(),
    type: (field, text) => { field.value = text; field.dispatchEvent(new page.Event('input', { bubbles: true })); },
    quiet: () => { let still = 0; return until(() => (still = asking ? 0 : still + 1) > 20); } };
}
