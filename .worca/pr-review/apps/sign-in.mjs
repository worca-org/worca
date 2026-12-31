// Why: a sign-in for trying a change. The people are made up and the key is new at every start, so no real account takes part.
import { generateKeyPairSync, sign } from 'node:crypto';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';

const port = Number(process.env.PORT);
const app = new URL(process.env.APP_URL);
const HOST = 'worca.test';
const ISSUER = `http://localhost:${port}`;
const PEOPLE = {
  mira: { email: 'mira@example.test', sub: 'person-1', name: 'Mira Example' },
  pat: { email: 'pat@example.test', sub: 'person-2', name: 'Pat Sample' },
};

const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const keys = JSON.stringify({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'try-out', alg: 'ES256', use: 'sig' }] });
const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const tokenOf = (who) => {
  const at = Math.floor(Date.now() / 1000);
  const said = `${part({ alg: 'ES256', kid: 'try-out', typ: 'JWT' })}.${part({ iss: ISSUER, aud: HOST, iat: at, exp: at + 300, ...PEOPLE[who] })}`;
  return `${said}.${sign('sha256', Buffer.from(said), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
};
const personOf = (req) => (/(?:^|; )try-out-person=(\w+)/.exec(req.headers.cookie ?? '') ?? [])[1];
const headersFor = (req, who = personOf(req)) => {
  const { cookie, referer, 'x-worca-identity': _, ...rest } = req.headers;
  const others = (cookie ?? '').split('; ').filter((c) => c && !c.startsWith('try-out-person=')).join('; ');
  return { ...rest, host: HOST, ...(others ? { cookie: others } : {}), ...(rest.origin ? { origin: `http://${HOST}` } : {}), ...(Object.hasOwn(PEOPLE, who ?? '') ? { 'x-worca-identity': tokenOf(who) } : {}) };
};

const page = (who) => `<!doctype html><html lang="en"><meta charset="utf-8"><title>Sign in</title><style>body{font:16px/1.5 system-ui;margin:80px auto;max-width:360px}button{display:block;width:100%;margin:12px 0;padding:10px;font:inherit}</style>
<h1>Sign in</h1><p>${Object.hasOwn(PEOPLE, who ?? '') ? `You are signed in as ${PEOPLE[who].name}.` : 'Nobody is signed in.'}</p>
<form method="post" action="/sign-in">${Object.entries(PEOPLE).map(([id, p]) => `<button name="who" value="${id}">Continue as ${p.name}</button>`).join('')}<button name="who" value="nobody">Sign out</button></form></html>`;

let appIsReady = false;
const server = createServer((req, res) => {
  const path = req.url.split('?')[0];
  if (path === '/.well-known/jwks.json') { res.setHeader('content-type', 'application/json'); res.end(keys); return; }
  if (path === '/sign-in' && !appIsReady) { res.statusCode = 503; res.end(); return; }
  if (path === '/sign-in' && req.method === 'POST') {
    let body = '';
    req.on('data', (d) => { body = `${body}${d}`.slice(0, 200); });
    req.on('end', () => {
      const who = new URLSearchParams(body).get('who');
      const known = Object.hasOwn(PEOPLE, who ?? '');
      res.writeHead(303, { location: known ? '/' : '/sign-in', 'set-cookie': `try-out-person=${known ? who : ''}; Path=/; HttpOnly; SameSite=Lax${known ? '' : '; Max-Age=0'}` });
      res.end();
    });
    return;
  }
  if (path === '/sign-in') { res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(page(personOf(req))); return; }
  const to = request({ host: app.hostname, port: app.port, path: req.url, method: req.method, headers: headersFor(req) }, (got) => { res.writeHead(got.statusCode, got.headers); got.pipe(res); });
  to.on('error', () => { res.statusCode = 502; res.end(); });
  req.pipe(to);
});
server.on('upgrade', (req, socket, first) => {
  const to = connect(Number(app.port), app.hostname, () => {
    to.write(`GET ${req.url} HTTP/1.1\r\n${Object.entries(headersFor(req)).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`);
    to.write(first);
    socket.pipe(to);
    to.pipe(socket);
  });
  to.on('error', () => socket.destroy());
  socket.on('error', () => to.destroy());
});

const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
const send = (who, path, body) => new Promise((done) => {
  const req = request({ host: app.hostname, port: app.port, path, method: body ? 'POST' : 'GET', headers: headersFor({ headers: { 'content-type': 'application/json' } }, who) }, (res) => { res.resume(); done(res.statusCode); });
  req.on('error', () => done(0));
  req.end(body ? JSON.stringify(body) : undefined);
});

await new Promise((r) => { server.listen(port, r); });
while (!(await send('mira', '/api/health'))) await wait(500);
for (const who of Object.keys(PEOPLE)) {
  for (const [path, body] of [['/api/onboarding', { welcomeSeen: true }], ['/api/onboarding', { roleDefaultsNoticeSeen: true }], ['/api/worca-level/ack', { what: 'welcome' }]]) await send(who, path, body);
}
appIsReady = true;
