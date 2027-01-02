// Usage: node ask.mjs <prompt file> <mcp config>, with the task on stdin and USD in the environment. It starts the model, reminds it once when no report was handed in, and prints what it cost.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const TAKEN = 'Taken. You are done.';
const REMINDER = 'You did not hand in your result: the report tool has not taken one. Call report now with what you saw. Do not write it as text.';

const contentOf = (m) => (m.type === 'user' && Array.isArray(m.message?.content) ? m.message.content : []);
const textOf = (c) => (Array.isArray(c?.content) ? c.content.map((x) => x?.text ?? '').join('') : String(c?.content ?? ''));

function run(args, input) {
  return new Promise((done) => {
    const child = spawn('claude', args, { stdio: ['pipe', 'pipe', 'inherit'] });
    let rest = '';
    let taken = false;
    let result = null;
    const take = (line) => {
      let m;
      try { m = JSON.parse(line); } catch { return; }
      if (contentOf(m).some((c) => c?.type === 'tool_result' && !c.is_error && textOf(c) === TAKEN)) taken = true;
      if (m.type === 'result') result = m;
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => { const lines = (rest + d).split('\n'); rest = lines.pop(); lines.forEach(take); });
    child.stdin.on('error', () => {});
    child.on('error', () => done({ taken, result }));
    child.on('close', () => { take(rest); done({ taken, result }); });
    child.stdin.end(input);
  });
}

export async function main([promptFile, mcpConfig], { input = readFileSync(0, 'utf8'), usd = Number(process.env.USD), ask = run } = {}) {
  const args = (left) => ['-p', '--model', 'opus', '--tools', '', '--strict-mcp-config', '--mcp-config', mcpConfig, '--allowedTools', 'mcp__browser', '--permission-mode', 'dontAsk',
    '--setting-sources', '', '--max-budget-usd', String(left), '--output-format', 'stream-json', '--verbose', '--system-prompt-file', promptFile];
  const costOf = (r) => (typeof r.result?.total_cost_usd === 'number' ? r.result.total_cost_usd : usd);
  const first = await ask(args(usd), input);
  let cost = costOf(first);
  const left = Math.floor((usd - cost) * 100) / 100;
  let reminded = false;
  if (!first.taken && first.result?.subtype === 'success' && !first.result.is_error && left > 0.05) {
    reminded = true;
    cost += costOf(await ask([...args(left), '--resume', first.result.session_id], REMINDER));
  }
  console.log(JSON.stringify({ total_cost_usd: cost, reminded, ended: first.result?.subtype ?? null }));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(await main(process.argv.slice(2)));
