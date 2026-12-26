import { lostAnswer } from './action-errors.mjs';
import { createLineEditor } from './terminal-line.mjs';
import { runQuery } from './tool-tabs.mjs';
import { h } from './dom.mjs';
import { jsonFetch } from './http.mjs';

const ANSI = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
  'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'];
const ansiToken = (name) => `--term-ansi-${name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
const SURFACE = [['background', '--term-bg'], ['foreground', '--term-fg'], ['cursor', '--term-cursor'], ['cursorAccent', '--term-cursor-text'],
  ['selectionBackground', '--term-selection'], ['selectionInactiveBackground', '--term-selection'],
  ['scrollbarSliderBackground', '--term-scroll'], ['scrollbarSliderHoverBackground', '--term-scroll-hover'],
  ['scrollbarSliderActiveBackground', '--term-scroll-hover']];
const MONO_FACE = '12px "JetBrains Mono"';
const FONT_WAIT_MS = 2000;
const LIVE_WARNING = 'This pipeline is still running and changing these files.';

let xtermPromise = null;
export function defaultLoadXterm(doc) {
  if (!doc.querySelector('link[data-xterm-css]')) {
    const l = doc.createElement('link');
    l.rel = 'stylesheet'; l.href = '/vendor/xterm/xterm.css'; l.dataset.xtermCss = '1';
    doc.head.appendChild(l);
  }
  xtermPromise ||= Promise.all([import('/vendor/xterm/xterm.mjs'), import('/vendor/xterm/addon-fit.mjs')])
    .then(([x, f]) => ({ Terminal: x.Terminal, FitAddon: f.FitAddon }))
    .catch((e) => { xtermPromise = null; throw e; });
  return xtermPromise;
}

export function createTerminalTool({ doc, win, fetch, sendWs, confirm = null, loadXterm = null, onSessions = null }) {
  const load = loadXterm || (() => defaultLoadXterm(doc));
  const st = { enabled: true, pty: { available: true, reason: null }, sessions: new Map(), current: null, lastSeq: 0,
    infoOk: false, info: null, api: null, tabId: null, member: '', ctx: null, ctxGen: 0,
    term: null, fit: null, line: null, bootId: null, note: '', busy: '', online: true, destroyed: false, replaying: null,
    warnings: new Map(),
    starting: new Set(),
    closing: new Set(),
    restartFor: null,
    why: null };
  const drawn = { context: '' };
  const make = (tag, cls, text) => h(doc, tag, cls, text);

  const el = make('div', 'term-body');
  const context = make('div', 'term-context');
  const banners = make('div', 'term-banners');
  const screen = make('div', 'term-screen');
  const probes = [...SURFACE, ...ANSI.map((name) => [name, ansiToken(name)])].map(([name, token]) => {
    const p = make('span', 'term-ansi-probe');
    p.style.setProperty('color', `var(${token})`);
    return [name, p];
  });
  const host = make('div', 'term-host');
  screen.append(...probes.map(([, p]) => p), host);
  el.append(context, banners, screen);

  // Why: A cut-off answer reads as {}: a close would count as done while its shell still runs.
  async function api(method, url, body) {
    const out = await jsonFetch(method, url, body, { fetch });
    return Object.keys(out).length ? out : null;
  }
  const showError = (e) => { st.note = e?.message || String(e); render(); return null; };
  const startWhy = () => (lostAnswer(st.note) ? 'a shell may have started' : undefined);
  function send(obj) {
    const ok = sendWs(obj) !== false;
    if (!ok && st.online) { st.online = false; renderBanners(); }
    return ok;
  }

  function emitSessions() {
    if (st.infoOk && !st.starting.size && typeof onSessions === 'function') onSessions([...st.sessions.values()]);
  }
  async function refreshInfo() {
    try {
      const info = await api('GET', '/api/terminal');
      st.enabled = !!info.enabled;
      st.pty = info.pty || st.pty;
      const keep = st.current && st.sessions.get(st.current);
      st.sessions = new Map((info.sessions || []).map((s) => [s.id, s]));
      if (keep && !st.sessions.has(keep.id)) st.sessions.set(keep.id, keep.status === 'running' ? { ...keep, status: 'closed' } : keep);
      st.infoOk = true;
    } catch (e) { st.note = e.message; st.info = null; }
    render();
    emitSessions();
  }
  const ensureInfo = () => (st.info ||= refreshInfo());

  const memberNow = () => st.ctx?.members?.find((x) => x.projectKey === st.member) || st.ctx?.members?.[0] || null;
  async function loadRunCtx(scope) {
    const gen = ++st.ctxGen;
    let ctx = null;
    try { ctx = await api('GET', `/api/runs/${encodeURIComponent(scope.id)}/terminal?${runQuery(scope)}`); }
    catch (e) { if (gen === st.ctxGen) st.note = e.message; }
    if (gen !== st.ctxGen) return null;
    st.ctx = ctx;
    for (const s of ctx?.sessions || []) if (!st.sessions.has(s.id)) st.sessions.set(s.id, s);
    if (ctx && !ctx.members.some((m) => m.projectKey === st.member)) st.member = ctx.members[0]?.projectKey || '';
    return ctx;
  }
  const endedWhy = (s) => (s.status === 'closed' ? 'terminal closed' : `shell exited${s.exitCode == null ? '' : ` with code ${s.exitCode}`}`);

  async function mount(tab, kindApi) {
    st.api = kindApi;
    if (st.tabId !== tab.id) { st.note = ''; st.busy = ''; st.ctx = null; st.restartFor = null; drawn.context = ''; }
    st.tabId = tab.id;
    st.member = typeof tab.state.member === 'string' ? tab.state.member : '';
    render();
    await ensureInfo();
    if (st.tabId !== tab.id) return;
    if (!st.enabled) { render(); return; }
    const scope = kindApi.scopeFor(tab);
    if (scope.type === 'run') { await loadRunCtx(scope); if (st.tabId !== tab.id) return; render(); }
    const sid = tab.state.sessionId;
    const s = sid ? st.sessions.get(sid) : null;
    if (s && s.status === 'running') { await attach(s.id); return; }
    if (sid) { detachCurrent(); promptRestart(tab.id, st.why || (s ? endedWhy(s) : 'terminal closed')); render(); return; }
    const m = scope.type === 'run' ? memberNow() : null;
    if (scope.type === 'run' && (!m || m.state === 'unavailable')) { render(); return; }
    await startTab(tab);
  }
  function unmount() {
    detachCurrent();
    st.tabId = null;
    st.ctx = null;
    st.ctxGen += 1;
    st.restartFor = null;
    render();
  }

  async function termSize() {
    try { await ensureTerm(); return { cols: st.term.cols, rows: st.term.rows }; } catch { return { cols: 100, rows: 30 }; }
  }
  async function startTab(tab) {
    if (!st.enabled || !st.online || st.starting.has(tab.id)) return;
    st.starting.add(tab.id);
    st.restartFor = null;
    render();
    let r = null;
    try {
      const scope = st.api.scopeFor(tab);
      r = scope.type === 'run' ? await startRun(tab, scope)
        : scope.type === 'chat' ? await startIn(`/api/ask/threads/${encodeURIComponent(scope.id)}/terminal`,
          typeof tab.state?.member === 'string' && tab.state.member ? { member: tab.state.member } : {})
          : await startIn(`/api/projects/${encodeURIComponent(scope.id)}/terminal`);
    } finally {
      st.starting.delete(tab.id);
      st.busy = '';
    }
    if (r) {
      st.sessions.set(r.session.id, r.session);
      if (r.warning) st.warnings.set(r.session.id, r.warning);
      st.api.setTabState(tab.id, { sessionId: r.session.id, ...(r.session.member ? { member: r.session.member } : {}) });
    }
    emitSessions();
    if (st.tabId !== tab.id) { render(); return; }
    if (!r) { promptRestart(tab.id, startWhy()); render(); return; }
    st.note = '';
    await attach(r.session.id);
  }
  async function startIn(url, extra = {}) {
    const size = await termSize();
    return api('POST', url, { ...size, ...extra }).catch(showError);
  }
  async function startRun(tab, scope) {
    const m = memberNow();
    if (!m) { st.note ||= 'This run has no folder.'; return null; }
    if (m.state === 'unavailable') { st.note = m.reason || 'This run has no folder.'; return null; }
    const q = runQuery(scope);
    const fresh = m.state === 'needs-checkout';
    if (fresh) { st.busy = 'Making a checkout of this run…'; render(); }
    const size = await termSize();
    const r = await api('POST', `/api/runs/${encodeURIComponent(scope.id)}/terminal?${q}`, { member: m.projectKey, ...size }).catch(showError);
    if (r && fresh && st.tabId === tab.id) {
      const ctx = await api('GET', `/api/runs/${encodeURIComponent(scope.id)}/terminal?${q}`).catch(() => null);
      if (ctx && st.tabId === tab.id) st.ctx = ctx;
    }
    return r;
  }
  function promptRestart(tabId, why = st.why) {
    st.why = null;
    if (st.restartFor === tabId) return;
    st.restartFor = tabId;
    const text = why ? `[${why}. Press Enter for a new one]` : '[no shell here. Press Enter to start one]';
    ensureTerm().then((t) => { if (st.restartFor === tabId && st.tabId === tabId) t.write(`\r\n\x1b[90m${text}\x1b[0m\r\n`); }).catch(() => {});
  }
  function resetCurrent() {
    st.current = null;
    st.replaying = null;
    st.lastSeq = 0;
    st.line = null;
    try { st.term?.reset(); } catch {}
  }
  function detachCurrent() {
    if (st.current) send({ type: 'term-detach', sessionId: st.current });
    resetCurrent();
  }
  async function attach(id) {
    if (st.current && st.current !== id) send({ type: 'term-detach', sessionId: st.current });
    resetCurrent();
    st.current = id;
    st.restartFor = null;
    const s = st.sessions.get(id);
    st.line = s && s.mode === 'pipes' ? createLineEditor() : null;
    try {
      const term = await ensureTerm();
      term.reset();
      term.options.convertEol = !!(s && s.mode === 'pipes');
    } catch (e) { st.note = `The terminal could not load: ${e.message}`; }
    if (!s || s.status === 'running') send({ type: 'term-attach', sessionId: id });
    render();
    fitNow();
  }
  function stopCurrent() {
    if (st.current) api('POST', `/api/terminal/sessions/${encodeURIComponent(st.current)}/stop`).catch(showError);
  }
  async function close(tab) {
    const id = tab.state.sessionId;
    const x = id ? st.sessions.get(id) : null;
    if (!x || x.status !== 'running') return true;
    if (st.closing.has(id)) return false;
    // Why: Ask also when idle: closing the shell kills its background jobs and loses its output.
    if (x.commands > 0) {
      const name = title(tab);
      const n = x.commands === 1 ? 'A command has' : `${x.commands} commands have`;
      const busy = x.currentBlock ? ` ${x.currentBlock.command} is still running and stops.` : '';
      const ask = { title: 'Close this terminal?', message: `${n} run in ${name}. Closing it ends the shell.${busy}`, confirmLabel: 'Close terminal' };
      const ok = confirm ? await confirm(ask) : win.confirm(`${ask.title}\n${ask.message}`);
      if (!ok) return false;
      if (st.sessions.get(id)?.status !== 'running') return true;
    }
    st.closing.add(id);
    const done = await api('DELETE', `/api/terminal/sessions/${encodeURIComponent(id)}`).catch(showError).finally(() => st.closing.delete(id));
    if (!done) return false;
    const now = st.sessions.get(id);
    if (now?.status === 'running') st.sessions.set(id, { ...now, status: 'closed' });
    if (id === st.current) detachCurrent();
    return true;
  }
  function title(tab) {
    const s = tab.state.sessionId ? st.sessions.get(tab.state.sessionId) : null;
    return s?.label || 'Terminal';
  }

  function themeNow() {
    const theme = {};
    for (const [name, p] of probes) {
      const c = win.getComputedStyle(p).color;
      if (c) theme[name] = c;
    }
    return theme;
  }
  async function fontReady() {
    const fonts = doc.fonts;
    if (!fonts || typeof fonts.load !== 'function') return;
    let timer;
    const late = new Promise((r) => { timer = win.setTimeout(r, FONT_WAIT_MS); });
    try { await Promise.race([fonts.load(MONO_FACE), late]); } catch {}
    win.clearTimeout(timer);
  }
  async function ensureTerm() {
    if (st.term) return st.term;
    const { Terminal, FitAddon } = await load();
    await fontReady();
    if (st.term) return st.term;
    if (st.destroyed) throw new Error('destroyed');
    const term = new Terminal({ fontFamily: win.getComputedStyle(screen).fontFamily, fontSize: 12, lineHeight: 1.1, letterSpacing: 0,
      cursorStyle: 'block', cursorInactiveStyle: 'outline', cursorBlink: true, minimumContrastRatio: 4.5,
      drawBoldTextInBrightColors: true, scrollback: 5000, theme: themeNow() });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    term.onData((d) => onKeys(d));
    st.term = term;
    st.fit = fit;
    fitNow();
    const settled = doc.fonts?.ready;
    if (settled && typeof settled.then === 'function') settled.then(() => {
      if (st.destroyed || st.term !== term) return;
      const family = term.options.fontFamily;
      term.options.fontFamily = '';
      term.options.fontFamily = family;
      fitNow();
    }, () => {});
    if (typeof win.ResizeObserver === 'function') new win.ResizeObserver(() => fitNow()).observe(host);
    return term;
  }
  let fitTimer = null;
  function fitNow() {
    if (!st.fit || !el.isConnected) return;
    try { st.fit.fit(); } catch { return; }
    win.clearTimeout(fitTimer);
    fitTimer = win.setTimeout(() => {
      if (st.current && st.term) send({ type: 'term-resize', sessionId: st.current, cols: st.term.cols, rows: st.term.rows });
    }, 100);
  }
  const focusTerm = () => { try { st.term?.focus?.(); } catch {} };
  function onKeys(data) {
    const s = st.sessions.get(st.current);
    if (!s || s.status !== 'running') {
      if (st.restartFor && st.restartFor === st.tabId && st.online && /[\r\n]/.test(data) && !st.starting.has(st.tabId)) {
        const tab = st.api?.tab(st.tabId);
        if (tab) startTab(tab);
      }
      return;
    }
    if (!st.online) return;
    if (!st.line) { send({ type: 'term-input', sessionId: s.id, data }); return; }
    const r = st.line.feed(data);
    if (r.echo) st.term.write(r.echo);
    if (r.send && !send({ type: 'term-input', sessionId: s.id, data: r.send })) st.term.write('[not sent: reconnecting]\r\n');
    if (r.interrupt) stopCurrent();
  }

  function onFrame(msg) {
    if (msg.type === 'term-status' && msg.snapshot) {
      const prev = st.sessions.get(msg.snapshot.id);
      st.sessions.set(msg.snapshot.id, msg.snapshot);
      if (msg.snapshot.id === st.current && prev?.status === 'running' && msg.snapshot.status !== 'running' && st.term) {
        const why = endedWhy(msg.snapshot);
        if (st.tabId) { st.restartFor = null; promptRestart(st.tabId, why); } else st.term.write(`\r\n\x1b[90m[${why}]\x1b[0m\r\n`);
      }
      render();
      emitSessions();
      return;
    }
    if (msg.sessionId !== st.current) return;
    if (msg.type === 'term-replay') {
      st.lastSeq = msg.seq || 0;
      if (!st.term) return;
      st.term.reset();
      const { cols, rows } = msg.snapshot || {};
      const parts = Array.isArray(msg.segments) && msg.segments.length ? msg.segments : [{ cols, rows, data: msg.data || '' }];
      const term = st.term;
      const queue = [];
      st.replaying = queue;
      let resized = false;
      const step = (i) => {
        // Why: Else an older replay goes on writing its shell's output into the screen of the one shown since.
        if (st.replaying !== queue || st.term !== term) return;
        if (i >= parts.length) {
          st.replaying = null;
          for (const d of queue) term.write(d);
          if (resized) fitNow();
          return;
        }
        const p = parts[i];
        if (p.cols > 0 && p.rows > 0 && (p.cols !== term.cols || p.rows !== term.rows)) {
          try { term.resize(p.cols, p.rows); resized = true; } catch {}
        }
        term.write(String(p.data ?? ''), () => step(i + 1));
      };
      step(0);
      return;
    }
    if (msg.type === 'term-data') {
      if (msg.seq <= st.lastSeq) return;
      st.lastSeq = msg.seq;
      if (st.replaying) st.replaying.push(msg.data);
      else if (st.term) st.term.write(msg.data);
    }
  }
  function onHello(msg) {
    const restarted = !!(st.bootId && msg.bootId && msg.bootId !== st.bootId);
    st.bootId = msg.bootId || st.bootId;
    const wasOffline = !st.online;
    st.online = true;
    if (restarted) {
      const had = st.current;
      resetCurrent();
      st.sessions.clear();
      if (had) st.why = 'the worca server restarted';
      if (!st.infoOk) { render(); return; }
      st.info = null;
      ensureInfo().then(() => {
        if (!had || st.current || !st.tabId) return;
        st.note = 'The worca server restarted, which closed its terminals. Press Enter in the terminal for a new one.';
        promptRestart(st.tabId);
        render();
      });
      return;
    }
    if (st.current && st.sessions.get(st.current)?.status === 'running') send({ type: 'term-attach', sessionId: st.current });
    if (wasOffline) renderBanners();
    if (wasOffline && st.infoOk) { st.info = null; ensureInfo(); }
  }
  function onConnection(up) {
    if (!!up === st.online) return;
    st.online = !!up;
    renderBanners();
  }

  function render() { renderContext(); renderBanners(); }
  function sessionWarning(s) {
    if (s.scope === 'run') return s.status === 'running' && s.runLive ? (st.warnings.get(s.id) || LIVE_WARNING) : null;
    return st.warnings.get(s.id) || null;
  }
  function contextParts() {
    if (!st.enabled) return [['note', 'The terminal is turned off on this hosted deployment. An administrator can enable it with WORCA_TERMINAL_REMOTE=1.']];
    const parts = [];
    if (st.note) parts.push(['error', st.note]);
    if (st.busy) parts.push(['note', st.busy]);
    const s = st.sessions.get(st.current);
    const c = st.ctx;
    const m = c ? memberNow() : null;
    if (c && c.members.length > 1) parts.push(['members', c.members.map((x) => [x.projectKey, x.projectName]), s?.member || st.member]);
    if (m && m.state === 'unavailable' && !s) parts.push(['note', m.reason || 'This run has no folder.']);
    const folder = s?.cwd || m?.cwd || null;
    if (folder) parts.push(['folder', folder]);
    const warn = s ? sessionWarning(s) : m?.warning;
    if (warn) parts.push(['warn', warn]);
    return parts;
  }
  function renderContext() {
    const parts = contextParts();
    const key = JSON.stringify(parts);
    if (key === drawn.context) return;
    drawn.context = key;
    context.replaceChildren();
    for (const [kind, value, chosen] of parts) {
      if (kind === 'members') {
        const sel = make('select', 'term-member');
        sel.setAttribute('aria-label', 'Project');
        for (const [k, name] of value) { const o = make('option', null, name); o.value = k; o.selected = k === chosen; sel.append(o); }
        sel.addEventListener('change', () => {
          const tab = st.api?.tab(st.tabId);
          if (!tab) return;
          const s = st.sessions.get(st.current);
          if (s && s.status === 'running' && s.member !== sel.value) { st.api.openTab('terminal', tab.scope, { member: sel.value }); return; }
          st.member = sel.value;
          st.api.setTabState(tab.id, { member: sel.value });
          if (!st.starting.has(tab.id)) { detachCurrent(); startTab(tab); }
        });
        context.append(sel);
      } else if (kind === 'folder') {
        const f = make('span', 'term-folder', value);
        f.title = value;
        context.append(f);
      } else {
        context.append(make('p', { error: 'term-note term-error', warn: 'term-warn', note: 'term-note' }[kind], value));
      }
    }
  }
  function renderBanners() {
    banners.replaceChildren();
    const s = st.sessions.get(st.current);
    if (!st.online && st.tabId) banners.append(make('p', 'term-warn term-offline', 'Reconnecting to the worca server. Keys typed now are not sent.'));
    el.classList.toggle('term-is-offline', !st.online);
    if (!s) return;
    if (s.mode === 'pipes') banners.append(make('p', 'term-banner', `Full-screen programs (vim, top, less) do not work here: ${st.pty.reason || 'node-pty is not available on this server'}. Commands and Ctrl+C still work.`));
    if (s.folder === 'gone') banners.append(make('p', 'term-banner', 'This folder was removed when the run finished. Type exit, then press Enter for a new terminal on the run.'));
    if (s.folder === 'replaced') banners.append(make('p', 'term-banner', 'This folder was re-created when the run finished. Run cd "$PWD" here, or type exit and press Enter for a new terminal.'));
  }

  const onTheme = () => { if (st.term) st.term.options.theme = themeNow(); };
  doc.addEventListener('worca:theme', onTheme);
  function destroy() {
    st.destroyed = true;
    win.clearTimeout(fitTimer);
    doc.removeEventListener('worca:theme', onTheme);
    try { st.term?.dispose(); } catch {}
  }

  const kind = Object.freeze({
    kind: 'terminal', label: 'Terminal', icon: 'terminal', order: 10,
    shortcut: Object.freeze({ code: 'Backquote', key: '`', ctrl: true, label: 'Ctrl+`' }),
    unavailable: () => (st.enabled ? null : 'The terminal is turned off on this hosted deployment.'),
    title,
    mount: (tab, hostEl, kindApi) => { hostEl.append(el); return mount(tab, kindApi); },
    unmount: () => unmount(),
    close,
    focus: () => focusTerm(),
  });

  return { el, kind, sessions: () => [...st.sessions.values()], refreshInfo: () => { st.info = refreshInfo(); return st.info; },
    onFrame, onHello, onConnection, destroy };
}
