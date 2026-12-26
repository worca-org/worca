import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import http from 'node:http';
import { AsyncLocalStorage } from 'node:async_hooks';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { appendFileSync } from 'node:fs';
import { basename } from 'node:path';

export const APP_BINS = new Set(['open', 'osascript', 'xdg-open', 'gio', 'explorer', 'explorer.exe', 'wt', 'wt.exe', 'gnome-terminal',
  'konsole', 'xfce4-terminal', 'x-terminal-emulator', 'kitty', 'code', 'cursor', 'idea', 'webstorm', 'zeditor', 'zenity', 'kdialog']);
export const APP_ROUTES = [/^POST \/api\/runs\/[^/]+\/builtins\/[^/]+$/, /^POST \/api\/runs\/[^/]+\/open-in-editor$/, /^POST \/api\/actions\/launchers\/(try|browse)$/,
  /^POST \/api\/ask\/threads\/[^/]+\/attachments\/[^/]+\/reveal$/, /^POST \/api\/fs\/pick-folder$/];

export function isAppLaunch(file, req) {
  if (req && APP_ROUTES.some((re) => re.test(`${req.method} ${String(req.path).split('?')[0]}`))) return true;
  return APP_BINS.has(basename(String(file)).toLowerCase());
}

export function fakeChild() {
  const c = new EventEmitter();
  Object.assign(c, { pid: undefined, exitCode: null, stdin: null, stdout: new PassThrough(), stderr: new PassThrough(),
    unref() {}, ref() {}, kill: () => true });
  process.nextTick(() => { c.emit('spawn'); c.stdout.end(); c.stderr.end(); c.exitCode = 0; c.emit('exit', 0, null); c.emit('close', 0, null); });
  return c;
}

export function pinClock(ms, RealDate = Date) {
  const start = RealDate.now();
  const now = () => ms + (RealDate.now() - start);
  return new Proxy(RealDate, {
    construct: (T, a, nt) => Reflect.construct(T, a.length ? a : [now()], nt),
    apply: () => new RealDate(now()).toString(),
    get: (T, k) => (k === 'now' ? now : Reflect.get(T, k)),
  });
}

export const appLines = (text) => String(text).split('\n').filter(Boolean).map((l) => {
  const e = JSON.parse(l); return `app ${e.method ?? '-'} ${e.path ?? '-'} ${e.command.join(' ')}`;
});

function install(env = process.env) {
  const als = new AsyncLocalStorage();
  const emit = http.Server.prototype.emit;
  http.Server.prototype.emit = function (ev, req, ...rest) {
    return ev === 'request' ? als.run({ method: req.method, path: req.url }, () => emit.call(this, ev, req, ...rest)) : emit.call(this, ev, req, ...rest);
  };
  const home = env.HOME;
  const tidy = (s) => (home ? String(s).split(home).join('~') : String(s));
  const real = cp.spawn;
  cp.spawn = function spawn(file, args, opts) {
    const req = als.getStore();
    if (!isAppLaunch(file, req)) return real.apply(this, arguments);
    const list = Array.isArray(args) ? args : [];
    appendFileSync(env.WORCA_STUB_APPS_LOG, `${JSON.stringify({ method: req?.method ?? null, path: req ? String(req.path).split('?')[0] : null, command: [file, ...list].map(tidy) })}\n`);
    return fakeChild();
  };
  syncBuiltinESMExports();
  if (Number(env.WORCA_PARITY_CLOCK_MS) > 0) globalThis.Date = pinClock(Number(env.WORCA_PARITY_CLOCK_MS));
}
if (process.env.WORCA_STUB_APPS_LOG) install();
