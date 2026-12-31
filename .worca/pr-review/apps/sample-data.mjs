import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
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

const SAMPLE = join(homedir(), 'sample');
const parts = (text) => [...text.matchAll(/^=== (\w+) ?(.*)\n([\s\S]*?)(?=^=== |(?![\s\S]))/gm)].map(([, name, meta, body]) => ({ name, meta: meta ? JSON.parse(meta) : null, body: body.trim() }));
const readChats = () => {
  const chats = [];
  for (const { name, meta, body } of parts(readFileSync(join(SAMPLE, 'chats.md'), 'utf8'))) {
    if (name === 'chat') chats.push({ ...meta, by: meta.by === 'pat' ? PAT : MIRA, said: [], answers: [] });
    else chats.at(-1)[name === 'asked' ? 'said' : 'answers'].push(body);
  }
  return chats;
};

const sold = (one, many, price, stock) => ({ title: `Sell ${many}`, like: 'Sell pears', swaps: [['pears', many], ['pear', one], ['Pear', `${one[0].toUpperCase()}${one.slice(1)}`], ['0.65', price], ['stock: 80', `stock: ${stock}`], ['80 in stock', `${stock} in stock`]] });
const asked = (title, like = 'Which delivery day?') => ({ title, like, swaps: [['Which delivery day?', title]] });
const COPIES = [
  sold('plum', 'plums', '0.35', 140), sold('honey', 'jars of honey', '5.9', 14), asked('Should the shop close on holidays?'), sold('egg', 'eggs', '0.45', 200),
  asked('Can a customer change an order?'), sold('cucumber', 'cucumbers', '1.1', 25), sold('carrot', 'carrots', '0.2', 300), sold('nut', 'nuts', '3.2', 60),
  asked('How long do we keep an address?'), sold('tomato', 'tomatoes', '0.55', 90), sold('lemon', 'lemons', '0.6', 45), asked('Who answers the mails at the weekend?'),
  sold('potato', 'potatoes', '0.25', 400), asked(LONG_TITLE), sold('cherry', 'cherries', '4.5', 20), sold('onion', 'onions', '0.3', 220),
  asked(`Rename ${LONG_WORD}`), sold('grape', 'grapes', '2.8', 30), asked('Say thank you after an order 🎉'), sold('melon', 'melons', '3.4', 12), asked(RIGHT_TO_LEFT),
  sold('leek', 'leeks', '1.05', 35), asked('Allow <b>bold</b> text in notes'), sold('pepper', 'peppers', '1.3', 50), sold('oat', 'oats', '1.4', 70), asked('What does the shop need to open?'),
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
const TAGS = [['area:cart', 'goal:launch'], ['area:notes'], [], ['area:cart'], ['goal:speed'], []];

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

function makeProject(name, days, branches) {
  const dir = join(homedir(), name);
  mkdirSync(dir);
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { stdio: ['pipe', 'ignore', 'inherit'] });
  git('init', '-q', '-b', 'main');
  for (const [key, value] of Object.entries({ 'user.name': 'Sample', 'user.email': 'sample@example.test', 'gc.auto': '0' })) git('config', key, value);
  let n = 0;
  const history = readFileSync(join(SAMPLE, `${name.replace('sample-', '')}.patches`), 'utf8').replace(/^Date: .*$/gm, () => { n += 1; return `Date: ${new Date(NOW - days[n - 1] * DAY).toUTCString().replace('GMT', '+0000')}`; });
  execFileSync('git', ['-C', dir, 'am', '-q', '-k', '--committer-date-is-author-date'], { input: history, stdio: ['pipe', 'ignore', 'inherit'] });
  for (const [branch, from] of Object.entries(branches)) git('branch', branch, from);
  return dir;
}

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

const FIRST_RUNS = [
  { title: 'Free delivery above 50', tags: TAGS[0], days: 0.4, merge: true },
  { title: 'Find a product by name', tags: TAGS[4], days: 0.7, merge: true },
  { title: 'Keep the cart', tags: TAGS[3], days: 0.15, merge: true },
  { title: 'Give every note a colour', project: 'sample-notes', by: PAT, tags: TAGS[1], days: 0.8 },
  { title: 'Sell pears', days: 1.1 },
  { title: 'Which delivery day?', days: 1.6 },
];

async function makeRuns(workflowId) {
  const failing = part('a run with a failed test', async () => {
    const { runId } = await startRun('sample-shop', 'Use the new prices', { workflowId, tags: TAGS[0] });
    made.runs.push({ title: 'Use the new prices', id: (await ended(runId)).id, days: 0.1 });
  });
  const paused = part('a paused run', async () => {
    const { runId } = await startRun('sample-shop', 'Write a mail for orders', { workflowId: 'wf_lean_build' }, PAT);
    await until('a lost connection', async () => existsSync(join(SAMPLE, 'sessions')) && readdirSync(join(SAMPLE, 'sessions')).some((f) => f.endsWith('.broke')));
    await wait(500);
    await ask('POST', '/api/pause', { runId }, PAT);
    made.runs.push({ title: 'Write a mail for orders', id: (await ended(runId)).id, days: 0.2 });
  });
  const stopped = part('a stopped run', async () => {
    const runId = await testing('Test with 10000 orders', workflowId);
    await part('a notice', async () => startRun('sample-shop', 'Write down how many orders the shop can take', { workflowId, after: { kind: 'pipeline', id: (await stateOf(runId)).id }, afterPolicy: 'done' }, MIRA));
    await ask('POST', '/api/stop', { runId }, PAT);
    made.runs.push({ title: 'Test with 10000 orders', id: (await ended(runId)).id, days: 0.3 });
  });
  await Promise.all([failing, paused, stopped, atMost(4, FIRST_RUNS, (r) => part(`run "${r.title}"`, async () => {
    const { runId } = await startRun(r.project ?? 'sample-shop', r.title, { workflowId: 'wf_lean_build', tags: r.tags ?? [] }, r.by);
    const { id } = await ended(runId);
    made.runs.push({ ...r, id });
  }))]);
  made.history = (await ask('GET', '/api/history')).pipelines;
  await part('the finished work in main', () => {
    for (const r of made.runs.filter((x) => x.merge)) inShop(['merge', '-q', '--no-ff', '-m', r.title, made.history.find((p) => p.id === r.id).branch]);
  });
  merged.resolve();
  await part('the open runs', () => leaveRunsOpen(workflowId));
}

const merged = Promise.withResolvers();
async function testing(title, workflowId) {
  const { runId } = await startRun('sample-shop', title, { workflowId }, PAT);
  await until('the tests of a run', async () => JSON.stringify((await stateOf(runId))?.steps ?? '').includes('n_test'));
  return runId;
}

// Why: the app goes on with the runs it was stopped in, so these are waiting, running and queued in the app that is tried.
async function leaveRunsOpen(workflowId) {
  const open = part('a run that goes on', () => testing('Test with 10000 orders again', workflowId));
  const waiting = await until('the run of a chat', async () => (await ask('GET', '/api/history')).pipelines.find((p) => p.title === 'Add the voucher WELCOME10'));
  await until('a question', async () => (await liveOf(waiting.id))?.asking);
  await startRun('sample-shop', 'Do not oversell the stock', { workflowId: 'wf_lean_build', after: { kind: 'pipeline', id: waiting.id } });
  await open;
}

async function chat(c) {
  const threadId = c.threadId ?? (await ask('POST', '/api/ask/threads', { title: c.title }, c.by)).thread.id;
  const project = c.on && made.projects[c.on];
  if (project) await ask('PATCH', `/api/ask/threads/${threadId}`, { scope: { pinned: true, projectKey: project.key } }, c.by);
  const { said } = c;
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
  made.chats.push({ id: threadId, days: c.days, stretch: c.long ? 3000 : 600 });
  return threadId;
}

async function makeChats(chats) {
  const ids = new Map();
  const one = (c) => part(`chat "${c.title.slice(0, 40)}"`, async () => ids.set(c, await chat(c)));
  const starts = chats.find((c) => c.looks);
  await Promise.all([atMost(3, chats.filter((c) => c !== starts), one), merged.promise.then(() => one(starts))]);
  for (const name of new Set(chats.map((c) => c.group).filter(Boolean))) {
    await part('a group of chats', () => ask('POST', '/api/ask/groups', { name, threadIds: chats.filter((c) => c.group === name && ids.has(c)).map((c) => ids.get(c)) }));
  }
  for (const c of chats.filter((x) => ids.has(x) && (x.archived || x.pinned))) {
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

const inShop = (args, more = {}) => execFileSync('git', ['-C', made.projects['sample-shop'].path, ...args], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'], ...more }).trim();
const slug = (title) => title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'run';

// Why: a run takes the app about three seconds of work, so the long list is made of copies of what the app wrote for two real ones, each with a title, a commit and a change of its own.
function copyRuns(db, columns) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name).filter((t) => t === 'pipelines' || columns(t).includes('pipeline_id'));
  for (const [i, { title, like, swaps }] of COPIES.entries()) {
    const from = made.runs.find((r) => r.title === like);
    if (!from?.branch) continue;
    const id = (0x5a3b1e00 + i * 7919).toString(16);
    const swapped = (text) => swaps.reduce((t, [a, b]) => t.replaceAll(a, b), text);
    from.work ??= (([old, parent]) => ({ old, parent, diff: inShop(['diff', parent, old]), said: inShop(['log', '-1', '--format=%B', old]) }))(inShop(['rev-parse', from.branch, `${from.branch}^`]).split('\n'));
    const { old, parent, diff, said } = from.work;
    const index = { env: { ...process.env, GIT_INDEX_FILE: join(homedir(), 'sample-index') } };
    inShop(['read-tree', parent], index);
    inShop(['apply', '--cached', '--recount', '-'], { ...index, input: `${swapped(diff)}\n` });
    const commit = inShop(['commit-tree', inShop(['write-tree'], index), '-p', parent, '-m', swapped(said)]);
    const oldName = new RegExp(`\\b${old.slice(0, 7)}[0-9a-f]{0,33}\\b`, 'g');
    const anew = (v) => (typeof v === 'string' ? swapped(v.replaceAll(from.id, id).replaceAll(slug(from.title), slug(title)).replace(oldName, (s) => commit.slice(0, s.length))) : v);
    inShop(['branch', '-f', anew(from.branch), commit]);
    for (const t of tables) {
      const kept = db.prepare(`PRAGMA table_info(${t})`).all().filter((c) => !(c.pk && c.type === 'INTEGER' && c.name === 'id')).map((c) => c.name);
      for (const row of db.prepare(`SELECT * FROM ${t} WHERE ${t === 'pipelines' ? 'id' : 'pipeline_id'} = ?`).all(from.id)) {
        db.prepare(`INSERT INTO ${t} (${kept.join(', ')}) VALUES (${kept.map(() => '?').join(', ')})`).run(...kept.map((n) => (n === 'started_by' ? [MIRA, PAT, MIRA][i % 3] : anew(row[n]))));
      }
    }
    const dir = anew(from.dir);
    cpSync(from.dir, dir, { recursive: true });
    for (const f of readdirSync(dir).filter((n) => /\.(json|ndjson|md|patch)$/.test(n))) writeFileSync(join(dir, f), anew(readFileSync(join(dir, f), 'utf8')));
    for (const kind of ['plans', 'reviews']) {
      const all = join(dirname(dirname(from.dir)), kind);
      for (const f of existsSync(all) ? readdirSync(all).filter((n) => anew(n) !== n) : []) writeFileSync(join(all, anew(f)), anew(readFileSync(join(all, f), 'utf8')));
    }
    made.runs.push({ id, title, dir, days: i < 22 ? 1.8 + i ** 1.35 : 390 + i });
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
      for (const t of ['pipeline_steps', 'pipeline_phases', 'pipeline_events', 'pipeline_commands', 'pipeline_tasks', 'sub_agents', 'cost_ledger']) move(t, 'pipeline_id', r.id, moved);
      for (const n of ['total_active_ms', 'elapsed_ms']) if (columns('pipelines').includes(n)) db.prepare(`UPDATE pipelines SET ${n} = MIN(${n} * 160, ?) WHERE id = ?`).run(45 * MINUTE, r.id);
      if (columns('pipeline_steps').includes('active_ms')) db.prepare('UPDATE pipeline_steps SET active_ms = active_ms * 160 WHERE pipeline_id = ?').run(r.id);
      const { dir } = r;
      for (const f of dir ? readdirSync(dir).filter((n) => /\.(ndjson|json)$/.test(n)) : []) writeFileSync(join(dir, f), moved(readFileSync(join(dir, f), 'utf8')));
    });
  }
  for (const c of made.chats) {
    await part('the time of a chat', () => {
      const moved = mover(earliest('ask_threads', 'created_at', 'id', c.id), c.days, c.stretch, 6 * 60 * MINUTE);
      const plain = (v) => (typeof v === 'string' ? moved(v).replaceAll('[mock] ', '').replace(/ ?\bMOCK_[A-Z_]+/g, '') : moved(v));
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
let chats = [];
await part('the projects', () => {
  cpSync(join(process.env.BEFORE_FILES, '.worca/pr-review/sample'), SAMPLE, { recursive: true });
  mkdirSync(join(SAMPLE, 'bin'));
  // Why: the app asks for the version and the options before every run, and a shell answers that much sooner than node.
  writeFileSync(join(SAMPLE, 'bin', 'claude'), `#!/bin/sh
case "$1" in
  --version) echo '2.1.333 (Claude Code)' ;;
  --help) echo '--mcp-config --plugin-dir --agents --forward-subagent-text --effort --thinking-display' ;;
  *) exec node '${join(SAMPLE, 'claude.mjs')}' "$@" ;;
esac
`, { mode: 0o755 });
  chats = readChats();
  dirs.push(makeProject('sample-shop', [420, 402, 390, 371, 214, 96, 33], { 'spring-prices': 'main~1', 'old-page': 'main~3' }), makeProject('sample-notes', [130, 44], {}));
});
const setUp = (pace) => writeFileSync(join(SAMPLE, 'setup.json'), JSON.stringify({
  pace, app: process.cwd(),
  answers: chats.flatMap((c) => c.answers.map((answer, i) => ({ match: c.said[i], answer, usd: 0.02 + (answer.length % 9) / 100, looks: !!c.looks }))),
  tidy: [['\\[mock\\] ', ''], ['design status=empty pins=\\d+', DESIGN_ANSWERS[0]], ['design status=\\w+ pins=\\d+', DESIGN_ANSWERS[1]]],
}));
setUp(0);
const { BEFORE_START: _, PORT: __, ...env } = process.env;
const app = spawn(process.execPath, [CLI, 'ui', 'start', '--port', String(PORT)], { env: { ...env, WORCA_IDENTITY_HEADER: 'x-sample-person', WORCA_IDENTITY_TRUSTED_PROXIES: '127.0.0.1', PATH: `${join(SAMPLE, 'bin')}:${env.PATH}` }, stdio: 'ignore' });
const gone = new Promise((r) => { app.on('exit', r); });
process.on('exit', () => app.kill('SIGKILL'));
async function fill() {
  await until('the app', () => fetch(`${BASE}/api/health`).then((r) => r.ok, () => false), 60_000);
  for (const path of dirs) await part('a project', () => ask('POST', '/api/projects', { name: basename(path), path }));
  for (const p of (await ask('GET', '/api/projects')).projects) made.projects[p.name] = p;
  await part('the number of runs at once', () => ask('POST', '/api/settings', { runLimits: { maxConcurrentRuns: 8 } }));
  const suggestions = (on) => part('the suggestions in chats', () => ask('POST', '/api/settings', { chat: { suggestions: on } }));
  await suggestions(false);
  const workflowId = await part('a workflow', async () => (await ask('POST', '/api/workflows', WORKFLOW)).workflow.id);
  await Promise.all([
    workflowId && makeRuns(workflowId), makeChats(chats), part('a design', makeDesign), part('a feature in Shaper', makeFeature),
    workflowId && part('a schedule', () => startRun('sample-shop', 'Check the prices every working day', { workflowId, repeat: { rule: { freq: 'weekly', weekdays: ['mo', 'tu', 'we', 'th', 'fr'], time: '07:30', tz: 'Europe/Berlin' } } })),
  ]);
  await suggestions(true);
}
await part('the data', () => Promise.race([fill(), sleep(LONGEST, { ref: false }).then(() => { throw new Error('it took too long, so the rest is left out'); })]));
app.kill();
const late = setTimeout(() => app.kill('SIGKILL'), 8000);
await gone;
clearTimeout(late);
await part('the past', putInThePast);
await part('the pace of new work', () => setUp(1));

console.error(`sample data: ${made.runs.length} runs, ${made.chats.length} chats in ${((Date.now() - NOW) / 1000).toFixed(1)} s${problems.length ? `; not made: ${problems.join(', ')}` : ''}`);
