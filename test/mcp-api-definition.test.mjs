// test/mcp-api-definition.test.mjs — API server definitions (plans/api-servers-plan.md): type `api` beside stdio,
// http and sse; the base URL and sign-in under the http rules; the tools, their inputs and their limits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateMcpDefinition, canonicalJson } from '../src/core/mcp/definitions.mjs';
import { listedApiTool, API_TOOL_MAX } from '../src/core/mcp/api-definition.mjs';

const plain = (v) => JSON.parse(JSON.stringify(v));
const TESTLAB = {
  type: 'api',
  description: 'Test lab booking: benches, bookings and results',
  url: [{ field: 'host', prefix: 'https://' }, '/api/v2'],
  headers: { Authorization: { field: 'token', prefix: 'Bearer ' } },
  fields: [
    { key: 'host', label: 'Lab host', required: true },
    { key: 'token', label: 'Bearer token', secret: true, required: true },
  ],
  tools: [
    {
      name: 'find_bookings', description: 'Find bookings of a test bench in a period.', method: 'get', path: '/bookings',
      input: {
        bench: { type: 'string', required: true },
        from: { type: 'string', format: 'date', required: true },
        status: { enum: ['open', 'done'] },
      },
      keep: ['id', 'bench', 'owner.name'],
    },
    {
      name: 'get_bench', description: 'One bench by its id.', method: 'GET', path: '/benches/{benchId}',
      input: { benchId: { in: 'path', type: 'string' } },
    },
    {
      name: 'cancel_booking', description: 'Cancel a booking.', method: 'POST', path: '/bookings/{id}/cancel',
      input: { id: { in: 'path' }, reason: { type: 'string' } }, off: true,
    },
  ],
};
const ok = (raw, name = 'testlab') => {
  const r = validateMcpDefinition(raw, { name, source: 'manual' });
  assert.deepEqual(r.errors, []);
  return plain(r.def);
};
const errs = (raw, source = 'manual') => validateMcpDefinition(raw, { name: 'testlab', source }).errors.join('\n');
const withTool = (patch, i = 0) => ({ ...TESTLAB, tools: TESTLAB.tools.map((t, j) => (j === i ? { ...t, ...patch } : t)) });

test('a valid api definition normalizes: methods upper case, places and changesData from the method, path inputs required', () => {
  const def = ok(TESTLAB);
  assert.equal(def.type, 'api');
  assert.deepEqual(def.url, [{ field: 'host', prefix: 'https://' }, '/api/v2']);
  assert.deepEqual(def.headers, { Authorization: { field: 'token', prefix: 'Bearer ' } });
  const [find, bench, cancel] = def.tools;
  assert.equal(find.method, 'GET');
  assert.deepEqual(find.input.bench, { in: 'query', type: 'string', required: true });
  assert.deepEqual(find.input.status, { in: 'query', type: 'string', required: false, enum: ['open', 'done'] });
  assert.equal(find.changesData, false);
  assert.deepEqual(find.keep, ['id', 'bench', 'owner.name']);
  assert.equal(bench.input.benchId.required, true);
  assert.equal(cancel.changesData, true);
  assert.equal(cancel.input.reason.in, 'body');
  assert.equal(cancel.off, true);
  assert.equal(find.off, undefined);
});

test('api is for manual servers only; tools belong to api servers only', () => {
  assert.match(errs(TESTLAB, 'plugin'), /type must be stdio, http or sse$/m);
  assert.match(errs(TESTLAB, 'policy'), /type must be stdio, http or sse$/m);
  assert.match(errs({ type: 'ws', url: 'https://x' }), /type must be stdio, http or sse \(or api\)/);
  assert.match(errs({ type: 'http', url: 'https://x.example/mcp', tools: [] }), /only an api server lists tools/);
});

test('the base URL and sign-in follow the http rules', () => {
  assert.match(errs({ ...TESTLAB, url: 'http://lab.example/api' }), /must be https/);
  assert.match(errs({ ...TESTLAB, url: undefined }), /url is required/);
  assert.match(errs({ ...TESTLAB, fields: [TESTLAB.fields[0], { key: 'token', label: 'T', required: true }] }), /must be secret/);
  assert.equal(ok({ ...TESTLAB, url: 'http://127.0.0.1:8080/api' }).url, 'http://127.0.0.1:8080/api');
  // API key in the query: a secret field in the query is fine, a literal one is not
  const q = ok({ ...TESTLAB, headers: undefined, url: ['https://lab.example/api?api_key=', { field: 'token' }] });
  assert.equal(q.url[1].field, 'token');
  assert.match(errs({ ...TESTLAB, url: 'https://lab.example/api?api_key=abc123' }), /looks like a secret/);
});

test('tools: list, count, names, duplicates, all off', () => {
  assert.match(errs({ ...TESTLAB, tools: [] }), /list at least one tool/);
  assert.match(errs({ ...TESTLAB, tools: undefined }), /list at least one tool/);
  const many = Array.from({ length: API_TOOL_MAX + 1 }, (_, i) => ({ ...TESTLAB.tools[0], name: `t${i}` }));
  assert.match(errs({ ...TESTLAB, tools: many }), /at most 40 tools/);
  assert.match(errs(withTool({ name: 'Find-Bookings' })), /name must be 1–48 lowercase/);
  assert.match(errs(withTool({ name: 'get_bench' })), /tool get_bench: declared twice/);
  assert.match(errs({ ...TESTLAB, tools: [{ ...TESTLAB.tools[0], off: true }] }), /at least one tool must be on/);
  assert.match(errs(withTool({ description: ' ' })), /description is required/);
  assert.match(errs(withTool({ description: 'x'.repeat(1025) })), /at most 1024 characters/);
  assert.match(errs(withTool({ method: 'TRACE' })), /method must be GET, POST/);
  assert.match(errs(withTool({ changesData: 'yes' })), /changesData must be true or false/);
});

test('paths: a leading /, no query or dot segments, every {name} an input in the path and back', () => {
  assert.match(errs(withTool({ path: 'bookings' })), /path must start with \//);
  assert.match(errs(withTool({ path: '/bookings?all=1' })), /may not contain \?/);
  assert.match(errs(withTool({ path: '/a/../admin' })), /\. or \.\. segments/);
  assert.match(errs(withTool({ path: '/bookings/{id}' })), /\{id\} in the path needs an input "id"/);
  assert.match(errs(withTool({ path: '/benches' }, 1)), /input benchId is "in": "path" but the path has no \{benchId\}/);
  assert.match(errs(withTool({ path: '/benches/{benchId' }, 1)), /unmatched/);
  assert.match(errs(withTool({ path: '/x/${HOME}' })), /may not contain \$\{/);
});

test('inputs: places, types, headers a tool may not set, body on GET, objects only in the body', () => {
  const input = (i) => withTool({ input: i });
  assert.match(errs(input({ q: { in: 'cookie' } })), /in must be path, query, header, body/);
  assert.match(errs(input({ q: { type: 'date' } })), /type must be string/);
  assert.match(errs(input({ q: { in: 'body' } })), /a GET call sends no body/);
  assert.match(errs(input({ Authorization: { in: 'header' } })), /not a header a tool may set/);
  assert.match(errs(input({ q: { type: 'object' } })), /an object goes in the body/);
  assert.match(errs(input({ 'bad name': {} })), /input name "bad name"/);
  assert.match(errs(input({ q: { enum: [] } })), /enum must list/);
  assert.match(errs(input({ q: { default: { a: 1 } } })), /default must be text/);
  const auth = { ...TESTLAB, headers: { 'X-API-Key': { field: 'token' } } };
  assert.match(errs({ ...auth, tools: [{ ...TESTLAB.tools[0], input: { 'x-api-key': { in: 'header' } } }] }), /headers already set x-api-key/);
  assert.match(errs(input(Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`p${i}`, {}])))), /at most 50 inputs/);
});

test('keep: dotted paths, at most 50, duplicates dropped', () => {
  assert.deepEqual(ok(withTool({ keep: ['id', 'id', 'a.b'] })).tools[0].keep, ['id', 'a.b']);
  assert.match(errs(withTool({ keep: ['a..b'] })), /keep must list/);
  assert.match(errs(withTool({ keep: Array.from({ length: 51 }, (_, i) => `f${i}`) })), /keep must list/);
});

test('the secret screen reads tool text; the definition size is capped', () => {
  assert.match(errs(withTool({ description: 'Use token ghp_abcdefghijklmnopqrstuvwxyz0123 to call it' })), /tool find_bookings description: looks like a secret/);
  assert.match(errs(withTool({ input: { key: { default: 'sk-abcdefghijklmnopqrstuv' } } })), /input key default: looks like a secret/);
  const input = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`p${i}`, { description: 'word '.repeat(99).trim() }]));
  const big = Array.from({ length: 6 }, (_, i) => ({ ...TESTLAB.tools[0], name: `t${i}`, input }));
  assert.match(errs({ ...TESTLAB, tools: big }), /over 64 KB/);
});

test('normalized definitions round-trip: validating the stored form gives the same canonical JSON', () => {
  const def = ok(TESTLAB);
  assert.equal(canonicalJson(ok(def)), canonicalJson(def));
});

test('listedApiTool: JSON Schema from the inputs, annotations from changesData', () => {
  const [find, , cancel] = ok(TESTLAB).tools;
  assert.deepEqual(listedApiTool(find), {
    name: 'find_bookings', description: 'Find bookings of a test bench in a period.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['bench', 'from'],
      properties: { bench: { type: 'string' }, from: { type: 'string', format: 'date' }, status: { type: 'string', enum: ['open', 'done'] } },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  });
  assert.deepEqual(listedApiTool(cancel).annotations, { readOnlyHint: false, destructiveHint: true, openWorldHint: true });
});
