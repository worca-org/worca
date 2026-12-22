import { evaluateWrite } from './write-guard.mjs';

process.exitCode = 2;
const UNREADABLE = 'design write guard: the request could not be read, so it is refused.';
const refuse = (reason) => {
  process.exitCode = 2;
  try { process.stderr.write(`${reason}\n`); } catch {}
};
process.on('uncaughtException', () => { refuse(UNREADABLE); process.exit(2); });
setTimeout(() => { refuse(UNREADABLE); process.exit(2); }, 20_000).unref();

// `<dir>... --file <f> --file <f>...`: every `--file` takes the next argument as an allowed file (exact-file mode, a
// locked-down step); a `--file` with nothing after it allows nothing more.
const dirs = []; const files = [];
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--file') { if (i + 1 < process.argv.length) files.push(process.argv[++i]); }
  else dirs.push(process.argv[i]);
}
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('error', () => refuse(UNREADABLE));
process.stdin.on('data', (d) => { raw += d; });
process.stdin.on('end', () => {
  let reason;
  try { reason = evaluateWrite(JSON.parse(raw), dirs, { allowedFiles: files }); } catch { reason = UNREADABLE; }
  if (reason) refuse(reason);
  else process.exitCode = 0;
});
