export const ROUNDS = 5;
const MIN_ROUNDS = 3;
const WORSE = {
  ms: { times: 1.5, least: 150 },
  freeze: { times: 1.5, least: 150 },
  jump: { times: 1.5, least: 0.1 },
};
const HARDLY_USABLE_MS = 3000;

const sorted = (list) => [...list].sort((a, b) => a - b);
export const middle = (list) => sorted(list)[Math.floor(list.length / 2)];

// Why: the machines vary, so the middle has to be far off and the two sets of rounds may touch in one value at most.
export function worseIn(head, base) {
  return Object.entries(WORSE).filter(([k, { times, least }]) => {
    const [h, b] = [head, base].map((rounds) => sorted(rounds.map((r) => r[k])));
    return middle(h) > middle(b) * times && middle(h) - middle(b) >= least && h[1] > b.at(-2);
  }).map(([k]) => k);
}

async function batch(run, { rounds, inTime }) {
  const got = { head: [], base: [] };
  for (let i = 0; i < rounds; i += 1) {
    if (i >= MIN_ROUNDS && !inTime()) break;
    for (const side of i % 2 ? ['base', 'head'] : ['head', 'base']) got[side].push(await run(side));
  }
  return got;
}

export async function compare(run, { rounds = ROUNDS, inTime = () => true } = {}) {
  await run('head');
  await run('base');
  const first = await batch(run, { rounds, inTime });
  const worse = worseIn(first.head, first.base);
  if (!worse.length) return { ...first, worse: [] };
  const again = await batch(run, { rounds, inTime });
  const both = worseIn(again.head, again.base).filter((k) => worse.includes(k));
  return { head: [...first.head, ...again.head], base: [...first.base, ...again.base], worse: both };
}

export const seconds = (ms) => (ms < 1000 ? `${Math.max(0.01, ms / 1000).toFixed(2)}` : (ms / 1000).toFixed(1)).concat(' seconds');
const say = {
  ms: (m) => `about ${seconds(m)}`,
  freeze: (m) => (m < 50 ? 'the page never stands still' : `the page stands still for about ${seconds(m)}`),
  jump: (m) => (m < 0.01 ? 'nothing jumps' : `the page jumps (${m.toFixed(2)} on the usual scale, where 0.1 is noticeable)`),
};
export const inWords = (rounds, keys) => (keys.length ? keys : ['ms']).map((k) => say[k](middle(rounds.map((r) => r[k])))).join(', and ');
export const hardlyUsable = (rounds) => ['ms', 'freeze'].some((k) => middle(rounds.map((r) => r[k])) >= HARDLY_USABLE_MS);
