import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile, readFile, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { runClaude } from '../src/core/claude-runner.mjs';
import { checkRows } from './helpers/rows.mjs';

const POSIX_SHIM = { skip: process.platform === 'win32' ? 'fake claude shim is a POSIX shell script (no .exe stand-in on Windows)' : false };

process.env.WORCA_HOST_GUARD = '0';

const dirs = [];
const tmp = async () => {
  const d = tmpDir('worca-cc-argv-');
  dirs.push(d);
  return d;
};
after(async () => { await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))); });

async function fakeBin(dir, outFile) {
  const bin = join(dir, 'fake-claude.sh');
  await writeFile(
    bin,
    '#!/bin/sh\n' +
    'prev=""; ' +
    `for a in "$@"; do printf '%s\\0' "$a" >> ${JSON.stringify(outFile)}; ` +
    `if [ "$prev" = "--append-subagent-system-prompt-file" ]; then cp "$a" ${JSON.stringify(join(dir, 'subagent.txt'))}; printf '%s' "$a" > ${JSON.stringify(join(dir, 'subagent-path.txt'))}; fi; ` +
    'prev="$a"; done\n' +
    'exit 0\n',
    'utf8',
  );
  await chmod(bin, 0o755);
  return bin;
}

test('runClaude FORWARDS every argv field to runReal: mcpConfigPath, mcpServerGrants, permissionRules, addDirs, agents', POSIX_SHIM, async () => {
  const dir = await tmp();
  const out = join(dir, 'argv.txt');
  const bin = await fakeBin(dir, out);
  const agents = { 'worca-investigator': { description: 'd', prompt: 'p', tools: ['Read'], effort: 'high' } };
  const prevMock = process.env.WORCA_MOCK;
  delete process.env.WORCA_MOCK;
  try {
    await runClaude({
      cwd: dir, bin, prompt: 'p',
      allowedTools: ['Read'],
      mcpConfigPath: join(dir, 'mcp.json'),
      mcpServerGrants: ['mcp__db', 'mcp__browser'],
      permissionRules: { deny: ['Read(.env*)'] },
      addDirs: [join(dir, 'mount')],
      agents,
    });
  } finally {
    if (prevMock === undefined) delete process.env.WORCA_MOCK;
    else process.env.WORCA_MOCK = prevMock;
  }
  const argv = (await readFile(out, 'utf8')).split('\0').filter(Boolean);
  await checkRows([
    { name: 'runClaude FORWARDS mcpConfigPath + mcpServerGrants to runReal (not just buildClaudeArgs)', run: () => {
      const i = argv.indexOf('--mcp-config');
      assert.ok(i > -1, `--mcp-config reached the spawn: ${JSON.stringify(argv)}`);
      assert.equal(argv[i + 1], join(dir, 'mcp.json'));
      assert.equal(argv[argv.indexOf('--allowedTools') + 1], 'Read,mcp__db,mcp__browser');
    } },
    { name: 'runClaude FORWARDS permissionRules to runReal (drop-at-gate guard)', run: () => {
      const i = argv.indexOf('--settings');
      assert.ok(i > -1, `--settings reached the spawn: ${JSON.stringify(argv)}`);
      assert.deepEqual(JSON.parse(argv[i + 1]).permissions, { deny: ['Read(.env*)'] });
    } },
    { name: 'runClaude FORWARDS addDirs to runReal (--add-dir reaches the spawn)', run: () => {
      const i = argv.indexOf('--add-dir');
      assert.ok(i > -1, `--add-dir reached the spawn: ${JSON.stringify(argv)}`);
      assert.equal(argv[i + 1], join(dir, 'mount'));
      assert.equal(argv.lastIndexOf('--add-dir'), i, 'one dir ⇒ one flag');
    } },
    { name: 'runClaude FORWARDS agents to runReal (--agents reaches the spawn)', run: () => {
      const i = argv.indexOf('--agents');
      assert.ok(i > -1, `--agents reached the spawn: ${JSON.stringify(argv)}`);
      assert.deepEqual(JSON.parse(argv[i + 1]), agents);
    } },
  ]);
});

async function fakeLeakBin(dir, exitCode) {
  const bin = join(dir, `fake-claude-leak-${exitCode}.sh`);
  await writeFile(bin, '#!/bin/sh\n'
    + `echo '{"type":"assistant","message":{"content":[{"type":"text","text":"key s3cret-value-123"}]}}'\n`
    + "echo 'stderr s3cret-value-123' >&2\n"
    + (exitCode ? `echo '${'p'.repeat(1990)}' >&2\n` : `echo '{"type":"result","result":"done s3cret-value-123"}'\n`)
    + `exit ${exitCode}\n`, 'utf8');
  await chmod(bin, 0o755);
  return bin;
}

test('runClaude FORWARDS redactValues: every event, the result text and the error message are redacted', POSIX_SHIM, async () => {
  const dir = await tmp();
  const prevMock = process.env.WORCA_MOCK;
  delete process.env.WORCA_MOCK;
  const events = [];
  const onEvent = (e) => events.push(e);
  const partial = (s) => [...Array(9).keys()].some((i) => String(s).includes('s3cret-value-123'.slice(i, i + 8)));
  try {
    const ok = await runClaude({ cwd: dir, bin: await fakeLeakBin(dir, 0), prompt: 'p', redactValues: ['s3cret-value-123'], onEvent });
    assert.equal(ok.text, 'done [redacted]');
    await assert.rejects(runClaude({ cwd: dir, bin: await fakeLeakBin(dir, 3), prompt: 'p', redactValues: ['s3cret-value-123'], onEvent }),
      (err) => /exited with code 3/.test(err.message) && !partial(err.message) && !partial(err.stack));
    const trimBin = join(dir, 'fake-claude-leak-trim.sh');
    await writeFile(trimBin, `#!/bin/sh\necho '${'p'.repeat(4100)}' >&2\necho 'stderr s3cret-value-123' >&2\n`
      + `echo '[claude-code:unrecognized_model] ${'q'.repeat(3951)}' >&2\nexit 5\n`, 'utf8');
    await chmod(trimBin, 0o755);
    await assert.rejects(runClaude({ cwd: dir, bin: trimBin, prompt: 'p', redactValues: ['s3cret-value-123'], onEvent }),
      (err) => /exited with code 5/.test(err.message) && !partial(err.message) && !partial(err.stack));
    const resultBin = join(dir, 'fake-claude-leak-result.sh');
    await writeFile(resultBin, `#!/bin/sh\necho '{"type":"result","is_error":true,"result":"err s3cret-value-123${'p'.repeat(1986)}"}'\nexit 6\n`, 'utf8');
    await chmod(resultBin, 0o755);
    await assert.rejects(runClaude({ cwd: dir, bin: resultBin, prompt: 'p', redactValues: ['s3cret-value-123'], onEvent }),
      (err) => /exited with code 6/.test(err.message) && !partial(err.message) && !partial(err.stack));
    await assert.rejects(runClaude({ cwd: dir, bin: join(dir, 'no-claude-s3cret-value-123'), prompt: 'p', redactValues: ['s3cret-value-123'], onEvent }),
      (err) => /ENOENT/.test(err.message) && !partial(err.message) && !partial(err.stack));
    const plain = await runClaude({ cwd: dir, bin: await fakeLeakBin(dir, 0), prompt: 'p' });
    assert.equal(plain.text, 'done s3cret-value-123', 'absent ⇒ nothing is redacted');
  } finally {
    if (prevMock === undefined) delete process.env.WORCA_MOCK; else process.env.WORCA_MOCK = prevMock;
  }
  assert.ok(events.some((e) => e.type === 'stderr') && events.some((e) => e.type === 'text' && e.from === 'assistant'));
  assert.ok(!JSON.stringify(events).includes('s3cret-value-123'));
});

import { buildSpawnEnv } from '../src/core/claude-runner.mjs';

async function fakeEnvBin(dir, outFile) {
  const bin = join(dir, 'fake-claude-env.sh');
  await writeFile(bin, '#!/bin/sh\nenv > ' + JSON.stringify(outFile) + '\nexit 0\n', 'utf8');
  await chmod(bin, 0o755);
  return bin;
}

test('buildSpawnEnv: scrub on -> base + ANTHROPIC_*/CLAUDE_* + allowlist only', POSIX_SHIM, () => {
  const prev = { AWS_SECRET_ACCESS_KEY: process.env.AWS_SECRET_ACCESS_KEY, NPM_TOKEN: process.env.NPM_TOKEN, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY };
  process.env.AWS_SECRET_ACCESS_KEY = 'leak-me';
  process.env.NPM_TOKEN = 'npm-secret';
  process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
  try {
    const env = buildSpawnEnv(true, ['NPM_TOKEN']);
    assert.equal(env.AWS_SECRET_ACCESS_KEY, undefined, 'cloud creds are scrubbed');
    assert.equal(env.NPM_TOKEN, 'npm-secret', 'allowlisted var passes through');
    assert.equal(env.ANTHROPIC_API_KEY, 'sk-ant-test', 'claude auth survives');
    assert.equal(env.PATH, process.env.PATH, 'base PATH survives');
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});

async function runAndAskItsEnv(extraOpts, { leak } = {}) {
  const dir = await tmp();
  const out = join(dir, 'env.txt');
  const bin = await fakeEnvBin(dir, out);
  const prevMock = process.env.WORCA_MOCK;
  const prevLeak = process.env.WORCA_TEST_LEAK;
  delete process.env.WORCA_MOCK;
  if (leak !== undefined) process.env.WORCA_TEST_LEAK = leak;
  try {
    await runClaude({ cwd: dir, bin, prompt: 'p', ...extraOpts });
  } finally {
    if (prevMock === undefined) delete process.env.WORCA_MOCK; else process.env.WORCA_MOCK = prevMock;
    if (prevLeak === undefined) delete process.env.WORCA_TEST_LEAK; else process.env.WORCA_TEST_LEAK = prevLeak;
  }
  const dump = await readFile(out, 'utf8');
  const lines = dump.split(/\r?\n/);
  return {
    has: (text) => dump.includes(text),
    line: (key) => lines.filter((l) => l.startsWith(`${key}=`)).join('\n'),
    keysHolding: (text) => lines.filter((l) => l.includes(text)).map((l) => l.split('=')[0]),
  };
}

test('no GitHub or Azure DevOps credential reaches claude: scrub off, scrub on with it allowlisted, or set by a model env', POSIX_SHIM, async () => {
  const ADO_KEYS = ['WORCA_ADO_TOKEN', 'WORCA_ADO_READ_TOKEN', 'WORCA_ADO_WRITE_TOKEN', 'AZURE_DEVOPS_EXT_PAT', 'WORCA_ADO_GIT_TOKEN', 'WORCA_ADO_BOARDS_TOKEN',
    'WORCA_BB_TOKEN', 'WORCA_BB_READ_TOKEN', 'WORCA_BB_WRITE_TOKEN', 'WORCA_BB_EMAIL', 'WORCA_BB_GIT_TOKEN', 'WORCA_BB_GIT_USER'];
  const keys = ['GH_TOKEN', 'GITHUB_TOKEN', 'WORCA_GH_READ_TOKEN', 'WORCA_GH_WRITE_TOKEN', ...ADO_KEYS];
  const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const PLANTED = 'worca-planted-credential-';
  for (const k of keys) process.env[k] = `${PLANTED}${k}`;
  try {
    const envs = [
      await runAndAskItsEnv({}, { leak: 'x' }),
      await runAndAskItsEnv({ envScrub: true, envAllowlist: keys }),
      await runAndAskItsEnv({ modelEnv: { GH_TOKEN: `${PLANTED}by-a-model`, ANTHROPIC_BASE_URL: 'http://p' } }),
    ];
    for (const env of envs) {
      assert.deepEqual(env.keysHolding(PLANTED), [], 'no credential in the child env');
      for (const k of ADO_KEYS) assert.ok(!env.has(`${k}=`), `${k} is not in the child env`);
      assert.ok(env.has('PATH='), 'the child still got a usable env');
    }
    assert.ok(envs[0].has('WORCA_TEST_LEAK=x'), 'scrub off still inherits everything else');
  } finally {
    for (const k of keys) if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k];
  }
});

import { tmpDir } from './helpers/tmp.mjs';

