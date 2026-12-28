import { writeFileSync, chmodSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpDir } from './tmp.mjs';

const SCRIPT = `#!/bin/sh
here=$(cd "$(dirname "$0")" && pwd)
echo x >> "$here/calls"
env > "$here/env"
printf '%s\\n' "$@" > "$here/args"
echo start >> "$here/log"
out=""; src=""
while [ $# -gt 0 ]; do
  case "$1" in
    --outdir) out="$2"; shift 2 ;;
    *) src="$1"; shift ;;
  esac
done
[ -f "$here/mode-fail" ] && exit 3
[ -f "$here/mode-hang" ] && { sleep 30 & echo $! > "$here/hang.pid"; wait; exit 0; }
b=$(basename "$src"); b=\${b%.*}
printf '%%PDF-1.4\\n%% fake from %s\\n' "$(basename "$src")" > "$out/$b.pdf"
echo end >> "$here/log"
`;

export function makeFakeSoffice() {
  const dir = tmpDir('worca-fake-soffice-');
  const bin = join(dir, 'soffice');
  writeFileSync(bin, SCRIPT, 'utf8');
  chmodSync(bin, 0o755);
  const linesOf = (name) => { try { return readFileSync(join(dir, name), 'utf8').split('\n').filter(Boolean); } catch { return []; } };
  const calls = () => linesOf('calls').length;
  const args = () => linesOf('args');
  const log = () => linesOf('log');
  const mode = (name) => {
    for (const m of ['mode-fail', 'mode-hang', 'hang.pid']) rmSync(join(dir, m), { force: true });
    if (name) writeFileSync(join(dir, `mode-${name}`), '');
  };
  const hangPid = () => { try { return Number(readFileSync(join(dir, 'hang.pid'), 'utf8')) || null; } catch { return null; } };
  const envNames = () => linesOf('env').map((l) => l.split('=')[0]).filter(Boolean);
  return { dir, bin, calls, args, log, mode, hangPid, envNames, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
