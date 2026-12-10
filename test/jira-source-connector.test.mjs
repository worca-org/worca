// test/jira-source-connector.test.mjs — Jira connector, pure unit tests with an injected fake fetch
// (no network, no shim child). The connector is plain ESM so it imports directly from plugins/.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import createTaskSource, { buildJql, pastedKey, isCloud } from '../plugins/jira-source/connector/index.mjs';
import { htmlToMarkdown, markdownToWiki, wikiLink } from '../plugins/jira-source/connector/markup.mjs';
import { checkRows } from './helpers/rows.mjs';
import { startFakeJira } from './helpers/fake-jira.mjs';

// ── harness ────────────────────────────────────────────────────────────────────
function res(status, body, headers = {}) {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  return { status, ok: status >= 200 && status < 300, headers: { get: (k) => h[k.toLowerCase()] ?? null }, json: async () => body };
}
/** Route table fake fetch: [{ match: /re/, method?, reply: res|fn(url,init) }]. Records calls. */
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : undefined, headers: init.headers || {} });
    for (const r of routes) {
      if (r.match.test(String(url)) && (!r.method || r.method === (init.method || 'GET'))) return typeof r.reply === 'function' ? r.reply(String(url), init) : r.reply;
    }
    throw new Error(`unrouted fetch: ${init.method || 'GET'} ${url}`);
  };
  fn.calls = calls;
  return fn;
}
const CLOUD = { baseUrl: 'https://acme.atlassian.net', email: 'ann@acme.test', token: 'tok', transitionOnComplete: '' };
const DC = { baseUrl: 'https://jira.acme.test/', email: '', token: 'pat', transitionOnComplete: '' };
const logs = [];
/** A ctx whose state already knows the site's deployment (seed: 'cloud' | 'datacenter' | null = unknown), so the
 *  op under test makes no serverInfo call unless it is about that. ctx.state.map is the bag, for assertions. */
const makeCtx = (config = {}, { seed } = {}) => {
  const cfg = { ...CLOUD, ...config };
  const base = String(cfg.baseUrl || '').trim().replace(/\/+$/, '');
  const map = new Map();
  const known = seed === undefined ? (isCloud(base) ? 'cloud' : 'datacenter') : seed;
  if (known) map.set(`deployment:${base}`, known);
  return { apiVersion: 5, profile: 'acme', config: cfg, log: (level, msg) => logs.push([level, msg]),
    state: { map, get: async (k) => map.get(k) ?? null, set: async (k, v) => { map.set(k, v); } } };
};
/** serverInfo route: deploymentType 'Cloud' | 'Server' | 'DataCenter', or a status code to fail with. */
const info = (type) => ({ match: /\/rest\/api\/2\/serverInfo$/, reply: typeof type === 'number' ? res(type, null) : res(200, { deploymentType: type }) });
const issue = (key, fields = {}) => ({ key, fields: { summary: `Issue ${key}`, status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
  labels: ['a', 'b'], updated: '2026-09-01T00:00:00.000+0000', ...fields } });
const params = (url) => Object.fromEntries(new URL(url).searchParams);

// ── pure helpers ───────────────────────────────────────────────────────────────
test('buildJql, pastedKey, isCloud', async () => {
  await checkRows([
    { name: 'project + filter + search, newest first', run: () => {
      assert.equal(buildJql({ project: 'SHOP', jql: 'assignee = currentUser()', search: 'say "hi"' }),
        'project = "SHOP" AND (assignee = currentUser()) AND text ~ "say \\"hi\\"" ORDER BY updated DESC');
    } },
    { name: "the filter's own ORDER BY wins and stays last", run: () => {
      assert.equal(buildJql({ project: 'SHOP', jql: 'status = Open order by priority DESC', search: 'x' }),
        'project = "SHOP" AND (status = Open) AND text ~ "x" order by priority DESC');
    } },
    { name: 'nothing → order only', run: () => assert.equal(buildJql({}), 'ORDER BY updated DESC') },
    { name: 'pastedKey: bare key, browse URL, board URL; words are not keys', run: () => {
      assert.equal(pastedKey('shop-12'), 'SHOP-12');
      assert.equal(pastedKey('https://acme.atlassian.net/browse/SHOP-12'), 'SHOP-12');
      assert.equal(pastedKey('https://acme.atlassian.net/jira/software/projects/SHOP/boards/1?selectedIssue=SHOP-7'), 'SHOP-7');
      assert.equal(pastedKey('login bug'), null);
    } },
    { name: 'isCloud by host (the fallback guess)', run: () => {
      assert.equal(isCloud('https://acme.atlassian.net'), true);
      assert.equal(isCloud('https://jira.acme.test'), false);
      assert.equal(isCloud('nope'), false);
    } },
  ]);
});

// ── validateConfig / listProjects ─────────────────────────────────────────────
test('validateConfig and listProjects', async () => {
  await checkRows([
    { name: 'Cloud: /myself with Basic email:token → identity', run: async () => {
      const fetch = fakeFetch([info('Cloud'), { match: /\/rest\/api\/2\/myself$/, reply: res(200, { displayName: 'Ann' }) }]);
      assert.deepEqual(await createTaskSource(makeCtx(), { fetch }).validateConfig(), { ok: true, identity: 'Ann' });
      assert.equal(fetch.calls[0].url, 'https://acme.atlassian.net/rest/api/2/serverInfo');
      assert.equal(fetch.calls[0].headers.authorization, undefined, 'serverInfo is asked anonymously first');
      assert.equal(fetch.calls[1].url, 'https://acme.atlassian.net/rest/api/2/myself');
      assert.equal(fetch.calls[1].headers.authorization, `Basic ${Buffer.from('ann@acme.test:tok').toString('base64')}`);
    } },
    { name: 'Data Center: no email → Bearer PAT; trailing slash trimmed', run: async () => {
      const fetch = fakeFetch([info('DataCenter'), { match: /\/myself$/, reply: res(200, { name: 'ann' }) }]);
      assert.deepEqual(await createTaskSource(makeCtx(DC), { fetch }).validateConfig(), { ok: true, identity: 'ann' });
      assert.equal(fetch.calls[1].url, 'https://jira.acme.test/rest/api/2/myself');
      assert.equal(fetch.calls[1].headers.authorization, 'Bearer pat');
    } },
    { name: 'missing fields → field errors, no request', run: async () => {
      const fetch = fakeFetch([]);
      assert.equal((await createTaskSource(makeCtx({ baseUrl: '' }), { fetch }).validateConfig()).errors[0].field, 'baseUrl');
      assert.equal((await createTaskSource(makeCtx({ baseUrl: 'acme.atlassian.net' }), { fetch }).validateConfig()).errors[0].field, 'baseUrl');
      assert.equal((await createTaskSource(makeCtx({ token: '' }), { fetch }).validateConfig()).errors[0].field, 'token');
      assert.equal(fetch.calls.length, 0);
    } },
    { name: 'the site says Cloud (custom domain too) and the email is blank → email error, before /myself', run: async () => {
      const fetch = fakeFetch([info('Cloud')]);
      const v = await createTaskSource(makeCtx({ baseUrl: 'https://jira.acme.test', email: '' }), { fetch }).validateConfig();
      assert.deepEqual([v.ok, v.errors[0].field], [false, 'email']);
      assert.match(v.errors[0].message, /Jira Cloud/);
      assert.equal(fetch.calls.length, 1);
    } },
    { name: 'the site says Data Center and an email is set → email error naming the fix', run: async () => {
      const fetch = fakeFetch([info('Server')]);
      const v = await createTaskSource(makeCtx({ ...DC, email: 'ann@acme.test' }), { fetch }).validateConfig();
      assert.equal(v.errors[0].field, 'email');
      assert.match(v.errors[0].message, /leave the email blank/);
    } },
    { name: 'site does not say → hostname guess, and a guess never refuses an email', run: async () => {
      const fetch = fakeFetch([info(404), { match: /\/myself$/, reply: res(200, { name: 'ann' }) }]);
      const ctx = makeCtx({ ...DC, email: 'ann@acme.test' }, { seed: null });
      assert.deepEqual(await createTaskSource(ctx, { fetch }).validateConfig(), { ok: true, identity: 'ann' });
      assert.deepEqual(fetch.calls.map((c) => c.url.replace(/^https:\/\/[^/]+/, '')), ['/rest/api/2/serverInfo', '/rest/api/2/serverInfo', '/rest/api/2/myself'],
        'anonymous, then with the token, then on');
      assert.equal(ctx.state.map.size, 0, 'nothing remembered from a guess');
    } },
    { name: '401 → token error; 404 / unreachable → baseUrl error', run: async () => {
      const v401 = await createTaskSource(makeCtx(), { fetch: fakeFetch([info('Cloud'), { match: /./, reply: res(401, null) }]) }).validateConfig();
      assert.deepEqual([v401.ok, v401.errors[0].field], [false, 'token']);
      const v404 = await createTaskSource(makeCtx(), { fetch: fakeFetch([info('Cloud'), { match: /./, reply: res(404, null) }]) }).validateConfig();
      assert.equal(v404.errors[0].field, 'baseUrl');
      const down = await createTaskSource(makeCtx(), { fetch: async () => { throw new Error('ENOTFOUND'); } }).validateConfig();
      assert.equal(down.errors[0].field, 'baseUrl');
    } },
    { name: 'listProjects Cloud: project/search pages until isLast', run: async () => {
      const fetch = fakeFetch([{ match: /\/project\/search/, reply: (url) => (params(url).startAt === '0'
        ? res(200, { values: [{ key: 'SHOP', name: 'Shop' }], isLast: false })
        : res(200, { values: [{ key: 'OPS', name: 'Ops' }], isLast: true })) }]);
      assert.deepEqual(await createTaskSource(makeCtx(), { fetch }).listProjects(),
        [{ value: 'SHOP', label: 'Shop (SHOP)', name: 'Shop' }, { value: 'OPS', label: 'Ops (OPS)', name: 'Ops' }]);
      assert.equal(fetch.calls.length, 2);
    } },
    { name: 'listProjects Data Center: /project array', run: async () => {
      const fetch = fakeFetch([{ match: /\/rest\/api\/2\/project$/, reply: res(200, [{ key: 'SHOP', name: 'Shop' }]) }]);
      assert.deepEqual(await createTaskSource(makeCtx(DC), { fetch }).listProjects(), [{ value: 'SHOP', label: 'Shop (SHOP)', name: 'Shop' }]);
    } },
    { name: '429 → kind rate-limit with retry-after; 5xx → kind plugin naming Jira errors', run: async () => {
      await assert.rejects(createTaskSource(makeCtx(), { fetch: fakeFetch([{ match: /./, reply: res(429, null, { 'retry-after': 7 }) }]) }).listProjects(),
        (e) => e.kind === 'rate-limit' && /retry after 7s/.test(e.message));
      await assert.rejects(createTaskSource(makeCtx(), { fetch: fakeFetch([{ match: /./, reply: res(400, { errorMessages: ['bad JQL'] }) }]) }).listProjects(),
        (e) => e.kind === 'plugin' && /Jira 400: bad JQL/.test(e.message));
    } },
  ]);
});

// ── deployment ────────────────────────────────────────────────────────────────
test('deployment: asked once per profile and URL, remembered in state; the hostname is only the fallback', async () => {
  await checkRows([
    { name: 'a Cloud site on a custom domain pages with /search/jql, and the answer is remembered', run: async () => {
      const ctx = makeCtx({ baseUrl: 'https://jira.acme.test' }, { seed: null });
      const fetch = fakeFetch([info('Cloud'), { match: /\/search\/jql\?/, reply: res(200, { issues: [], isLast: true }) }]);
      await createTaskSource(ctx, { fetch }).listTasks({ inputs: {} });
      await createTaskSource(ctx, { fetch }).listTasks({ inputs: {} });
      assert.equal(fetch.calls.filter((c) => /serverInfo/.test(c.url)).length, 1, 'the second op (a new child) reads state');
      assert.equal(ctx.state.map.get('deployment:https://jira.acme.test'), 'cloud');
    } },
    { name: 'a Data Center site lists projects with /project', run: async () => {
      const ctx = makeCtx(DC, { seed: null });
      const fetch = fakeFetch([info('DataCenter'), { match: /\/rest\/api\/2\/project$/, reply: res(200, []) }]);
      await createTaskSource(ctx, { fetch }).listProjects();
      assert.ok(fetch.calls.some((c) => /\/rest\/api\/2\/project$/.test(c.url)));
    } },
    { name: 'no answer → the hostname decides and nothing is remembered', run: async () => {
      const ctx = makeCtx({}, { seed: null });
      const fetch = fakeFetch([info(500), { match: /\/search\/jql\?/, reply: res(200, { issues: [], isLast: true }) }]);
      await createTaskSource(ctx, { fetch }).listTasks({ inputs: {} });
      assert.equal(ctx.state.map.size, 0);
    } },
    { name: 'a changed URL asks again', run: async () => {
      const ctx = makeCtx(DC, { seed: null });
      ctx.state.map.set('deployment:https://old.acme.test', 'cloud');
      const fetch = fakeFetch([info('DataCenter'), { match: /\/search\?/, reply: res(200, { issues: [], total: 0 }) }]);
      await createTaskSource(ctx, { fetch }).listTasks({ inputs: {} });
      assert.equal(fetch.calls[0].url, 'https://jira.acme.test/rest/api/2/serverInfo');
    } },
  ]);
});

// ── listTasks ─────────────────────────────────────────────────────────────────
test('listTasks: Cloud nextPageToken, Data Center startAt, pasted keys', async () => {
  await checkRows([
    { name: 'Cloud: /search/jql with the wrapped JQL; nextPageToken becomes the cursor', run: async () => {
      const fetch = fakeFetch([{ match: /\/rest\/api\/2\/search\/jql\?/, reply: res(200, { issues: [issue('SHOP-1')], nextPageToken: 'tok2', isLast: false }) }]);
      const src = createTaskSource(makeCtx(), { fetch });
      const out = await src.listTasks({ inputs: { project: 'SHOP', jql: 'assignee = currentUser()' }, search: 'login' });
      const p = params(fetch.calls[0].url);
      assert.equal(p.jql, 'project = "SHOP" AND (assignee = currentUser()) AND text ~ "login" ORDER BY updated DESC');
      assert.equal(p.fields, 'summary,status,labels,updated');
      assert.equal(p.maxResults, '50');
      assert.deepEqual(out, { tasks: [{ id: 'SHOP-1', title: 'Issue SHOP-1', url: 'https://acme.atlassian.net/browse/SHOP-1', state: 'open',
        labels: ['a', 'b'], updatedAt: '2026-09-01T00:00:00.000+0000' }], cursor: 'tok2' });
      await src.listTasks({ inputs: { project: 'SHOP' }, cursor: 'tok2' });
      assert.equal(params(fetch.calls[1].url).nextPageToken, 'tok2');
    } },
    { name: 'Cloud: last page → no cursor; done category → closed', run: async () => {
      const fetch = fakeFetch([{ match: /\/search\/jql/, reply: res(200, { issues: [issue('SHOP-2', { status: { name: 'Done', statusCategory: { key: 'done' } } })], isLast: true }) }]);
      const out = await createTaskSource(makeCtx(), { fetch }).listTasks({ inputs: {} });
      assert.equal(out.tasks[0].state, 'closed');
      assert.equal('cursor' in out, false);
    } },
    { name: 'Data Center: /search with startAt; cursor until total', run: async () => {
      const fetch = fakeFetch([{ match: /\/rest\/api\/2\/search\?/, reply: (url) => res(200, {
        issues: Array.from({ length: Number(params(url).startAt) === 0 ? 50 : 10 }, (_, i) => issue(`SHOP-${i + 1}`)), total: 60 }) }]);
      const src = createTaskSource(makeCtx(DC), { fetch });
      const first = await src.listTasks({ inputs: { project: 'SHOP' } });
      assert.equal(params(fetch.calls[0].url).startAt, '0');
      assert.equal(first.cursor, '50');
      const last = await src.listTasks({ inputs: { project: 'SHOP' }, cursor: '50' });
      assert.equal(params(fetch.calls[1].url).startAt, '50');
      assert.equal('cursor' in last, false);
    } },
    { name: 'a pasted key or URL → that one issue, whatever the filter; 404 → empty', run: async () => {
      const fetch = fakeFetch([{ match: /\/rest\/api\/2\/issue\/SHOP-12\?fields=/, reply: res(200, issue('SHOP-12')) }]);
      const src = createTaskSource(makeCtx(), { fetch });
      assert.deepEqual((await src.listTasks({ inputs: { project: 'OPS' }, search: 'shop-12' })).tasks.map((t) => t.id), ['SHOP-12']);
      assert.equal((await src.listTasks({ inputs: {}, search: 'https://acme.atlassian.net/browse/SHOP-12' })).tasks.length, 1);
      const gone = createTaskSource(makeCtx(), { fetch: fakeFetch([{ match: /./, reply: res(404, { errorMessages: ['Issue does not exist'] }) }]) });
      assert.deepEqual(await gone.listTasks({ inputs: {}, search: 'SHOP-12' }), { tasks: [] });
    } },
  ]);
});

// ── getTask ───────────────────────────────────────────────────────────────────
test('getTask: rendered description and comments as markdown; meta', async () => {
  const fetch = fakeFetch([{ match: /\/rest\/api\/2\/issue\/SHOP-12\?/, reply: res(200, {
    ...issue('SHOP-12', {
      issuetype: { name: 'Bug' }, project: { key: 'SHOP' }, priority: { name: 'High' }, description: 'Fix *it*',
      comment: { comments: [{ id: '10', author: { displayName: 'Bo' }, created: '2026-09-02T00:00:00.000+0000', body: 'ok' },
        { id: '11', author: { displayName: 'Cy' }, created: '2026-09-03T00:00:00.000+0000', body: 'raw *wiki*' }] },
    }),
    renderedFields: { description: '<p>Fix <b>it</b></p><pre>npm test</pre>', comment: { comments: [{ id: '10', body: '<p>ok <tt>x</tt></p>' }] } },
  }) }]);
  const t = await createTaskSource(makeCtx(), { fetch }).getTask('SHOP-12');
  const p = params(fetch.calls[0].url);
  assert.equal(p.expand, 'renderedFields');
  assert.match(p.fields, /description/);
  assert.match(p.fields, /comment/);
  assert.equal(t.id, 'SHOP-12');
  assert.equal(t.body, 'Fix **it**\n\n```\nnpm test\n```\n\n## Comments\n\n**Bo** (2026-09-02T00:00:00.000+0000):\nok `x`\n\n**Cy** (2026-09-03T00:00:00.000+0000):\nraw *wiki*');
  assert.deepEqual(t.meta, { key: 'SHOP-12', project: 'SHOP', type: 'Bug', status: 'In Progress', priority: 'High' });
  await assert.rejects(createTaskSource(makeCtx(), { fetch }).getTask('bad id'), (e) => e.kind === 'plugin');
});

// ── reportResult / capabilities ───────────────────────────────────────────────
test('reportResult: comment always; named transition only when completed and configured', async () => {
  const TRANSITIONS = { transitions: [{ id: '21', name: 'Start', to: { name: 'In Progress' } }, { id: '31', name: 'Resolve', to: { name: 'Done' } }] };
  const routes = (status = 'In Progress') => [
    { match: /\/issue\/SHOP-12\/comment$/, method: 'POST', reply: res(201, { id: '99' }) },
    { match: /\/issue\/SHOP-12\/transitions$/, method: 'POST', reply: res(204, null) },
    { match: /\/issue\/SHOP-12\/transitions$/, reply: res(200, TRANSITIONS) },
    { match: /\/issue\/SHOP-12\?fields=status$/, reply: res(200, issue('SHOP-12', { status: { name: status } })) },
  ];
  const result = { status: 'completed', summary: 'done', links: [{ title: 'Pull request', url: 'https://github.com/acme/shop/pull/5' }], inputs: { writeBack: 'yes' } };
  await checkRows([
    { name: 'no transition configured → comment only, links as wiki bullets', run: async () => {
      const fetch = fakeFetch(routes());
      await createTaskSource(makeCtx(), { fetch }).reportResult('SHOP-12', result);
      assert.deepEqual(fetch.calls.map((c) => c.method), ['POST']);
      assert.equal(fetch.calls[0].url, 'https://acme.atlassian.net/rest/api/2/issue/SHOP-12/comment');
      assert.deepEqual(fetch.calls[0].body, { body: 'done\n\n* [Pull request|https://github.com/acme/shop/pull/5]' });
    } },
    { name: 'configured by status name (to.name) → read status, list transitions, POST transition, THEN one comment saying so', run: async () => {
      const fetch = fakeFetch(routes());
      const out = await createTaskSource(makeCtx({ transitionOnComplete: 'done' }), { fetch }).reportResult('SHOP-12', result);
      assert.deepEqual(fetch.calls.map((c) => c.method), ['GET', 'GET', 'POST', 'POST']);
      assert.deepEqual(fetch.calls[2].body, { transition: { id: '31' } });
      assert.match(fetch.calls[3].url, /\/comment$/);
      assert.equal(fetch.calls[3].body.body, 'done\n\nMoved to Done.\n\n* [Pull request|https://github.com/acme/shop/pull/5]');
      assert.deepEqual(out, { commented: true, transitioned: true });
    } },
    { name: 'configured by transition name', run: async () => {
      const fetch = fakeFetch(routes());
      await createTaskSource(makeCtx({ transitionOnComplete: 'Resolve' }), { fetch }).reportResult('SHOP-12', result);
      assert.deepEqual(fetch.calls[2].body, { transition: { id: '31' } });
    } },
    { name: 'a failed transition POST throws before any comment (a retry posts once)', run: async () => {
      const fetch = fakeFetch([{ match: /\/transitions$/, method: 'POST', reply: res(400, { errorMessages: ['Field resolution is required'] }) }, ...routes()]);
      await assert.rejects(createTaskSource(makeCtx({ transitionOnComplete: 'Done' }), { fetch }).reportResult('SHOP-12', result), /resolution is required/);
      assert.equal(fetch.calls.some((c) => /\/comment$/.test(c.url)), false);
    } },
    { name: 'failed run → comment only', run: async () => {
      const fetch = fakeFetch(routes());
      await createTaskSource(makeCtx({ transitionOnComplete: 'Done' }), { fetch }).reportResult('SHOP-12', { ...result, status: 'failed' });
      assert.deepEqual(fetch.calls.map((c) => c.method), ['POST']);
    } },
    ...['started', 'pr-opened'].map((status) => ({ name: `${status} (a run event, #1456) → comment only, even when configured`, run: async () => {
      const fetch = fakeFetch(routes());
      await createTaskSource(makeCtx({ transitionOnComplete: 'Done' }), { fetch }).reportResult('SHOP-12', { ...result, status });
      assert.deepEqual(fetch.calls.map((c) => c.method), ['POST']);
      assert.match(fetch.calls[0].url, /\/comment$/);
    } })),
    { name: 'already in the target status → no transition calls', run: async () => {
      const fetch = fakeFetch(routes('Done'));
      await createTaskSource(makeCtx({ transitionOnComplete: 'Done' }), { fetch }).reportResult('SHOP-12', result);
      assert.deepEqual(fetch.calls.map((c) => c.method), ['GET', 'POST']);
      assert.match(fetch.calls[1].body.body, /Already in Done\./);
    } },
    { name: 'no matching transition → the comment says so on the ticket (and the log), no throw', run: async () => {
      logs.length = 0;
      const fetch = fakeFetch(routes());
      const out = await createTaskSource(makeCtx({ transitionOnComplete: 'Shipped' }), { fetch }).reportResult('SHOP-12', result);
      assert.deepEqual(out, { commented: true, transitioned: false });
      assert.deepEqual(fetch.calls.map((c) => c.method), ['GET', 'GET', 'POST']);
      assert.match(fetch.calls[2].body.body, /Could not move to "Shipped" from "In Progress" \(available: Start, Resolve\)\./);
      assert.ok(logs.some(([level, msg]) => level === 'warn' && /Shipped/.test(msg)));
    } },
    { name: 'write-back is opt-in: "no" or no writeBack pinned on the run → nothing posted', run: async () => {
      for (const inputs of [{ writeBack: 'no' }, {}, undefined]) {
        const fetch = fakeFetch(routes());
        await createTaskSource(makeCtx({ transitionOnComplete: 'Done' }), { fetch }).reportResult('SHOP-12', { ...result, inputs });
        assert.equal(fetch.calls.length, 0, JSON.stringify(inputs));
      }
    } },
    { name: 'a bad id throws kind plugin, no request', run: async () => {
      const fetch = fakeFetch(routes());
      await assert.rejects(createTaskSource(makeCtx(), { fetch }).reportResult('nope', result), (e) => e.kind === 'plugin' && /PROJ-123/.test(e.message));
      assert.equal(fetch.calls.length, 0);
    } },
    { name: 'capabilities follow the per-run writeBack input (absent = no)', run: () => {
      const src = createTaskSource(makeCtx(), { fetch: fakeFetch([]) });
      assert.equal(src.capabilities({ inputs: { writeBack: 'no' } }).writeBack, false);
      assert.equal(src.capabilities({ inputs: { writeBack: 'yes' } }).writeBack, true);
      assert.equal(src.capabilities({ inputs: {} }).writeBack, false);
      assert.equal(src.capabilities().writeBack, false);
    } },
  ]);
});

// ── markup ────────────────────────────────────────────────────────────────────
test('markdownToWiki, wikiLink, htmlToMarkdown', async () => {
  await checkRows([
    { name: 'the host summary becomes wiki markup; [brackets] stay text', run: () => {
      const md = ['### Worca CC run `r-1` — completed', '', '**Fix it**', '', '- Diffstat: 2 changed, +3 / -1', '- Branch: `worca/x`', '',
        'Key things to check:', '- [major] Null check (`src/a.mjs`)', '1. first'].join('\n');
      assert.equal(markdownToWiki(md), ['h3. Worca CC run {{r-1}} — completed', '', '*Fix it*', '', '* Diffstat: 2 changed, +3 / -1',
        '* Branch: {{worca/x}}', '', 'Key things to check:', '* \\[major\\] Null check ({{src/a.mjs}})', '# first'].join('\n'));
    } },
    { name: 'wikiLink: http(s) only; | and ] cannot break out', run: () => {
      assert.equal(wikiLink('PR', 'https://x.test/a'), '[PR|https://x.test/a]');
      assert.equal(wikiLink('a|b]', 'https://x.test/a|b'), '[a b|https://x.test/a%7Cb]');
      assert.equal(wikiLink('evil', 'javascript:alert(1)'), 'evil');
    } },
    { name: 'htmlToMarkdown: links, entities, unsafe hrefs dropped', run: () => {
      assert.equal(htmlToMarkdown('<p>See <a href="https://x.test/?a=1&amp;b=2" class="external-link">docs</a> &amp; <a href="javascript:x">no</a></p>'),
        'See [docs](https://x.test/?a=1&b=2) & no');
    } },
  ]);
});

// ── Import and export links v2: linkKey, exportFields (plans/…-v2.md §3.1) ─────
const BOTH = ['cloud', 'datacenter'];
const SITES = { cloud: { baseUrl: 'https://acme.atlassian.net', email: 'ann@acme.test' }, datacenter: { baseUrl: 'https://jira.acme.test/jira/', email: '' } };

test('linkKey: the key of a /browse/KEY or selectedIssue=KEY link on the connection\'s own site, with its context path', async () => {
  for (const deployment of BOTH) {
    const cfg = SITES[deployment];
    const src = createTaskSource(makeCtx(cfg), { fetch: fakeFetch([]) });
    const root = cfg.baseUrl.replace(/\/+$/, '');
    assert.deepEqual(await src.linkKey({ url: `${root}/browse/shop-12` }), { key: 'SHOP-12' }, deployment);
    assert.deepEqual(await src.linkKey({ url: `${root}/secure/RapidBoard.jspa?rapidView=3&selectedIssue=OPS-7` }), { key: 'OPS-7' });
    assert.deepEqual(await src.linkKey({ url: `  ${root}/browse/SHOP-12?focusedCommentId=5#c  ` }), { key: 'SHOP-12' });
  }
});

test('linkKey: another host, another port, a path outside the context path, a bare key and garbage are null; it never throws', async () => {
  for (const deployment of BOTH) {
    const cfg = SITES[deployment];
    const fetch = fakeFetch([]);
    const src = createTaskSource(makeCtx(cfg), { fetch });
    const root = cfg.baseUrl.replace(/\/+$/, '');
    const other = (patch) => { const u = new URL(root); Object.assign(u, patch); return `${u.origin}${u.pathname.replace(/\/$/, '')}/browse/SHOP-12`; };
    for (const url of [other({ hostname: 'evil.test' }), other({ port: '8443' }), other({ protocol: 'http:' }),
      `${root}/browse/no-key`, 'SHOP-12', 'not a url', '', undefined, null, 42, 'http://', '//acme.atlassian.net/browse/SHOP-12']) {
      assert.equal(await src.linkKey({ url }), null, `${deployment}: ${String(url)}`);
    }
    assert.equal(await src.linkKey(), null);
    assert.equal(fetch.calls.length, 0, 'offline');
  }
  // a site with a context path: a path outside it, or one that only starts with the same letters, is another site
  const dc = createTaskSource(makeCtx(SITES.datacenter), { fetch: fakeFetch([]) });
  for (const url of ['https://jira.acme.test/jira2/browse/SHOP-12', 'https://jira.acme.test/elsewhere/browse/SHOP-12', 'https://jira.acme.test/browse/SHOP-12']) {
    assert.equal(await dc.linkKey({ url }), null, url);
  }
});

// exportFields against the fake Jira over real HTTP
const fakes = [];
after(async () => { for (const j of fakes) await j.close(); });
async function fakeSite(o = {}) {
  const jira = await startFakeJira(o);
  fakes.push(jira);
  const cloud = (o.deployment || 'cloud') === 'cloud';
  const map = new Map();
  const ctx = { apiVersion: 5, profile: 'acme', log: () => {}, config: { baseUrl: jira.base, email: cloud ? 'ann@acme.test' : '', token: 'tok' },
    state: { map, get: async (k) => map.get(k) ?? null, set: async (k, v) => { map.set(k, v); } } };
  return { jira, src: createTaskSource(ctx) };
}
const SEEDED = (over = {}) => ({ key: 'SHOP-124', project: 'SHOP', projectName: 'Shop web', summary: 'Partial cancel', description: 'x', rendered: '<p>x</p>',
  type: { id: '10001', name: 'Story' }, status: 'To Do', priority: { id: '3', name: 'Medium' }, updated: '2026-10-25T12:00:00.000+0000', comments: [], attachments: [],
  custom: { customfield_10070: { name: 'Acceptance Criteria', value: '* a' }, customfield_10080: { name: 'Sprint goal', value: 'g' },
    environment: { name: 'Environment', value: 'prod' } }, ...over });
const ENV = { fieldId: 'environment', name: 'Environment', required: false, schema: { type: 'string', system: 'environment' } };

test('exportFields({key}): the text fields editmeta lists, never summary, with kinds; the project and issue type; a missing ticket is gone', async () => {
  for (const deployment of BOTH) {
    const { src } = await fakeSite({ deployment, createFields: [ENV], seed: [SEEDED()] });
    const r = await src.exportFields({ key: 'shop-124' });
    assert.deepEqual(r.targets, [{ id: 'description', name: 'Description', kind: 'text' }, { id: 'customfield_10070', name: 'Acceptance Criteria', kind: 'text' },
      { id: 'customfield_10080', name: 'Sprint goal', kind: 'line' }, { id: 'environment', name: 'Environment', kind: 'text' }], deployment);
    assert.deepEqual([r.projectKey, r.issueType], ['SHOP', '10001']);
    assert.equal(r.names.summary, 'Summary');
    assert.equal(r.names.priority, 'Priority');
    assert.deepEqual(await src.exportFields({ key: 'SHOP-999' }), { gone: true }, deployment);
  }
});

test('exportFields({key}): a field added to the site is a target with no code change; a field editmeta leaves out is not', async () => {
  const extra = { fieldId: 'customfield_10300', name: 'Release notes', required: false, schema: { type: 'string', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:textarea' } };
  const { src } = await fakeSite({ createFields: [extra], seed: [SEEDED({ custom: { customfield_10300: { name: 'Release notes', value: 'n' },
    customfield_10080: { name: 'Sprint goal', value: 'g', editable: false } } })] });
  assert.deepEqual((await src.exportFields({ key: 'SHOP-124' })).targets.map((t) => t.id), ['description', 'customfield_10300']);
});

test('exportFields({project, issueType}): text targets, the required fields with kinds, allowed values and defaults, names and the project link', async () => {
  const text = (id, name, custom) => ({ fieldId: id, name, required: true, schema: { type: 'string', custom: `com.atlassian.jira.plugin.system.customfieldtypes:${custom}` } });
  for (const deployment of BOTH) {
    const { jira, src } = await fakeSite({ deployment, richFields: true,
      createFields: [text('customfield_10300', 'Reason', 'textfield'),
        { fieldId: 'customfield_10301', name: 'Effort', required: true, schema: { type: 'number', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:float' } },
        { fieldId: 'customfield_10302', name: 'Needed by', required: true, schema: { type: 'date', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:datepicker' } },
        { fieldId: 'customfield_10303', name: 'Reporter team', required: true, schema: { type: 'user', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:userpicker' } }],
      requiredFields: [{ id: 'customfield_10200', name: 'Severity', allowedValues: [{ id: '1', value: 'Low' }, { id: '2', value: 'High' }], defaultValue: { id: '2', value: 'High' } },
        { id: 'customfield_10201', name: 'Areas', schema: { type: 'array', items: 'option', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:multiselect' },
          allowedValues: [{ id: '5', value: 'UI' }, { id: '6', value: 'API' }], defaultValue: [{ id: '5', value: 'UI' }] }] });
    const r = await src.exportFields({ project: 'SHOP', issueType: '10001' });
    assert.deepEqual(r.targets.map((t) => [t.id, t.kind]), [['customfield_10070', 'text'], ['customfield_10080', 'line'], ['customfield_10105', 'text'], ['customfield_10300', 'line']], deployment);
    assert.deepEqual(r.required, [
      { id: 'customfield_10300', name: 'Reason', kind: 'text' },
      { id: 'customfield_10301', name: 'Effort', kind: 'number' },
      { id: 'customfield_10302', name: 'Needed by', kind: 'date' },
      { id: 'customfield_10303', name: 'Reporter team', kind: 'other' },
      { id: 'customfield_10200', name: 'Severity', kind: 'list', allowed: [{ value: '1', label: 'Low' }, { value: '2', label: 'High' }], default: '2' },
      { id: 'customfield_10201', name: 'Areas', kind: 'list', multi: true, allowed: [{ value: '5', label: 'UI' }, { value: '6', label: 'API' }], default: ['5'] }]);
    assert.equal(r.names.customfield_10300, 'Reason');
    assert.equal(r.projectUrl, `${jira.base}/browse/SHOP`);
    assert.ok(!r.targets.some((t) => t.id === 'summary'));
  }
});

test('exportFields: exactly one of key or project and issueType; anything else is a plugin error in plain words', async () => {
  const { src } = await fakeSite({});
  for (const args of [{}, { key: 'SHOP-1', project: 'SHOP', issueType: '10001' }, { project: 'SHOP' }, { issueType: '10001' }, { key: 'SHOP-1', project: 'SHOP' }]) {
    await assert.rejects(src.exportFields(args), (e) => e.kind === 'plugin' && /either a ticket key or a project and an issue type/.test(e.message), JSON.stringify(args));
  }
});

// ── Review fixes: M7 (no person in a default), M3 (the screen's other fields), M7/m7 (a project key is never a path) ──

test('exportFields: a required field\'s default is a text or a number; a person is reduced to a name, never an account id or an email; a string list stays strings', async () => {
  const { src } = await fakeSite({ requiredFields: [
    { id: 'customfield_10400', name: 'Owner', schema: { type: 'user', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:userpicker' },
      defaultValue: { accountId: '5b10ac8d82e05b22cc7d4ef5', emailAddress: 'ann@acme.test', displayName: 'Ann Lee' } },
    { id: 'customfield_10401', name: 'Keys', schema: { type: 'array', items: 'string' }, defaultValue: ['a', 'b'] },
    { id: 'customfield_10402', name: 'Areas', schema: { type: 'array', items: 'option' }, allowedValues: [{ id: '5', value: 'UI' }, { id: '6', value: 'API' }], defaultValue: ['5', { id: '6', value: 'API' }] },
    { id: 'customfield_10403', name: 'Opaque', schema: { type: 'user' }, defaultValue: { accountId: 'abc', emailAddress: 'x@y.test' } }] });
  const r = await src.exportFields({ project: 'SHOP', issueType: '10001' });
  const by = Object.fromEntries(r.required.map((x) => [x.id, x]));
  assert.equal(by.customfield_10400.default, 'Ann Lee');
  assert.deepEqual(by.customfield_10401.default, ['a', 'b']);
  assert.deepEqual(by.customfield_10402.default, ['5', '6']);
  assert.equal('default' in by.customfield_10403, false, 'a shape with no name is no default');
  assert.equal(/ann@acme|5b10ac8d|accountId/.test(JSON.stringify(r)), false, 'nothing of the person left the connector');
});

test('exportFields: `fields` lists every other field of the screen with its kind and allowed values (the first 100), never a default and never what Worca fills itself', async () => {
  const many = Array.from({ length: 120 }, (_, i) => ({ id: String(i), value: `v${i}` }));
  const { src } = await fakeSite({ richFields: true, createFields: [
    { fieldId: 'components', name: 'Components', required: false, schema: { type: 'array', items: 'component' }, allowedValues: many, hasDefaultValue: true, defaultValue: [{ id: '1' }] },
    { fieldId: 'customfield_10500', name: 'Points', required: false, schema: { type: 'number', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:float' } }] });
  const r = await src.exportFields({ project: 'SHOP', issueType: '10001' });
  const by = Object.fromEntries(r.fields.map((x) => [x.id, x]));
  assert.deepEqual([by.customfield_10500.kind, by.components.kind, by.components.multi, by.components.allowed.length, by.components.allowedCut], ['number', 'list', true, 100, true]);
  assert.equal(r.fields.some((x) => 'default' in x), false);
  assert.equal(r.fields.some((x) => ['project', 'issuetype', 'summary', 'description', 'labels'].includes(x.id)), false);
});

test('exportFields: a project key that is a path is refused in its own words, and the project link is encoded', async () => {
  const { src } = await fakeSite({});
  await assert.rejects(src.exportFields({ project: '../x', issueType: '10001' }), (e) => e.kind === 'plugin' && /project key cannot be a path/.test(e.message));
});
