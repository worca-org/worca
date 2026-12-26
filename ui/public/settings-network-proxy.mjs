import { lostAnswer } from './action-errors.mjs';
import { withButton, fieldError, clearFieldErrors } from './feedback.mjs';
import { makeSwitch } from './switch.mjs';
import { button, h as make } from './dom.mjs';
import { jsonResult, refusalText } from './http.mjs';

export { PORT_EMPTY_NOTE, PORT_SWITCH_NOTE, FIXED_PORT_NOTE, SAVED_TEXT, PORT_PENDING_TEXT, NOT_SAVED_TEXT, SAVED_OFF_TEXT } from '../../src/shared/network-proxy-text.mjs';
import { PORT_EMPTY_NOTE, PORT_SWITCH_NOTE, SAVED_TEXT, PORT_PENDING_TEXT, NOT_SAVED_TEXT, SAVED_OFF_TEXT } from '../../src/shared/network-proxy-text.mjs';
import { UPSTREAM_TIMEOUTS } from '../../src/shared/proxy-timeouts.mjs';
import { addVaultNote } from './settings/secret-vault-note.mjs';
export const TESTING_TEXT = 'Testing…';
export const SIDECAR_NOTE = 'The egress sidecar holds the login: Worca sends it there and keeps no copy in its own container.';
export const VAULT_LOGIN_NOTE = 'The secret vault holds the login: its NT hash is encrypted, with the key in the OS key store.';
export const AUTH_OPTIONS = [['auto', 'NTLMv2 (recommended)'], ['basic', 'Basic (password in cleartext)'], ['digest', 'Digest (password from HTTPS_PROXY)'], ['none', 'No login']];
const PASSWORD_NOTES = {
  basic: 'Basic sends the password in cleartext and cannot use a saved login: put DOMAIN%5Cuser:password@ in HTTPS_PROXY, or choose NTLMv2.',
  digest: 'Digest cannot use a saved login (it needs the password): put DOMAIN%5Cuser:password@ in HTTPS_PROXY, or choose NTLMv2.',
};

export async function fetchJson(url, { method = 'GET', body, headers, asks = false } = {}) {
  const r = await jsonResult(method, url, body, { headers });
  if (r.status === 0) throw Object.assign(new Error(refusalText(0, null, asks ? 'GET' : method)), { status: 0 });
  return r;
}

function field(doc, id, label, input, control = input) {
  const row = make(doc, 'div', 'field drow');
  const l = make(doc, 'label', 'drow-label', label);
  l.htmlFor = id;
  input.id = id;
  const ctl = make(doc, 'div', 'drow-control');
  ctl.append(control);
  row.append(l, ctl);
  return row;
}

function input(doc, type, attrs = {}) {
  const i = make(doc, 'input', 'input');
  i.type = type;
  for (const [k, v] of Object.entries(attrs)) i.setAttribute(k, v);
  return i;
}

export function statusText(st) {
  return st && typeof st.line === 'string' ? st.line : '';
}

function select(doc, options) {
  const wrap = make(doc, 'div', 'select-wrap');
  const sel = make(doc, 'select', 'select');
  for (const [v, t] of options) { const o = make(doc, 'option', '', t); o.value = v; sel.append(o); }
  wrap.append(sel);
  return { wrap, sel };
}

function moreFold(doc, ...rows) {
  const d = make(doc, 'details', 'advanced np-more');
  const s = make(doc, 'summary');
  const chev = make(doc, 'span', 'adv-chev');
  chev.setAttribute('aria-hidden', 'true');
  s.append(chev, make(doc, 'span', '', 'More'));
  const inner = make(doc, 'div', 'advanced-body drows');
  inner.append(...rows);
  d.append(s, inner);
  return d;
}

function build(doc, body) {
  const host = input(doc, 'text', { placeholder: 'proxy.acme.example', autocomplete: 'off', spellcheck: 'false' });
  const port = input(doc, 'number', { min: '1', max: '65535', placeholder: '8080' });
  const { wrap: authWrap, sel: auth } = select(doc, AUTH_OPTIONS);
  const noProxy = input(doc, 'text', { placeholder: 'intranet.acme.example, .corp.acme.example', spellcheck: 'false' });
  const fixedPort = input(doc, 'number', { min: '1024', max: '65535', placeholder: 'Automatic' });
  const secs = (k) => String(UPSTREAM_TIMEOUTS[k] / 1000);
  const connectS = input(doc, 'number', { min: '1', max: '3600', placeholder: secs('connectMs') });
  const authS = input(doc, 'number', { min: '1', max: '3600', placeholder: secs('authMs') });
  const idleS = input(doc, 'number', { min: '1', max: '3600', placeholder: secs('idleMs') });
  const domain = input(doc, 'text', { placeholder: 'ACME', autocomplete: 'off', spellcheck: 'false' });
  const user = input(doc, 'text', { placeholder: 'jdoe', autocomplete: 'username', spellcheck: 'false' });
  const password = input(doc, 'password', { autocomplete: 'new-password' });
  addVaultNote(password);
  const { row: enabledRow, input: enabled } = makeSwitch(doc, { label: 'Use a corporate proxy', rowClass: 'np-switch' });
  enabled.id = 'npEnabled';
  const portNote = make(doc, 'small', 'hint', '');
  portNote.id = 'npFixedPortNote';
  const fixedRow = field(doc, 'npFixedPort', 'Local proxy port', fixedPort);
  fixedRow.querySelector('.drow-control').append(portNote);
  const loginRows = [field(doc, 'npDomain', 'Domain', domain), field(doc, 'npUser', 'User name', user), field(doc, 'npPassword', 'Password', password)];
  const drows = make(doc, 'div', 'drows');
  drows.append(
    enabledRow,
    field(doc, 'npHost', 'Proxy host', host), field(doc, 'npPort', 'Port', port), field(doc, 'npAuth', 'Login', auth, authWrap),
    field(doc, 'npNoProxy', 'Hosts that go direct', noProxy),
    moreFold(doc, fixedRow, field(doc, 'npConnectS', 'Connect timeout (s)', connectS),
      field(doc, 'npAuthS', 'Login timeout (s)', authS), field(doc, 'npIdleS', 'Idle timeout (s)', idleS)),
    ...loginRows,
  );
  const actions = make(doc, 'div', 'add-project-actions');
  const btn = (id, text, look = {}) => { const b = button(doc, text, { size: 'sm', ...look }); b.id = id; return b; };
  const save = btn('npSave', 'Save'); const login = btn('npLogin', 'Log in', { variant: 'primary' }); const logout = btn('npLogout', 'Log out'); const test = btn('npTest', 'Test');
  const detect = btn('npDetect', 'Auto-detect');
  actions.append(save, logout, detect, test, login);
  const basicNote = make(doc, 'small', 'hint', '');
  basicNote.id = 'npBasicNote';
  basicNote.hidden = true;
  const where = make(doc, 'small', 'hint', '');
  where.id = 'npWhereNote';
  where.hidden = true;
  const status = make(doc, 'small', 'hint', '');
  status.id = 'npStatus';
  status.setAttribute('role', 'status');
  const results = make(doc, 'ul', 'np-results');
  results.id = 'npTestResults';
  const setup = btn('npSetup', 'Fix in setup assistant', { cls: 'np-setup' });
  setup.hidden = true;
  const retry = btn('npRetry', 'Retry');
  retry.hidden = true;
  actions.prepend(retry);
  body.append(drows, actions, basicNote, where, status, setup, results);
  portNote.textContent = `${PORT_EMPTY_NOTE} ${PORT_SWITCH_NOTE}`;
  return { enabled, host, port, auth, noProxy, fixedPort, connectS, authS, idleS, domain, user, password, save, login, logout, test, detect, basicNote, status, setup, results,
    fixedRow, loginRows, where, retry };
}

function fill(f, st) {
  const s = (st && st.settings) || {};
  f.enabled.checked = s.enabled === true;
  // Why: A hand-edited settings file can hold a bad address: a throw here leaves the rest of the form empty.
  if (s.upstream) { try { const u = new URL(s.upstream); f.host.value = u.hostname; f.port.value = u.port || '80'; } catch {} }
  f.auth.value = s.auth || 'auto';
  f.noProxy.value = Array.isArray(s.noProxy) ? s.noProxy.join(', ') : (s.noProxy || '');
  f.fixedPort.value = s.fixedPort ? String(s.fixedPort) : '';
  const t = s.timeouts || {};
  f.connectS.value = t.connectMs ? String(t.connectMs / 1000) : '';
  f.authS.value = t.authMs ? String(t.authMs / 1000) : '';
  f.idleS.value = t.idleMs ? String(t.idleMs / 1000) : '';
  if (st && st.login) { f.domain.value = st.login.domain; f.user.value = st.login.user; }
  fillStatus(f, st);
  sidecarMode(f, st);
}

export function sidecarMode(f, st) {
  const side = !!(st && st.sidecar);
  const managed = side && !!st.managed;
  if (f.fixedRow) f.fixedRow.hidden = side;
  for (const r of f.loginRows || []) r.hidden = managed;
  for (const b of [f.login, f.logout, f.save, f.detect]) b.hidden = managed;
  for (const i of [f.enabled, f.host, f.port, f.auth, f.noProxy, f.connectS, f.authS, f.idleS]) i.disabled = managed;
  if (f.where) {
    const vault = !side && !!(st && st.loginInVault);
    f.where.hidden = !side && !vault;
    f.where.textContent = managed ? (st.managedNote || '') : side ? SIDECAR_NOTE : vault ? VAULT_LOGIN_NOTE : '';
  }
  unreachableMode(f, st);
}

export function unreachableMode(f, st) {
  const down = !!(st && st.sidecar && st.unreachable);
  f.down = down;
  for (const b of [f.save, f.logout, f.test, f.detect]) if (b) b.disabled = down;
  if (f.login) f.login.disabled = down || !!PASSWORD_NOTES[f.auth.value];
  if (f.retry) f.retry.hidden = !down;
  if (f.where && down) f.where.hidden = true;
}

function fillStatus(f, st) {
  f.status.textContent = statusText(st);
  f.status.title = (st && st.lineTitle) || '';
  f.status.dataset.state = st ? st.state : '';
  if (f.setup) f.setup.hidden = !(st && st.state === 'needs-login' && f.onOpenSetup && !st.managed);
  basicMode(f);
}

function basicMode(f) {
  const note = PASSWORD_NOTES[f.auth.value];
  f.login.disabled = !!note || !!f.down;
  f.basicNote.hidden = !note;
  f.basicNote.textContent = note || '';
}

export function renderResults(list, results) {
  list.replaceChildren(...(results || []).map((r) => {
    const li = list.ownerDocument.createElement('li');
    li.dataset.host = r.host;
    li.dataset.ok = String(!!r.ok);
    li.textContent = r.ok ? `${r.host}: OK${r.via === 'direct' ? ' (goes direct)' : ` (${r.ms} ms)`}` : `${r.host}: FAIL, ${r.error}`;
    return li;
  }));
}

export function mountNetworkProxyCard({ doc = globalThis.document, fetchJson: fj = fetchJson, onOpenSetup = null } = {}) {
  const card = doc.getElementById('network-proxy-settings-card');
  const body = card && card.querySelector('#networkProxyBody');
  if (!body) return () => {};
  let f = null;
  const ms = (el) => (el.value.trim() ? Math.round(Number(el.value) * 1000) : null);
  async function refresh() {
    const r = await fj('/api/proxy/status');
    if (f && r.ok) fill(f, r.data);
  }
  function paint() {
    body.replaceChildren();
    f = build(doc, body);
    const cur = f;
    cur.onOpenSetup = onOpenSetup;
    cur.setup.addEventListener('click', () => onOpenSetup?.('network'));
    cur.retry.addEventListener('click', () => withButton(cur.retry, async () => {
      const r = await fj('/api/proxy/status');
      if (f === cur && r.ok) fill(cur, r.data);
      return { ok: r.ok && !r.data?.unreachable };
    }, { busy: 'Checking…', done: 'Reached' }));
    cur.auth.addEventListener('change', () => basicMode(cur));
    const patchOf = (c) => ({
      enabled: c.enabled.checked,
      upstream: c.host.value.trim() ? `http://${c.host.value.trim()}:${c.port.value.trim() || '8080'}` : null,
      auth: c.auth.value, noProxy: c.noProxy.value.trim() || null,
      fixedPort: c.fixedPort.value.trim() ? Number(c.fixedPort.value) : null,
      timeouts: { connectMs: ms(c.connectS), authMs: ms(c.authS), idleMs: ms(c.idleS) },
    });
    const runTest = async (c, patch) => {
      const r = await fj('/api/proxy/test', { method: 'POST', body: { networkProxy: patch }, asks: true });
      if (!r.ok) { c.status.textContent = r.data.error || 'The test could not run'; renderResults(c.results, []); return null; }
      renderResults(c.results, r.data.results);
      return !!r.data.ok;
    };
    cur.detect.addEventListener('click', () => withButton(cur.detect, async () => {
      const r = await fj('/api/proxy/detect');
      const d = r.ok ? r.data : null;
      if (d?.found) {
        cur.host.value = d.host; cur.port.value = String(d.port);
        if (Array.isArray(d.noProxy) && d.noProxy.length) cur.noProxy.value = d.noProxy.join(', ');
      }
      cur.status.textContent = d?.line || "Couldn't read this machine's proxy settings.";
      return { ok: !!d?.found };
    }, { busy: 'Detecting…', done: 'Filled in' }));
    const orLost = (lost) => (r) => { if (lostAnswer(r.error)) cur.status.textContent = `${lost}: ${r.error}`; };
    cur.save.addEventListener('click', () => withButton(cur.save, async () => {
      clearFieldErrors(body);
      const patch = patchOf(cur);
      const put = () => fj('/api/proxy/settings', { method: 'PUT', body: { networkProxy: patch } });
      let r = await put();
      if (!r.ok && r.data && r.data.code === 'UNTESTED') {
        cur.status.textContent = TESTING_TEXT;
        if (!(await runTest(cur, patch))) { cur.status.textContent = NOT_SAVED_TEXT; return { ok: false }; }
        r = await put();
      }
      if (!r.ok) { fieldError(cur.host, r.data.error || 'Could not save'); return { ok: false }; }
      const port = (r.data.pending || []).includes('fixedPort') ? PORT_PENDING_TEXT : '';
      if (r.data.upstreamError) { cur.status.textContent = r.data.upstreamError; fieldError(cur.host, r.data.upstreamError, { focus: false }); }
      else cur.status.textContent = (patch.enabled ? SAVED_TEXT : SAVED_OFF_TEXT) + port;
      return { ok: true };
    }).then(orLost('It may not have been saved')));
    cur.login.addEventListener('click', () => withButton(cur.login, async () => {
      clearFieldErrors(body);
      const r = await fj('/api/proxy/login', { method: 'POST', body: { domain: cur.domain.value.trim(), user: cur.user.value.trim(), password: cur.password.value } });
      cur.password.value = '';
      if (!r.ok) { fieldError(({ user: cur.user, domain: cur.domain, password: cur.password, auth: cur.auth })[r.data.field] || cur.user, r.data.error || 'Could not log in'); return { ok: false }; }
      fill(cur, r.data);
      return { ok: true };
    }, { busy: 'Logging in…', done: 'Logged in', idleDisabled: () => !!PASSWORD_NOTES[cur.auth.value] })
      .then(orLost('You may be logged in')));
    cur.logout.addEventListener('click', () => withButton(cur.logout, async () => {
      const r = await fj('/api/proxy/logout', { method: 'POST', body: {} });
      if (r.ok) fill(cur, r.data);
      return { ok: r.ok };
    }, { busy: 'Logging out…', done: 'Logged out' }).then(orLost('You may still be logged in')));
    const refreshStatus = async () => {
      const r = await fj('/api/proxy/status');
      if (f === cur && r.ok) fillStatus(cur, r.data);
    };
    cur.test.addEventListener('click', () => withButton(cur.test, async () => {
      const ok = await runTest(cur, patchOf(cur));
      if (ok !== null) void refreshStatus();
      return { ok: !!ok };
    }, { busy: TESTING_TEXT, done: 'Tested' }));
    void refresh();
  }
  paint();
  return () => {};
}
