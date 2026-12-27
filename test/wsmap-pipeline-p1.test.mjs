import { test, after } from 'node:test';
import assert from 'node:assert/strict';

import { extractWorkspace, surveyBrief } from '../src/core/workspace-map/extract.mjs';
import identity from '../src/core/workspace-map/detectors/identity.mjs';
import npm from '../src/core/workspace-map/detectors/pkg-npm.mjs';
const P1_DETECTORS = Object.freeze([identity, npm]);
import { buildCatalog, usageBriefs } from '../src/core/workspace-map/catalog.mjs';
import { joinMap, synthBrief } from '../src/core/workspace-map/join.mjs';
import { renderWorkspaceDescription } from '../src/shared/workspace-map/render.mjs';
import { makeRepos } from './helpers/wsmap-p1-repos.mjs';

test('secrets never leave the checkout: no raw secret in extract, catalog, briefs, map or description', async () => {
  const sec = await makeRepos({
    'billing-db': { 'migrations/001.sql': 'CREATE DATABASE billing;\n' },
    'billing-api': { 'src/routes.ts': "r.get('/invoices/:id', getInvoice);\n" },
    web: {
      '.env': 'DATABASE_URL=postgres://app:s3cr3t@db:5432/billing\nAPI_TOKEN=abc123\nBILLING_URL=http://svc:pa55w0rd@billing-api:8080/invoices\nREPLICA_URL=postgres://ro:s3cr3t@replica:5432/billing\n',
      'src/config.ts': "export const BILLING_URL = 'http://svc:pa55w0rd@billing-api:8080/invoices';\n",
    },
  });
  after(() => sec.cleanup());
  const envDb = {
    id: 'env-db',
    claims: (rel) => rel === '.env',
    detect(file) {
      const lines = file.text.split(/\r?\n/);
      const facts = [];
      const unresolved = [];
      lines.forEach((line, i) => {
        const db = /^DATABASE_URL=(\S+)$/.exec(line);
        if (db) facts.push({ kind: 'db', dir: 'consumes', key: `db:${db[1].split('/').pop()}`, file: '.env', line: i + 1, match: line, detail: line, target: db[1] });
        const b = /^BILLING_URL=(\S+)$/.exec(line);
        if (b) facts.push({ kind: 'http', dir: 'consumes', key: `GET ${b[1]}`, file: '.env', line: i + 1, match: line });
        if (line.startsWith('API_TOKEN=')) unresolved.push({ kind: 'other', raw: line, file: '.env', line: i + 1, reason: 'config' });
      });
      return { facts, unresolved, aliases: [{ value: 'redis://:pa55w0rd@cache', source: 'env' }] };
    },
  };
  const roleDet = { id: 'role-det', claims: (rel) => rel === 'migrations/001.sql', detect: () => ({ role: { text: 'Rotates API_TOKEN=abc123 nightly', source: 'manifest' } }) };
  const extract = await extractWorkspace({ name: 'Sec', members: sec.members, detectors: [...P1_DETECTORS, envDb, roleDet] });
  const survey = { version: 1, members: {
    'billing-db': { status: 'investigated', role: 'Billing database', provides: [{ kind: 'db', key: 'db:billing', file: 'migrations/001.sql', line: 1, match: 'CREATE DATABASE billing' }], consumes: [] },
    'billing-api': { status: 'investigated', provides: [{ kind: 'http', key: 'GET /invoices/:id', file: 'src/routes.ts', line: 1, match: "r.get('/invoices/:id'" }], consumes: [] },
    'API_TOKEN=abc123': { status: 'skipped' },
    web: { status: 'investigated', role: 'Uses API_TOKEN=abc123', aliases: ['api_token=abc123'], provides: [], consumes: [
      { kind: 'db', key: 'db:billing', file: '.env', line: 4, match: 'postgres://ro:s3cr3t@replica:5432/billing' },
      { kind: 'other', key: 'token', file: '.env', line: 2, match: 'abc123' },
      { kind: 'db', key: 'db:billing', file: 'cfg/API_TOKEN=abc123.env', line: 1, match: 'x' },
    ] },
  } };
  const catalog = await buildCatalog({ extract, survey });
  const briefs = usageBriefs(catalog, { catalogPath: '/p/catalog.json', checkerCmd: 'CHECK' });
  const usage = { version: 1, members: Object.fromEntries(Object.keys(catalog.members).map((k) => [k, { status: 'investigated',
    uses: [...catalog.candidates[k].map(({ entry, file, line, match }) => ({ entry, file, line, match })), { entry: 'token=abc123', file: 'src/config.ts', line: 1, match: 'x' }], rejected: [],
    other: k === 'web' ? [{ to: 'billing-db', kind: 'other', key: 'read replica', label: 'replica', file: '.env', line: 4, match: 'REPLICA_URL=postgres://ro:s3cr3t@replica' }] : [] }])) };
  const map = await joinMap({ catalog, usage });
  const synthesis = { version: 1, overview: 'Web reads DATABASE_URL=postgres://app:s3cr3t@db:5432/billing.', roles: {}, coordination: ['Rotate API_TOKEN=abc123 first.'], orderNotes: '' };
  const text = renderWorkspaceDescription({ name: 'Sec', map, synthesis, budget: 300 });
  const everything = [JSON.stringify(extract), surveyBrief(extract, { extractPath: '/p/extract.json', checkerCmd: 'CHECK' }), JSON.stringify(catalog),
    briefs.index, ...Object.values(briefs.files), JSON.stringify(map), synthBrief(map, { mapPath: '/p/m.json', checkerCmd: 'CHECK' }), text].join('\n');
  for (const secret of ['s3cr3t', 'abc123', 'pa55w0rd']) assert.ok(!everything.includes(secret), `${secret} leaked`);
  const db = map.edges.find((e) => e.from === 'web' && e.to === 'billing-db');
  assert.deepEqual([db.kind, db.norm, db.evidence.from.length], ['db', 'db:billing', 2], 'the db fact still joins');
  assert.ok(db.evidence.from.every((x) => x.match.includes('postgres://***@')));
  assert.ok(map.edges.some((e) => e.from === 'web' && e.kind === 'other' && e.evidence.from[0].match === 'REPLICA_URL=postgres://***@replica'));
  assert.ok(map.edges.some((e) => e.from === 'web' && e.to === 'billing-api' && e.kind === 'http'), 'the redacted candidate still joins');
  assert.ok(text.includes('postgres://***@db:5432/billing'), 'the description keeps the redacted, recognisable text');
});
