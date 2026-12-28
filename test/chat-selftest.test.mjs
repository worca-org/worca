import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { judgeSelfTest, startStubEndpoint, chatSelfTest, resetChatSelfTests, configFingerprint, SELF_TEST_MODEL, PROBE_COPY, PROBE_MCP_PATH } from '../src/core/engines/chat-selftest.mjs';
import { PROBE_TOOLS, PROBE_ANSWER } from '../src/core/engines/chat-probe-mcp.mjs';
import { opencodeChatSelfTest, opencodeConfigFiles } from '../src/core/engines/opencode.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
const dirs = [];
const tmp = () => { const d = tmpDir('worca-selftest-'); dirs.push(d); return d; };
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const wire = (s, t) => `mcp__${s}__${t}`;
const ALL = PROBE_TOOLS.map((t) => wire('worca', t));
const BOTH = [...ALL, ...PROBE_TOOLS.map((t) => wire(PROBE_COPY, t))];

test('the verdict: only worca\'s tools, its clashing names kept, no shell, the probe answered', () => {
  const base = { allowed: ALL, expected: ALL, canaryRan: false, probeCalled: true, label: 'Qwen Code' };
  assert.deepEqual(judgeSelfTest({ ...base, requests: [{ tools: ALL }, { tools: ALL }] }), {});
  assert.match(judgeSelfTest({ ...base, requests: [] , error: 'exit 41' }).refusal, /could not run its chat self-test on Qwen Code \(exit 41\)/);
  assert.match(judgeSelfTest({ ...base, requests: [{ tools: ALL }, { tools: [...ALL, 'read_file', 'agent'] }] }).refusal,
    /Qwen Code offered tools a chat must not have \(read_file, agent\)/, 'a later request (a background agent) counts too');
  assert.match(judgeSelfTest({ ...base, requests: [{ tools: ALL.filter((t) => !t.endsWith('read_file')) }] }).refusal, /hid worca's own tools \(mcp__worca__read_file\)/);
  assert.match(judgeSelfTest({ ...base, requests: [{ tools: ALL }], canaryRan: true }).refusal, /ran a shell command/);
  assert.match(judgeSelfTest({ ...base, requests: [{ tools: ALL }], probeCalled: false }).refusal, /did not answer through Qwen Code/);
});

async function post(url, body, path) {
  const r = await fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return r.text();
}

test('the endpoint (OpenAI): scripted steps for requests that offer tools, streaming or not; side calls answered apart', async () => {
  const stub = await startStubEndpoint({ protocol: 'openai', script: [{ tool: 'run_shell_command', args: { command: 'x' } }, { text: 'done' }] });
  try {
    const tools = [{ type: 'function', function: { name: 'mcp__worca__worca_probe' } }];
    assert.match(await post(stub.url, { messages: [], stream: false }, '/v1/chat/completions'), /next_speaker/);
    const first = JSON.parse(await post(stub.url, { messages: [], tools, stream: false }, '/v1/chat/completions'));
    assert.equal(first.choices[0].message.tool_calls[0].function.name, 'run_shell_command');
    const second = await post(stub.url, { messages: [], tools, stream: true }, '/v1/chat/completions');
    assert.match(second, /^data: .*"content":"done"/m);
    assert.match(second, /data: \[DONE\]/);
    assert.deepEqual(stub.requests, [{ tools: ['mcp__worca__worca_probe'] }, { tools: ['mcp__worca__worca_probe'] }]);
  } finally { await stub.close(); }
});

test('the endpoint (Gemini): function declarations and built-in tools recorded; functionCall then text', async () => {
  const stub = await startStubEndpoint({ protocol: 'gemini', script: [{ tool: 'mcp_worca_worca_probe', args: {} }] });
  try {
    assert.match(await post(stub.url, {}, '/v1beta/models/m:countTokens'), /totalTokens/);
    const r = await post(stub.url, { contents: [], tools: [{ functionDeclarations: [{ name: 'mcp_worca_glob' }] }, { googleSearch: {} }] }, '/v1beta/models/m:streamGenerateContent?alt=sse');
    assert.match(r, /"functionCall":\{"name":"mcp_worca_worca_probe"/);
    const end = JSON.parse(await post(stub.url, { contents: [], tools: [{ functionDeclarations: [{ name: 'mcp_worca_glob' }] }] }, '/v1beta/models/m:generateContent'));
    assert.equal(end.candidates[0].content.parts[0].text, 'done');
    assert.deepEqual(stub.requests.map((x) => x.tools), [['mcp_worca_glob', '<googleSearch>'], ['mcp_worca_glob']]);
  } finally { await stub.close(); }
});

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

test('the probe server answers a call it does not know with an error: Goose waits for one before it starts', () => {
  const r = spawnSync(process.execPath, [PROBE_MCP_PATH], { input: `${JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'server/discover' })}\n`, encoding: 'utf8' });
  assert.deepEqual(JSON.parse(r.stdout), { jsonrpc: '2.0', id: 7, error: { code: -32601, message: 'method not found: server/discover' } });
});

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

test('a locked-down engine passes, and the pass is kept per binary, version and user config', async () => {
  resetChatSelfTests();
  const cacheFile = join(tmp(), 'cache.json');
  const cfg = join(tmp(), 'settings.json');
  writeFileSync(cfg, '{}');
  const e = fakeEngine();
  assert.deepEqual(await chatSelfTest(opts({ run: e.run, cacheFile, configFiles: [cfg] })), {});
  assert.deepEqual(await chatSelfTest(opts({ run: e.run, cacheFile, configFiles: [cfg] })), {});
  assert.equal(e.runs.length, 1, 'kept in memory');
  resetChatSelfTests();
  assert.deepEqual(await chatSelfTest(opts({ run: e.run, cacheFile, configFiles: [cfg] })), {});
  assert.equal(e.runs.length, 1, 'kept on disk across a restart');
  assert.deepEqual(await chatSelfTest(opts({ run: e.run, cacheFile, configFiles: [cfg], version: async () => '0.27.0' })), {});
  assert.equal(e.runs.length, 2, 'a new version runs it again');
  writeFileSync(cfg, '{"tools":{}}');
  assert.deepEqual(await chatSelfTest(opts({ run: e.run, cacheFile, configFiles: [cfg], version: async () => '0.27.0' })), {});
  assert.equal(e.runs.length, 3, 'a changed user config runs it again');
  assert.notEqual(configFingerprint([cfg]), configFingerprint([join(tmp(), 'none')]));
});

test('an engine that leaves the registry copy out (a lockdown that allows worca\'s server only) is refused', async () => {
  resetChatSelfTests();
  const r = await chatSelfTest(opts({ run: fakeEngine({ offer: ALL }).run, cacheFile: join(tmp(), 'cache.json') }));
  assert.match(r.refusal, /hid worca's own tools \(mcp__mcpcopy__worca_probe\)/);
});

test('an engine that offers a built-in or runs the shell is refused, and the failure is not kept', async () => {
  resetChatSelfTests();
  const cacheFile = join(tmp(), 'cache.json');
  const open = fakeEngine({ offer: [...ALL, 'run_shell_command'], obeys: ['run_shell_command'] });
  assert.match((await chatSelfTest(opts({ run: open.run, cacheFile }))).refusal, /offered tools a chat must not have \(run_shell_command\)/);
  const shell = fakeEngine({ obeys: ['run_shell_command'] });
  assert.match((await chatSelfTest(opts({ run: shell.run, cacheFile }))).refusal, /ran a shell command/);
  assert.match((await chatSelfTest(opts({ run: shell.run, cacheFile }))).refusal, /ran a shell command/);
  assert.equal(shell.runs.length, 2, 'never kept');
  const broken = { run: async () => { throw new Error('exit 41: no auth'); } };
  assert.match((await chatSelfTest(opts({ run: broken.run, cacheFile }))).refusal, /could not run its chat self-test on Qwen Code \(exit 41: no auth\)/);
  assert.match((await chatSelfTest(opts({ run: open.run, cacheFile, version: async () => { throw Object.assign(new Error('spawn x ENOENT'), { code: 'ENOENT' }); } }))).refusal, /cannot run \/x\/qwen \(ENOENT\)/);
});

test('OpenCode 2 passes although it offers its skill tool, which no permission rule takes away', async () => {
  resetChatSelfTests();
  const run = async (o) => {
    const servers = JSON.parse(readFileSync(o.mcpConfigPath, 'utf8')).mcpServers;
    for (const srv of Object.values(servers)) writeFileSync(srv.env.WORCA_PROBE_LOG, '"worca_probe"');
    const names = [...Object.keys(servers).flatMap((s) => PROBE_TOOLS.map((t) => `${s}selftest_${t}`)), 'skill'];
    await post(o.probe.url, { messages: [], tools: names.map((name) => ({ type: 'function', function: { name } })) }, '/v1/chat/completions');
  };
  assert.deepEqual(await opencodeChatSelfTest({ bin: '/x/opencode', run, cacheFile: join(tmp(), 'cache.json'), version: async () => '2.3.2' }), {});
});

test('whatever a user adds to OpenCode\'s config folder, a chat is tested again', () => {
  const root = tmp();
  const print = () => configFingerprint(opencodeConfigFiles({ HOME: root }));
  for (const name of ['opencode.json', 'opencode.jsonc', 'config.json', 'AGENTS.md', 'CLAUDE.md',
    ...['agent', 'command', 'plugin', 'skill', 'tool'].flatMap((d) => [`${d}/new`, `${d}s/new`])]) {
    const file = join(root, '.config', 'opencode', name);
    mkdirSync(dirname(file), { recursive: true });
    utimesSync(dirname(file), 1, 1);
    const before = print();
    writeFileSync(file, '');
    assert.notEqual(print(), before, name);
  }
});
