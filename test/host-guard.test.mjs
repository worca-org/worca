import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { evaluateKillCommand } from '../src/core/host-guard.mjs';
import { checkRows } from './helpers/rows.mjs';

const HOST = 88275;

const LIST_NODE = "ps aux | grep '[n]ode --disable' | awk '{print $2}'";
const REFUSED = [
  `${LIST_NODE} | while read p; do kill $p; done`, `${LIST_NODE} | xargs kill`, `${LIST_NODE} | xargs -I{} kill {}`, 'for p in $(pgrep node); do kill -9 $p; done',
  'pkill -f node', 'sudo pkill node', 'true && killall -9 node', 'kill $SERVER_PID', 'FOO=1 kill $p', '/bin/kill $p', 'kill $(cat server.pid)', 'kill `cat server.pid`', 'kill $p # cleanup',
  'find . -name "*.pid" -exec kill {} \\;', "sh -c 'kill $p'", 'bash -c "pkill node"', 'kill -- -123', 'kill -9 -1',
  `kill 84049 ${HOST} 84064`, `kill -9 ${HOST}`, `kill -TERM ${HOST}`, `kill -s TERM ${HOST}`, `kill -- ${HOST}`, `kill ${HOST} > /dev/null`,
  'taskkill /F /IM node.exe', 'cmd /c "taskkill /IM node.exe"', `TASKKILL /PID ${HOST} /F`, 'taskkill /PID %SERVER_PID% /F', 'pgrep node | xargs taskkill /F /PID',
  'Stop-Process -Name node', 'spps -Name node', 'Get-Process node | Stop-Process', `Stop-Process -Id 12345,${HOST}`, 'powershell -Command "Stop-Process -Name node"',
  'wmic process where (name="node.exe") delete',
];
const ALLOWED = [
  'kill 12345', 'kill 12345 67890', 'kill -9 12345', 'kill -s TERM 12345', 'kill %1', 'kill -0 12345', 'kill 12345 > /dev/null 2>&1', 'taskkill /PID 12345 /T /F', 'Stop-Process -Id 12345,67890',
  "git commit -m 'fix; killall handling'", 'grep -rn pkill src/', 'bash scripts/kill-dev-server.sh', 'find . -name kill.txt', LIST_NODE, 'wmic process list brief', 'npm test', '',
];

test('an agent may end a process it names by number, never Worca, a whole group or whatever matches a name', async () => {
  await checkRows([...REFUSED.map((cmd) => [cmd, true]), ...ALLOWED.map((cmd) => [cmd, false])]
    .map(([cmd, refused]) => ({ name: cmd, run: () => assert.equal(evaluateKillCommand(cmd, HOST) !== null, refused) })));
});

const SCRIPT = fileURLToPath(new URL('../src/core/host-guard.mjs', import.meta.url));

function runHook(stdin, env = {}) {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [SCRIPT], { env: { ...process.env, ...env } }, (err, stdout, stderr) => {
      resolve({ code: err ? err.code : 0, stdout, stderr });
    });
    child.stdin.end(stdin);
  });
}

test('hook CLI blocks a banned pattern kill and the host-PID kill with exit 2 + a reason naming it', async () => {
  await checkRows([
    { name: 'hook CLI blocks a banned Bash command with exit 2 and a reason on stderr', run: async () => {
      const { code, stderr } = await runHook(
        JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'pkill -f node' } }),
        { WORCA_HOST_PID: String(HOST) },
      );
      assert.equal(code, 2);
      assert.match(stderr, /pkill/i);
    } },
    { name: 'hook CLI blocks the host PID kill with exit 2', run: async () => {
      const { code, stderr } = await runHook(
        JSON.stringify({ tool_name: 'Bash', tool_input: { command: `kill ${HOST}` } }),
        { WORCA_HOST_PID: String(HOST) },
      );
      assert.equal(code, 2);
      assert.match(stderr, new RegExp(String(HOST)));
    } },
  ]);
});

