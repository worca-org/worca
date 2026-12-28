import { actorOf } from '../identity.mjs';
import * as store from './store.mjs';

export const STATUS_BASE = Object.freeze({ BAD_REQUEST: 400, NOT_VERSIONABLE: 400, NOT_FOUND: 404, BUSY: 409, NOT_READY: 422 });
export const statusWith = (extra = {}) => Object.freeze({ ...STATUS_BASE, ...extra });

export const num = (v, what) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw store.testError(`${what} must be a whole number`, 'BAD_REQUEST');
  return n;
};

export const handleWith = (status) => (fn) => async (req, res) => {
  try { await fn(req, res); } catch (e) {
    res.status(status[e && e.code] || 500).json({ error: e && e.message ? e.message : String(e), ...(e && Array.isArray(e.errors) ? { errors: e.errors } : {}) });
  }
};
export const routeOn = (app, gate, handle) => (method, path, fn) => app[method.toLowerCase()](path, gate, handle(fn));

export const wid = (req) => String(req.params.id || '');
export const by = (req) => actorOf(req) || null;
export const exampleOf = (req) => {
  const ex = store.readExample(wid(req), num(req.params.ex, 'example'));
  if (!ex) throw store.testError(`no example ${req.params.ex}`, 'NOT_FOUND');
  return ex;
};
