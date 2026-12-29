import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, realpathSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { addProject } from '../src/core/projects.mjs';
import { createThread, appendMessage, addAttachment, updateThread, getAttachment, attachmentPath, attachmentSourcePath, askOutDir, attachmentsDir } from '../src/core/ask/store.mjs';
import { createRpcServer, main } from '../src/core/ask/mcp-stdio.mjs';
import { scriptBaseEnv } from '../src/core/graph/script-runner.mjs';
import { Readable, Writable } from 'node:stream';
import { AskToolError } from '../src/core/ask/tools.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const home = useTempHome(after);
const SCRIPT = fileURLToPath(new URL('../src/core/ask/mcp-stdio.mjs', import.meta.url));

const FAKE_TOOLS = {
  list: () => [{ name: 'echo', description: 'echo', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, additionalProperties: false } }],
  call: async (name, input) => {
    if (name === 'echo') {
      if (input.text === 'boom') throw new AskToolError('echo: boom');
      if (input.text === 'crash') throw new TypeError('unexpected');
      if (input.text === 'leak') throw new TypeError('no list at https://svc:q0pw@git.example.test/v1');
      return { echoed: input.text };
    }
    throw new AskToolError(`unknown tool: ${name}`);
  },
};

function harness() {
  const out = [];
  const logs = [];
  const server = createRpcServer({ tools: FAKE_TOOLS, write: (s) => out.push(s), log: (s) => logs.push(s), serverVersion: '9.9.9' });
  return { server, out, logs, parsed: () => out.map((s) => { assert.ok(s.endsWith('\n') && !s.slice(0, -1).includes('\n'), 'one JSON object per line'); return JSON.parse(s); }) };
}

test('tools/list, tools/call success, tool errors as isError text, crashes logged, protocol errors as JSON-RPC errors', async () => {
  const { server, logs, parsed } = harness();
  const lines = [
    { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'echo', arguments: { text: 'hi' }, _meta: { 'claudecode/toolUseId': 'toolu_x', progressToken: 2 } } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'echo', arguments: { text: 'boom' } } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'echo', arguments: { text: 'crash' } } },
    { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'nope', arguments: {} } },
    { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'echo', arguments: [1] } },
    { jsonrpc: '2.0', id: 7, method: 'resources/list' },
    { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'echo' } },
  ];
  for (const l of lines) server.feed(JSON.stringify(l));
  server.feed('not json at all');
  server.feed(JSON.stringify([{ jsonrpc: '2.0', id: 9, method: 'ping' }, { jsonrpc: '2.0', id: 10, method: 'ping' }]));
  server.feed('   ');
  await server.idle();
  const m = parsed();
  assert.deepEqual(m.map((x) => x.id), [1, 2, 3, 4, 5, 6, 7, 8, null, 9, 10], 'responses in request order; parse error carries id null');
  assert.deepEqual(m[0].result.tools, FAKE_TOOLS.list());
  assert.deepEqual(m[1].result, { content: [{ type: 'text', text: JSON.stringify({ echoed: 'hi' }) }] });
  assert.deepEqual(m[2].result, { content: [{ type: 'text', text: 'error: echo: boom' }], isError: true });
  assert.deepEqual(m[3].result, { content: [{ type: 'text', text: 'error: unexpected' }], isError: true });
  assert.equal(logs.filter((l) => l.includes('unexpected')).length, 1, 'non-AskToolError failures are logged');
  assert.equal(logs.filter((l) => l.includes('boom')).length, 0, 'expected tool errors are not logged');
  assert.equal(m[4].error.code, -32602);
  assert.equal(m[5].error.code, -32602);
  assert.equal(m[6].error.code, -32601);
  assert.deepEqual(m[7].result, { content: [{ type: 'text', text: JSON.stringify({ echoed: undefined }) }] }, 'missing arguments ⇒ {}');
  assert.deepEqual(m[8], { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
});

function rpc(child, msg) { child.stdin.write(`${JSON.stringify(msg)}\n`); }
function runChild(args, lines, { env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', SCRIPT, ...args], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out, err }));
    for (const l of lines) rpc(child, l);
    child.stdin.end();
  });
}

test('real child: handshake, seeded rows readable, thread-scoped attachment, proposal, clean stdout, exit 0 on stdin end', async () => {
  const projectDir = tmpDir('worca-ask-mcp-proj-');
  const [project] = await addProject({ name: 'mcpdemo', path: projectDir });
  const seeded = await seedPipeline(projectDir, { title: 'Seeded', status: 'done', prompt: 'seed prompt' });
  await writeFile(join(seeded.dir, 'diff-patch.patch'), 'diff --git a/a.txt b/a.txt\n+++ b/a.txt\n+hello\n', 'utf8');
  await writeFile(join(seeded.dir, 'live-log.ndjson'), '{"ts":"2026-01-01T00:00:01Z","source":"planner","level":"info","text":"I read the code"}\n', 'utf8');
  const thread = createThread();
  updateThread(thread.id, { context: { pinned: true, projectKey: project.key } });
  const msg = appendMessage(thread.id, { role: 'user', text: 'x' });
  const att = addAttachment(thread.id, msg.id, { name: 'n.md', text: 'attached text' });
  const other = createThread();

  const calls = [
    { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '0' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_projects', arguments: {} } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_run', arguments: { id: seeded.id } } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_run_diff', arguments: { id: seeded.id, projectKey: project.key } } },
    { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'read_attachment', arguments: { id: att.id } } },
    { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'propose_run', arguments: { projectKey: project.key, brief: 'Add a badge' } } },
    { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'get_run', arguments: { id: 'zzzzzzzz' } } },
    { jsonrpc: '2.0', id: 8, method: 'foo/bar' },
    { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'propose_workflow', arguments: { projectKey: project.key, shape: { name: 'Two step', taskKind: 'plan-complete-small', stages: [{ agent: 'implementer' }] } } } },
    { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'remember', arguments: { where: 'project', text: 'Use pnpm, never npm.' } } },
    { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'get_run_logs', arguments: { runId: seeded.id } } },
  ];
  const r = await runChild(['--home', home, '--thread', thread.id], calls, { env: { WORCA_HOME: '/nonexistent/base', WORCA_ASK_THREAD_ID: other.id, WORCA_ASK_WEB: '', WORCA_ASK_COMMANDS: '', ASK_COMMAND_TOKEN: '', WORCA_ASK_TABS: '', ASK_TABS_TOKEN: '', WORCA_ASK_WIDGETS: '', WORCA_ASK_TURN: '' } });
  assert.equal(r.code, 0, `exit 0 (stderr: ${r.err})`);
  const msgs = r.out.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.deepEqual(msgs.map((m) => m.id), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.equal(msgs[0].result.protocolVersion, '2025-11-25');
  const offered = new Set(msgs[1].result.tools.map((t) => t.name));
  assert.deepEqual(calls.filter((c) => c.method === 'tools/call' && !offered.has(c.params.name)), []);
  const projects = JSON.parse(msgs[2].result.content[0].text);
  assert.equal(projects.projects[0].key, project.key);
  const run = JSON.parse(msgs[3].result.content[0].text);
  assert.equal(run.id, seeded.id);
  assert.equal(run.prompt, 'seed prompt');
  assert.equal(run.hasDiff, true);
  const diff = JSON.parse(msgs[4].result.content[0].text);
  assert.equal(diff.available, true);
  assert.deepEqual(diff.files, [{ path: 'a.txt', added: 1, removed: 0 }]);
  assert.equal(JSON.parse(msgs[5].result.content[0].text).text, 'attached text', 'argv thread wins over the env thread');
  assert.deepEqual(JSON.parse(msgs[10].result.content[0].text), { ok: false, refused: 'asked', say: 'I can only do this when you ask me.' });
  const proposal = JSON.parse(msgs[6].result.content[0].text);
  assert.equal(proposal.ok, true);
  assert.equal(proposal.card.projectKey, project.key);
  assert.match(JSON.parse(msgs[11].result.content[0].text).text, /\[planner\] I read the code/, 'the child brings the readers of the run log');
  assert.equal(msgs[7].result.isError, true);
  assert.equal(msgs[8].error.code, -32601);
  const wf = JSON.parse(msgs[9].result.content[0].text);
  assert.equal(wf.ok, true); assert.equal(wf.name, 'Two step'); assert.equal(wf.projectKey, project.key);
  assert.equal(wf.shape.stages.length, 1); assert.equal(wf.match, null);
});

test('main() drops every MCPSECRET_* (any case) before the relay branch, so test_script and nested spawns inherit none', async () => {
  process.env.MCPSECRET_AAAA1111 = 'secret-a';
  process.env.mcpsecret_bbbb2222 = 'secret-b';
  const env = { MCPSECRET_CCCC3333: 'secret-c', KEEP: '1' };
  const secrets = (e) => Object.keys(e).filter((k) => /^MCPSECRET_/i.test(k));
  try {
    await main({ argv: ['--relay', 'http://127.0.0.1:9/relay'], env, stdin: Readable.from([]),
      stdout: new Writable({ write(_c, _e, cb) { cb(); } }) });
    assert.deepEqual(secrets(process.env), []);
    assert.deepEqual(env, { KEEP: '1' });
    assert.deepEqual(secrets(scriptBaseEnv({})), [], 'what test_script starts from');
  } finally {
    delete process.env.MCPSECRET_AAAA1111;
    delete process.env.mcpsecret_bbbb2222;
  }
});

test('real child: show_files snapshots a $WORCA_ASK_OUT file into this thread\'s attachment store (no message id), and refuses outside paths', async () => {
  const thread = createThread();
  const out = askOutDir(thread.id);
  mkdirSync(out, { recursive: true });
  const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.from([0, 0, 0, 4, 0, 0, 0, 3]), Buffer.alloc(16)]);
  writeFileSync(join(out, 'a.png'), PNG);
  const r = await runChild(['--home', home, '--thread', thread.id], [
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'show_files', arguments: { files: [{ path: '$WORCA_ASK_OUT/a.png' }, { path: '/etc/hosts' }], caption: 'Home' } } },
  ], { env: { WORCA_ASK_WEB: '', WORCA_ASK_COMMANDS: '', ASK_COMMAND_TOKEN: '' } });
  assert.equal(r.code, 0, `exit 0 (stderr: ${r.err})`);
  const [m] = r.out.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(m.result.isError, undefined, m.result.content[0].text);
  const res = JSON.parse(m.result.content[0].text);
  assert.equal(res.ok, true);
  assert.equal(res.caption, 'Home');
  assert.deepEqual({ ...res.items[0], attId: 'x' }, { attId: 'x', name: 'a.png', kind: 'image', mime: 'image/png', bytes: PNG.length, width: 4, height: 3, source: true });
  assert.deepEqual([res.items.length, res.refused.length], [1, 1]);
  const att = getAttachment(thread.id, res.items[0].attId);
  assert.ok(att, 'the snapshot row exists in the store');
  assert.equal(att.messageId, null, 'a show_files copy has no message id');
  assert.equal(attachmentSourcePath(thread.id, att.id), realpathSync(join(out, 'a.png')), 'the copy remembers its original, server-side');
  const file = attachmentPath(thread.id, att.id);
  assert.ok(file && realpathSync(file).startsWith(realpathSync(attachmentsDir(thread.id))), file);
});
