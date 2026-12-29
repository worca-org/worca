import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchChrome, connect } from './cdp.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const fits = (got, want) => (want instanceof RegExp ? want.test(got) : got === squash(want));
const shown = (want) => (want instanceof RegExp ? String(want) : squash(want));
const secs = (ms) => Math.max(1, Math.round(ms / 1000));
const isGone = (e) => /node with given id|Cannot find context|does not belong to the document|No node with given id|Could not find node/i.test(e.message);
const prop = (n, key) => (n.properties ?? []).find((p) => p.name === key)?.value?.value;
const on = (v) => v === true || v === 'true' || v === 'mixed';
const list = (names) => names.slice(0, 10).map((n) => `"${n}"`).join(', ');

const KEYS = {
  Enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', vk: 9 },
  Space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  Escape: { key: 'Escape', code: 'Escape', vk: 27 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
};

function pageIsVisible() {
  if (!this.checkVisibility({ visibilityProperty: true })) return false;
  const r = this.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

function pageRegionOf() {
  const up = this.parentElement?.closest('[role=dialog],[role=group],[role=region],[role=navigation],dialog,fieldset,nav,[aria-label]');
  if (!up) return null;
  const role = up.getAttribute('role') || { DIALOG: 'dialog', FIELDSET: 'group', NAV: 'navigation' }[up.tagName] || 'region';
  const by = up.getAttribute('aria-labelledby');
  const name = up.getAttribute('aria-label') || (by && document.getElementById(by)?.textContent) || up.querySelector('legend')?.textContent || '';
  return { role, name: name.replace(/\s+/g, ' ').trim() };
}

function pageProbe() {
  const r = this.getBoundingClientRect();
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  const inside = x >= 0 && y >= 0 && x <= innerWidth && y <= innerHeight;
  const disabled = this.disabled === true || this.getAttribute('aria-disabled') === 'true' || Boolean(this.closest('fieldset:disabled'));
  const describe = (el) => {
    const hit = el.closest('[aria-label],[role],dialog,button,a,nav') || el;
    const role = hit.getAttribute('role') || { DIALOG: 'dialog', BUTTON: 'button', A: 'link', NAV: 'navigation' }[hit.tagName];
    const name = (hit.getAttribute('aria-label') || hit.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (role && name) return `the ${role} "${name}"`;
    return `${hit.tagName.toLowerCase()}${hit.id ? `#${hit.id}` : ''}${hit.classList.length ? `.${hit.classList[0]}` : ''}`;
  };
  let cover = null;
  if (inside) {
    const top = document.elementFromPoint(x, y);
    const mine = top && (this.contains(top) || top.contains(this) || [...(this.labels ?? [])].some((l) => l.contains(top)));
    if (top && !mine) cover = describe(top);
  }
  return { x, y, inside, disabled, cover };
}

function pageTip() {
  return this.closest('[title]')?.title ?? '';
}

function pageEditable() {
  const a = document.activeElement;
  if (!a) return false;
  if (a.isContentEditable) return true;
  if (a.tagName === 'TEXTAREA') return !a.readOnly && !a.disabled;
  return a.tagName === 'INPUT' && !a.readOnly && !a.disabled && !['button', 'checkbox', 'radio', 'submit', 'reset', 'file', 'image', 'range', 'color'].includes(a.type);
}

function pageText(exact, text) {
  const t = (this === window ? document.body : this).innerText ?? '';
  if (!exact) return t.includes(text);
  return t.split('\n').some((l) => l.replace(/\s+/g, ' ').trim() === text);
}

function pageOptions() {
  return [...this.options].map((o) => o.text.replace(/\s+/g, ' ').trim());
}

function pageBusy() {
  const vis = (el) => el.checkVisibility({ visibilityProperty: true }) && el.getBoundingClientRect().width > 0;
  const desc = (el) => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${el.classList.length ? `.${el.classList[0]}` : ''}`;
  const out = new Set();
  for (const el of document.querySelectorAll('[aria-busy="true"],[role=progressbar],progress')) if (vis(el)) out.add(desc(el));
  for (const a of document.getAnimations()) {
    const t = a.effect?.target;
    if (t && a.playState === 'running' && a.effect.getComputedTiming().iterations === Infinity && vis(t)) out.add(`${desc(t)} (an animation that never ends)`);
  }
  return [...out];
}

function pageCut() {
  const w = innerWidth;
  const out = [];
  const root = document.documentElement;
  if (root.scrollWidth > w + 1) out.push(`the page is wider than the window (${root.scrollWidth} px, window ${w} px)`);
  const scrollsBack = (el, side) => {
    for (let p = el.parentElement; p && p !== document.body && p !== root; p = p.parentElement) {
      const ox = getComputedStyle(p).overflowX;
      if (ox !== 'auto' && ox !== 'scroll') continue;
      if (side === 'right' ? p.scrollWidth > p.clientWidth + 1 : p.scrollLeft > 0) return true;
    }
    return false;
  };
  const seen = new Set();
  for (const el of document.body.querySelectorAll('*')) {
    if (out.length >= 5) break;
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.nodeValue.trim());
    if (!own && !el.matches('a[href],button,input,select,textarea,[tabindex]:not([tabindex="-1"])')) continue;
    if (!el.checkVisibility({ visibilityProperty: true })) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    const side = r.left < -1 && r.right > 1 ? 'left' : r.right > w + 1 && r.left < w - 1 ? 'right' : null;
    if (!side || scrollsBack(el, side)) continue;
    const text = (el.innerText || el.getAttribute('aria-label') || el.value || el.tagName).replace(/\s+/g, ' ').trim().slice(0, 60);
    if (seen.has(`${side}${text}`)) continue;
    seen.add(`${side}${text}`);
    out.push(`${side}:${text}`);
  }
  return out;
}

export async function openAsUser({ chrome, width = 1280, height = 800, touch = false, timeout = 15000 } = {}) {
  if (!chrome) throw new Error('no Chrome was given (CHROME_BIN is empty)');
  const dir = mkdtempSync(join(tmpdir(), 'pr-review-user-'));
  let proc = null;
  let session = null;
  let sessionId = null;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    try { session?.close(); } catch {}
    try { await proc?.close(); } catch {}
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
  };
  const send = (method, params = {}) => session.send(method, params, sessionId);
  try {
    proc = await launchChrome({ chrome, userDataDir: dir });
    session = await connect(proc);
    const { targetId } = await session.send('Target.createTarget', { url: 'about:blank' });
    sessionId = (await session.send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
    for (const domain of ['Page', 'Runtime', 'DOM', 'Accessibility']) await send(`${domain}.enable`);
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: touch });
    if (touch) await send('Emulation.setTouchEmulationEnabled', { enabled: true });
  } catch (e) {
    await close();
    throw e;
  }

  let last = null;
  let acted = false;

  const poll = async (attempt, ms) => {
    const until = Date.now() + ms;
    let why = null;
    for (;;) {
      try {
        const r = await attempt();
        if (r.done) return r.value;
        why = r.why;
      } catch (e) {
        if (!isGone(e)) throw e;
        why = 'the page changed while it was being read';
      }
      if (Date.now() >= until) throw new Error(why);
      await sleep(60);
    }
  };

  const call = async (node, fn, ...args) => {
    const { object } = await send('DOM.resolveNode', { backendNodeId: node.backendDOMNodeId });
    const r = await send('Runtime.callFunctionOn', {
      objectId: object.objectId,
      functionDeclaration: String(fn),
      arguments: args.map((value) => ({ value })),
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };

  const evalPage = async (fn, ...args) => {
    const r = await send('Runtime.evaluate', { expression: `(${fn}).apply(window, ${JSON.stringify(args)})`, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };

  const axNodes = async (role, region) => {
    let objectId;
    if (region) objectId = (await send('DOM.resolveNode', { backendNodeId: region.backendDOMNodeId })).object.objectId;
    else objectId = (await send('Runtime.evaluate', { expression: 'document' })).result.objectId;
    const { nodes } = await send('Accessibility.queryAXTree', { objectId, role });
    return nodes.filter((n) => !n.ignored && n.backendDOMNodeId);
  };

  const regionNode = async (within) => {
    const all = await axNodes(within.role, null);
    const hits = [];
    for (const n of all) if (fits(squash(n.name?.value), within.name) && (await call(n, pageIsVisible))) hits.push(n);
    if (hits.length === 0) throw new Error(`there is no ${within.role} "${shown(within.name)}" on the page`);
    if (hits.length > 1) throw new Error(`${hits.length} controls fit ${within.role} "${shown(within.name)}"`);
    return hits[0];
  };

  const locate = async (role, name, within) => {
    const region = within ? await regionNode(within) : null;
    const all = (await axNodes(role, region)).filter((n) => fits(squash(n.name?.value), name));
    const vis = [];
    for (const n of all) if (await call(n, pageIsVisible)) vis.push(n);
    return { all, vis, region };
  };

  const noneMessage = async (role, name, within) => {
    const what = `there is no ${role} "${shown(name)}" ${within ? `in the ${within.role} "${shown(within.name)}"` : 'on the page'}`;
    let names = [];
    try {
      const region = within ? await regionNode(within) : null;
      names = [...new Set((await axNodes(role, region)).map((n) => squash(n.name?.value)).filter(Boolean))];
    } catch {}
    return names.length ? `${what}; the ${role}s there are: ${list(names)}` : what;
  };

  const ambiguousMessage = async (role, name, vis) => {
    const parts = [];
    for (const n of vis.slice(0, 10)) {
      const reg = await call(n, pageRegionOf);
      parts.push(`"${squash(n.name?.value)}"${reg ? ` in the ${reg.role} "${reg.name}"` : ''}`);
    }
    return `${vis.length} controls fit ${role} "${shown(name)}": ${parts.join(', ')}; say within which region`;
  };

  const stateOf = (n) => ({
    role: n.role?.value,
    name: squash(n.name?.value),
    focused: on(prop(n, 'focused')),
    pressed: on(prop(n, 'pressed')),
    checked: on(prop(n, 'checked')),
    disabled: on(prop(n, 'disabled')),
    expanded: on(prop(n, 'expanded')),
    value: String(n.value?.value ?? ''),
  });

  const find = (role, name, { within, timeout: ms = 0 } = {}) => poll(async () => {
    const { vis } = await locate(role, name, within);
    if (vis.length === 1) return { done: true, value: { ...stateOf(vis[0]), tip: squash(await call(vis[0], pageTip)) } };
    if (vis.length > 1) return { done: false, why: await ambiguousMessage(role, name, vis) };
    return { done: false, why: 'none' };
  }, ms).catch((e) => {
    if (e.message === 'none' || (ms === 0 && e.message === 'the page changed while it was being read')) return null;
    throw e;
  });

  const pickOne = (role, name, within, ms) => poll(async () => {
    const { all, vis } = await locate(role, name, within);
    if (all.length === 0) return { done: false, why: await noneMessage(role, name, within) };
    if (vis.length > 1) return { done: false, why: await ambiguousMessage(role, name, vis) };
    if (vis.length === 0) return { done: false, why: `the ${role} "${shown(name)}" is not visible` };
    return { done: true, value: vis[0] };
  }, ms);

  const pointAt = async (role, name, within) => {
    const what = `the ${role} "${shown(name)}"`;
    const at = await poll(async () => {
      const { all, vis } = await locate(role, name, within);
      if (all.length === 0) return { done: false, why: await noneMessage(role, name, within) };
      if (vis.length > 1) return { done: false, why: await ambiguousMessage(role, name, vis) };
      if (vis.length === 0) return { done: false, why: `${what} is not visible` };
      const node = vis[0];
      await send('DOM.scrollIntoViewIfNeeded', { backendNodeId: node.backendDOMNodeId });
      const a = await call(node, pageProbe);
      await sleep(50);
      const b = await call(node, pageProbe);
      if (a.x !== b.x || a.y !== b.y) return { done: false, why: `${what} keeps moving` };
      if (b.disabled || on(prop(node, 'disabled'))) return { done: false, why: `${what} is switched off` };
      if (!b.inside) return { done: false, why: `${what} is cut off at the edge of the window` };
      if (b.cover) return { done: false, why: `${what} is covered by ${b.cover}` };
      return { done: true, value: b };
    }, timeout);
    return { what, point: { x: at.x, y: at.y } };
  };

  const hover = async (role, name, { within } = {}) => {
    const { what, point } = await pointAt(role, name, within);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point, button: 'none' });
    last = `resting on ${what}`;
    acted = true;
    await sleep(80);
  };

  const click = async (role, name, { within } = {}) => {
    const { what, point } = await pointAt(role, name, within);
    if (touch) {
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point, button: 'none' });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
    }
    last = what;
    acted = true;
    await sleep(80);
  };

  const key = async (k, modifiers = 0) => {
    const spec = KEYS[k] ?? { key: k, code: k.length === 1 ? (/[a-z]/i.test(k) ? `Key${k.toUpperCase()}` : '') : k, vk: k.length === 1 ? k.toUpperCase().charCodeAt(0) : 0, text: k };
    await send('Input.dispatchKeyEvent', {
      type: 'keyDown', key: spec.key, code: spec.code, windowsVirtualKeyCode: spec.vk, modifiers, ...(spec.text ? { text: spec.text } : {}),
    });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: spec.key, code: spec.code, windowsVirtualKeyCode: spec.vk, modifiers });
  };

  const press = async (k) => {
    if (k === 'Shift+Tab') {
      await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16, modifiers: 8 });
      await key('Tab', 8);
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16 });
    } else if (KEYS[k] || (typeof k === 'string' && [...k].length === 1)) await key(k);
    else throw new Error(`the key ${k} is not known`);
    last = `the key ${k}`;
    acted = true;
    await sleep(50);
  };

  const focusedNode = async () => {
    const { result } = await send('Runtime.evaluate', { expression: 'document.activeElement' });
    if (!result.objectId) return null;
    const { nodes } = await send('Accessibility.getPartialAXTree', { objectId: result.objectId, fetchRelatives: false });
    return nodes?.[0] ?? null;
  };

  const tabTo = async (role, name, { limit = 60 } = {}) => {
    const went = [];
    for (let i = 0; i <= limit; i += 1) {
      let n = null;
      try { n = await focusedNode(); } catch (e) { if (!isGone(e)) throw e; }
      if (n && n.role?.value === role && fits(squash(n.name?.value), name)) return;
      if (n) went.push(`${n.role?.value} "${squash(n.name?.value)}"`);
      if (i < limit) await press('Tab');
    }
    throw new Error(`the ${role} "${shown(name)}" could not be reached with Tab: ${limit} presses went past ${went.slice(-5).join(', ') || 'nothing'}`);
  };

  const visibleText = async (within, text, exact) => {
    if (!within) return evalPage(pageText, exact, text);
    return call(await regionNode(within), pageText, exact, text);
  };

  const see = async (text, { within, timeout: ms = timeout, exact = false } = {}) => {
    const did = acted;
    const why = did ? `${last} did nothing: "${text}" did not show up in ${secs(ms)} s` : `"${text}" did not show up in ${secs(ms)} s`;
    await poll(async () => ((await visibleText(within, text, exact)) ? { done: true, value: true } : { done: false, why }), ms).catch((e) => {
      throw new Error(e.message === why ? why : `${why} (${e.message})`);
    });
    acted = false;
  };

  const gone = async (text, { within, timeout: ms = timeout } = {}) => {
    const why = `"${text}" is still there after ${secs(ms)} s`;
    await poll(async () => ((await visibleText(within, text, false)) ? { done: false, why } : { done: true, value: true }), ms);
    acted = false;
  };

  const choose = async (name, option, { within } = {}) => {
    await click('combobox', name, { within });
    await press('Escape');
    const node = await pickOne('combobox', name, within, timeout);
    for (const ch of option) await press(ch);
    await sleep(100);
    const now = (await pickOne('combobox', name, within, timeout));
    if (squash(now.value?.value) !== squash(option)) {
      const options = await call(node, pageOptions).catch(() => []);
      throw new Error(`the list "${shown(name)}" has no option "${option}"; it has: ${list(options)}`);
    }
  };

  const load = async (why) => {
    await sleep(300);
    await poll(async () => ({ done: (await evalPage(() => document.readyState)) === 'complete', why }), timeout);
  };

  const trouble = async ({ settle = 5000 } = {}) => {
    const found = [];
    for (const n of await axNodes('alert', null)) {
      if (!(await call(n, pageIsVisible))) continue;
      const text = squash(n.name?.value) || squash(await call(n, function () { return this.innerText || this.textContent || ''; }));
      if (text) found.push({ kind: 'error', text: `an error shows: "${text.slice(0, 200)}"` });
    }
    const until = Date.now() + settle;
    let busy = await evalPage(pageBusy);
    while (busy.length && Date.now() < until) {
      await sleep(250);
      busy = await evalPage(pageBusy);
    }
    for (const d of busy) found.push({ kind: 'busy', text: `it is still busy after ${secs(settle)} s: ${d}` });
    for (const c of (await evalPage(pageCut)).slice(0, 5)) {
      found.push({ kind: 'cut', text: c.startsWith('the page') ? `cut off at the right edge: ${c}` : `cut off at the ${c.slice(0, c.indexOf(':'))} edge: "${c.slice(c.indexOf(':') + 1)}"` });
    }
    return found;
  };

  return {
    async goto(url) {
      const r = await send('Page.navigate', { url });
      if (r.errorText) throw new Error(`the page ${url} did not load in ${secs(timeout)} s (${r.errorText})`);
      await load(`the page ${url} did not load in ${secs(timeout)} s`);
    },
    async reload() {
      await send('Page.reload');
      await load(`the page did not load again in ${secs(timeout)} s`);
    },
    find,
    click,
    hover,
    async type(text) {
      if (!(await evalPage(pageEditable))) throw new Error('nothing to type into has the focus');
      await send('Input.insertText', { text });
    },
    press,
    tabTo,
    choose,
    see,
    gone,
    trouble,
    close,
  };
}
