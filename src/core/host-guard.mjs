import { fileURLToPath, pathToFileURL } from 'node:url';

export function hostGuardEnabled() {
  const v = process.env.WORCA_HOST_GUARD;
  return !(v === '0' || String(v ?? '').toLowerCase() === 'false');
}

export function hostGuardHookEntry() {
  // Why: On Windows a path with doubled backslashes may not start the hook, and then no kill is blocked.
  const q = (s) => JSON.stringify(String(s).replaceAll('\\', '/'));
  return {
    matcher: 'Bash',
    hooks: [{ type: 'command', command: `${q(process.execPath)} ${q(fileURLToPath(import.meta.url))}` }],
  };
}

export function hostGuardSystemPrompt(pid) {
  return [
    '## Host process protection',
    `You run under the worca app server (PID ${pid}, \`node ui/server.mjs\`). Never kill it, and never kill any process you did not spawn yourself.`,
    'Pattern kills are forbidden and a PreToolUse hook blocks them on every OS: `pkill`, `killall`, `xargs kill`, `taskkill /IM`, `Stop-Process -Name`, `wmic process … delete`, and any `kill` fed from a pipe, variable, or substitution (e.g. `ps aux | grep … | while read p; do kill $p; done`).',
    'To stop a process you started: record its PID when you spawn it (or list PIDs with `ps`, which is always allowed), then run `kill <literal pid>`.',
  ].join('\n');
}

const SKIP_WORDS = new Set([
  'do', 'then', 'else', 'elif', 'if', 'while', 'until',
  'exec', 'command', 'builtin', 'nohup', 'time', 'sudo', 'env',
]);

const NESTED_SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'powershell', 'pwsh', 'cmd']);

const KILLER_WORD_RE = /\b(?:p?kill|killall|taskkill|stop-process|spps|wmic)\b/i;

const KILLER_CMDS = new Set(['kill', 'pkill', 'killall', 'taskkill']);
const isKillerToken = (t) => KILLER_CMDS.has(basename(t).toLowerCase().replace(/\.exe$/, ''));

function stripQuotes(s) {
  return s
    .replace(/'[^']*'/g, ' __q__ ')
    .replace(/"(?:[^"\\]|\\.)*"/g, ' __q__ ')
    .replace(/\$\([^()]*\)/g, ' __sub__ ')
    .replace(/`[^`]*`/g, ' __sub__ ')
    .replace(/\{\}/g, ' __ph__ ');
}

const basename = (w) => w.slice(w.lastIndexOf('/') + 1);

function commandWord(tokens) {
  let i = 0;
  while (i < tokens.length && (SKIP_WORDS.has(tokens[i]) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i]))) i++;
  return { cmd: basename(tokens[i] ?? ''), rest: tokens.slice(i + 1) };
}

function killTargets(rest) {
  const targets = [];
  let sawSignal = false;
  let afterDashDash = false;
  for (let i = 0; i < rest.length; i++) {
    const t = rest[i];
    if (t.startsWith('#')) break;
    if (/^\d*(?:>>?|<<?|>&|&>>?)$/.test(t)) { i++; continue; }
    if (/^\d*[<>]/.test(t) || t.includes('>') || t.includes('<')) continue;
    if (!afterDashDash && t === '--') { afterDashDash = true; continue; }
    if (!afterDashDash && t.startsWith('-')) {
      if (t === '-s' || t === '-n') { i++; sawSignal = true; continue; }
      if (!sawSignal && /^-(?:\d+|[A-Za-z]+\d*)$/.test(t)) { sawSignal = true; continue; }
      targets.push(t);
      continue;
    }
    targets.push(t);
  }
  return targets;
}

export function evaluateKillCommand(command, hostPid) {
  const raw = String(command ?? '');
  if (!raw.trim()) return null;
  const pidNote = Number.isFinite(hostPid)
    ? ` The worca app server (PID ${hostPid}) runs this agent and must survive.`
    : ' The worca app server runs this agent and must survive.';
  const advice = ' To stop a process you spawned: list PIDs first (ps is always allowed), then `kill <literal pid>`.';

  const segments = stripQuotes(raw).split(/(?:\|\||&&|;|\||&|\n|\$\(|`|[(){}])+/);
  for (const seg of segments) {
    const tokens = seg.trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) continue;
    const { cmd: cmdRaw, rest } = commandWord(tokens);
    const cmd = cmdRaw.toLowerCase().replace(/\.exe$/, '');

    if (cmd === 'pkill' || cmd === 'killall') {
      return `host guard: blocked \`${cmd}\` — pattern kills are forbidden.${pidNote}${advice}`;
    }
    if (cmd === 'xargs' && rest.some(isKillerToken)) {
      return `host guard: blocked \`xargs kill\` — kill may only take literal numeric PIDs you name yourself.${pidNote}${advice}`;
    }
    if (cmd === 'find'
        && rest.some((t) => /^-(?:exec|ok)(?:dir)?$/.test(t))
        && rest.some(isKillerToken)) {
      return `host guard: blocked \`find -exec kill\` — kill may only take literal numeric PIDs you name yourself.${pidNote}${advice}`;
    }
    if (NESTED_SHELLS.has(cmd)
        && (cmd === 'powershell' || cmd === 'pwsh' || rest.some((t) => /^(?:-c|\/c|-command|--command)$/i.test(t)))
        && KILLER_WORD_RE.test(raw)) {
      return `host guard: blocked a kill inside a nested \`${cmd}\` invocation — run the kill directly with literal PIDs so it can be checked.${pidNote}${advice}`;
    }

    if (cmd === 'taskkill') {
      for (let i = 0; i < rest.length; i++) {
        const flag = rest[i].toLowerCase().replace(/^[/-]+/, '');
        if (flag === 'im') {
          return `host guard: blocked \`taskkill /IM\` — killing by image name is a pattern kill.${pidNote}${advice}`;
        }
        if (flag === 'pid') {
          const target = rest[++i] ?? '';
          if (!/^\d+$/.test(target)) {
            return `host guard: blocked \`taskkill /PID ${target}\` — only literal numeric PIDs are allowed.${pidNote}${advice}`;
          }
          if (Number.isFinite(hostPid) && Number(target) === hostPid) {
            return `host guard: blocked taskkill of PID ${hostPid} — that is the worca app server this agent runs under. Kill only processes you spawned yourself.`;
          }
        }
      }
      continue;
    }
    if (cmd === 'stop-process' || cmd === 'spps') {
      let sawId = false;
      for (let i = 0; i < rest.length; i++) {
        const t = rest[i].toLowerCase();
        if (t === '-name' || t.startsWith('-name:')) {
          return `host guard: blocked \`Stop-Process -Name\` — killing by process name is a pattern kill.${pidNote}${advice}`;
        }
        if (t === '-id' || t.startsWith('-id:')) {
          sawId = true;
          const value = t.includes(':') ? t.split(':')[1] : (rest[++i] ?? '');
          for (const part of value.split(',')) {
            if (!/^\d+$/.test(part)) {
              return `host guard: blocked \`Stop-Process -Id ${part}\` — only literal numeric PIDs are allowed.${pidNote}${advice}`;
            }
            if (Number.isFinite(hostPid) && Number(part) === hostPid) {
              return `host guard: blocked Stop-Process of PID ${hostPid} — that is the worca app server this agent runs under. Kill only processes you spawned yourself.`;
            }
          }
        }
      }
      if (!sawId) {
        return `host guard: blocked \`Stop-Process\` with no literal -Id — pipeline-fed or bare Stop-Process is a pattern kill.${pidNote}${advice}`;
      }
      continue;
    }
    if (cmd === 'wmic') {
      if (/\bprocess\b/i.test(raw) && /\b(?:delete|terminate)\b/i.test(raw)) {
        return `host guard: blocked \`wmic process … delete\` — pattern kills are forbidden.${pidNote}${advice}`;
      }
      continue;
    }

    if (cmd !== 'kill') continue;

    for (const t of killTargets(rest)) {
      if (/^\d+$/.test(t)) {
        if (Number.isFinite(hostPid) && Number(t) === hostPid) {
          return `host guard: blocked kill of PID ${hostPid} — that is the worca app server this agent runs under. Kill only processes you spawned yourself.`;
        }
        continue;
      }
      if (/^%\d+$/.test(t)) continue;
      if (t.startsWith('-')) {
        return `host guard: blocked \`kill ${t}\` — process-group/broadcast kills are forbidden.${pidNote}${advice}`;
      }
      return `host guard: blocked \`kill ${t}\` — kill accepts only literal numeric PIDs (no variables, substitutions, or piped input).${pidNote}${advice}`;
    }
  }
  return null;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => { raw += d; });
  process.stdin.on('end', () => {
    let command = '';
    try {
      const payload = JSON.parse(raw);
      if (payload?.tool_name !== 'Bash') process.exit(0);
      command = String(payload?.tool_input?.command ?? '');
    } catch {
      process.exit(0);
    }
    const pid = Number(process.env.WORCA_HOST_PID);
    const reason = evaluateKillCommand(command, Number.isFinite(pid) && pid > 0 ? pid : undefined);
    if (reason) {
      process.stderr.write(`${reason}\n`);
      process.exit(2);
    }
    process.exit(0);
  });
}
