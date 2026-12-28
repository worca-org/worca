import { writeFileSync, chmodSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export function codexReplyLines(text) {
  return [
    { type: 'thread.started', thread_id: '00000000-0000-4000-8000-0000000000aa' },
    { type: 'turn.started' },
    { type: 'item.completed', item: { id: 'item_0', type: 'agent_message', text } },
    { type: 'turn.completed', usage: { input_tokens: 1000, cached_input_tokens: 0, output_tokens: 20 } },
  ];
}

export function fakeCodex(dir, reply, { fail = null, exit = 0, lines: given = null } = {}) {
  const bin = join(dir, 'codex');
  const argsOut = join(dir, 'codex-args.json');
  const envOut = join(dir, 'codex-env.json');
  const out = join(dir, 'codex-out.jsonl');
  const lines = given || (fail
    ? [{ type: 'thread.started', thread_id: '00000000-0000-4000-8000-0000000000ab' }, { type: 'turn.failed', error: { message: fail } }]
    : codexReplyLines(reply));
  writeFileSync(out, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  writeFileSync(bin, `#!/bin/sh\nnode -e 'require("fs").writeFileSync(${JSON.stringify(argsOut)}, JSON.stringify(process.argv.slice(1))); require("fs").writeFileSync(${JSON.stringify(envOut)}, JSON.stringify(process.env))' -- "$@"\ncat > /dev/null\ncat ${JSON.stringify(out)}\nexit ${exit}\n`);
  chmodSync(bin, 0o755);
  return {
    bin,
    args: () => (existsSync(argsOut) ? JSON.parse(readFileSync(argsOut, 'utf8')) : null),
    env: () => (existsSync(envOut) ? JSON.parse(readFileSync(envOut, 'utf8')) : null),
  };
}
