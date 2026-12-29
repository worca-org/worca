import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentPool, agentIdentityFor } from '../src/core/agent-pool.mjs';
import { createAskToolServer } from '../src/core/ask/mcp-stdio.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
const dir = tmpDir('worca-pool-');
after(() => rmSync(dir, { recursive: true, force: true }));

const ENV = {
  WORCA_AGENT_USER: 'worca-agent', WORCA_AGENT_HOME: '/data/agent-home', WORCA_AGENT_GID: '1001',
  WORCA_AGENT_POOL: 'worca-agent-01,worca-agent-02', WORCA_AGENT_HOMES: '/data/agent-homes',
};

test('identity: each person gets their own user and HOME, stored; nobody in particular keeps the shared user', () => {
  const file = join(dir, 'agent-pool.json');
  assert.deepEqual(agentPool(ENV), { users: ['worca-agent-01', 'worca-agent-02'], homes: '/data/agent-homes' });
  const ada = agentIdentityFor('Ada@Acme.dev', ENV, { file });
  assert.deepEqual(ada, { user: 'worca-agent-01', home: '/data/agent-homes/worca-agent-01', gid: 1001, dedicated: true });
  const bob = agentIdentityFor('bob@acme.dev', ENV, { file });
  assert.equal(bob.user, 'worca-agent-02');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).people, { 'ada@acme.dev': 'worca-agent-01', 'bob@acme.dev': 'worca-agent-02' });
  assert.equal(agentIdentityFor('ada@acme.dev', ENV, { file }).user, 'worca-agent-01', 'after a restart too (read back from the file)');
  assert.deepEqual(agentIdentityFor('local', ENV, { file }), { user: 'worca-agent', home: '/data/agent-home', gid: 1001 });
  assert.deepEqual(agentIdentityFor(null, ENV, { file }).user, 'worca-agent');
  assert.equal(agentIdentityFor('ada@acme.dev', { ...ENV, WORCA_AGENT_POOL: '' }, { file }).user, 'worca-agent', 'no pool: the shared user');
  assert.equal(agentIdentityFor('ada@acme.dev', {}, { file }), null, 'no isolation: agents run as the server');
  const cy = agentIdentityFor('cy@acme.dev', ENV, { file });
  assert.ok(['worca-agent-01', 'worca-agent-02'].includes(cy.user));
  assert.equal(cy.dedicated, false);
  assert.equal(agentIdentityFor('bob@acme.dev', ENV, { file }).dedicated, true);
});

test('relay: the MCP child forwards each line, in order, and prints the server\'s answers', async () => {
  const out = [];
  const rpc = createAskToolServer({ threadId: 'ask_relaytest', write: (s) => out.push(s), log: () => {} });
  const seen = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => { b += c; });
    req.on('end', async () => {
      if (req.headers['x-worca-relay'] !== 'turn-token') { res.writeHead(403, { 'content-type': 'application/json' }); res.end('{"error":"no"}'); return; }
      const { line } = JSON.parse(b);
      seen.push(JSON.parse(line).method);
      out.length = 0;
      await rpc.feed(line); await rpc.idle();
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ out: [...out] }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}/api/ask/relay`;
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', fileURLToPath(new URL('../src/core/ask/mcp-stdio.mjs', import.meta.url)), '--relay', url, '--thread', 'ask_relaytest'],
    { env: { PATH: process.env.PATH, WORCA_ASK_RELAY_TOKEN: 'turn-token' }, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } })}\n`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })}\n`);
  child.stdin.end();
  const code = await new Promise((r) => child.on('close', r));
  srv.close();
  assert.equal(code, 0);
  assert.deepEqual(seen, ['initialize', 'notifications/initialized', 'tools/list']);
  const msgs = stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(msgs.map((m) => m.id), [0, 1], 'answers in order; the notification has none');
  assert.ok(msgs[1].result.tools.some((t) => t.name === 'list_runs'), 'the real worca tools answer through the relay');
});

