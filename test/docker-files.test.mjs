import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, lstatSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import { join } from 'node:path';

import { createProxy } from '../src/core/egress-proxy.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const ENTRYPOINT = new URL('../docker/entrypoint.sh', import.meta.url);

test('the start script never writes the agent gitconfig through a link the agent left', { skip: process.platform === 'win32' ? 'sh' : false }, () => {
  const fn = readFileSync(ENTRYPOINT, 'utf8').match(/^agent_gitconfig\(\) \{[\s\S]*?^\}$/m)?.[0];
  assert.ok(fn, 'agent_gitconfig is defined');
  const root = tmpDir('worca-gitconfig-');
  const bin = join(root, 'bin'); mkdirSync(bin);
  writeFileSync(join(bin, 'setpriv'), '#!/bin/sh\nwhile [ "$1" != "--" ]; do shift; done; shift; exec "$@"\n');
  chmodSync(join(bin, 'setpriv'), 0o755);
  const victim = join(root, 'victim'); writeFileSync(victim, 'ORIGINAL');
  for (const plant of ['link', 'folder']) {
    const home = join(root, `home-${plant}`); mkdirSync(home);
    if (plant === 'link') symlinkSync(victim, join(home, '.gitconfig')); else mkdirSync(join(home, '.gitconfig'));
    const r = spawnSync('sh', ['-c', `set -eu\n${fn}\nagent_gitconfig worca-agent-01 "$1"`, 'sh', home], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(victim, 'utf8'), 'ORIGINAL', `${plant}: the link target is untouched`);
    assert.ok(lstatSync(join(home, '.gitconfig')).isFile(), `${plant}: a regular file now`);
  }
});

function origin() {
  return new Promise((res) => {
    const s = http.createServer((req, r) => r.end(`origin saw ${req.url}`));
    s.listen(0, '127.0.0.1', () => res({ server: s, port: s.address().port }));
  });
}
function rawRequest(port, text) {
  return new Promise((res, rej) => {
    const sock = net.connect(port, '127.0.0.1', () => sock.write(text));
    let out = '';
    sock.on('data', (d) => { out += d; });
    sock.on('end', () => res(out));
    sock.on('error', rej);
    setTimeout(() => { sock.destroy(); res(out); }, 1500).unref();
  });
}

test('the egress proxy relays to a host on the list and refuses every other one, over HTTP and CONNECT', async () => {
  const o = await origin();
  const proxy = createProxy({ allow: ['127.0.0.1'], log: () => {} });
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
  const { port } = proxy.address();
  const get = (host) => rawRequest(port, `GET http://${host}:${o.port}/seen HTTP/1.1\r\nHost: ${host}:${o.port}\r\nConnection: close\r\n\r\n`);
  const tunnel = (host) => rawRequest(port, `CONNECT ${host}:${o.port} HTTP/1.1\r\nHost: ${host}:${o.port}\r\n\r\nGET /seen HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`);
  try {
    for (const [how, ask] of Object.entries({ get, tunnel })) {
      const allowed = await ask('127.0.0.1');
      assert.match(allowed, /^HTTP\/1\.1 200/, how);
      assert.match(allowed, /origin saw \/seen/, how);
      const refused = await ask('localhost');
      assert.match(refused, /^HTTP\/1\.1 403/, how);
      assert.doesNotMatch(refused, /origin saw/, how);
    }
  } finally {
    proxy.close();
    o.server.close();
  }
});
