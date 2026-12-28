import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { runScriptExecution, envelopeAuditPath, scriptBaseEnv } from '../src/core/graph/script-runner.mjs';
import { classifyError } from '../src/core/recoverable-error.mjs';
import { stripHostCredentials } from '../src/core/host-credentials.mjs';
import { AWAIT_PORT } from '../src/shared/graph/constants.mjs';
import { probePython } from '../src/core/graph/python-probe.mjs';
import { tmpDir } from './helpers/tmp.mjs';

delete process.env.WORCA_MOCK;
delete process.env.ORCH_MOCK;
const PROBE = await probePython();
const pySkip = PROBE.ok ? false : `no python on this host: ${PROBE.reason}`;

const scratch = [];
const tmp = (p) => { const d = tmpDir(p); scratch.push(d); return d; };
after(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }); });
const NODE = JSON.stringify(process.execPath);
const NO_PORTS = { inputs: [], outputs: [] };

const PORTS = {
  inputs: [{ id: 'done', type: 'void', required: false }, { id: 'planMd', type: 'md', required: true }, AWAIT_PORT],
  outputs: [{ id: 'log', type: 'md', when: 'always', filename: 'tests-cycle{cycle}.md' },
    { id: 'fail', type: 'md', when: 'blocking', filename: 'tests-cycle{cycle}.md' },
    { id: 'report', type: 'json', when: 'always', filename: 'report-cycle{cycle}.json' },
    { id: 'pass', type: 'void', when: 'clean' }],
  verdict: { filename: 'tests-cycle{cycle}.json' },
};

function ctxFor({ meta, params = {}, file = null, command = null, timeoutMs = 20000, mock = null, ports = PORTS, bindings, signal, claudeOpts = {}, events = [],
  pipelineDir = tmp('worca-sr-pipe-'), cwd = tmp('worca-sr-cwd-'), execEnv }) {
  const ordinal = 2;
  const outputs = {};
  for (const p of ports.outputs) if (p.filename) outputs[p.id] = { path: join(pipelineDir, p.filename.replace('{cycle}', String(ordinal))), store: 'run' };
  const verdict = ports.verdict ? { path: join(pipelineDir, ports.verdict.filename.replace('{cycle}', String(ordinal))) } : null;
  return {
    node: { id: 'n_tests', kind: 'script', key: meta.key },
    executionId: 'x:n_tests:2', ordinal, cycle: ordinal, pipelineDir, pipelineId: 'b4c2e251', projectDir: cwd,
    runCtx: { pipelineDir, projectDir: '/abs/project', baseName: 'feature' },
    runRoot: null, workspace: undefined, repos: [{ projectKey: 'app', dir: cwd }], checkpointRef: '3f2a1b',
    ports, outputs, verdict,
    bindings: bindings ?? { done: { seq: 1, type: 'void' }, planMd: { seq: 2, type: 'md', path: join(pipelineDir, 'plan.md') } },
    trigger: { wireIds: ['w1'], freshPorts: ['done'] },
    script: { meta, runtime: meta.runtime, file, command, params, timeoutMs, mock },
    claudeOpts, signal, onEvent: (e) => events.push(e), events,
    ...(execEnv ? { execEnv } : {}),
  };
}
const nodeMeta = (over = {}) => ({ key: 'runTests', displayName: 'Run tests', runtime: 'node', params: [], verdict: PORTS.verdict, ...over });
const shellMeta = (over = {}) => ({ key: 'sh', displayName: 'Shell', runtime: 'shell', params: [{ id: 'command', type: 'command', required: true }], verdict: PORTS.verdict, ...over });
const writeProgram = (dir, body) => { const f = join(dir, 'prog.mjs'); writeFileSync(f, body); return f; };

test('a Node script step hands over its files, its verdict and its log lines, and costs nothing', async () => {
  const dir = tmp('worca-sr-prog-');
  const file = writeProgram(dir, `
import { writeFileSync } from 'node:fs';
export default async function ({ inputs, outputs, params, ctx, log, execution }) {
  console.log('hello from stdout');            // routed to stderr by the harness
  log('info', 'params=' + JSON.stringify(params) + ' cwd=' + ctx.cwd + ' fresh=' + inputs.done.fresh);
  console.error('hello from stderr');
  writeFileSync(outputs.log.path, '# tests cycle ' + execution.ordinal + '\\n');
  return { summary: 'all passing', outputs: { report: { value: { passed: 3 } } }, verdict: { issues: [] } };
}\n`);
  const ctx = ctxFor({ meta: nodeMeta(), file, params: { cmd: 'x' } });
  const res = await runScriptExecution(ctx);
  assert.equal(res.summary, 'all passing');
  assert.equal(res.runtime, 'node');
  assert.equal(res.exitCode, 0);
  assert.equal(res.sessionId, null);
  assert.ok(res.durationMs >= 0);
  assert.deepEqual(res.verdict, { issues: [], summary: '' });
  assert.deepEqual(JSON.parse(readFileSync(ctx.verdict.path, 'utf8')), { issues: [], summary: '' }, 'the frame verdict is written to the verdict path');
  assert.equal(readFileSync(ctx.outputs.log.path, 'utf8'), '# tests cycle 2\n');
  assert.deepEqual(res.outputs.report, { path: ctx.outputs.report.path, value: { passed: 3 } });
  assert.deepEqual(res.outputs.pass, {});
  assert.deepEqual(res.warnings, []);
  assert.equal(res.envelopePath, envelopeAuditPath(ctx));
  assert.ok(existsSync(res.envelopePath), 'the envelope audit copy exists');
  assert.equal(JSON.parse(readFileSync(res.envelopePath, 'utf8')).node.key, 'runTests');
  const texts = ctx.events.filter((e) => e.type === 'text').map((e) => e.text);
  assert.deepEqual(texts, ['hello from stdout', `[info] params={"cmd":"x"} cwd=${ctx.projectDir} fresh=true`, 'hello from stderr'], 'log() lines ride stderr, in call order with console.*');
  const result = ctx.events.find((e) => e.type === 'result');
  assert.equal(result.costUsd, 0);
  assert.deepEqual({ ...result.raw, durationMs: 0 }, { type: 'result', script: true, exitCode: 0, durationMs: 0 });
});

test('a Node script that answers garbage, crashes, is missing, writes no output or gets settings over its wire that are not allowed fails its step', async () => {
  const dir = tmp('worca-sr-prog-');
  const params = [{ id: 'depth', type: 'number' }, { id: 'how', type: 'enum', options: ['fast', 'deep'] }, { id: 'run', type: 'command' }];
  const wired = (value) => {
    const ctx = ctxFor({ meta: nodeMeta({ params }), params: { depth: 2 }, bindings: { params: { seq: 1, type: 'json', value } }, ports: { ...NO_PORTS },
      file: writeProgram(dir, `import { writeFileSync } from 'node:fs';\nexport default async function ({ params }) { writeFileSync(${JSON.stringify(join(dir, 'ran.json'))}, JSON.stringify(params)); return { summary: 'ran' }; }\n`) });
    ctx.script.paramsPort = true;
    return ctx;
  };
  await runScriptExecution(wired({ depth: 4 }));
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'ran.json'), 'utf8')), { depth: 4 });
  rmSync(join(dir, 'ran.json'));
  for (const value of [{ depth: 'all' }, { how: 'slow' }, { run: 'rm -rf .' }, { other: 1 }, ['depth'], 'depth']) {
    await assert.rejects(runScriptExecution(wired(value)), { errorClass: null }, JSON.stringify(value));
    assert.equal(existsSync(join(dir, 'ran.json')), false, `not started with ${JSON.stringify(value)}`);
  }
  const garbage = writeProgram(tmp('worca-sr-prog-'), `export default async function ({ outputs }) {
  const { writeFileSync } = await import('node:fs'); writeFileSync(outputs.log.path, 'x');
  process.stdout.write('not json\\n'); return {};
}\n`);
  await assert.rejects(runScriptExecution(ctxFor({ meta: nodeMeta(), file: garbage })),
    { errorClass: null });
  const crash = writeProgram(tmp('worca-sr-prog-'), `process.exit(3);\n`);
  await assert.rejects(runScriptExecution(ctxFor({ meta: nodeMeta(), file: crash })));
  await assert.rejects(runScriptExecution(ctxFor({ meta: nodeMeta(), file: join(tmp('worca-sr-prog-'), 'missing.mjs') })),
    { errorClass: null });
  const noValue = writeProgram(tmp('worca-sr-prog-'), `export default async function () { return { summary: 'wrote nothing' }; }\n`);
  await assert.rejects(runScriptExecution(ctxFor({ meta: nodeMeta(), file: noValue })));
});

test('a script step that runs too long is killed with everything it started; a stop ends it as a stop', async () => {
  const dir = tmp('worca-sr-prog-');
  const pidFile = join(dir, 'grandchild.pid');
  const hang = writeProgram(dir, `import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
export default async function () {
  const g = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
  writeFileSync(${JSON.stringify(pidFile)}, String(g.pid));
  await new Promise(() => {});
}\n`);
  const t0 = Date.now();
  await assert.rejects(runScriptExecution(ctxFor({ meta: nodeMeta(), file: hang, timeoutMs: 1500 })),
    (e) => e.errorClass === null && classifyError(e) === null);
  assert.ok(Date.now() - t0 < 10000);
  const gpid = Number(readFileSync(pidFile, 'utf8'));
  let dead = false;
  for (let i = 0; i < 40 && !dead; i += 1) { try { process.kill(gpid, 0); await new Promise((r) => setTimeout(r, 50)); } catch { dead = true; } }
  assert.ok(dead, `grandchild ${gpid} must be gone after the tree kill`);
  const ac = new AbortController();
  const p = runScriptExecution(ctxFor({ meta: nodeMeta(), file: hang, timeoutMs: 20000, signal: ac.signal }));
  setTimeout(() => ac.abort(), 300);
  await assert.rejects(p, (e) => e.name === 'AbortError');
});

test('a shell step: exit 0 is clean, exit 1 is a finding with its output, exit 2 is an error', async () => {
  const cmdOf = (code, lines = '') => `${NODE} -e "${lines}process.exit(${code})"`;
  const cleanCtx = ctxFor({ meta: shellMeta(), params: { command: cmdOf(0, 'console.log(\'1\');console.error(\'2\');console.log(\'3\');') }, ports: { ...PORTS, outputs: PORTS.outputs.filter((o) => o.id !== 'report') } });
  const clean = await runScriptExecution(cleanCtx);
  assert.equal(clean.exitCode, 0);
  assert.equal(clean.runtime, 'shell');
  assert.deepEqual(clean.verdict, { issues: [], summary: clean.verdict.summary });
  const report = readFileSync(clean.outputs.log.path, 'utf8');
  for (const line of ['1', '2', '3']) assert.ok(report.split('\n').includes(line), `the report holds output line ${line}`);
  assert.deepEqual(cleanCtx.events.filter((e) => e.type === 'text').map((e) => e.text).sort(), ['1', '2', '3']);
  assert.deepEqual(clean.warnings, []);
  const failing = ctxFor({ meta: shellMeta(), params: { command: cmdOf(1, 'console.log(\'FAIL x\');') }, ports: { ...PORTS, outputs: PORTS.outputs.filter((o) => o.id !== 'report') } });
  const blocking = await runScriptExecution(failing);
  assert.equal(blocking.exitCode, 1);
  assert.deepEqual(blocking.verdict.issues.map((i) => [i.severity, i.detail]), [['major', 'FAIL x']]);
  assert.deepEqual(JSON.parse(readFileSync(failing.verdict.path, 'utf8')).issues.length, 1, 'the synthesized verdict is written so History shows it');
  assert.equal(readFileSync(blocking.outputs.fail.path, 'utf8'), readFileSync(blocking.outputs.log.path, 'utf8'));
  await assert.rejects(runScriptExecution(ctxFor({ meta: shellMeta(), params: { command: cmdOf(2) }, ports: { ...PORTS, outputs: PORTS.outputs.filter((o) => o.id !== 'report') } })),
    { errorClass: null });
  await assert.rejects(runScriptExecution(ctxFor({ meta: shellMeta(), params: { command: cmdOf(0) } })));
});

test('a re-run of the SAME execution starts from scratch: stale outputs and a stale verdict never stand', async () => {
  const ports = { ...PORTS, outputs: PORTS.outputs.filter((o) => o.id !== 'report') };
  const first = ctxFor({ meta: shellMeta(), params: { command: `${NODE} -e "console.log('ATTEMPT ONE');process.exit(2)"` }, ports });
  await assert.rejects(runScriptExecution(first));
  assert.match(readFileSync(first.outputs.log.path, 'utf8'), /ATTEMPT ONE/, 'a failed run leaves its log behind');
  writeFileSync(first.verdict.path, JSON.stringify({ issues: [{ severity: 'critical', title: 'stale' }] }));
  const second = { ...first, script: { ...first.script, params: { command: `${NODE} -e "console.log('ATTEMPT TWO')"` } }, events: [], onEvent: () => {} };
  const r = await runScriptExecution(second);
  const md = readFileSync(r.outputs.log.path, 'utf8');
  assert.match(md, /ATTEMPT TWO/);
  assert.doesNotMatch(md, /ATTEMPT ONE/, 'the failed attempt`s report must not be published as this attempt`s output');
  assert.deepEqual(r.verdict.issues, [], 'the stale verdict file was cleared, so exit 0 synthesizes a clean verdict');
  const dir = tmp('worca-sr-prog-');
  const planMd = join(second.pipelineDir, 'plan.md');
  writeFileSync(planMd, '# plan\n');
  const file = writeProgram(dir, `export default async function ({ inputs, outputs }) {
  const fs = await import('node:fs'); fs.writeFileSync(outputs.log.path, fs.readFileSync(inputs.planMd.path, 'utf8')); return {};
}\n`);
  const third = { ...second, script: { ...second.script, meta: nodeMeta(), runtime: 'node', file, params: {} }, node: { id: 'n_tests', kind: 'script', key: 'runTests' } };
  const r3 = await runScriptExecution(third);
  assert.equal(readFileSync(r3.outputs.log.path, 'utf8'), '# plan\n');
  assert.equal(readFileSync(planMd, 'utf8'), '# plan\n');
});

test('under the guardrail that hides secrets a script gets the environment the agents get: no secret, only what is allowed', async () => {
  const ports = { ...PORTS, outputs: PORTS.outputs.filter((o) => o.id !== 'report') };
  const print = `${NODE} -e "console.log('S='+(process.env.WORCA_TEST_SECRET||'')+' K='+(process.env.WORCA_TEST_KEEP||'')+' O='+(process.env.WORCA_OUT_LOG?'y':'n'))"`;
  process.env.WORCA_TEST_SECRET = 's3cret';
  process.env.WORCA_TEST_KEEP = 'kept';
  try {
    const open = await runScriptExecution(ctxFor({ meta: shellMeta(), params: { command: print }, ports }));
    assert.match(readFileSync(open.outputs.log.path, 'utf8'), /^S=s3cret K=kept O=y$/m, 'scrub off: the server env');
    const scrubbed = await runScriptExecution(ctxFor({ meta: shellMeta(), params: { command: print }, ports,
      claudeOpts: { envScrub: true, envAllowlist: ['WORCA_TEST_KEEP'] } }));
    assert.match(readFileSync(scrubbed.outputs.log.path, 'utf8'), /^S= K=kept O=y$/m, 'scrub on: the secret is gone, the allowlisted var and the contract stay');
    assert.deepEqual(scriptBaseEnv({}), stripHostCredentials(process.env), 'scrub off: the server env minus code-host credentials');
    process.env.GH_TOKEN_PROBE_PREV = process.env.GH_TOKEN ?? '';
    process.env.GH_TOKEN = 'ghp_secret';
    try {
      assert.equal('GH_TOKEN' in scriptBaseEnv({}), false, 'a script never gets a GitHub credential');
      assert.equal('GH_TOKEN' in scriptBaseEnv({ envScrub: true, envAllowlist: ['GH_TOKEN'] }), false, 'not even allowlisted');
    } finally {
      if (process.env.GH_TOKEN_PROBE_PREV) process.env.GH_TOKEN = process.env.GH_TOKEN_PROBE_PREV; else delete process.env.GH_TOKEN;
      delete process.env.GH_TOKEN_PROBE_PREV;
    }
    const win = scriptBaseEnv({ envScrub: true }, 'win32');
    assert.equal('WORCA_TEST_SECRET' in win, false);
    assert.equal(win.PATH, process.env.PATH);
  } finally {
    delete process.env.WORCA_TEST_SECRET;
    delete process.env.WORCA_TEST_KEEP;
  }
});

test('a typed secret reaches the script in its environment and is not in the envelope saved to disk', async () => {
  const file = writeProgram(tmp('worca-sr-prog-'), 'export default async () => ({ summary: `${process.env.DEPLOY_KEY.length} characters` });\n');
  const ctx = ctxFor({ meta: nodeMeta(), file, ports: NO_PORTS });
  ctx.runCtx.secretEnv = { DEPLOY_KEY: 'typed-by-a-person' };
  const res = await runScriptExecution(ctx);
  assert.equal(res.summary, '17 characters');
  assert.equal(readFileSync(res.envelopePath, 'utf8').includes('typed-by-a-person'), false);
});

function pyScript(source, over = {}) {
  const dir = tmp('worca-sr-py-');
  const file = join(dir, 'card.py');
  writeFileSync(file, source, 'utf8');
  return { meta: { key: 'pyCard', displayName: 'Py card', runtime: 'python', ...over }, file };
}

test('a Python script step hands over its files, its verdict and its lines, and costs nothing', { skip: pySkip }, async () => {
  const { meta, file } = pyScript(`
import sys

def main(api):
    print('cycle ' + str(api.execution.ordinal), file=sys.stderr)
    with open(api.outputs.log.path, 'w', encoding='utf-8') as f:
        f.write('# tests\\n\\nall passing\\n')
    with open(api.outputs.report.path, 'w', encoding='utf-8') as f:
        f.write('{"passed": 212}')
    return {'summary': '212 passing', 'verdict': {'issues': []}}
`);
  const events = [];
  const ctx = ctxFor({ meta, file, events });
  const res = await runScriptExecution(ctx);
  assert.equal(res.runtime, 'python');
  assert.equal(res.exitCode, 0);
  assert.equal(res.summary, '212 passing');
  assert.deepEqual(res.verdict.issues, []);
  assert.equal(readFileSync(res.outputs.log.path, 'utf8'), '# tests\n\nall passing\n');
  assert.deepEqual(res.outputs.report.value, { passed: 212 });
  assert.ok(events.some((e) => e.type === 'text' && e.text === 'cycle 2'), 'stderr streams line by line');
  assert.ok(events.some((e) => e.type === 'result' && e.costUsd === 0), 'a $0 result event, like every script');
  assert.ok(existsSync(res.envelopePath), 'the envelope audit copy is written for python too');
});
