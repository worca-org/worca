import http from 'node:http';
import { WebSocket } from 'ws';

const REGEX_ROUTE_SAMPLES = ['/vendor/speech/hf/a/b/resolve/main/c'];
const EVERY_FLAG = 'commandSummaries,runLabels,smartRunNaming,requirements,workflowTests,runTelemetry,sessionGroups,ticketUpdates,design,toolPanel';

const addressOf = (path) => {
  if (typeof path === 'string') return path;
  const sample = REGEX_ROUTE_SAMPLES.find((s) => new RegExp(path.source, path.flags).test(s));
  if (!sample) throw new Error(`add a sample address for the route ${path.source}`);
  return sample;
};

export function routesOf(app) {
  const nested = app.router.stack.filter((l) => !l.route && Array.isArray(l.handle?.stack));
  if (nested.length) throw new Error('a router inside the app: read its routes here too');
  const all = app.router.stack.filter((l) => l.route).flatMap(({ route }) => [route.path].flat()
    .flatMap((path) => Object.keys(route.methods).map((m) => [`${m.toUpperCase()} ${addressOf(path)}`, { method: m.toUpperCase(), path: addressOf(path) }])));
  const routes = [...new Map(all).values()];
  if (routes.length < 400) throw new Error(`only ${routes.length} routes found`);
  return routes;
}

export const fillParams = (path, value) => path.replace(/[:*](\w+)/g, (_, name) => encodeURIComponent(typeof value === 'function' ? value(name) : value));

export async function startLiveApp(after) {
  Object.assign(process.env, { WORCA_MOCK: '1', WORCA_FLAGS: EVERY_FLAG, WORCA_TEST_ALLOW_HOME_FALLBACK: '1' });
  const { app, server, _testing } = await import('../../ui/server.mjs');
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const opened = [];
  after(async () => {
    for (const ws of opened) ws.terminate();
    await new Promise((r) => server.close(r));
  });
  const { port } = server.address();
  const origin = `http://localhost:${port}`;

  const ask = (method, path, { json, body = json === undefined ? '' : JSON.stringify(json), headers = {}, timeout = 10_000 } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, timeout,
      headers: { host: `localhost:${port}`, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('error', reject);
      res.on('end', () => {
        const bytes = Buffer.concat(chunks);
        resolve({ status: res.statusCode, type: String(res.headers['content-type'] || ''), headers: res.headers, bytes, text: bytes.toString('utf8'),
          get json() { return JSON.parse(this.text); } });
      });
    });
    req.on('timeout', () => req.destroy(new Error(`${method} ${path}: no answer within ${timeout} ms`)));
    req.on('error', reject);
    req.end(body);
  });

  const openSocket = (query = '', headers = { origin }) => new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws${query}`, { headers: { host: `localhost:${port}`, ...headers } });
    opened.push(ws);
    const frames = [];
    ws.on('message', (raw) => { frames.push(JSON.parse(String(raw))); if (frames.length === 1) resolve({ ws, frames }); });
    ws.on('close', () => reject(new Error('refused')));
    ws.on('error', reject);
  });

  return { app, _testing, port, origin, routes: routesOf(app), ask, openSocket };
}
