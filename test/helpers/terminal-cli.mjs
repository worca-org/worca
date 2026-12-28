import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
export const CLI = resolve(fileURLToPath(new URL('../..', import.meta.url)), 'src', 'cli', 'worca-cc.mjs');
const WORD_RE = /Type ([A-Z]+-[A-Z2-9]{4}) to confirm/;
const plain = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');

export function ptyAvailable() {
  try { require('node-pty'); return process.platform !== 'win32'; } catch { return false; }
}

export function runInTerminal(args, { env = process.env, answer = 'word', timeoutMs = 60_000 } = {}) {
  const pty = require('node-pty');
  return new Promise((res, rej) => {
    const t = pty.spawn(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], { cols: 200, rows: 40, env });
    let raw = '';
    let word = null;
    const timer = setTimeout(() => { try { t.kill(); } catch {} rej(new Error(`runInTerminal: timed out\n${plain(raw)}`)); }, timeoutMs);
    t.onData((d) => {
      raw += d;
      const m = !word && plain(raw).match(WORD_RE);
      if (m) {
        word = m[1];
        const typed = answer === 'word' ? word : answer === 'wrong' ? `${word.split("-")[0]}-ZZZ1` : '';
        t.write(`${typed}\r`);
      }
    });
    t.onExit(({ exitCode }) => { clearTimeout(timer); res({ code: exitCode, output: plain(raw), word }); });
  });
}
