import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { resolveUpstream, ProxyCredentials, createUpstreamConnector } from '../src/core/upstream-proxy.mjs';
import { ntHash } from '../src/core/ntlm.mjs';
import { startFakeUpstream } from './helpers/fake-upstream-proxy.mjs';

const savedLogin = (id, password, extra = {}) => ({ id, domain: 'ACME', user: 'jdoe', ntHash: ntHash(password), savedAt: '2026-10-23T10:00:00.000Z', rejected: null, ...extra });

function echoOrigin() {
  return new Promise((resolve) => {
    const s = net.createServer((c) => { c.on('error', () => {}); c.on('data', (d) => c.write(`echo:${d}`)); });
    s.listen(0, '127.0.0.1', () => resolve({ server: s, port: s.address().port }));
  });
}

test('with a saved login in use, the password of the proxy URL never goes out as Basic; without one it does', async (t) => {
  const origin = await echoOrigin();
  const fake = await startFakeUpstream({ scheme: 'basic', domain: 'ACME', user: 'jdoe', password: 'S3cret!', originPort: origin.port });
  t.after(async () => { await fake.close(); origin.server.close(); });
  const up = resolveUpstream({ env: { HTTPS_PROXY: fake.url('ACME%5Cjdoe:S3cret!@') }, settings: {}, login: savedLogin('a', 'S3cret!'), anyScheme: true });
  const connector = createUpstreamConnector(up);
  t.after(() => connector.close());
  const target = { host: 'github.com', port: 443 };
  await assert.rejects(connector.tunnel(target), /offers only Basic/);
  connector.useLogin(new ProxyCredentials(savedLogin('b', 'S3cret!'), 'auto'), { id: 'b' });
  await assert.rejects(connector.tunnel(target), /offers only Basic/, 'another saved login');
  assert.equal(fake.stats.basic, 0);
  connector.useLogin(null);
  (await connector.tunnel(target)).socket.destroy();
  assert.equal(fake.stats.basic, 1);
});

