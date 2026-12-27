import { findChrome } from '../../assets/deck-preview/chrome.mjs';
import { connectCdp, launchChrome } from '../../tools/lib/cdp.mjs';
import { waitFor } from './wait.mjs';

export const noChrome = !process.env.CI && !process.env.CHROME_BIN && !findChrome()
  && 'no Chrome on this machine: install one or set CHROME_BIN';

const KEYS = { Enter: [13, '\r'], Escape: [27], Tab: [9] };
const PATIENCE = { timeout: 30_000, step: 25 };
const fits = (got, want) => (want instanceof RegExp ? want.test(got) : got === want);
const isGone = (e) => /node with given id|Cannot find context|does not belong to the document/i.test(e.message);

export async function openChrome(base) {
  const chrome = await launchChrome({ args: ['--headless=new', '--no-sandbox', '--window-size=1440,1000', '--no-first-run', '--use-mock-keychain'] });
  const { send, on } = await connectCdp(chrome, { timeoutMs: 30_000 });
  const faults = []; const asked = new Map(); const apiReads = new Set();
  let moves = 0; let loads = 0;
  const moved = () => { moves += 1; };
  on('Page.loadEventFired', () => { loads += 1; });
  on('Runtime.exceptionThrown', ({ exceptionDetails: d }) => faults.push(d.exception?.description || d.text));
  on('Runtime.consoleAPICalled', ({ type, args }) => { if (type === 'error') faults.push(args.map((a) => a.description || a.value).join(' ')); });
  on('Network.requestWillBeSent', ({ requestId, loaderId, request, type }) => {
    moved(); asked.set(requestId, { url: request.url, type, loaderId });
    if (request.method === 'GET' && request.url.startsWith(`${base}/api/`)) apiReads.add(request.url);
  });
  on('Page.frameNavigated', ({ frame }) => { for (const [id, r] of asked) if (!frame.parentId && r.loaderId !== frame.loaderId) asked.delete(id); });
  on('Network.responseReceived', ({ requestId, response }) => {
    const { type, url } = asked.get(requestId) || {};
    if (response.status >= 400 && ['Script', 'Stylesheet', 'Document'].includes(type)) faults.push(`${response.status} ${url}`);
  });
  on('Network.loadingFinished', ({ requestId }) => { moved(); asked.delete(requestId); });
  on('Network.loadingFailed', ({ requestId, errorText, canceled }) => {
    moved();
    const { type, url } = asked.get(requestId) || {};
    if (!canceled && ['Script', 'Stylesheet', 'Document'].includes(type)) faults.push(`${errorText} ${url}`);
    asked.delete(requestId);
  });
  for (const domain of ['Page', 'Runtime', 'Network', 'DOM', 'Accessibility']) await send(`${domain}.enable`);
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });

  async function run(fn, ...args) {
    const r = await send('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(args)})`, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
  const isLoading = () => [...asked.values()].some((r) => r.url.startsWith('http'));
  async function quiet() {
    await waitFor(async () => {
      if (isLoading()) return false;
      const seen = moves;
      await run(() => new Promise((done) => { requestIdleCallback(() => done(), { timeout: 250 }); }));
      return seen === moves && !isLoading();
    }, { ...PATIENCE, step: 5 });
  }

  async function look(role, name) {
    const { result } = await send('Runtime.evaluate', { expression: 'document' });
    const { nodes } = await send('Accessibility.queryAXTree', { objectId: result.objectId, role });
    return nodes.filter((n) => !n.ignored && (name === undefined || fits((n.name?.value || '').trim(), name)));
  }
  async function evaluateOn(node, fn, ...others) {
    const objectOf = async (n) => (await send('DOM.resolveNode', { backendNodeId: n.backendDOMNodeId })).object.objectId;
    try {
      const args = await Promise.all(others.map(async (o) => (o?.backendDOMNodeId ? { objectId: await objectOf(o) } : { value: o })));
      return (await send('Runtime.callFunctionOn', { objectId: await objectOf(node), arguments: args, returnByValue: true, functionDeclaration: `${fn}` })).result.value;
    } catch (e) { if (!isGone(e)) throw e; }
  }
  async function firstThat(nodes, answer) {
    for (const n of nodes) { const yes = await answer(n); if (yes) return yes === true ? n : yes; }
  }
  async function matches(role, name, under) {
    const all = await look(role, name);
    if (!under) return all;
    const top = await find(...under);
    const start = await firstThat(all, (n) => evaluateOn(top, function (other) { return !!(this.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING); }, n));
    return start ? [start] : [];
  }
  const find = async (role, name, under) => {
    try { return await waitFor(async () => (await matches(role, name, under))[0], PATIENCE); } catch (cause) {
      throw new Error(`no ${role} named ${name} on ${await run(() => location.hash)}: ${JSON.stringify((await look(role)).map((n) => n.name?.value))}`, { cause });
    }
  };
  function middle() {
    this.scrollIntoView({ block: 'center' });
    const r = this.getBoundingClientRect(); const x = r.left + r.width / 2; const y = r.top + r.height / 2;
    const top = document.elementFromPoint(x, y);
    return top && !this.disabled && (this.contains(top) || [...(this.labels || [])].some((l) => l.contains(top)) || top.contains(this)) ? { x, y } : null;
  }
  function replaceText(words) {
    this.focus();
    document.execCommand('selectAll');
    if (document.activeElement === this) document.execCommand(words ? 'insertText' : 'delete', false, words);
    return (this.value ?? this.textContent) === words;
  }
  async function doOn(role, name, under, act) {
    await find(role, name, under);
    return waitFor(async () => firstThat(await matches(role, name, under), act), PATIENCE)
      .catch((cause) => { throw new Error(`${role} ${name} is there, but covered or switched off`, { cause }); });
  }
  const mouse = (type, at) => send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 });
  async function press(role, name, under) {
    const spot = await doOn(role, name, under, async (n) => {
      const at = await evaluateOn(n, middle);
      if (!at) return null;
      await mouse('mouseMoved', at);
      const still = await evaluateOn(n, middle);
      return still?.x === at.x && still.y === at.y && at;
    });
    await mouse('mousePressed', spot);
    await mouse('mouseReleased', spot);
    await quiet();
  }
  async function key(name) {
    const [code, text] = KEYS[name];
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: name, code: name, windowsVirtualKeyCode: code, text });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: name, windowsVirtualKeyCode: code });
    await quiet();
  }
  const type = (role, name, words, under) => doOn(role, name, under, (n) => evaluateOn(n, replaceText, words));
  return {
    close: chrome.close, faults, apiReads, run, find, press, key, type, look, quiet, send,
    async go(hash) { await run((h) => { location.hash = h; }, hash); await quiet(); },
    async open(hash = '') {
      const before = loads;
      await send('Page.navigate', { url: `${base}/?n=${before}${hash && `#${hash}`}` });
      await waitFor(() => loads > before, { ...PATIENCE, timeout: 60_000 });
      await quiet();
    },
    text: () => run(() => document.body.innerText),
    async sees(words) {
      await waitFor(async () => (await run(() => document.body.innerText)).includes(words), PATIENCE)
        .catch(async () => { throw new Error(`"${words}" is not on ${await run(() => location.hash)}:\n${(await run(() => document.body.innerText)).slice(0, 1500)}`); });
    },
    valueOf: async (role, name, under) => (await find(role, name, under)).value?.value ?? '',
  };
}
