import { appendFileSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { FORGE_CLIS, READ_VERBS, guardDecision, psToolDecision } from './try-guard-decision.mjs';
import { nonOptions, cliTool } from './try-guard-shell.mjs';
export { FORGE_CLIS, PUBLISH_SERVERS, IMAGE_SERVERS, MAX_DEPTH, guardDecision, psToolDecision } from './try-guard-decision.mjs';
export { parseShell, shellSegments, cliTool, stripPsEscapes } from './try-guard-shell.mjs';

export const NOT_SENT_TEXT = 'Not sent: this is a test.';
export const TRY_GUARD_LOG_ENV = 'WORCA_TRY_GUARD_LOG';
export const TRY_GUARD_JSON_ENV = 'WORCA_TRY_GUARD_JSON';
export const SHELL_TOOLS = Object.freeze(['Bash', 'PowerShell']);

export function guardEntry(d, command, ts = new Date().toISOString()) {
  return { ts, server: d.server, tool: d.tool,
    arguments: { command: String(command).slice(0, 4000), argv: (d.argv || []).slice(0, 60).map((a) => String(a).slice(0, 2000)) },
    readOnly: !!d.readOnly, guard: true };
}

export const guardReason = (d) => `${NOT_SENT_TEXT} Worca stopped this ${d.label || (d.server === 'web' ? 'web request' : `${d.server} ${d.tool}`.trim())}: a test try never sends anything outside Worca.`;

export const hookDenyOutput = (d) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: guardReason(d) } });

export function windowsArgv(text) {
  const out = [];
  let cur = '';
  let has = false;
  let quoted = false;
  const s = String(text ?? '');
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === '\\') {
      let n = 0;
      while (s[i] === '\\') { n += 1; i += 1; }
      if (s[i] === '"') { cur += '\\'.repeat(Math.floor(n / 2)); if (n % 2) { cur += '"'; has = true; continue; } i -= 1; continue; }
      cur += '\\'.repeat(n); has = true; i -= 1; continue;
    }
    if (ch === '"') {
      if (quoted && s[i + 1] === '"') { cur += '"'; i += 1; continue; }
      quoted = !quoted; has = true; continue;
    }
    if (!quoted && (ch === ' ' || ch === '\t')) { if (has) out.push(cur); cur = ''; has = false; continue; }
    cur += ch; has = true;
  }
  if (has) out.push(cur);
  return out;
}

export function argsFromFile(file) {
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { return []; }
  // Why: A locked temp file must not end the stand-in before the stopped call is recorded.
  try { rmSync(file, { force: true }); } catch {}
  const a = text.indexOf('#');
  const b = text.lastIndexOf('#');
  return a >= 0 && b > a ? windowsArgv(text.slice(a + 1, b)) : [];
}

export function answerDeny(d, { json = process.env[TRY_GUARD_JSON_ENV] === '1', out = process.stdout, err = process.stderr, exit = (c) => process.exit(c) } = {}) {
  let done = false;
  const finish = (code) => { if (!done) { done = true; exit(code); } };
  const block = () => {
    if (done) return;
    try { err.write(`${guardReason(d)}\n`, () => finish(2)); } catch { finish(2); }
  };
  if (!json) { block(); return; }
  try {
    out.once?.('error', block);
    // Why: On Windows a pipe write is asynchronous: exiting before its callback loses the deny, and the command runs.
    out.write(`${JSON.stringify(hookDenyOutput(d))}\n`, (e) => (e ? block() : finish(0)));
  } catch { block(); }
}

function record(entry) {
  const file = process.env[TRY_GUARD_LOG_ENV];
  if (!file) return;
  try { mkdirSync(dirname(file), { recursive: true }); appendFileSync(file, `${JSON.stringify(entry)}\n`); } catch {}
}

function startedAsMain() {
  const arg = process.argv[1];
  if (!arg) return false;
  if (import.meta.url === pathToFileURL(arg).href) return true;
  const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  // Why: On Windows only realpathSync.native expands 8.3 short names; a mismatch here lets every command through.
  const real = process.platform === 'win32' ? realpathSync.native : realpathSync;
  try { return fold(real(arg)) === fold(real(fileURLToPath(import.meta.url))); } catch { return false; }
}
const isMain = startedAsMain();
if (isMain) {
  const argv = process.argv.slice(2);
  if (argv[0] === '--stand-in') {
    const name = String(argv[1] || '');
    const args = argv[2] === '--args-file' ? argsFromFile(String(argv[3] || '')) : argv.slice(2);
    record(guardEntry({ server: FORGE_CLIS[name] || name, tool: cliTool(args), argv: args, readOnly: READ_VERBS.has(nonOptions(args)[1] || '') },
      [name, ...args].join(' ')));
    process.stderr.write(`${NOT_SENT_TEXT}\n`);
    process.exit(1);
  }
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => { raw += c; });
  process.stdin.on('end', () => {
    let command = '';
    let tool = '';
    try {
      const payload = JSON.parse(raw);
      tool = String(payload?.tool_name ?? '');
      if (!SHELL_TOOLS.includes(tool)) process.exit(0);
      command = String(payload?.tool_input?.command ?? '');
    // Why: Let an unreadable payload through: denying it would block every shell command of a try.
    } catch { process.exit(0); }
    // Why: Claude Code runs the command when its hook crashes (exit 1), so any failure from here on must deny.
    let d;
    try { d = tool === 'PowerShell' ? psToolDecision(command) : guardDecision(command); }
    // Why: An uncaught error exits 1, which Claude Code lets through, so a failed decision must deny.
    catch { d = { server: 'shell', tool: 'unreadable', argv: [], readOnly: false, label: 'command, which Worca could not read' }; }
    if (!d) process.exit(0);
    process.on('uncaughtException', () => { try { process.stderr.write(`${guardReason(d)}\n`); } finally { process.exit(2); } });
    record(guardEntry(d, command));
    answerDeny(d);
  });
}
