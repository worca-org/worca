// test/jira-source-import.test.mjs — jira-source's import ops against a fake Jira over real HTTP (plans/requirements-a61-design.md §5, D4,
// D7, D8, D15, D16): Cloud and Data Center, the project list, search by words and by a pasted key or link, 20 a page, the ticket with
// its description as Markdown, the criteria field, comments past the embedded page, restricted and app comments, names only.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import createTaskSource, { fingerprintOf } from '../plugins/jira-source/connector/index.mjs';
import { htmlToMarkdown, plainWiki } from '../plugins/jira-source/connector/markup.mjs';
import { startFakeJira, RICH_CUSTOM } from './helpers/fake-jira.mjs';

const open = [];
after(async () => { for (const j of open) await j.close(); });
async function site(o = {}, deps = {}) {
  const jira = await startFakeJira(o);
  open.push(jira);
  const cloud = (o.deployment || 'cloud') === 'cloud';
  const map = new Map();
  const ctx = { apiVersion: 5, profile: 'acme', log: () => {}, config: { baseUrl: jira.base, email: cloud ? 'ann@acme.test' : '', token: 'tok', transitionOnComplete: 'Done' },
    state: { map, get: async (k) => map.get(k) ?? null, set: async (k, v) => { map.set(k, v); } } };
  return { jira, src: createTaskSource(ctx, deps) };
}
const BOTH = ['cloud', 'datacenter'];
const person = (name, id) => ({ displayName: name, accountId: id, accountType: 'atlassian', active: true, name: name.toLowerCase().replace(' ', '.'),
  emailAddress: `${name.toLowerCase().replace(' ', '.')}@example.test`, avatarUrls: { '48x48': 'https://avatars.test/x.png' } });
const ISSUE = (over = {}) => ({
  key: 'SHOP-124', project: 'SHOP', projectName: 'Shop web', summary: 'Partial cancel for multi-item orders',
  description: 'When an order has several items...\n\nh2. Acceptance criteria\n* Unpicked items can be cancelled.',
  rendered: '<p>When an order has several items, customers cannot cancel the rest.</p>'
    + '<p><span class="image-wrap"><img src="/rest/api/2/attachment/content/10041" alt="packing-slip.png" /></span></p>'
    + '<table class="confluenceTable"><tbody><tr><th>Item</th><th>State</th></tr><tr><td>Mug</td><td>Shipped</td></tr></tbody></table>'
    + '<p>Ask <a href="https://acme.test/secure/ViewProfile.jspa?accountId=5b10ac8d82e05b22cc7d4ef5" class="user-hover">Ann Example</a>.</p>'
    + '<h2>Acceptance criteria</h2><ul><li>Unpicked items can be cancelled.</li></ul>',
  type: { id: '10001', name: 'Story' }, status: 'In progress', priority: { id: '3', name: 'Medium' }, updated: '2026-10-25T12:00:00.000+0000',
  comments: [
    { id: '1', author: person('Ann Example', 'acc-ann'), created: '2026-10-21T12:00:00.000+0000', body: 'Picked per parcel.', rendered: '<p>Picked per parcel.</p>' },
    { id: '2', author: { displayName: 'Jira Automation', accountType: 'app', active: true }, created: '2026-10-23T12:00:00.000+0000', body: 'Status changed.',
      rendered: '<p>Status changed.</p>' },
    { id: '3', author: person('Bo Example', 'acc-bo'), created: '2026-10-24T12:00:00.000+0000', body: 'Internal.', rendered: '<p>Internal.</p>',
      visibility: { type: 'group', value: 'jira-staff' } },
    { id: '4', author: { displayName: 'Release Bot', active: false, name: 'releasebot' }, created: '2026-10-25T12:00:00.000+0000', body: 'Built.', rendered: '<p>Built.</p>' },
  ],
  attachments: [{ id: '10041', filename: 'packing-slip.png', mimeType: 'image/png', size: 12, created: '2026-10-21T09:00:00.000+0000' }],
  custom: { customfield_10070: { name: 'Acceptance Criteria', value: '* From the field\n* Second', rendered: '<ul><li>From the field</li><li>Second</li></ul>' } },
  ...over,
});
const OTHERS = [
  ISSUE({ key: 'SHOP-123', summary: 'Cancel an order before it ships', updated: '2026-10-26T12:00:00.000+0000', custom: {} }),
  ISSUE({ key: 'OPS-7', project: 'OPS', projectName: 'Operations', summary: 'Cancel a pick run', updated: '2026-10-20T12:00:00.000+0000', custom: {} }),
];

test("capabilities: import and export are on; write-back still follows the run's input", async () => {
  const { src } = await site();
  assert.deepEqual(src.capabilities({ inputs: { writeBack: 'yes' } }), { writeBack: true, incrementalSync: false, export: true, import: true, ticketUpdates: true });
});

test('importOptions: the projects as "SHOP — Shop web" on Cloud and Data Center', async () => {
  for (const deployment of BOTH) {
    const { src } = await site({ deployment });
    assert.deepEqual(await src.importOptions({}), { projects: [{ value: 'SHOP', label: 'SHOP: Shop web' }, { value: 'OPS', label: 'OPS: Operations' }] }, deployment);
  }
});

test('searchTickets: no words lists the project newest first; words search its text; Cloud at /search/jql, Data Center at /search; never a saved filter', async () => {
  for (const deployment of BOTH) {
    const { jira, src } = await site({ deployment, seed: [ISSUE(), ...OTHERS] });
    const recent = await src.searchTickets({ project: 'SHOP' });
    assert.deepEqual(recent.tickets.map((t) => t.key), ['SHOP-123', 'SHOP-124'], deployment);
    assert.deepEqual(recent.tickets[1], { key: 'SHOP-124', title: 'Partial cancel for multi-item orders', url: `${jira.base}/browse/SHOP-124`, type: 'Story',
      status: 'In progress', updatedAt: '2026-10-25T12:00:00.000+0000' });
    assert.deepEqual((await src.searchTickets({ project: 'SHOP', search: 'partial' })).tickets.map((t) => t.key), ['SHOP-124']);
    const q = jira.requests.filter((r) => /\/search/.test(r.path));
    assert.equal(q[0].path, deployment === 'cloud' ? '/rest/api/2/search/jql' : '/rest/api/2/search');
    assert.equal(q[0].query.fields, 'summary,status,issuetype,updated');
    assert.equal(q[0].query.maxResults, '20');
    assert.ok(q.every((r) => !/assignee|currentUser/.test(r.query.jql)), 'the import never uses the JQL filter input');
  }
});

test('searchTickets: a pasted key or link finds the ticket in any project; one that is not there is no result (Data Center 403 too)', async () => {
  for (const deployment of BOTH) {
    const { src } = await site({ deployment, seed: [ISSUE(), ...OTHERS], forbid: ['SHOP-5'] });
    assert.deepEqual((await src.searchTickets({ project: 'SHOP', search: 'ops-7' })).tickets.map((t) => t.key), ['OPS-7'], deployment);
    assert.deepEqual((await src.searchTickets({ search: 'https://acme.test/browse/SHOP-123' })).tickets.map((t) => t.key), ['SHOP-123']);
    assert.deepEqual((await src.searchTickets({ search: 'SHOP-999' })).tickets, []);
    if (deployment === 'datacenter') assert.deepEqual((await src.searchTickets({ search: 'SHOP-5' })).tickets, []);
  }
});

test("searchTickets: 20 a page; the cursor is Cloud's nextPageToken or Data Center's startAt", async () => {
  const many = Array.from({ length: 25 }, (_, i) => ISSUE({ key: `SHOP-${200 + i}`, summary: `Ticket ${i}`,
    updated: `2026-10-${String(1 + i).padStart(2, '0')}T12:00:00.000+0000`, custom: {} }));
  for (const deployment of BOTH) {
    const { src } = await site({ deployment, seed: many });
    const first = await src.searchTickets({ project: 'SHOP' });
    assert.equal(first.tickets.length, 20, deployment);
    assert.ok(first.cursor, deployment);
    const next = await src.searchTickets({ project: 'SHOP', cursor: first.cursor });
    assert.equal(next.tickets.length, 5, deployment);
    assert.equal(next.cursor, undefined, deployment);
  }
});

test('importTicket: the description as Markdown; criteria from the field the setup named; comments with names only; attachments; meta; fingerprint', async () => {
  for (const deployment of BOTH) {
    const { jira, src } = await site({ deployment, seed: [ISSUE()] });
    const t = await src.importTicket({ key: 'shop-124', criteriaField: 'customfield_10070' });
    assert.equal(t.key, 'SHOP-124', deployment);
    assert.equal(t.url, `${jira.base}/browse/SHOP-124`);
    assert.equal(t.description, 'When an order has several items, customers cannot cancel the rest.\n\n(image: packing-slip.png)\n\n| Item | State |\n| Mug | Shipped |\n\n'
      + 'Ask Ann Example.\n\n## Acceptance criteria\n\n- Unpicked items can be cancelled.');
    assert.deepEqual(t.criteria, { field: { id: 'customfield_10070', name: 'Acceptance Criteria' }, items: ['From the field', 'Second'] });
    assert.deepEqual(t.comments.map((c) => [c.id, c.author, c.authorKind, c.body]),
      [['1', 'Ann Example', 'person', 'Picked per parcel.'], ['2', 'Jira Automation', 'app', 'Status changed.'], ['4', 'Release Bot', 'app', 'Built.']]);
    assert.deepEqual([t.commentsTotal, t.restrictedComments], [4, 1]);
    assert.deepEqual(t.attachments, [{ id: '10041', name: 'packing-slip.png', mime: 'image/png', bytes: 12, created: '2026-10-21T09:00:00.000+0000' }]);
    assert.deepEqual(t.meta, { project: 'SHOP', projectName: 'Shop web', type: { id: '10001', name: 'Story' }, status: 'In progress', priority: { id: '3', name: 'Medium' } });
    assert.equal(t.fingerprint, fingerprintOf(ISSUE().description));
    const json = JSON.stringify(t);
    for (const secret of ['acc-ann', 'acc-bo', '@example.test', 'avatars.test', '5b10ac8d82e05b22cc7d4ef5', 'tok"']) assert.ok(!json.includes(secret), `${deployment}: no ${secret}`);
    const read = jira.requests.find((r) => r.path === '/rest/api/2/issue/SHOP-124');
    assert.equal(read.query.fields, '*all');
    assert.equal(read.query.expand, 'renderedFields,names,editmeta');
    assert.deepEqual([t.fields, t.fieldsMore], [[], 0], 'the criteria field is never offered as an extra one');
    assert.ok(t.knownFields.includes('customfield_10070') && t.knownFields.includes('summary'), 'every id in names');
  }
});

test("importTicket: the export setup's criteria field is read when given; without any criteria field, criteria are null", async () => {
  const { jira, src } = await site({ seed: [ISSUE({ custom: { customfield_10071: { name: 'Definition of Done', value: '* Done when shipped',
    rendered: '<ul><li>Done when shipped</li></ul>' } } })] });
  const t = await src.importTicket({ key: 'SHOP-124', criteriaField: 'customfield_10071' });
  assert.deepEqual(t.criteria, { field: { id: 'customfield_10071', name: 'Definition of Done' }, items: ['Done when shipped'] });
  assert.ok(!jira.requests.some((r) => r.path === '/rest/api/2/field'), 'a named field needs no field list');
  const bare = await site({ seed: [ISSUE({ custom: {} })] });
  assert.equal((await bare.src.importTicket({ key: 'SHOP-124' })).criteria, null);
  for (const deployment of BOTH) {
    const named = await site({ deployment, seed: [ISSUE()] });
    const t = await named.src.importTicket({ key: 'SHOP-124' });
    assert.equal(t.criteria, null, `${deployment}: a field named "Acceptance Criteria" is not picked by its name`);
    assert.deepEqual(t.fields.map((x) => x.id), ['customfield_10070'], 'it is just another field a person may bring in');
  }
});

test('importTicket: comments past the embedded page are read newest 50 first and answered oldest first', async () => {
  const comments = Array.from({ length: 60 }, (_, i) => ({ id: String(i + 1), author: person('Cy Example', 'acc-cy'),
    created: `2026-09-${String(1 + (i % 28)).padStart(2, '0')}T12:00:00.000+0000`, body: `Comment ${i + 1}`, rendered: `<p>Comment ${i + 1}</p>` }));
  for (const deployment of BOTH) {
    const { jira, src } = await site({ deployment, seed: [ISSUE({ comments, embedded: 5 })] });
    const t = await src.importTicket({ key: 'SHOP-124' });
    assert.equal(t.comments.length, 50, deployment);
    assert.deepEqual([t.comments[0].id, t.comments.at(-1).id, t.commentsTotal], ['11', '60', 60]);
    const page = jira.requests.find((r) => r.path === '/rest/api/2/issue/SHOP-124/comment');
    assert.deepEqual([page.query.orderBy, page.query.maxResults, page.query.expand], ['-created', '50', 'renderedBody']);
  }
});

test('importTicket (D8, D15): a site that renders nothing gives the wiki text as plain text; a mention is "someone", never its account id', async () => {
  for (const deployment of BOTH) {
    const wiki = ISSUE({ rendered: null, custom: {},
      description: 'Ask [~accountid:acc-ann] or [~bo.example]; see [the flow|https://docs.acme.test/flow] and [Cy|~accountid:acc-cy].',
      comments: [{ id: '1', author: person('Ann Example', 'acc-ann'), created: '2026-10-21T12:00:00.000+0000', body: 'Thanks [~accountid:acc-ann], done.' }] });
    const { src } = await site({ deployment, seed: [wiki] });
    const t = await src.importTicket({ key: 'SHOP-124' });
    assert.equal(t.description, 'Ask someone or someone; see the flow (https://docs.acme.test/flow) and Cy.', deployment);
    assert.equal(t.comments[0].body, 'Thanks someone, done.', 'a comment without renderedBody falls back to its wiki text');
    const json = JSON.stringify(t);
    for (const secret of ['acc-ann', 'acc-cy', 'bo.example']) assert.ok(!json.includes(secret), `${deployment}: no ${secret}`);
  }
});

test("importTicket: a missing ticket is gone on both; Data Center's 403 is gone too; a Cloud 403 throws Jira's words, never a status or path", async () => {
  for (const deployment of BOTH) {
    const { src } = await site({ deployment, seed: [ISSUE()] });
    assert.deepEqual(await src.importTicket({ key: 'SHOP-999' }), { gone: true }, deployment);
  }
  const dc = await site({ deployment: 'datacenter', seed: [ISSUE()], forbid: ['SHOP-124'] });
  assert.deepEqual(await dc.src.importTicket({ key: 'SHOP-124' }), { gone: true });
  const cloud = await site({ deployment: 'cloud', seed: [ISSUE()], forbid: ['SHOP-124'] });
  await assert.rejects(cloud.src.importTicket({ key: 'SHOP-124' }), (e) => e.kind === 'plugin' && /^Jira refused the request: /.test(e.message) && !/403|\/rest\//.test(e.message));
});

test('htmlToMarkdown (§5): a picture by its alt text, table rows as "| a | b |", people by name only, other links kept', () => {
  assert.equal(htmlToMarkdown('<p><span class="image-wrap"><img src="/rest/api/2/attachment/content/10041" alt="packing-slip.png" /></span></p>'), '(image: packing-slip.png)');
  assert.equal(htmlToMarkdown('<p>Before<img src="x.png"></p>'), 'Before');
  assert.equal(htmlToMarkdown('<table><tbody><tr><th>Item</th><th>State</th></tr><tr><td>Mug</td><td><b>Shipped</b></td></tr></tbody></table>'),
    '| Item | State |\n| Mug | Shipped |');
  assert.equal(htmlToMarkdown('<p>Ask <a href="https://acme.test/secure/ViewProfile.jspa?accountId=5b10" class="user-hover">Ann Example</a>, '
    + '<a href="/jira/people/5b11">Bo Example</a> or <a href="https://acme.test/people/5b12">Cy Example</a>.</p>'), 'Ask Ann Example, Bo Example or Cy Example.');
  assert.equal(htmlToMarkdown('<p>See <a href="https://docs.acme.test/refunds">refunds</a>.</p>'), 'See [refunds](https://docs.acme.test/refunds).');
  // a nested list keeps each item apart (review fix 3)
  assert.equal(htmlToMarkdown('<ul><li>A<ul><li>B</li><li>C</li></ul></li><li>D</li></ul>'), '- A\n  - B\n  - C\n- D');
  assert.equal(htmlToMarkdown('<p>Steps</p><ol><li>One</li><li>Two</li></ol><p>After</p>'), 'Steps\n\n- One\n- Two\n\nAfter');
});

// ---- Fix round 1 (Task 4 review) ----

test('importTicket: a criteria field Jira did not render is read through plainWiki: mentions are "someone", never an account id or username', async () => {
  for (const deployment of BOTH) {
    const { src } = await site({ deployment, seed: [ISSUE({ custom: { customfield_10070: { name: 'Acceptance Criteria', rendered: null,
      value: '* Ask [~accountid:acc-ann] first\n* Check with [Bo|~accountid:acc-bo]\n* Ping [~cy.example]' } } })] });
    const t = await src.importTicket({ key: 'SHOP-124', criteriaField: 'customfield_10070' });
    assert.deepEqual(t.criteria.items, ['Ask someone first', 'Check with Bo', 'Ping someone'], deployment);
    const json = JSON.stringify(t);
    for (const secret of ['acc-ann', 'acc-bo', 'cy.example', 'accountid']) assert.ok(!json.includes(secret), `${deployment}: no ${secret}`);
  }
});

test('importTicket: a nested criteria list gives one item per list item', async () => {
  const { src } = await site({ seed: [ISSUE({ custom: { customfield_10070: { name: 'Acceptance Criteria', value: '* A\n** B\n** C\n* D',
    rendered: '<ul><li>A<ul><li>B</li><li>C</li></ul></li><li>D</li></ul>' } } })] });
  assert.deepEqual((await src.importTicket({ key: 'SHOP-124', criteriaField: 'customfield_10070' })).criteria.items, ['A', 'B', 'C', 'D']);
});

test('searchTickets: all projects with no words lists the recently updated tickets (Cloud bounds the JQL, as Jira Cloud requires)', async () => {
  for (const deployment of BOTH) {
    const { jira, src } = await site({ deployment, seed: [ISSUE(), ...OTHERS] });
    assert.deepEqual((await src.searchTickets({})).tickets.map((t) => t.key), ['SHOP-123', 'SHOP-124', 'OPS-7'], deployment);
    const jql = jira.requests.filter((r) => /\/search/.test(r.path)).at(-1).query.jql;
    if (deployment === 'cloud') assert.equal(jql, '(updated >= -365d) ORDER BY updated DESC');
    else assert.equal(jql, 'ORDER BY updated DESC');
    // a project or words bound it already: no extra clause
    await src.searchTickets({ project: 'SHOP' });
    assert.equal(jira.requests.filter((r) => /\/search/.test(r.path)).at(-1).query.jql, 'project = "SHOP" ORDER BY updated DESC', deployment);
  }
});

test('listTasks (the shared search, review of #1041): no project and no filter is bounded on Cloud as searchTickets is, keeping a filter\'s own ORDER BY; a project or filter is sent as before', async () => {
  const lastJql = (jira) => jira.requests.filter((r) => /\/search/.test(r.path)).at(-1).query.jql;
  for (const deployment of BOTH) {
    const { jira, src } = await site({ deployment, seed: [ISSUE(), ...OTHERS] });
    assert.deepEqual((await src.listTasks({ inputs: {} })).tasks.map((t) => t.id), ['SHOP-123', 'SHOP-124', 'OPS-7'], deployment);
    assert.equal(lastJql(jira), deployment === 'cloud' ? '(updated >= -365d) ORDER BY updated DESC' : 'ORDER BY updated DESC', deployment);
    await src.listTasks({ inputs: { jql: 'ORDER BY created ASC' } });
    assert.equal(lastJql(jira), deployment === 'cloud' ? '(updated >= -365d) ORDER BY created ASC' : 'ORDER BY created ASC', deployment);
    await src.listTasks({ inputs: { project: 'SHOP', jql: 'assignee = currentUser()' } });
    assert.equal(lastJql(jira), 'project = "SHOP" AND (assignee = currentUser()) ORDER BY updated DESC', deployment);
  }
});

test('importTicket: a deactivated Cloud person is a person; an app is an app; a Data Center inactive non-email user is an app', async () => {
  const comments = [
    { id: '1', author: { ...person('Cy Example', 'acc-cy'), active: false }, created: '2026-10-21T12:00:00.000+0000', body: 'Gone now.', rendered: '<p>Gone now.</p>' },
    { id: '2', author: { displayName: 'Jira Automation', accountType: 'app', active: true }, created: '2026-10-22T12:00:00.000+0000', body: 'x', rendered: '<p>x</p>' },
    { id: '3', author: { displayName: 'Release Bot', active: false, name: 'releasebot' }, created: '2026-10-23T12:00:00.000+0000', body: 'y', rendered: '<p>y</p>' },
    { id: '4', author: { displayName: 'Bo Example', active: false, name: 'bo@example.test' }, created: '2026-10-24T12:00:00.000+0000', body: 'z', rendered: '<p>z</p>' },
  ];
  const { src } = await site({ seed: [ISSUE({ comments })] });
  assert.deepEqual((await src.importTicket({ key: 'SHOP-124' })).comments.map((c) => c.authorKind), ['person', 'app', 'app', 'person']);
});

test('plainWiki: a profile link is its text only; a link tip is dropped; other links keep their address', () => {
  assert.equal(plainWiki('Ask [Ann|https://acme.test/secure/ViewProfile.jspa?accountId=5b10] or [Bo|https://jira.acme.test/secure/ViewProfile.jspa?name=bo.example].'),
    'Ask Ann or Bo.');
  assert.equal(plainWiki('See [the flow|https://docs.acme.test/flow|Open the flow].'), 'See the flow (https://docs.acme.test/flow).');
  assert.equal(plainWiki('[|https://acme.test/secure/ViewProfile.jspa?accountId=5b10] said so'), 'someone said so');
});

test('importTicket (Data Center): a rendered mention links ViewProfile.jspa?name=…; only the name is kept, in the description and the comments', async () => {
  const mention = '<a href="https://jira.acme.test/secure/ViewProfile.jspa?name=bo.example" class="user-hover" rel="bo.example" id="user_bo.example">Bo Example</a>';
  const { src } = await site({ deployment: 'datacenter', seed: [ISSUE({ custom: {}, rendered: `<p>Ask ${mention}.</p>`,
    comments: [{ id: '1', author: person('Ann Example', 'acc-ann'), created: '2026-10-21T12:00:00.000+0000', body: 'Thanks [~bo.example].',
      rendered: `<p>Thanks ${mention}.</p>` }] })] });
  const t = await src.importTicket({ key: 'SHOP-124' });
  assert.equal(t.description, 'Ask Bo Example.');
  assert.equal(t.comments[0].body, 'Thanks Bo Example.');
  assert.ok(!JSON.stringify(t).includes('bo.example'));
});

// ---- Import and export links v2 (plans/…-v2.md §3.1, D6, D14) ----

const done = (over = {}) => ISSUE({ key: 'SHOP-130', summary: 'Retired cancel flow', status: 'Done', statusCategory: 'done', custom: {},
  updated: '2026-10-27T12:00:00.000+0000', ...over });
const lastJql = (jira) => jira.requests.filter((r) => /\/search/.test(r.path)).at(-1).query.jql;

test('searchTickets openOnly: open tickets with no words (unassigned ones too); words and a key or link reach a Done ticket', async () => {
  for (const deployment of BOTH) {
    const { jira, src } = await site({ deployment, seed: [ISSUE(), ...OTHERS, done()] });
    assert.deepEqual((await src.searchTickets({ project: 'SHOP', openOnly: true })).tickets.map((t) => t.key), ['SHOP-123', 'SHOP-124'], deployment);
    assert.equal(lastJql(jira), 'project = "SHOP" AND statusCategory != Done ORDER BY updated DESC');
    assert.ok(!/assignee/.test(lastJql(jira)), 'unassigned tickets are listed');
    assert.deepEqual((await src.searchTickets({ project: 'SHOP' })).tickets.map((t) => t.key), ['SHOP-130', 'SHOP-123', 'SHOP-124'], 'without openOnly: every status');
    assert.deepEqual((await src.searchTickets({ project: 'SHOP', search: 'retired', openOnly: true })).tickets.map((t) => t.key), ['SHOP-130']);
    assert.ok(!/statusCategory/.test(lastJql(jira)), 'typed words search every status');
    assert.deepEqual((await src.searchTickets({ search: 'shop-130', openOnly: true })).tickets.map((t) => t.key), ['SHOP-130']);
    assert.deepEqual((await src.searchTickets({ search: `${jira.base}/browse/SHOP-130`, openOnly: true })).tickets.map((t) => t.key), ['SHOP-130']);
  }
});

test('searchTickets openOnly: with no project Cloud keeps its recent window next to the open clause', async () => {
  for (const deployment of BOTH) {
    const { jira, src } = await site({ deployment, seed: [ISSUE(), ...OTHERS, done()] });
    assert.deepEqual((await src.searchTickets({ openOnly: true })).tickets.map((t) => t.key), ['SHOP-123', 'SHOP-124', 'OPS-7'], deployment);
    assert.equal(lastJql(jira), deployment === 'cloud' ? '(updated >= -365d) AND statusCategory != Done ORDER BY updated DESC'
      : 'statusCategory != Done ORDER BY updated DESC');
  }
});

const withFields = (custom) => ISSUE({ custom });
const ids = (t) => t.fields.map((f) => f.id);

test('importTicket fields: editmeta order; people by displayName only; leaves out the shown ids and what editmeta does not list; knownFields lists every id', async () => {
  for (const deployment of BOTH) {
    const { src } = await site({ deployment, richFields: true, seed: [withFields({ ...RICH_CUSTOM })] });
    const t = await src.importTicket({ key: 'SHOP-124' });
    assert.deepEqual(t.fields.map((f) => [f.id, f.name, f.text, f.cut]), [
      ['components', 'Components', 'Checkout, Payments', false], ['customfield_10100', 'Customer tier', 'Gold', false],
      ['customfield_10101', 'Story points', '5', false], ['customfield_10102', 'Product owner', 'Ann Lee', false],
      ['customfield_10103', 'Due on', '2026-12-31', false], ['customfield_10104', 'Regions', 'EU, US', false]], deployment);
    assert.equal(t.fieldsMore, 0);
    assert.ok(t.knownFields.includes('customfield_10105'), 'a field editmeta leaves out still exists');
    const json = JSON.stringify(t);
    for (const secret of ['5b10ac8d82e05b22cc7d4ef5', 'ann@acme.test']) assert.ok(!json.includes(secret), `${deployment}: no ${secret}`);
    for (const shown of ['summary', 'description', 'comment', 'attachment', 'issuetype', 'priority', 'status', 'project']) assert.ok(!ids(t).includes(shown), shown);
  }
});

test('importTicket fields: with no editmeta (no permission to edit) every readable field is offered, in names order', async () => {
  const { src } = await site({ richFields: true, seed: [ISSUE({ editmeta: false, custom: { ...RICH_CUSTOM } })] });
  const t = await src.importTicket({ key: 'SHOP-124' });
  assert.deepEqual(ids(t).slice(0, 7), ['components', 'customfield_10100', 'customfield_10101', 'customfield_10102', 'customfield_10103', 'customfield_10104', 'customfield_10105']);
  assert.equal(t.fields[6].text, 'Only the team sees this');
});

test('importTicket fields: a custom field added to the site appears with no code change; rendered HTML becomes Markdown; raw wiki loses its mentions', async () => {
  const { src } = await site({ seed: [withFields({
    customfield_10999: { name: 'Release train', value: 'R42' },
    customfield_10998: { name: 'Rollout', value: 'h2. x', rendered: '<p>Ship <b>slowly</b>.</p>' },
    customfield_10997: { name: 'Contact', value: 'Ask [~accountid:acc-ann] today', rendered: null },
    customfield_10996: { name: 'Empty one', value: null, rendered: '' } })] });
  const t = await src.importTicket({ key: 'SHOP-124' });
  assert.deepEqual(t.fields.map((f) => [f.id, f.name, f.text]), [['customfield_10999', 'Release train', 'R42'], ['customfield_10998', 'Rollout', 'Ship **slowly**.'],
    ['customfield_10997', 'Contact', 'Ask someone today']]);
  assert.ok(t.knownFields.includes('customfield_10996'), 'an empty field is known, not offered');
  assert.ok(!JSON.stringify(t).includes('acc-ann'));
});

test('importTicket fields: stops at 30 and says how many more; a text is sent up to 20,000 characters (the host redacts, then cuts at 4,000)', async () => {
  const many = Object.fromEntries(Array.from({ length: 35 }, (_, i) => [`customfield_${20000 + i}`, { name: `Extra ${i}`, value: `v${i}` }]));
  const long = await site({ seed: [withFields({ ...many, customfield_20100: { name: 'Long', value: 'x'.repeat(5000) } })] });
  const t = await long.src.importTicket({ key: 'SHOP-124' });
  assert.equal(t.fields.length, 30);
  assert.equal(t.fieldsMore, 6);
  const one = await site({ seed: [withFields({ customfield_20100: { name: 'Huge', value: 'x'.repeat(25_000) }, customfield_20101: { name: 'Exact', value: 'y'.repeat(20_000) },
    customfield_20102: { name: 'Mid', value: 'z'.repeat(5000) } })] });
  const [huge, exact, mid] = (await one.src.importTicket({ key: 'SHOP-124' })).fields;
  assert.deepEqual([huge.cut, huge.text.length], [true, 20_000]);
  assert.deepEqual([exact.cut, exact.text.length], [false, 20_000]);
  assert.deepEqual([mid.cut, mid.text.length], [false, 5000], 'the 4,000-character cut is the host\'s');
});

// ---- attachmentAccess (D14, I10) ----
const body = Buffer.from('0123456789abcdef');
const ATT = (id, over = {}) => ({ id, filename: `f${id}.txt`, mimeType: 'text/plain', size: body.length, created: '2026-10-21T09:00:00.000+0000', body, ...over });
const recordingFetch = (seen) => async (url, init) => { seen.push({ url: String(url), range: init?.headers?.range ?? null, auth: init?.headers?.authorization ?? null }); return globalThis.fetch(url, init); };

test('attachmentAccess: marks forbidden, gone and too large ones; the rest are ok', async () => {
  for (const deployment of BOTH) {
    const attachments = [ATT('1'), ATT('2', { metaStatus: 403 }), ATT('3', { metaStatus: 404 }), ATT('4', { contentStatus: 403 }), ATT('5', { contentStatus: 404 }),
      ATT('6', { size: 26 * 1024 * 1024 }), ATT('7', { contentStatus: 500 })];
    const { jira, src } = await site({ deployment, seed: [ISSUE({ attachments })] }, { allowHttpRedirect: true });
    const r = await src.attachmentAccess({ key: 'SHOP-124', ids: attachments.map((a) => a.id) });
    assert.deepEqual(r, { access: { 1: { ok: true }, 2: { ok: false, reason: 'forbidden' }, 3: { ok: false, reason: 'gone' }, 4: { ok: false, reason: 'forbidden' },
      5: { ok: false, reason: 'gone' }, 6: { ok: false, reason: 'tooLarge' }, 7: { ok: true } } }, deployment);
    assert.ok(!jira.requests.some((q) => /attachment\/content\/6$|secure\/attachment\/6\//.test(q.path)), 'a too-large file is not probed');
  }
});

test('attachmentAccess: one ranged request per attachment (bytes=0-0), the token never on another origin, only the first 30 probed', async () => {
  for (const deployment of BOTH) {
    const seen = [];
    const attachments = Array.from({ length: 33 }, (_, i) => ATT(String(100 + i)));
    const { jira, src } = await site({ deployment, seed: [ISSUE({ attachments })] }, { allowHttpRedirect: true, fetch: recordingFetch(seen) });
    const r = await src.attachmentAccess({ key: 'SHOP-124', ids: attachments.map((a) => a.id) });
    assert.equal(Object.keys(r.access).length, 30, 'only the first 30 are asked');
    assert.ok(Object.values(r.access).every((x) => x.ok === true));
    const probes = seen.filter((q) => q.range);
    assert.equal(probes.filter((q) => q.url.startsWith(jira.base)).length, 30, deployment);   // Cloud's signed address is asked once more for each
    assert.ok(probes.every((q) => q.range === 'bytes=0-0'));
    for (const m of jira.media.requests) assert.equal(m.auth, null, 'the signed address gets no token');
    for (const q of seen.filter((x) => !x.url.startsWith(jira.base))) assert.equal(q.auth, null, `${deployment}: no token to ${q.url}`);
  }
});

test('attachmentAccess: a content address on another origin is never asked and marks nothing; a probe that cannot finish marks nothing', async () => {
  for (const deployment of BOTH) {
    const elsewhere = await site({ deployment, contentElsewhere: true, seed: [ISSUE({ attachments: [ATT('1')] })] }, { allowHttpRedirect: true });
    assert.deepEqual(await elsewhere.src.attachmentAccess({ key: 'SHOP-124', ids: ['1'] }), { access: { 1: { ok: true } } }, deployment);
    assert.equal(elsewhere.jira.media.requests.length, 0, 'nothing reached the other origin');
  }
  // Cloud's redirect to plain http is refused unless a test allows it: the probe fails, and that marks nothing
  const strict = await site({ seed: [ISSUE({ attachments: [ATT('1')] })] });
  assert.deepEqual(await strict.src.attachmentAccess({ key: 'SHOP-124', ids: ['1'] }), { access: { 1: { ok: true } } });
  assert.equal(strict.jira.media.requests.length, 0);
});

test('attachmentAccess: a bad token is an error, not a mark', async () => {
  const { jira } = await site({ seed: [ISSUE({ attachments: [ATT('1')] })] });
  const bad = createTaskSource({ apiVersion: 5, profile: 'acme', log: () => {}, config: { baseUrl: jira.base, email: 'ann@acme.test', token: 'wrong' },
    state: { get: async () => 'cloud', set: async () => {} } });
  await assert.rejects(bad.attachmentAccess({ key: 'SHOP-124', ids: ['1'] }), (e) => e.kind === 'auth');
});
