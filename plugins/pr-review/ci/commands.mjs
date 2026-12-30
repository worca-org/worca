// Usage: node commands.mjs <command>, with GITHUB_EVENT_PATH and GITHUB_OUTPUT. Writes asked=true when the comment of the event is that command.
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const COMMANDS = new Map([['worca review', 'review'], ['worca conflict', 'conflict'], ['worca approve', 'approve']]);
const OLD_FIX_RE = /^\/worca[ \t]+fix[ \t]+conflicts[ \t]*$/i;

export function commandOf(body) {
  const text = String(body ?? '');
  if (OLD_FIX_RE.test(text.split(/\r?\n/)[0])) return 'conflict';
  return COMMANDS.get(text.trim().toLowerCase().replace(/^\//, '')) ?? null;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const asked = commandOf(event?.comment?.body) === process.argv[2];
  process.stdout.write(`commands: ${asked ? 'the comment is' : 'the comment is not'} the command\n`);
  appendFileSync(process.env.GITHUB_OUTPUT, `asked=${asked}\n`);
}
