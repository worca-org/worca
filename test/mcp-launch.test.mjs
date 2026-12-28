import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpDir } from './helpers/tmp.mjs';

const LAUNCH = fileURLToPath(new URL('../src/core/mcp/launch.mjs', import.meta.url));
const POSIX = { skip: process.platform === 'win32' ? 'POSIX signals and env casing' : false };
const dir = tmpDir('worca-mcp-launch-');
after(() => rmSync(dir, { recursive: true, force: true }));

function launch(argv, env, { onStdout } = {}) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [LAUNCH, ...argv], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    p.stdout.on('data', (d) => { stdout += d; onStdout?.(stdout, p); });
    p.stderr.on('data', (d) => { stderr += d; });
    p.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}
const BASE = { PATH: process.env.PATH, HOME: dir };

test('the server sees exactly the keep-list (every LC_*, names compared case-sensitively) plus its declared env; nothing on stdout', POSIX, async () => {
  const env = { ...BASE, LANG: 'C', TMPDIR: '/t', Path: '/wrong-case', LC_CTYPE: 'UTF-8', REQUESTS_CA_BUNDLE: '/ca.pem', https_proxy: 'http://proxy:3128',
    ANTHROPIC_API_KEY: 'sk-ant', CLAUDE_CODE_OAUTH_TOKEN: 'oauth', GH_TOKEN: 'g', GITHUB_TOKEN: 'g', SSH_AUTH_SOCK: '/s',
    WORCA_ASK_RELAY_TOKEN: 'r', MCPSECRET_AAAA1111: 'x', mcpsecret_bbbb2222: 'y',
    MCPCHILD_JIRA_URL: 'https://acme.atlassian.net', MCPCHILD_JIRA_TOKEN: 'tok', MCPCHILD_EXTRA: 'no' };
  const r = await launch(['--copy', 'jira', '--env', 'JIRA_URL,JIRA_TOKEN', '--', process.execPath, '-e',
    'process.stdout.write(JSON.stringify(process.env))'], env);
  assert.equal(r.code, 0, r.stderr);
  const seen = JSON.parse(r.stdout);
  delete seen.__CF_USER_TEXT_ENCODING;
  assert.deepEqual(seen, { ...BASE, LANG: 'C', TMPDIR: '/t', LC_CTYPE: 'UTF-8', REQUESTS_CA_BUNDLE: '/ca.pem',
    https_proxy: 'http://proxy:3128', JIRA_URL: 'https://acme.atlassian.net', JIRA_TOKEN: 'tok' });
});

