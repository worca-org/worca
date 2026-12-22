// test/proofs-manifest.test.mjs — tools/proofs.json lists every browser proof (tools/verify-*-cdp.mjs): where it runs and how
// many checks it must pass. A proof nobody runs, or one that lost checks, protects nothing and says nothing about it. This
// holds the list, the npm scripts, the proofs' own code and the `cdp` job of ci.yml together.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { proofScriptPath } from '../tools/quarantine.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const words = (s) => String(s ?? '').split(/\s+/).filter(Boolean);
const filled = (s) => typeof s === 'string' && s.trim() !== '';

const files = readdirSync(join(ROOT, 'tools')).filter((f) => /^verify-.+-cdp\.mjs$/.test(f)).map((f) => `tools/${f}`);
const { cdp } = YAML.parse(read('.github/workflows/ci.yml')).jobs;
const matrix = cdp.strategy.matrix.include;
const REAL = {
  list: JSON.parse(read('tools/proofs.json')),
  source: Object.fromEntries(files.map((f) => [f, read(f)])),
  scripts: JSON.parse(read('package.json')).scripts,
  groups: Object.fromEntries(matrix.map((g) => [g.group, words(g.proofs)])),
};

/** What is wrong with the proofs, one sentence each. */
function problems({ list, source, scripts, groups }) {
  const out = [];
  for (const file of Object.keys(source)) {
    const n = list.filter((p) => p.file === file).length;
    if (n !== 1) out.push(`${file} is ${n ? `in tools/proofs.json ${n} times` : 'not in tools/proofs.json'}`);
  }
  for (const p of list) {
    const src = source[p.file];
    if (src === undefined) { out.push(`${p.name}: there is no ${p.file}`); continue; }
    if (p.file !== `tools/verify-${p.name}-cdp.mjs` || p.script !== `verify:${p.name}`) out.push(`${p.name}: its name, its file and its script do not match`);
    if (proofScriptPath(scripts, p.script) !== p.file) out.push(`${p.name}: package.json has no script ${p.script} that runs ${p.file}`);
    if (!Number.isInteger(p.checks) || p.checks < 1) out.push(`${p.name}: "checks" is not the number of checks it passes`);
    if (p.ci === 'manual' ? !filled(p.reason) : !groups[p.ci]) out.push(`${p.name}: "ci" is neither a group of ci.yml's cdp job nor "manual" with a "reason"`);
    const shared = /\bcreateProof\(/.test(src) && /\bproofChecks\(import\.meta\.url\)/.test(src);
    if ('legacy' in p ? !filled(p.legacy) : !shared) out.push(`${p.name}: it does not end through createProof with proofChecks(import.meta.url), and "legacy" gives no reason`);
    if ('legacy' in p && shared) out.push(`${p.name}: it uses tools/lib/cdp.mjs, so its "legacy" is out of date`);
  }
  for (const [group, run] of Object.entries(groups)) {
    const want = list.filter((p) => p.ci === group).map((p) => p.script).sort();
    if (JSON.stringify([...run].sort()) !== JSON.stringify(want)) out.push(`ci.yml's group "${group}" runs [${run.join(' ')}], tools/proofs.json says [${want.join(' ')}]`);
  }
  return out;
}

test('every browser proof is listed, has its script, a floor and the shared harness, and runs in CI or says why not', () => {
  assert.ok(files.length >= 24, `found ${files.length} proofs`);
  assert.deepEqual(problems(REAL), []);
});

test('a broken list is caught: one row per rule', () => {
  const manual = { ci: 'manual', reason: 'needs a person' };
  const shared = "import { createProof, proofChecks } from './lib/cdp.mjs';\nconst proof = createProof({ checks: proofChecks(import.meta.url) });";
  const good = () => ({
    list: [{ name: 'a', file: 'tools/verify-a-cdp.mjs', script: 'verify:a', ci: 'one', checks: 3 },
      { name: 'b', file: 'tools/verify-b-cdp.mjs', script: 'verify:b', ...manual, checks: 1, legacy: 'drives Firefox' }],
    source: { 'tools/verify-a-cdp.mjs': shared, 'tools/verify-b-cdp.mjs': '' },
    scripts: { 'verify:a': 'node tools/verify-a-cdp.mjs', 'verify:b': 'node --x tools/verify-b-cdp.mjs' },
    groups: { one: ['verify:a'] },
  });
  assert.deepEqual(problems(good()), []);
  const rows = [
    ['a proof nobody listed', (t) => { t.source['tools/verify-c-cdp.mjs'] = shared; }, /^tools\/verify-c-cdp\.mjs is not in tools\/proofs\.json$/],
    ['a proof listed twice', (t) => { t.list.push(t.list[1]); }, /verify-b-cdp\.mjs is in tools\/proofs\.json 2 times/],
    ['a listed file that is gone', (t) => { delete t.source['tools/verify-b-cdp.mjs']; }, /^b: there is no tools\/verify-b-cdp\.mjs$/],
    ['a name that is not its file', (t) => { t.list[1].name = 'bee'; }, /^bee: its name, its file and its script do not match$/],
    ['no script', (t) => { delete t.scripts['verify:b']; }, /^b: package\.json has no script verify:b/],
    ['a script that quotes the path, which quarantine cannot read', (t) => { t.scripts['verify:b'] = 'node "tools/verify-b-cdp.mjs"'; }, /^b: package\.json has no script/],
    ['no floor', (t) => { t.list[1].checks = 0; }, /^b: "checks" is not/],
    ['manual without a reason', (t) => { t.list[1].reason = ' '; }, /^b: "ci" is neither/],
    ['a group ci.yml does not have', (t) => { t.list[1].ci = 'two'; }, /^b: "ci" is neither/],
    ['its own harness', (t) => { t.source['tools/verify-a-cdp.mjs'] = 'console.log("ok")'; }, /^a: it does not end through createProof/],
    ['a harness without the floor', (t) => { t.source['tools/verify-a-cdp.mjs'] = 'createProof({ checks: 1 });'; }, /^a: it does not end through createProof/],
    ['legacy without a reason', (t) => { t.list[1].legacy = ''; }, /^b: it does not end through createProof/],
    ['legacy on a proof that has moved', (t) => { t.list[0].legacy = 'not yet'; }, /^a: it uses tools\/lib\/cdp\.mjs, so its "legacy" is out of date$/],
    ['a CI proof the job leaves out', (t) => { t.groups.one = []; }, /^ci\.yml's group "one" runs \[\], tools\/proofs\.json says \[verify:a\]$/],
    ['a manual proof the job runs', (t) => { t.groups.one.push('verify:b'); }, /runs \[verify:a verify:b\], tools\/proofs\.json says \[verify:a\]/],
    ['a proof the job runs twice', (t) => { t.groups.one.push('verify:a'); }, /runs \[verify:a verify:a\]/],
  ];
  for (const [what, breakIt, want] of rows) {
    const t = good();
    breakIt(t);
    const found = problems(t);
    assert.equal(found.length, 1, `${what}: ${JSON.stringify(found)}`);
    assert.match(found[0], want, what);
  }
});

test('the Parity step and its upload run in one group of the matrix: a second upload of the same name fails', () => {
  const at = cdp.steps.findIndex((s) => s.name === 'Parity (dev against itself)');
  assert.ok(at >= 0, 'the step is there');
  const upload = cdp.steps.find((s) => String(s.with?.name).startsWith('parity-cdp-'));
  const groupOf = (s) => String(s.if).match(/^(?:failure\(\) && )?matrix\.group == '([^']+)'$/)?.[1];
  assert.ok(REAL.groups[groupOf(cdp.steps[at])], `its condition names a group: ${cdp.steps[at].if}`);
  assert.equal(groupOf(upload), groupOf(cdp.steps[at]));
  assert.match(upload.if, /^failure\(\) && /);
});
