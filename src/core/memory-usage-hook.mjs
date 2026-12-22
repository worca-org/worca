import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

const MARK = '/.claude/rules/worca/';

function main() {
  const out = process.argv[2];
  if (!out) return;
  let e;
  try { e = JSON.parse(readFileSync(0, 'utf8')); } catch { return; }
  if (e?.load_reason !== 'path_glob_match' || typeof e.file_path !== 'string') return;
  const file = e.file_path.replaceAll('\\', '/');
  const at = file.lastIndexOf(MARK);
  if (at < 0) return;
  let t = null;
  if (typeof e.trigger_file_path === 'string' && typeof e.cwd === 'string' && e.cwd) {
    const cwd = e.cwd.replaceAll('\\', '/').replace(/\/+$/, '');
    const trig = e.trigger_file_path.replaceAll('\\', '/');
    if (trig.startsWith(`${cwd}/`)) t = trig.slice(cwd.length + 1);
  }
  // `s`: whether a sub-agent loaded it (Claude Code sets `agent_id` on sub-agent loads only). A bit, never the id.
  const s = typeof e.agent_id === 'string' && !!e.agent_id;
  const line = `${JSON.stringify({ f: file.slice(at + MARK.length), r: e.load_reason, t, a: typeof e.agent_type === 'string' ? e.agent_type : null, s })}\n`;
  try { appendFileSync(out, line); }
  catch (err) { if (err?.code === 'ENOENT') { mkdirSync(dirname(out), { recursive: true }); appendFileSync(out, line); } }
}

try { main(); } catch {}
