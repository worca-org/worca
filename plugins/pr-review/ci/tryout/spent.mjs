// Usage: node spent.mjs --result <file> --cap <usd> --out <file> [--limit <usd> --reserve <usd>]. Writes what the model cost, and prints what the review may still cost.
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

export function costOf(text, cap) {
  let cost;
  try { cost = JSON.parse(text)?.total_cost_usd; } catch {}
  // Why: a cost that cannot be read counts in full, so the limits stay true.
  return typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : cap;
}

export function main(argv) {
  const { values: a } = parseArgs({ args: argv, options: Object.fromEntries(['result', 'cap', 'out', 'limit', 'reserve'].map((k) => [k, { type: 'string' }])) });
  let text = '';
  try { text = readFileSync(a.result, 'utf8'); } catch {}
  const costUsd = costOf(text, Number(a.cap));
  writeFileSync(a.out, JSON.stringify({ version: 1, costUsd }));
  if (a.limit) console.log(Math.max(0.01, Math.floor((Number(a.limit) - costUsd - Number(a.reserve)) * 100) / 100));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(main(process.argv.slice(2)));
