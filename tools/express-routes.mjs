import { createRequire } from 'node:module';
import { resolve } from 'node:path';

export const EXPRESS_MAJORS = Object.freeze([4, 5]);

export function expressMajor(root) {
  const v = createRequire(resolve(root, 'package.json'))('express/package.json').version;
  const major = Number(String(v).split('.')[0]);
  if (!EXPRESS_MAJORS.includes(major)) throw new Error(`the route tools read Express 4 or 5 apps; found express ${v}`);
  return major;
}

export const expressRequire = (root) => createRequire(createRequire(resolve(root, 'package.json')).resolve('express/package.json'));

export function recordMounts(req) {
  const major = Number(String(req('./package.json').version).split('.')[0]);
  const proto = major === 4 ? req('./lib/router') : req('router').prototype;
  if (proto.use.recordsMounts) return major;
  const use = proto.use;
  proto.use = function useRecordingMounts(fn, ...rest) {
    let arg = fn;
    while (Array.isArray(arg) && arg.length) arg = arg[0];
    const path = typeof arg === 'function' ? '/' : fn;
    const n = this.stack.length;
    const out = use.call(this, fn, ...rest);
    for (const l of this.stack.slice(n)) l.mountPath = path;
    return out;
  };
  proto.use.recordsMounts = true;
  return major;
}

export function routeTable(app, fnKey = () => undefined) {
  const p = (x) => (x instanceof RegExp ? { source: x.source, flags: x.flags } : Array.isArray(x) ? x.map(p) : x);
  const table = (stack) => stack.map((l) => (l.route
    ? { name: l.name, route: { path: p(l.route.path), methods: { ...l.route.methods }, handlers: l.route.stack.map((s) => fnKey(s.handle)) } }
    : { name: l.name, mount: l.mountPath === undefined ? null : p(l.mountPath), handler: fnKey(l.handle),
      stack: l.handle && Array.isArray(l.handle.stack) ? table(l.handle.stack) : undefined }));
  if (app._router) return table(app._router.stack.filter((l, i) => !(i < 2 && (l.name === 'query' || l.name === 'expressInit'))));
  return table(app.router.stack);
}

export function normalizePath(p) {
  if (Array.isArray(p)) return p.map(normalizePath);
  if (typeof p !== 'string') return p;
  return p.replace(/\/:(\w+)\?/g, '{/:$1}').replace(/\*[A-Za-z_$][\w$]*/g, '*');
}

export function mountSource(mount) {
  if (mount === '/') return '^\\/?(?=\\/|$)';
  if (mount && typeof mount === 'object' && !Array.isArray(mount) && typeof mount.source === 'string') return mount.source;
  if (Array.isArray(mount)) { const s = mount.map(mountSource); return s.every((x) => typeof x === 'string') ? s.map((x) => `(?:${x})`).join('|') : null; }
  if (typeof mount !== 'string') return null;
  const body = mount.replace(/\/+$/, '').split(/(\/:\w+)/)
    .map((s) => (/^\/:\w+$/.test(s) ? '(?:\\/([^/]+?))' : s.replace(/[.+*?^${}()|[\]\\/]/g, '\\$&'))).join('');
  return `^${body}\\/?(?=\\/|$)`;
}
