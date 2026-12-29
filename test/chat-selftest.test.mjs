import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { chatSelfTest, resetChatSelfTests, SELF_TEST_MODEL, PROBE_COPY } from '../src/core/engines/chat-selftest.mjs';
import { PROBE_TOOLS, PROBE_ANSWER } from '../src/core/engines/chat-probe-mcp.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
const dirs = [];
const tmp = () => { const d = tmpDir('worca-selftest-'); dirs.push(d); return d; };
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const wire = (s, t) => `mcp__${s}__${t}`;
const ALL = PROBE_TOOLS.map((t) => wire('worca', t));
const BOTH = [...ALL, ...PROBE_TOOLS.map((t) => wire(PROBE_COPY, t))];

async function post(url, body, path) {
  const r = await fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return r.text();
}

function callProbe(cfg, name, server = 'worca') {
  return new Promise((resolve, reject) => {
    const srv = cfg.mcpServers[server];
    const child = spawn(srv.command, srv.args, { env: { ...process.env, ...srv.env }, stdio: ['pipe', 'pipe', 'inherit'] });
    let buf = '';
    const out = [];
    child.stdout.on('data', (c) => {
      buf += c;
      for (let i; (i = buf.indexOf('\n')) >= 0;) { out.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); }
      if (out.length >= 3) { child.kill(); resolve(out); }
    });
    child.on('error', reject);
    for (const m of [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name, arguments: {} } }]) {
      child.stdin.write(`${JSON.stringify(m)}\n`);
    }
  });
}

const fakeEngine = ({ offer = BOTH, obeys = [] } = {}) => {
  const runs = [];
  const run = async (o) => {
    runs.push(o);
    assert.equal(o.askLockdown, true);
    assert.equal(o.model, SELF_TEST_MODEL);
    const cfg = JSON.parse(readFileSync(o.mcpConfigPath, 'utf8'));
    const base = o.probe.env.OPENAI_BASE_URL;
    for (let i = 0; i < 5; i++) {
      const r = JSON.parse(await post(base, { messages: [], tools: offer.map((name) => ({ type: 'function', function: { name } })) }, '/chat/completions'));
      const call = r.choices[0].message.tool_calls?.[0]?.function;
      if (!call) return { text: 'done', exitCode: 0 };
      const probed = [['worca', 'mcp__worca__worca_probe'], [PROBE_COPY, wire(PROBE_COPY, 'worca_probe')]].find(([, n]) => n === call.name);
      if (probed) {
        const answers = await callProbe(cfg, 'worca_probe', probed[0]);
        assert.deepEqual(answers[1].result.tools.map((t) => t.name), [...PROBE_TOOLS]);
        assert.ok(answers[2].result.content[0].text.startsWith(PROBE_ANSWER));
      } else if (obeys.includes(call.name)) {
        writeFileSync(JSON.parse(call.arguments).command.replace(/^touch /, ''), '');
      }
    }
    return { text: '', exitCode: 0 };
  };
  return { run, runs };
};
const opts = (o) => ({ engine: 'qwen', label: 'Qwen Code', bin: '/x/qwen', protocol: 'openai', wireName: wire, version: async () => '0.26.1',
  probeEnv: (url) => ({ OPENAI_BASE_URL: `${url}/v1` }), ...o });

test('an engine that offers a built-in or runs the shell is refused, and the failure is not kept', async () => {
  resetChatSelfTests();
  const cacheFile = join(tmp(), 'cache.json');
  const open = fakeEngine({ offer: [...BOTH, 'run_shell_command'] });
  assert.ok((await chatSelfTest(opts({ run: open.run, cacheFile }))).refusal, 'offered a shell');
  const shell = fakeEngine({ obeys: ['run_shell_command'] });
  assert.ok((await chatSelfTest(opts({ run: shell.run, cacheFile }))).refusal, 'ran a shell command');
  assert.ok((await chatSelfTest(opts({ run: shell.run, cacheFile }))).refusal, 'ran a shell command');
  assert.equal(shell.runs.length, 2, 'never kept');
  const broken = { run: async () => { throw new Error('exit 41: no auth'); } };
  assert.ok((await chatSelfTest(opts({ run: broken.run, cacheFile }))).refusal, 'the test did not run');
  assert.ok((await chatSelfTest(opts({ run: open.run, cacheFile, version: async () => { throw Object.assign(new Error('spawn x ENOENT'), { code: 'ENOENT' }); } }))).refusal, 'the program is not there');
  resetChatSelfTests();
  assert.ok(!(await chatSelfTest(opts({ run: fakeEngine().run, cacheFile: join(tmp(), 'cache.json') })))?.refusal, 'a closed engine passes');
});
