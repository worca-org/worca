// Usage: node spent.mjs --result <file> --cap <usd> --limit <usd> --out <file>. Writes what the try-out cost and prints what is left for the review.
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const cents = (n) => Math.round(n * 100) / 100;

export function costOf(text, cap) {
  let cost;
  try { cost = JSON.parse(text)?.total_cost_usd; } catch {}
  // Why: a cost that cannot be read counts in full, so the limits stay true.
  return typeof cost === 'number' && Number.isFinite(cost) && cost > 0 ? cost : cap;
}

export const leftOf = (limit, cost) => Math.max(0.01, cents(limit - cost));

export function main(argv) {
  const { values: a } = parseArgs({ args: argv, options: Object.fromEntries(['result', 'cap', 'limit', 'out'].map((k) => [k, { type: 'string' }])) });
  let text = '';
  try { text = readFileSync(a.result, 'utf8'); } catch {}
  const cost = costOf(text, Number(a.cap));
  writeFileSync(a.out, JSON.stringify({ version: 1, costUsd: cost }));
  console.log(leftOf(Number(a.limit), cost));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(main(process.argv.slice(2)));
