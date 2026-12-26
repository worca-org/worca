import { spawn as nodeSpawn } from 'node:child_process';
import { LIVE_SET } from '../shared/run-status.mjs';

export function countWorking(entries) {
  let n = 0;
  for (const e of entries) {
    const kind = e.kind || 'run';
    if (kind !== 'run' && kind !== 'workspace-run') continue;
    if (e.pendingQuestion) continue;
    if (LIVE_SET.has(String(e.status || '').toLowerCase())) n += 1;
  }
  return n;
}

const WIN_SCRIPT = (pid) => "$ErrorActionPreference='Stop'; Add-Type -Namespace Worca -Name Power -MemberDefinition "
  + "'[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint f);'; "
  + '[Worca.Power]::SetThreadExecutionState([uint32]2147483649) | Out-Null; '
  + `Wait-Process -Id ${pid} -ErrorAction SilentlyContinue`;

function commandFor(platform, pid) {
  const p = String(pid);
  if (platform === 'darwin') return ['caffeinate', ['-i', '-w', p]];
  if (platform === 'linux') {
    return ['systemd-inhibit', ['--what=idle', '--who=worca', '--why=worca pipeline run in progress', 'tail', '--pid', p, '-f', '/dev/null']];
  }
  if (platform === 'win32') return ['powershell', ['-NoProfile', '-NonInteractive', '-Command', WIN_SCRIPT(p)]];
  return null;
}

export function createKeepAwake({
  platform = process.platform, deployment = 'local', spawn = nodeSpawn, pid = process.pid, log = console.warn,
} = {}) {
  let child = null;
  let stopped = false;
  let failed = false;

  const fail = (err) => {
    if (failed) return;
    failed = true;
    log(`[worca-ui] keep-awake: could not hold the machine awake (${err && err.message ? err.message : err}); runs are unaffected`);
  };

  function acquire() {
    const cmd = commandFor(platform, pid);
    if (!cmd) return;
    let c;
    try {
      c = spawn(cmd[0], cmd[1], { stdio: 'ignore', windowsHide: true });
    } catch (err) { fail(err); return; }
    if (!c) return;
    child = c;
    c.on('error', (err) => {
      if (child === c) child = null;
      fail(err);
    });
    c.on('exit', (code) => {
      if (child !== c) return;
      child = null;
      if (typeof code === 'number' && code !== 0) fail(new Error(`${cmd[0]} exited with code ${code}`));
    });
    if (typeof c.unref === 'function') c.unref();
  }

  function release() {
    const c = child;
    child = null;
    if (!c) return;
    try { c.kill(); } catch {}
  }

  return {
    update(workingCount) {
      if (stopped || failed || deployment !== 'local') return;
      if (workingCount > 0) { if (!child) acquire(); } else release();
    },
    stop() {
      stopped = true;
      release();
    },
  };
}
