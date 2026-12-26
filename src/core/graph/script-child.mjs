// Why: Import nothing from Worca here: WORCA_HOME is stripped, so a store would open the wrong home.
import { pathToFileURL } from 'node:url';

// Why: Bind before the program loads: if it mutes stdout, a later write never calls back and this hangs.
const outWrite = process.stdout.write.bind(process.stdout);
const errWrite = process.stderr.write.bind(process.stderr);
const logs = [];
for (const m of ['log', 'info', 'warn', 'error', 'debug']) {
  console[m] = (...a) => { process.stderr.write(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ') + '\n'); };
}

async function main() {
  process.stdin.setEncoding('utf8');
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  const envelope = JSON.parse(raw);
  const file = process.argv[2];
  if (!file) throw new Error('script-child: no program file argument');
  const mod = await import(pathToFileURL(file).href);
  if (typeof mod.default !== 'function') throw new Error(`script module has no default-export function: ${file}`);
  const api = {
    inputs: envelope.inputs || {},
    outputs: envelope.outputs || {},
    params: envelope.params || {},
    ctx: envelope.ctx || {},
    verdictPath: envelope.verdictPath ?? null,
    node: envelope.node || {},
    execution: envelope.execution || {},
    log: (level, msg) => { errWrite(`[${String(level)}] ${String(msg)}\n`); },
  };
  const result = await mod.default(api);
  const r = result && typeof result === 'object' ? result : {};
  const frame = { ok: true, logs };
  if (r.outputs && typeof r.outputs === 'object') frame.outputs = r.outputs;
  if (r.verdict !== undefined) frame.verdict = r.verdict;
  if (typeof r.summary === 'string') frame.summary = r.summary;
  return frame;
}

setInterval(() => {}, 1 << 30);

main()
  .catch((err) => ({ ok: false, error: { message: err?.message || String(err), stack: err?.stack || '' }, logs }))
  .then((frame) => {
    let text;
    try { text = JSON.stringify(frame); } catch (err) {
      text = JSON.stringify({ ok: false, error: { message: `frame is not serializable: ${err?.message || err}` }, logs });
    }
    let exited = false;
    const bye = () => { if (!exited) { exited = true; process.exit(0); } };
    // Why: Arm the timer after the frame is out: beside the write it exits mid-frame when the host is slow.
    outWrite(text, () => { setTimeout(bye, 1000); errWrite('', bye); });
  });
