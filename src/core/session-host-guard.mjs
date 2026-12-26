import { fileURLToPath, pathToFileURL } from 'node:url';

export const SESSION_GUARD_REASON = 'the main agent only dispatches';
const DISPATCH_TOOLS = new Set(['Agent', 'Task']);

export function guardDecision(payload, { field = null } = {}) {
  const names = String(field ?? '').split(',').map((f) => f.trim()).filter(Boolean);
  if (!names.length || !payload || typeof payload !== 'object' || Array.isArray(payload)) return 'allow';
  if (typeof payload.tool_name !== 'string') return 'allow';
  if (names.some((f) => payload[f] != null && payload[f] !== '')) return 'allow';
  return DISPATCH_TOOLS.has(payload.tool_name) ? 'allow' : 'deny';
}

// Why: On Windows JSON doubles each backslash. If the hook shell keeps them doubled,
// the guard may never start and every tool is let through.
const q = (s) => JSON.stringify(String(s).replaceAll('\\', '/'));

export function sessionHostGuardSettings({ field = null } = {}) {
  const args = [process.execPath, fileURLToPath(import.meta.url), ...(field ? [field] : [])];
  return { hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: args.map(q).join(' ') }] }] } };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => { raw += d; });
  process.stdin.on('end', () => {
    let payload;
    try { payload = JSON.parse(raw); } catch { process.exit(0); }
    const field = process.argv[2] || process.env.WORCA_SESSION_GUARD_FIELD || null;
    if (guardDecision(payload, { field }) === 'deny') {
      process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny',
        permissionDecisionReason: SESSION_GUARD_REASON } })}\n`);
    }
    process.exit(0);
  });
}
