// Why: No is-main check in this file: started through a link it would skip the guard and allow every write.
import { evaluateWrite } from './write-guard.mjs';

process.exitCode = 2;
const UNREADABLE = 'design write guard: the request could not be read, so it is refused.';
const refuse = (reason) => {
  process.exitCode = 2;
  // Why: A throw here would end the hook with another exit code, and Claude Code then runs the tool.
  try { process.stderr.write(`${reason}\n`); } catch {}
};
process.on('uncaughtException', () => { refuse(UNREADABLE); process.exit(2); });
setTimeout(() => { refuse(UNREADABLE); process.exit(2); }, 20_000).unref();

const dirs = process.argv.slice(2);
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('error', () => refuse(UNREADABLE));
process.stdin.on('data', (d) => { raw += d; });
process.stdin.on('end', () => {
  let reason;
  try { reason = evaluateWrite(JSON.parse(raw), dirs); } catch { reason = UNREADABLE; }
  if (reason) refuse(reason);
  else process.exitCode = 0;
});
