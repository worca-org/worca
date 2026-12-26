import { existsSync } from 'node:fs';
import { win32 } from 'node:path';
import { WIN_CMD_METACHAR_RE } from './win-command.mjs';

const isNpmCli = (p) => win32.basename(p).toLowerCase() === 'npm-cli.js';

function cmdQuote(arg) {
  const a = String(arg);
  if (WIN_CMD_METACHAR_RE.test(a)) throw new Error(`npm argument cannot pass through cmd.exe: ${a.slice(0, 80)}`);
  return a === '' || /\s/.test(a) ? `"${a.replace(/(\\+)$/, '$1$1')}"` : a;
}

export function npmCommand(npmArgs, { platform = process.platform, env = process.env, execPath = process.execPath, exists = existsSync } = {}) {
  if (platform !== 'win32') return { file: 'npm', args: [...npmArgs], shell: false };
  const fromEnv = String(env.npm_execpath || '');
  const candidates = [...(isNpmCli(fromEnv) ? [fromEnv] : []), win32.join(win32.dirname(execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')];
  const cli = candidates.find((p) => exists(p));
  if (cli) return { file: execPath, args: [cli, ...npmArgs], shell: false };
  // Why: Windows runs npm.cmd only through a shell, and a shell gets an args array joined unquoted.
  return { file: ['npm', ...npmArgs.map(cmdQuote)].join(' '), args: null, shell: true };
}

export function runNpm(exec, npmArgs, opts = {}, ctx) {
  const { file, args, shell } = npmCommand(npmArgs, ctx);
  return exec(file, args ?? undefined, { ...opts, shell });
}
