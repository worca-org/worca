import { execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';

const CLI = 'src/cli/worca-cc.mjs';
const PORT = 18080;
const BASE = `http://127.0.0.1:${PORT}`;
const MIRA = 'mira@example.test';
const PAT = 'pat@example.test';
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const NOW = Date.now();
const OPUS = { model: 'claude-opus-5-6', effort: 'high' };
const SONNET = { model: 'claude-sonnet-5-5', effort: 'high' };

const LONG_WORD = 'Donaudampfschifffahrtsgesellschaftskapitaenskajuetenschluesselanhaengerverzeichnis';
const RIGHT_TO_LEFT = 'إضافة رمز الخصم إلى سلة التسوق';
const LONG_TITLE = 'Compare every way to round a price when a discount, a voucher and free delivery meet in one cart, which one is fair?';

const CODE_ANSWER = `The discount comes off the sum of the items, before delivery. It lives in \`src/cart.mjs\`:

\`\`\`js
export function total(items, discount = 0) {
  const sum = items.reduce((all, item) => all + item.price * item.count, 0);
  return Math.round(sum * (1 - discount) * 100) / 100;
}
\`\`\`

What it does to three carts:

| Cart | Items | Sum | With 10 % off |
| --- | ---: | ---: | ---: |
| Breakfast | 3 | 4.10 | 3.69 |
| Weekend | 12 | 38.60 | 34.74 |
| Party | 41 | 127.35 | 114.62 |

1. The rounding happens **once**, at the end.
2. A discount above 100 % is refused.

> The picture you sent shows the same three sums, so the numbers fit.`;
const PLAIN_ANSWERS = [
  'The prices stand in `src/prices.mjs`, one line per product. The cart reads them when an item is added, so a new price counts from the next item on.',
  'Yes. An empty cart gives 0, and the button to pay stays off until there is something in it.',
  'I would keep it simple:\n\n- one list of products\n- one place that adds up\n- one test for each rule\n\nEverything else can wait until somebody asks for it.',
  'That comes from the rounding. Half a cent goes up, so 2.345 becomes 2.35. With three such items the sum is one cent higher than on paper.',
  'Two people changed it last month. The newer version counts free items too, and nobody has written that down yet.',
  'Not yet. It would need a second table, and the page has room for it below the sum. I would show it only when there is a voucher.',
];

const CHATS = [
  { title: 'How do the discounts work?', days: 0.02, by: MIRA, on: 'sample-shop', said: ['How do the discounts work? This is what the shop shows today.'], answers: [CODE_ANSWER], picture: true, pinned: true },
  { title: 'Start the discount code', days: 0.05, by: MIRA, on: 'sample-shop', said: ['Please start a run that adds a discount code to the cart'] },
  { title: 'Which branch for the new prices?', days: 0.1, by: PAT, on: 'sample-shop', said: ['The new prices are ready, where should they go? MOCK_CHOICE'] },
  { title: 'Everything about the cart', days: 0.2, by: MIRA, on: 'sample-shop', said: Array.from({ length: 16 }, (_, i) => ['Where do the prices come from?', 'And what happens with an empty cart?', 'How would you build the page for it?', 'Why is the sum one cent higher than on paper?', 'Who changed this last?', 'Can it show the vouchers too?'][i % 6].replace(/^/, i > 5 ? `Once more, part ${Math.floor(i / 6) + 1}: ` : '')) },
  { title: LONG_TITLE, days: 1, by: MIRA, on: 'sample-shop', group: 'Shop launch' },
  { title: 'Texts for the start page', days: 1.2, by: MIRA, on: 'sample-shop', group: 'Shop launch' },
  { title: 'Delivery times 🚚📦 before the holidays 🎄', days: 1.4, by: MIRA, on: 'sample-shop', group: 'Shop launch' },
  { title: 'Sort the notes by colour', days: 3, by: PAT, on: 'sample-notes' },
  { title: 'Is <b>bold</b> in a title shown as text?', days: 4, by: MIRA, on: 'sample-shop', said: ['Is <b>bold</b> in a title shown as text? And <img src=x> too?'] },
  { title: LONG_WORD, days: 5, by: PAT, on: 'sample-notes', said: [`What does ${LONG_WORD} mean?`] },
  { title: RIGHT_TO_LEFT, days: 6, by: MIRA, on: 'sample-shop', said: [RIGHT_TO_LEFT] },
  { title: 'Old plan for the newsletter', days: 7, by: MIRA, archived: true },
  { title: 'Cheaper packaging', days: 8, by: MIRA, on: 'sample-shop' },
  { title: 'A quieter colour for the buttons', days: 9, by: PAT, on: 'sample-shop' },
  { title: 'Search in the notes', days: 12, by: MIRA, on: 'sample-notes' },
  { title: 'What to test before a release', days: 16, by: MIRA },
  { title: 'Read the notes offline', days: 21, by: PAT, on: 'sample-notes' },
  { title: 'Names for the new products', days: 30, by: MIRA, on: 'sample-shop' },
  { title: 'Print a bill', days: 45, by: MIRA, on: 'sample-shop' },
  { title: 'Why was the shop slow on Monday?', days: 70, by: PAT, on: 'sample-shop' },
  { title: 'First ideas for the notes', days: 120, by: MIRA, on: 'sample-notes' },
  { title: 'The very first question', days: 420, by: MIRA, on: 'sample-shop' },
];

const RUN_TITLES = [
  'Show the sum in the cart', 'Remember the last search', 'Fix the rounding of prices', 'Add a dark look to the notes', 'Move the prices into one file', 'Explain an empty cart',
  'Load the pictures later', 'Shorten the way to pay', 'Sort the notes by date', 'Warn before a note is deleted', 'Send a mail after an order', 'Tidy up the start page',
  'Count the visitors without cookies', 'Add a search field', 'Make the menu work by keyboard', 'Check the address before sending', 'Offer three delivery days', 'Undo the last change of a note',
  'Show how much is left in stock', 'Translate the bill', 'Remove the old banner', 'Speed up the list of products', 'Add a page for returns', 'Keep a note open after a reload',
  `Rename ${LONG_WORD}`, 'Say thank you after an order 🎉', RIGHT_TO_LEFT, 'Allow <b>bold</b> text in notes', 'Set up the shop', 'Set up the notes',
];
const DESIGN_ANSWERS = [`I start with three parts: a welcome, what the shop does well, and the prices.

1. **Welcome.** One sentence that says what the shop sells, and one button to the products.
2. **What the shop does well.** Three short points: fresh every morning, from farms nearby, and at the door before eight.
3. **Prices.** The three things people buy most, with the price of the delivery right below them.

What I left out for now:

- a list of all products, because it has a page of its own
- opinions of customers, because there are none yet
- a form for a newsletter

The colours are quiet: white, a warm grey and one green for the button. On a phone the three parts stand below each other, in the same order.

The questions people ask most stand below the prices:

- When does the bread arrive?
- What happens when I am not at home?
- Can I change an order after it is paid?
- How do I get my money back?

Tell me when one part should be shorter, or when another picture fits better.`, 'I made the welcome shorter. The other parts stay as they are.'];
const DESIGN_TEXTS = {
  hero: 'Fresh bread, milk and fruit, brought to your door before breakfast. Order until nine in the evening and sleep well.',
  features: 'Everything comes from farms nearby. You choose the time, we ring once, and what you do not like goes back with us for free.',
  pricing: 'Bread 2.40, milk 1.20, an apple 0.50. Delivery is free above 50, and 3.90 below. No subscription, no small print.',
};
const OPEN_TITLES = { 'Add a code for a discount': 'Please start a run', 'Test the shop with 10000 products': 'Test the shop' };
const TAGS = [['area:cart', 'goal:launch'], ['area:notes'], [], ['area:cart'], ['goal:speed'], []];
const AGENT_SHARES = { n_clarify: 0.08, n_plan: 0.3, n_impl: 0.42, n_review: 0.2 };

const made = { projects: {}, runs: [], chats: [], designs: [], features: [] };
const problems = [];
const LONGEST = 35_000;
const sleep = (ms, how) => wait(ms, undefined, how);

async function part(name, make) {
  try { return await make(); } catch (e) {
    problems.push(name);
    console.error(`sample data: "${name}" could not be made: ${String(e?.message ?? e).slice(0, 300)}`);
    return null;
  }
}

async function ask(method, path, body, by = MIRA) {
  const res = await fetch(`${BASE}${path}`, {
    method, headers: { 'x-sample-person': by, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10_000),
  });
  const text = await res.text();
  if (!res.ok) throw Object.assign(new Error(`${method} ${path} gave ${res.status}: ${text.slice(0, 200)}`), { status: res.status });
  return text ? JSON.parse(text) : null;
}

async function until(what, read, ms = 15_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const got = await read();
    if (got) return got;
    await sleep(150);
  }
  throw new Error(`${what} took too long`);
}

async function atMost(n, list, work) {
  const rest = list.map((item, i) => [item, i]);
  await Promise.all(Array.from({ length: n }, async () => { while (rest.length) await work(...rest.shift()); }));
}

function png(width, height, colourAt) {
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) rows.set(colourAt(x, y), y * (width * 3 + 1) + 1 + x * 3);
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
const BARS = [[60, 34], [170, 96], [280, 190]];
const picture = () => png(400, 240, (x, y) => (BARS.some(([left, tall]) => x >= left && x < left + 60 && y < 220 && y >= 220 - tall) ? [47, 111, 237] : y === 220 ? [120, 120, 120] : [250, 250, 248]));

function makeProject(name, files) {
  const dir = join(homedir(), name);
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { stdio: ['ignore', 'ignore', 'inherit'] });
  const write = (all) => {
    for (const [path, text] of Object.entries(all)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
  };
  const branch = (branchName, test) => {
    git('checkout', '-q', '-b', branchName, 'main');
    write({ 'package.json': packageJson(name, test) });
    git('commit', '-q', '-a', '-m', 'Change the tests');
  };
  write({ 'package.json': packageJson(name, 'node -e 0'), ...files });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Sample');
  git('config', 'user.email', 'sample@example.test');
  git('config', 'gc.auto', '0');
  git('add', '.');
  git('commit', '-q', '-m', `First version of ${name}`);
  branch('new-prices', 'node -e "console.error(\'The price of bread is wrong: 2.40 expected, 2.04 found\'); process.exit(2)"');
  branch('slow-tests', 'node -e "setTimeout(() => {}, 7200000)"');
  git('checkout', '-q', 'main');
  return dir;
}
const packageJson = (name, test) => `${JSON.stringify({ name, version: '1.0.0', private: true, type: 'module', scripts: { test } }, null, 2)}\n`;

const node = (id, kind, x, key, config = {}) => ({ id, kind, ...(key ? { key } : {}), x, y: 200, config });
const wire = (id, a, aPort, b, bPort) => ({ id, from: { node: a, port: aPort }, to: { node: b, port: bPort } });
const WORKFLOW = {
  name: 'Quick fix', version: 2, domain: 'coding',
  nodes: [
    node('n_task', 'task', 40), node('n_plan', 'agent', 320, 'planner'), node('n_impl', 'agent', 600, 'implementer'),
    node('n_test', 'script', 880, 'shell', {
      timeoutMs: 7_200_000, params: { command: 'npm test' },
      ports: { inputs: [{ id: 'in', type: 'void', required: false }], outputs: [{ id: 'pass', type: 'void', when: 'clean' }] },
    }),
    node('n_end', 'end', 1160),
  ],
  wires: [wire('w1', 'n_task', 'task', 'n_plan', 'task'), wire('w2', 'n_plan', 'plan', 'n_impl', 'plan'), wire('w3', 'n_impl', 'done', 'n_test', 'in'), wire('w4', 'n_test', 'pass', 'n_end', 'result')],
};

const startRun = (project, title, more = {}, by = MIRA) => ask('POST', '/api/run', { projectDir: made.projects[project].path, title, prompt: `${title}.\n\nKeep it small, and say what you changed.`, ...more }, by);
const stateOf = async (runId) => (await ask('GET', `/api/ask/runs/${runId}`).catch(() => null))?.state;
const liveOf = async (runId) => (await ask('GET', `/api/ask/runs/${runId}`).catch(() => null))?.live;
const ended = (runId) => until('a run', async () => {
  const s = await stateOf(runId);
  return s && ['done', 'error', 'stopped', 'paused'].includes(s.status) ? s : null;
}, 25_000);

async function slowRun(title, workflowId, by) {
  const { runId } = await startRun('sample-shop', title, { workflowId, sourceBranch: 'slow-tests' }, by);
  await until('the tests of a run', async () => JSON.stringify((await stateOf(runId))?.steps ?? '').includes('n_test'));
  return runId;
}

const usdOf = (i) => Math.round((0.35 + ((i * 37) % 29) / 6) * 100) / 100;
const FIRST_RUNS = [
  { title: 'Add a discount code', workflowId: 'wf_lean_build', project: 'sample-shop', by: MIRA, tags: TAGS[0], days: 0.06, usd: 3.42, answer: true },
  { title: 'Use the new prices', project: 'sample-shop', by: MIRA, tags: TAGS[0], days: 0.4, usd: 0.87, sourceBranch: 'new-prices' },
  { title: 'Show a picture for every product', project: 'sample-shop', by: MIRA, tags: TAGS[4], days: 0.15, usd: 1.24, copy: true },
  { title: 'Give every note a colour', project: 'sample-notes', by: PAT, tags: TAGS[1], days: 0.7, usd: 0.96, copy: true },
];

async function makeRuns(workflowId) {
  await Promise.all([...FIRST_RUNS.map((r) => part(`run "${r.title}"`, async () => {
    const { runId } = await startRun(r.project, r.title, { workflowId: r.workflowId ?? workflowId, tags: r.tags, ...(r.sourceBranch ? { sourceBranch: r.sourceBranch } : {}) }, r.by);
    if (r.answer) {
      const asked = await until('a question', async () => (await liveOf(runId))?.asking);
      await ask('POST', '/api/answer', { runId, id: asked.id, payload: {} }, r.by);
    }
    made.runs.push({ ...r, id: (await ended(runId)).id });
  })),
  part('a stopped run', async () => {
    const runId = await slowRun('Try another way to pay', workflowId, PAT);
    await part('a notice', async () => startRun('sample-shop', 'Tell the customers about the new way to pay', { workflowId, after: { kind: 'pipeline', id: (await stateOf(runId)).id }, afterPolicy: 'done' }, MIRA));
    await ask('POST', '/api/stop', { runId }, PAT);
    const state = await ended(runId);
    made.runs.push({ title: 'Try another way to pay', id: state.id, days: 0.3, usd: 0.61 });
  }),
  part('the open runs', () => leaveRunsOpen(workflowId))]);
}

// Why: the app goes on with the runs it was stopped in, so these are waiting, running and queued in the app that is tried.
async function leaveRunsOpen(workflowId) {
  const open = part('a run that goes on', () => slowRun('Test the shop with 10000 products', workflowId, PAT));
  const waiting = await startRun('sample-shop', 'Free delivery above 50', { workflowId: 'wf_lean_build', tags: TAGS[0] });
  await until('a question', async () => (await liveOf(waiting.runId))?.asking);
  await startRun('sample-shop', 'Say how much is missing for free delivery', { workflowId, after: { kind: 'pipeline', id: (await stateOf(waiting.runId)).id } });
  await open;
}

async function chat(c) {
  const threadId = c.threadId ?? (await ask('POST', '/api/ask/threads', { title: c.title }, c.by)).thread.id;
  const project = c.on && made.projects[c.on];
  if (project) await ask('PATCH', `/api/ask/threads/${threadId}`, { scope: { pinned: true, projectKey: project.key } }, c.by);
  const said = c.said ?? [c.title.endsWith('?') ? c.title : `${c.title}: what would you do?`];
  for (const [i, text] of said.entries()) {
    await until('a chat', async () => {
      const t = await ask('GET', `/api/ask/threads/${threadId}`, undefined, c.by);
      return !t.inFlight;
    });
    await until('room for a chat', () => ask('POST', `/api/ask/threads/${threadId}/messages`, {
      text, ...(i % 2 ? SONNET : OPUS), context: project ? { pinned: true, projectKey: project.key } : {},
      ...(c.picture && i === 0 ? { attachments: [{ name: 'sums.png', mime: 'image/png', dataBase64: picture().toString('base64') }] } : {}),
    }, c.by).catch((e) => { if (e.status !== 429) throw e; }));
  }
  await until('the last answer', async () => !(await ask('GET', `/api/ask/threads/${threadId}`, undefined, c.by)).inFlight);
  made.chats.push({ id: threadId, days: c.days, stretch: c.title === 'Everything about the cart' ? 3000 : 600 });
  return threadId;
}

async function makeChats() {
  const ids = new Map();
  await atMost(3, CHATS, (c) => part(`chat "${c.title.slice(0, 40)}"`, async () => ids.set(c, await chat(c))));
  for (const name of new Set(CHATS.map((c) => c.group).filter(Boolean))) {
    await part('a group of chats', () => ask('POST', '/api/ask/groups', { name, threadIds: CHATS.filter((c) => c.group === name && ids.has(c)).map((c) => ids.get(c)) }));
  }
  for (const c of CHATS.filter((x) => ids.has(x) && (x.archived || x.pinned))) {
    await part('a kept chat', () => ask('PATCH', `/api/ask/threads/${ids.get(c)}`, c.archived ? { archived: true } : { pinned: true }, c.by));
  }
}

async function makeDesign() {
  const { design, threadId } = await ask('POST', '/api/design', { kind: 'web', title: 'Start page of the shop', projectKey: made.projects['sample-shop'].key, fast: true, pictures: false });
  made.designs.push({ id: design.id, days: 0.5 });
  const built = (version) => until('a design', async () => {
    const d = (await ask('GET', `/api/design/${design.id}`)).design;
    return d.version >= version && !['building', 'planning'].includes(d.status);
  }, 20_000);
  await chat({ threadId, title: 'Start page of the shop', days: 0.5, by: MIRA, said: ['A calm start page for a small shop, with prices and answers to common questions'] });
  await built(1);
  await part('a second version of the design', async () => {
    await chat({ threadId, title: 'Start page of the shop', days: 0.5, by: MIRA, said: ['Make the first part shorter'] });
    await built(2);
  });
}

async function makeFeature() {
  await ask('PATCH', '/api/flags', { requirements: true });
  const f = await ask('POST', '/api/requirements', {
    scopeType: 'project', scopeKey: made.projects['sample-shop'].key, title: 'Vouchers for friends', description: 'A customer can buy a voucher and send it to a friend. The friend uses it in the cart.',
  });
  const { seq } = f.feature;
  made.features.push({ id: seq, days: 2 });
  await until('the first questions in Shaper', async () => !(await ask('GET', `/api/requirements/${seq}`)).feature.busy);
}

const slug = (title) => title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'run';

// Why: a run takes the app about two seconds of work, so the long list is made of copies of what the app wrote for two real ones.
function copyRuns(db, columns) {
  const originals = made.runs.filter((r) => r.copy);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name).filter((t) => t === 'pipelines' || columns(t).includes('pipeline_id'));
  for (const [i, title] of RUN_TITLES.entries()) {
    const from = originals.find((r) => r.project === (/note/i.test(title) ? 'sample-notes' : 'sample-shop'));
    if (!from) continue;
    const id = (0x5a3b1e00 + i * 7919).toString(16);
    const anew = (v) => (typeof v === 'string' ? v.replaceAll(from.id, id).replaceAll(slug(from.title), slug(title)).replaceAll(from.title, title) : v);
    for (const t of tables) {
      const kept = db.prepare(`PRAGMA table_info(${t})`).all().filter((c) => !(c.pk && c.type === 'INTEGER' && c.name === 'id')).map((c) => c.name);
      for (const row of db.prepare(`SELECT * FROM ${t} WHERE ${t === 'pipelines' ? 'id' : 'pipeline_id'} = ?`).all(from.id)) {
        db.prepare(`INSERT INTO ${t} (${kept.join(', ')}) VALUES (${kept.map(() => '?').join(', ')})`).run(...kept.map((n) => (n === 'started_by' ? [MIRA, PAT, MIRA][i % 3] : anew(row[n]))));
      }
    }
    if (from.dir) {
      const dir = anew(from.dir);
      cpSync(from.dir, dir, { recursive: true });
      for (const f of readdirSync(dir).filter((n) => /\.(json|ndjson|md)$/.test(n))) writeFileSync(join(dir, f), anew(readFileSync(join(dir, f), 'utf8')));
      if (from.branch) execFileSync('git', ['-C', made.projects[from.project].path, 'branch', '-f', anew(from.branch), from.branch], { stdio: 'ignore' });
      made.runs.push({ id, title, dir, days: i < 4 ? 0.8 + i * 0.05 : i < 26 ? 1 + (i - 4) ** 1.35 : 390 + i, usd: usdOf(i) });
    }
  }
}

async function putInThePast() {
  const { getDb } = await import(pathToFileURL(join(process.cwd(), 'src/core/db.mjs')).href);
  const db = getDb();
  const columns = (table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  const STAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z|\b1[789]\d{11}\b/g;
  // Why: the app stamps everything with now; only the times move, so the rest stays what this version of the app wrote.
  const mover = (first, days, stretch, longest = 45 * MINUTE) => {
    const start = NOW - days * DAY;
    const to = (ms) => (ms < first - DAY ? ms : Math.min(start + Math.min((ms - first) * stretch, longest), NOW));
    return (v) => {
      if (typeof v === 'number') return v > 1.7e12 && v < 2e12 ? Math.round(to(v)) : v;
      return typeof v === 'string' ? v.replace(STAMP, (s) => (s.includes('T') ? new Date(to(Date.parse(s))).toISOString() : String(Math.round(to(Number(s)))))) : v;
    };
  };
  const move = (table, key, id, moved) => {
    const names = columns(table);
    if (!names.includes(key)) return;
    for (const row of db.prepare(`SELECT rowid AS row_no, * FROM ${table} WHERE ${key} = ?`).all(id)) {
      const changed = names.filter((n) => n !== key && moved(row[n]) !== row[n]);
      if (changed.length) db.prepare(`UPDATE ${table} SET ${changed.map((n) => `${n} = ?`).join(', ')} WHERE rowid = ?`).run(...changed.map((n) => moved(row[n])), row.row_no);
    }
  };
  const earliest = (table, column, key, id) => Date.parse(db.prepare(`SELECT MIN(${column}) AS at FROM ${table} WHERE ${key} = ?`).get(id).at);
  for (const r of made.runs) Object.assign(r, made.history?.find((p) => p.id === r.id) && (({ dir, branch }) => ({ dir, branch }))(made.history.find((p) => p.id === r.id)));
  await part('the long list of runs', () => copyRuns(db, columns));

  for (const r of made.runs) {
    await part('the time and cost of a run', () => {
      const first = earliest('pipelines', 'started_at', 'id', r.id);
      const moved = mover(first, r.days, 160);
      move('pipelines', 'id', r.id, moved);
      for (const t of ['pipeline_steps', 'pipeline_phases', 'pipeline_events', 'pipeline_commands', 'pipeline_tasks', 'sub_agents']) move(t, 'pipeline_id', r.id, moved);
      for (const n of ['total_active_ms', 'elapsed_ms']) if (columns('pipelines').includes(n)) db.prepare(`UPDATE pipelines SET ${n} = MIN(${n} * 160, ?) WHERE id = ?`).run(45 * MINUTE, r.id);
      if (columns('pipeline_steps').includes('active_ms')) db.prepare('UPDATE pipeline_steps SET active_ms = active_ms * 160 WHERE pipeline_id = ?').run(r.id);
      const steps = db.prepare('SELECT key, node_id, ended_at, started_at FROM pipeline_steps WHERE pipeline_id = ?').all(r.id).filter((s) => AGENT_SHARES[s.node_id]);
      const all = steps.reduce((sum, s) => sum + AGENT_SHARES[s.node_id], 0);
      let total = 0;
      for (const s of steps) {
        const usd = Math.round((r.usd * AGENT_SHARES[s.node_id] / all) * 100) / 100;
        total += usd;
        db.prepare('UPDATE pipeline_steps SET cost_usd = ? WHERE pipeline_id = ? AND key = ?').run(usd, r.id, s.key);
        db.prepare('INSERT INTO cost_ledger (pipeline_id, step_key, amount_usd, ts) VALUES (?, ?, ?, ?)').run(r.id, s.key, usd, Date.parse(s.ended_at ?? s.started_at));
      }
      db.prepare('UPDATE pipelines SET total_cost_usd = ?, title = ? WHERE id = ?').run(Math.round(total * 100) / 100, r.title, r.id);
      const { dir } = r;
      for (const f of dir ? readdirSync(dir).filter((n) => /\.(ndjson|json)$/.test(n)) : []) writeFileSync(join(dir, f), moved(readFileSync(join(dir, f), 'utf8')));
    });
  }
  for (const [title, start] of Object.entries(OPEN_TITLES)) await part('the title of an open run', () => db.prepare('UPDATE pipelines SET title = ? WHERE prompt LIKE ?').run(title, `${start}%`));
  for (const c of made.chats) {
    await part('the time of a chat', () => {
      const moved = mover(earliest('ask_threads', 'created_at', 'id', c.id), c.days, c.stretch, 6 * 60 * MINUTE);
      const plain = (v) => (typeof v === 'string' ? moved(v).replaceAll('[mock] ', '').replace(/ ?\bMOCK_[A-Z_]+/g, '').replace(/design status=empty pins=\d+/g, DESIGN_ANSWERS[0]).replace(/design status=\w+ pins=\d+/g, DESIGN_ANSWERS[1]) : moved(v));
      move('ask_threads', 'id', c.id, moved);
      move('ask_messages', 'thread_id', c.id, plain);
      for (const t of ['ask_cost_ledger', 'ask_attachments', 'ask_run_links']) move(t, 'thread_id', c.id, moved);
    });
  }
  for (const d of made.designs) {
    await part('the time of a design', () => {
      const moved = mover(earliest('designs', 'created_at', 'id', d.id), d.days, 300);
      move('designs', 'id', d.id, moved);
      const at = join(process.env.WORCA_HOME || homedir(), '.worca-cc', 'design', d.id);
      for (const f of readdirSync(at, { recursive: true }).filter((n) => n.endsWith('.html'))) {
        writeFileSync(join(at, f), readFileSync(join(at, f), 'utf8').replace(/<p>(Mock|Changed) (hero|features|pricing)\.<\/p>/g, (_, how, name) => `<p>${how === 'Changed' ? DESIGN_TEXTS[name].split('. ')[0] : DESIGN_TEXTS[name]}</p>`));
      }
      for (const t of ['design_builds', 'design_agents', 'design_cost_ledger']) move(t, 'design_id', d.id, moved);
    });
  }
  for (const f of made.features) {
    await part('the time of a feature', () => {
      const moved = mover(earliest('req_features', 'created_at', 'seq', f.id), f.days, 300);
      const plain = (v) => (typeof v === 'string' ? moved(v).replaceAll('[mock] ', '') : moved(v));
      move('req_features', 'seq', f.id, plain);
      move('req_turns', 'feature_seq', f.id, plain);
    });
  }
}

const dirs = [];
await part('the projects', () => {
  const shop = {
    'README.md': '# Sample shop\n\nA small shop to try things on.\n\n- `src/cart.mjs` adds up a cart.\n- `npm test` runs the tests.\n',
    'src/cart.mjs': 'export function total(items) {\n  return items.reduce((sum, item) => sum + item.price * item.count, 0);\n}\n',
    'src/prices.mjs': 'export const PRICES = { apple: 0.5, bread: 2.4, milk: 1.2 };\n',
    'test/cart.test.mjs': "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { total } from '../src/cart.mjs';\n\ntest('adds up a cart', () => {\n  assert.equal(total([{ price: 2, count: 3 }]), 6);\n});\n",
  };
  const notes = { 'README.md': '# Sample notes\n\nNotes in different colours.\n', 'src/notes.mjs': "export const notes = [{ text: 'Buy milk', colour: 'yellow' }];\n" };
  for (const [name, files] of [['sample-shop', shop], ['sample-notes', notes]]) dirs.push(makeProject(name, files));
});

const scenario = join(homedir(), 'sample-answers.json');
const answers = CHATS.flatMap((c) => (c.answers ?? []).map((answer, i) => ({ match: c.said[i], answer, costUsd: 0.04 })));
const plainOnes = CHATS.filter((c) => !c.answers && !/start a run|MOCK_/.test(c.said?.[0] ?? '')).flatMap((c, n) => (c.said ?? [c.title]).map((match, i) => ({ match, answer: PLAIN_ANSWERS[(n + i) % PLAIN_ANSWERS.length], costUsd: 0.01 + ((n + i) % 5) / 100 })));
writeFileSync(scenario, JSON.stringify({ chunkMs: 0, ask: [...answers, ...plainOnes] }));
const { BEFORE_START: _, PORT: __, ...env } = process.env;
const app = spawn(process.execPath, [CLI, 'ui', 'start', '--port', String(PORT), '--mock'], { env: { ...env, WORCA_IDENTITY_HEADER: 'x-sample-person', WORCA_IDENTITY_TRUSTED_PROXIES: '127.0.0.1', WORCA_DEMO_SCENARIO: scenario }, stdio: 'ignore' });
const gone = new Promise((r) => { app.on('exit', r); });
process.on('exit', () => app.kill('SIGKILL'));
async function fill() {
  await until('the app', () => fetch(`${BASE}/api/health`).then((r) => r.ok, () => false), 60_000);
  for (const path of dirs) await part('a project', () => ask('POST', '/api/projects', { name: basename(path), path }));
  for (const p of (await ask('GET', '/api/projects')).projects) made.projects[p.name] = p;
  await part('the number of runs at once', () => ask('POST', '/api/settings', { runLimits: { maxConcurrentRuns: 8 } }));
  const workflowId = await part('a workflow', async () => (await ask('POST', '/api/workflows', WORKFLOW)).workflow.id);
  await Promise.all([
    workflowId && makeRuns(workflowId), makeChats(), part('a design', makeDesign), part('a feature in Shaper', makeFeature),
    workflowId && part('a schedule', () => startRun('sample-shop', 'Check the prices every working day', { workflowId, repeat: { rule: { freq: 'weekly', weekdays: ['mo', 'tu', 'we', 'th', 'fr'], time: '07:30', tz: 'Europe/Berlin' } } })),
  ]);
  made.history = (await ask('GET', '/api/history')).pipelines;
}
await part('the data', () => Promise.race([fill(), sleep(LONGEST, { ref: false }).then(() => { throw new Error('it took too long, so the rest is left out'); })]));
app.kill();
const late = setTimeout(() => app.kill('SIGKILL'), 8000);
await gone;
clearTimeout(late);
await part('the past', putInThePast);
rmSync(scenario, { force: true });

console.error(`sample data: ${made.runs.length} runs, ${made.chats.length} chats in ${((Date.now() - NOW) / 1000).toFixed(1)} s${problems.length ? `; not made: ${problems.join(', ')}` : ''}`);
