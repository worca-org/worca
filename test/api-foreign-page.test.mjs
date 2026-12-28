import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { fillParams, startLiveApp } from './helpers/live-app.mjs';

useTempHome(after);
const live = await startLiveApp(after);

const WEBHOOKS_WITH_THEIR_OWN_SECRET = ['POST /api/ingress/teams/:plugin/:channelId/:token', 'POST /api/ingress/github', 'POST /api/ingress/azure'];

test('every route and the socket refuse a page from another site, another local port and a foreign host name', async () => {
  const { ask, origin, port, routes, openSocket } = live;
  const strangers = [{ origin: 'https://evil.example' }, { origin: `http://localhost:${port + 1}` }, { host: 'evil.example' }];
  const pages = ['/', '/app.js', '/style.css', '/src/shared/is.mjs', '/no-such-page'].map((path) => ({ method: 'GET', path }));
  const open = [];
  for (const { method, path } of [...pages, ...routes]) {
    const got = await Promise.all(strangers.map((headers) => ask(method, fillParams(path, 'x'), { headers })));
    if (got.some((r) => r.status !== 403)) open.push(`${method} ${path}`);
    // Why: With the guard broken, going on would start whatever the next routes start.
    if (open.length > WEBHOOKS_WITH_THEIR_OWN_SECRET.length) break;
  }
  assert.deepEqual(open, WEBHOOKS_WITH_THEIR_OWN_SECRET);
  for (const headers of strangers) await assert.rejects(openSocket('', headers));

  assert.equal((await ask('GET', '/api/settings', { headers: { origin } })).status, 200);
  await openSocket();
});
