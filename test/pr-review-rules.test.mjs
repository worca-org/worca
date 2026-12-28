import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { validateCriteria, DEFAULTS_DIR } from '../plugins/pr-review/gate/criteria.mjs';
import { scanDiff } from '../plugins/pr-review/gate/scan.mjs';
import { globToRegExp } from '../plugins/pr-review/gate/glob.mjs';
import { validateEvidenceConfig } from '../plugins/pr-review/ci/evidence/config.mjs';

const ROOT = new URL('..', import.meta.url);
const RULES = '.worca/pr-review';
const readJson = (path) => JSON.parse(readFileSync(new URL(path, ROOT), 'utf8'));
const read = (name) => readJson(`${RULES}/${name}`);
const TRACKED = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  .split('\0')
  .filter(Boolean);

function alternatives(glob) {
  const open = glob.indexOf('{');
  if (open === -1) return [glob];
  let depth = 0;
  let close = -1;
  for (let i = open; i < glob.length && close === -1; i++) {
    if (glob[i] === '{') depth++;
    else if (glob[i] === '}' && --depth === 0) close = i;
  }
  const parts = [];
  let start = open + 1;
  depth = 0;
  for (let i = open + 1; i < close; i++) {
    if (glob[i] === '{') depth++;
    else if (glob[i] === '}') depth--;
    else if (glob[i] === ',' && depth === 0) {
      parts.push(glob.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(glob.slice(start, close));
  return parts.flatMap((p) => alternatives(glob.slice(0, open) + p + glob.slice(close + 1)));
}

const GENERIC_GLOBS = Object.freeze([
  '**/requirements*.txt',
  '**/pyproject.toml',
  '**/go.mod',
  '**/Cargo.toml',
  '**/Gemfile',
  '**/yarn.lock',
  '**/pnpm-lock.yaml',
  '**/Cargo.lock',
  '**/go.sum',
  '**/poetry.lock',
  '**/Gemfile.lock',
  '**/composer.lock',
  '**/*lock*.yaml',
  '**/*lock*.yml',
]);
const LEFT_OUT_DEFAULT_TRIPWIRES = [];
const LEFT_OUT_DEFAULT_QUESTIONS = [];

const pemHeader = '-----BEGIN ' + 'RSA PRIVATE KEY-----';
const keyBody = 'Zm9vYmFy'.repeat(8);
const ghToken = 'gh' + 'p_' + 'Q7wE9rT2'.repeat(4);
const SERVER = 'ui/server.mjs';
const CORE = 'src/core/x.mjs';
const UI_JS = 'ui/public/x.mjs';
const UI_CSS = 'ui/public/x.css';
const WORKFLOW = '.github/workflows/x.yml';
const TEST = 'test/x.test.mjs';

const SAMPLES = {
  'egress-fetch': { hit: [CORE, 'const r = await fetch(url);'], miss: [CORE, 'const r = await get(url);'] },
  'egress-raw-socket': { hit: [CORE, "import net from 'node:net';"], miss: [CORE, "import path from 'node:path';"], alsoHit: [[CORE, "import { isIP, connect as netConnect } from 'node:net';"]], alsoMiss: [[CORE, "import { isIP } from 'node:net';"], [CORE, "import { BlockList, isIP, isIPv4 } from 'node:net';"]] },
  'egress-undici': { hit: [CORE, "import { Agent } from 'undici';"], miss: ['src/core/env-proxy.mjs', "import { Agent } from 'undici';"] },
  'egress-proxy-env': { hit: [CORE, 'setGlobalDispatcher(agent);'], miss: [CORE, 'const dispatcher = agent;'] },
  'egress-cli': { hit: [CORE, "spawn('curl', args);"], miss: [CORE, "spawn('node', args);"] },
  'egress-host-list': { hit: [CORE, 'const mode = env.WORCA_EGRESS_MODE;'], miss: [CORE, 'const mode = env.WORCA_MODE;'], alsoHit: [[CORE, "return list.length ? list : [...DEFAULT_ALLOW];"]], alsoMiss: [['src/core/engines/gemini.mjs', "export const AGY_DEFAULT_ALLOW_COMMANDS = Object.freeze(["]] },
  'tls-weaken': { hit: [CORE, 'const o = { rejectUnauthorized: false };'], miss: [CORE, 'const o = { rejectUnauthorized: true };'] },
  'new-host': { hit: [CORE, "const u = 'https://api.vendor.io/v1';"], miss: [CORE, "const u = 'https://docs.worca.dev/page';"], alsoHit: [[CORE, "const u = 'https://x.testing.io/';"]], alsoMiss: [[CORE, "const u = 'https://base.invalid/x';"], [CORE, "const u = 'http://mock.test:1/';"], [CORE, "const u = 'https://api.example/v1';"], [CORE, 'const u = `https://github.com/${owner}/${repo}`;']] },
  'env-spread': { hit: [CORE, 'const env = { ...process.env };'], miss: [CORE, 'const env = composeSpawnEnv(base);'], alsoHit: [['extension/src/x.mjs', 'const env = { ...process.env };']] },
  'credential-var': { hit: [CORE, 'delete env.GITHUB_TOKEN;'], miss: [CORE, 'delete env.PATH;'] },
  'secret-literal': { hit: [CORE, `const t = '${ghToken}';`], miss: [CORE, `const t = '${'gh' + 'p_' + 'x'.repeat(36)}';`], alsoHit: [[CORE, `const k = '${pemHeader}\\n${keyBody}';`], ['config/id.pem', `${'MI' + 'I' + keyBody}`]], alsoMiss: [[CORE, 'const begin = part.search(/-----BEGIN [A-Z ]*PRIVATE KEY-----/);'], [CORE, 'if (end >= 0) part = `-----BEGIN PRIVATE KEY-----\\n${part}`;'], [CORE, pemHeader]] },
  'log-secret': { hit: [CORE, 'console.log(token);'], miss: [CORE, 'console.log(name);'] },
  'weak-random': { hit: [CORE, 'const id = Math.random();'], miss: [CORE, 'const id = randomUUID();'] },
  'token-compare': { hit: [CORE, 'if (token === expected) ok();'], miss: [CORE, 'if (safeEqual(token, expected)) ok();'] },
  'secret-file-mode': { hit: [CORE, "writeFileSync(tokenPath, text, { mode: 0o644 });"], miss: [CORE, 'writeFileSync(outPath, text);'] },
  'pr-body-unredacted': { hit: [CORE, "args.push('--body', text);"], miss: [CORE, "args.push('--title', text);"] },
  'perm-bypass': { hit: [CORE, "args.push('--dangerously-skip-permissions');"], miss: [CORE, "args.push('--print');"] },
  'guardrail-edit': { hit: ['src/core/guardrails.mjs', 'const x = 1;'], miss: [CORE, 'const x = 1;'] },
  'git-raw-spawn': { hit: [CORE, "execFileSync('git', args);"], miss: [CORE, 'execFileSync(guardedGit, args);'] },
  'engine-child-process': { hit: ['src/core/engines/x.mjs', "import { spawn } from 'node:child_process';"], miss: [CORE, "import { spawn } from 'node:child_process';"] },
  'guard-removed': { hit: [CORE, 'const s = { disableAllHooks: true };'], miss: [CORE, 'const s = { hooks: true };'] },
  'path-from-request': { hit: [SERVER, 'const p = path.join(root, req.body.name);'], miss: [SERVER, 'const p = path.join(root, name);'], alsoHit: [[SERVER, 'const p = join(root, req.query.file);']], alsoMiss: [[SERVER, 'ctx.extensionPairing.resolve(req.params.requestId, ok);'], [SERVER, 'return Promise.resolve(req.body);']] },
  'route-added': { hit: [SERVER, "app.get('/api/x', handler);"], miss: [SERVER, "router.use('/api/x', handler);"] },
  cors: { hit: [SERVER, "res.setHeader('Access-Control-Allow-Origin', origin);"], miss: [SERVER, "res.setHeader('Content-Type', type);"] },
  'host-guard-edit': { hit: [SERVER, 'if (!isLocalRequest(req)) deny();'], miss: [SERVER, 'if (!isKnown(req)) deny();'] },
  'body-limit': { hit: [SERVER, "app.use(express.json({ limit: '50mb' }));"], miss: [SERVER, 'app.use(compose());'] },
  eval: { hit: [CORE, 'const f = new Function(code);'], miss: [CORE, 'const f = compile(code);'], alsoHit: [['extension/src/x.mjs', 'const f = new Function(code);']] },
  'shell-string': { hit: [CORE, "spawn(cmd, { shell: true });"], miss: [CORE, 'spawn(cmd, args);'], alsoHit: [['extension/src/x.mjs', 'spawn(cmd, { shell: true });']] },
  innerhtml: { hit: [UI_JS, 'el.innerHTML = html;'], miss: [UI_JS, "el.innerHTML = '';"], alsoHit: [['extension/src/x.mjs', 'el.innerHTML = html;']] },
  'blank-link': { hit: [UI_JS, 'const a = \'<a target="_blank" href="/x">x</a>\';'], miss: [UI_JS, 'const a = \'<a target="_blank" rel="noopener noreferrer" href="/x">x</a>\';'], alsoHit: [['extension/src/x.mjs', 'const a = \'<a target="_blank" href="/x">x</a>\';']] },
  'inline-script': { hit: ['src/core/index-html.mjs', 'const h = "<script>run()</script>";'], miss: ['src/core/index-html.mjs', 'const h = "<main></main>";'] },
  'npm-install': { hit: [CORE, "run('npm install left-pad');"], miss: [CORE, "run('npm ci --ignore-scripts');"], alsoHit: [[CORE, "foo('x'); exec('npm install y');"]], alsoMiss: [[CORE, "throw new Error('Install it with: npm install -g @openai/codex');"], [CORE, 'msg = `the package\'s postinstall did not run`;'], ['docker/e2b/build.mjs', "console.error('the package is missing (npm install e2b@2.56.0)');"]] },
  'unpinned-action': { hit: [WORKFLOW, '      - uses: actions/checkout@v4'], miss: [WORKFLOW, `      - uses: actions/checkout@${'a'.repeat(40)} # v4`] },
  'workflow-power': { hit: [WORKFLOW, '  contents: write'], miss: [WORKFLOW, '  contents: read'] },
  'docker-posture': { hit: ['docker/Dockerfile', 'USER root'], miss: ['docker/Dockerfile', 'USER node'] },
  'dep-spec': { hit: ['package.json', '    "left-pad": "^1.3.0",'], miss: ['package.json', '    "homepage": "https://example.com"'], alsoHit: [['docs-site/package.json', '    "wrangler": "^4.157.0"']] },
  'ui-hex': { hit: [UI_CSS, '  color: #ff00aa;'], miss: [UI_CSS, '  color: var(--fg);'], alsoHit: [[UI_CSS, '  color: #000000;']], alsoMiss: [[UI_JS, 'x = 1; // #687: cleared once'], [UI_JS, '  load(); (#1659)']] },
  'ui-radius': { hit: [UI_CSS, '  border-radius: 10px;'], miss: [UI_CSS, '  border-radius: var(--r-md);'] },
  'ui-gradient': { hit: [UI_CSS, '  background: linear-gradient(red, blue);'], miss: [UI_CSS, '  box-shadow: 0 0 0 2px var(--ring);'] },
  'ui-focus': { hit: [UI_CSS, '.btn:focus {'], miss: [UI_CSS, '.btn:focus-visible {'], alsoHit: [[UI_CSS, '.ask-wfcard-field:focus{border-color:var(--ink)}']], alsoMiss: [[UI_CSS, '.input:focus,.select:focus,.textarea:focus,'], [UI_CSS, 'input[type="text"]:focus,input[type="number"]:focus,textarea:focus,select:focus{outline:none;background:var(--field-focus);border-color:var(--ink);}']] },
  'ui-checkbox': { hit: [UI_JS, 'const h = \'<input type="checkbox">\';'], miss: [UI_JS, "const h = '<input type=\"text\">';"] },
  'ui-typed-icon': { hit: [UI_JS, "btn.textContent = '×';"], miss: [UI_JS, "btn.textContent = 'Close';"], alsoMiss: [[UI_JS, "el.textContent = '…';"]] },
  'ui-motion': { hit: [UI_CSS, '@keyframes spin {'], miss: [UI_CSS, '@keyframes fade {'] },
  'ui-string-voice': { hit: [UI_JS, `const s = 'Saved ${String.fromCodePoint(0x1f600)}';`], miss: [UI_JS, "const s = 'Saved';"] },
  'test-only-skip': { hit: [TEST, "test.only('x', () => {});"], miss: [TEST, "test('x', () => {});"] },
  'test-real-claude': { hit: [TEST, "spawn('claude', args);"], miss: [TEST, "spawn('node', args);"] },
  'test-sleep': { hit: [TEST, 'assert.ok(Date.now() - t0 < 500);'], miss: [TEST, 'assert.ok(elapsed < loadBudget(500));'], alsoHit: [[TEST, 'await new Promise((resolve) => setTimeout(resolve, 1000));']], alsoMiss: [[TEST, 'await new Promise((r) => setTimeout(r, 999));']] },
  'test-real-home': { hit: [TEST, 'const h = homedir();'], miss: [TEST, 'const h = useTempHome();'], alsoHit: [[TEST, 'const h = process.env.HOME;']], alsoMiss: [[TEST, 'const prevHome = process.env.HOME;'], [TEST, '[process.env.HOME, process.env.USERPROFILE] = prevHome;']] },
  'test-golden-update': { hit: [TEST, 'if (process.env.UPDATE_ARGV_SNAPSHOTS) write();'], miss: [TEST, 'if (process.env.UPDATE) write();'] },
  leftover: { hit: [CORE, 'debugger;'], miss: [CORE, 'const x = 1;'] },
  'new-runtime-dep-import': { hit: [CORE, "import left from 'left-pad';"], miss: [CORE, "import express from 'express';"] },
  'shared-node-import': { hit: ['src/shared/x.mjs', "import fs from 'node:fs';"], miss: ['src/shared/x.mjs', "import { a } from './a.mjs';"] },
  'ux-navigation': { hit: [UI_JS, "window.addEventListener('hashchange', onHash);"], miss: [UI_JS, "window.addEventListener('resize', onResize);"] },
  'ux-dialog': { hit: [UI_JS, 'function confirmModal(opts) {'], miss: [UI_JS, 'function showNote(opts) {'] },
  'ux-main-flow': { hit: [UI_JS, "await fetch('/api/run', { method: 'POST' });"], miss: [UI_JS, "await fetch('/api/status');"] },
};

const QUESTION_SAMPLES = {
  'deps-without-lock': { raise: ['package.json'], quiet: ['package.json', 'npm-shrinkwrap.json'] },
  'source-without-tests': { raise: ['extension/src/x.mjs'], quiet: ['extension/src/x.mjs', TEST] },
  'ci-changed': { raise: [WORKFLOW], quiet: ['README.md'] },
  'review-rules-changed': { raise: [`${RULES}/gate.json`], quiet: ['README.md'] },
  'db-migration': { raise: ['src/core/db.mjs'], quiet: ['src/core/db.mjs', 'test/db-migrate-x.test.mjs'] },
  'golden-changed': { raise: ['test/fixtures/argv-snapshots/x.json'], quiet: [TEST] },
  'engine-resume': { raise: ['src/core/orchestrator.mjs'], quiet: [CORE] },
  'prompt-text': { raise: ['agents/x.md'], quiet: ['agents/x.md', 'test/fixtures/prompt-snapshots/x.json'] },
  'settings-keys': { raise: ['src/core/settings.mjs'], quiet: [CORE] },
  'package-files': { raise: ['package.json'], quiet: ['README.md'] },
  'third-party-notices': { raise: ['npm-shrinkwrap.json'], quiet: ['npm-shrinkwrap.json', 'THIRD_PARTY_NOTICES.md'] },
  'tiers-without-ci': { raise: ['test/tiers.json'], quiet: ['test/tiers.json', '.github/workflows/ci.yml'] },
  'route-unclassified': { raise: ['ui/routes/x.mjs'], quiet: ['ui/routes/x.mjs', 'tools/parity/route-classes.json'] },
  'hosted-identity': { raise: ['src/core/cf-access.mjs'], quiet: [CORE] },
  'flag-registry': { raise: ['src/shared/flags/registry.mjs'], quiet: ['src/shared/x.mjs'] },
  'css-parts': { raise: [UI_CSS], quiet: [UI_CSS, 'ui/public/parts.json'] },
  'ui-levels': { raise: [UI_JS], quiet: [UI_JS, 'docs/ui-levels.md'] },
  'app-wide-ui': { raise: ['ui/public/shell/self-hosted.css'], quiet: [UI_CSS] },
  'main-surfaces': { raise: ['ui/public/chat/x.mjs'], quiet: [UI_JS] },
};

function scanPaths(paths, c) {
  const files = new Map(paths.map((p) => [p, { status: 'M', added: [{ n: 1, text: '' }], removed: [] }]));
  return scanDiff(files, c);
}

function questionProblems(c) {
  const problems = [];
  for (const [id, { raise, quiet }] of Object.entries(QUESTION_SAMPLES)) {
    if (!raise.length) problems.push(`${id}: no path list that raises it`);
    else if (!scanPaths(raise, c).questions.some((q) => q.id === id)) problems.push(`${id}: its raise list does not raise it`);
    if (scanPaths(quiet, c).questions.some((q) => q.id === id)) problems.push(`${id}: its quiet list raises it`);
  }
  return problems;
}

function reviewerProblems(c) {
  const problems = [];
  const core = scanPaths([CORE], c).reviewers;
  for (const role of ['security', 'core', 'tests']) if (!core[role].needed) problems.push(`${role} is not needed for ${CORE}`);
  if (core.design.needed) problems.push(`design is needed for ${CORE}`);
  const ui = scanPaths([UI_JS], c).reviewers;
  for (const role of ['security', 'core', 'tests', 'design']) if (!ui[role].needed) problems.push(`${role} is not needed for ${UI_JS}`);
  return problems;
}

function loadAll() {
  const out = {};
  for (const name of ['gate.json', 'areas.json', 'tripwires.json']) out[name] = validateCriteria(name, read(name));
  return out;
}

function criteria() {
  const v = loadAll();
  return { gate: v['gate.json'].value, areas: v['areas.json'].value, tripwires: v['tripwires.json'].value };
}

function scanOne(path, text, c = criteria()) {
  const files = new Map([[path, { status: 'A', added: [{ n: 1, text }], removed: [] }]]);
  return scanDiff(files, c);
}

function globOwners(c) {
  const owners = [];
  const add = (owner, globs) => (globs || []).forEach((g) => owners.push({ owner, glob: g }));
  c.areas.areas.forEach((a, i) => add(`area ${i + 1} (${a.id})`, a.paths));
  c.areas.sensitive.forEach((s, i) => add(`sensitive ${i + 1}`, s.paths));
  for (const [role, r] of Object.entries(c.gate.reviewers)) add(`reviewer ${role}`, r.paths);
  add('size.ignore', c.gate.size.ignore);
  c.gate.questions.forEach((q) => {
    add(`question ${q.id} when`, q.when);
    add(`question ${q.id} unless`, q.unless);
  });
  c.tripwires.tripwires.forEach((t) => {
    add(`tripwire ${t.id} paths`, t.paths);
    add(`tripwire ${t.id} skipPaths`, t.skipPaths);
  });
  return owners;
}

test("the rules folder holds gate.json, areas.json, tripwires.json and evidence.json, and each passes the plugin's own validation", () => {
  const all = loadAll();
  for (const [name, r] of Object.entries(all)) assert.deepEqual(r.errors || [], [], name);
  const ev = validateEvidenceConfig(read('evidence.json'));
  assert.deepEqual(ev.errors || [], []);
  assert.equal(ev.ok, true);
});

test('gate.json reviews a pull request of any size and keeps the docs-only skip', () => {
  assert.deepEqual(read('gate.json').skip, { docsOnly: true, paths: [], maxChangedLines: 0 });
});

test('every glob and path in the rules matches a tracked file, except the generic manifest and lockfile globs kept for other ecosystems', () => {
  const c = criteria();
  const used = new Set();
  const missing = [];
  for (const { owner, glob } of globOwners(c)) {
    for (const alt of alternatives(glob)) {
      if (GENERIC_GLOBS.includes(alt)) {
        used.add(alt);
        continue;
      }
      const re = globToRegExp(alt);
      if (!TRACKED.some((p) => re.test(p))) missing.push(`${owner}: ${alt}`);
    }
  }
  assert.deepEqual(missing, []);
  assert.deepEqual(GENERIC_GLOBS.filter((g) => !used.has(g)), []);
});

test('every file path named in a rule, question or why text exists', () => {
  const c = criteria();
  const texts = [
    ...c.tripwires.tripwires.map((t) => t.rule),
    ...c.gate.questions.map((q) => q.text),
    ...c.areas.sensitive.map((s) => s.why),
    read('evidence.json').start,
  ];
  const token = /[\w.*/-]+\.(?:mjs|cjs|js|json|md|ya?ml|css|html)\b/g;
  const unknown = [];
  for (const text of texts) {
    for (const t of text.match(token) || []) {
      if (t.includes('*')) continue;
      if (!TRACKED.some((p) => p === t || p.endsWith('/' + t))) unknown.push(t);
    }
  }
  assert.deepEqual([...new Set(unknown)], []);
});

test("each tripwire fires on its sample and not on its counter-sample, through the plugin's scan", () => {
  const c = criteria();
  assert.deepEqual(Object.keys(SAMPLES).sort(), c.tripwires.tripwires.map((t) => t.id).sort());
  for (const [id, { hit, miss, alsoHit, alsoMiss }] of Object.entries(SAMPLES)) {
    for (const h of [hit, ...(alsoHit || [])]) {
      assert.ok(scanOne(...h, c).hits.some((x) => x.id === id), `${id} fires on its sample: ${h[1]}`);
    }
    for (const m of [miss, ...(alsoMiss || [])]) {
      assert.ok(!scanOne(...m, c).hits.some((x) => x.id === id), `${id} stays quiet on its counter-sample: ${m[1]}`);
    }
  }
});

test('a change to .worca/pr-review/ raises review-rules-changed and is marked sensitive', () => {
  const r = scanOne(`${RULES}/tripwires.json`, '{}');
  const q = r.questions.find((x) => x.id === 'review-rules-changed');
  assert.ok(q);
  assert.deepEqual(q.paths, [`${RULES}/tripwires.json`]);
  assert.ok(r.sensitive.some((s) => s.path === `${RULES}/tripwires.json`));
});

test('the default questions and tripwires stay covered, except the ones named as left out on purpose', () => {
  const defaults = {
    questions: readJson(`${DEFAULTS_DIR.replace(ROOT.pathname, '')}gate.json`).questions.map((q) => q.id),
    tripwires: readJson(`${DEFAULTS_DIR.replace(ROOT.pathname, '')}tripwires.json`).tripwires.map((t) => t.id),
  };
  const mine = {
    questions: read('gate.json').questions.map((q) => q.id),
    tripwires: read('tripwires.json').tripwires.map((t) => t.id),
  };
  for (const [kind, leftOut] of [['questions', LEFT_OUT_DEFAULT_QUESTIONS], ['tripwires', LEFT_OUT_DEFAULT_TRIPWIRES]]) {
    for (const id of defaults[kind]) {
      assert.ok(mine[kind].includes(id) !== leftOut.includes(id), `${kind} ${id} is either covered or left out, not both`);
    }
  }
});

test('rule texts are plain and public: no why prefix, no handle, home path or people roles', () => {
  const c = criteria();
  for (const s of c.areas.sensitive) {
    assert.doesNotMatch(s.why, /^(core|shared):/);
    assert.match(s.why, /^[A-Z]/);
    assert.doesNotMatch(s.why, /\.$/);
  }
  const texts = [...c.areas.sensitive.map((s) => s.why), ...c.tripwires.tripwires.map((t) => t.rule), ...c.gate.questions.map((q) => q.text)];
  for (const t of texts) {
    assert.doesNotMatch(t, /@[A-Za-z0-9-]{2,}/, t);
    assert.doesNotMatch(t, /\/Users\/|\/home\//, t);
    assert.doesNotMatch(t, /\b(contributors?|maintainers?|approv\w*|merg\w*)\b/i, t);
  }
});

test('every question has a path list that raises it and one that does not', () => {
  const c = criteria();
  assert.deepEqual(Object.keys(QUESTION_SAMPLES).sort(), c.gate.questions.map((q) => q.id).sort());
  assert.deepEqual(questionProblems(c), []);
});

test('security, core and tests always run; design runs for a file under ui/public/', () => {
  assert.deepEqual(reviewerProblems(criteria()), []);
});

test('unless ["**"] on any question, or always false on a reviewer, fails those checks', () => {
  const c = criteria();
  const rebuild = (raw) => {
    const v = validateCriteria('gate.json', raw);
    assert.deepEqual(v.errors || [], []);
    return { ...c, gate: v.value };
  };
  for (const q of read('gate.json').questions) {
    const raw = read('gate.json');
    raw.questions.find((x) => x.id === q.id).unless = ['**'];
    assert.ok(questionProblems(rebuild(raw)).some((p) => p.startsWith(`${q.id}:`)), `${q.id} unless ** is noticed`);
  }
  for (const [role, r] of Object.entries(read('gate.json').reviewers)) {
    if (!r.always) continue;
    const raw = read('gate.json');
    raw.reviewers[role].always = false;
    assert.notDeepEqual(reviewerProblems(rebuild(raw)), [], `${role} always false is noticed`);
  }
});

test('credential-var names lists and guards that hold its variables', () => {
  const rule = criteria().tripwires.tripwires.find((t) => t.id === 'credential-var').rule;
  const files = rule.match(/src\/[\w./-]+\.mjs/g);
  const sources = files.map((f) => readFileSync(new URL(f, ROOT), 'utf8'));
  for (const name of rule.match(/\b[A-Z_]+_KEYS\b/g)) {
    assert.ok(sources.some((src) => src.includes(`export const ${name}`)), `${name} is exported by a file the rule names`);
  }
  const listOf = (name) => sources.map((src) => src.match(new RegExp(`export const ${name} = Object\\.freeze\\(\\[([^\\]]*)\\]`))).find(Boolean)[1];
  for (const v of ['GH_TOKEN', 'GITHUB_TOKEN']) assert.ok(listOf('GITHUB_CREDENTIAL_KEYS').includes(`'${v}'`), v);
  for (const v of ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']) assert.ok(listOf('MODEL_CREDENTIAL_KEYS').includes(`'${v}'`), v);
  assert.ok(readFileSync(new URL('src/core/engines/spawn.mjs', ROOT), 'utf8').includes('delete env.WORCA_BROKER_SECRET'));
});

test('credential-var applies to stripHostCredentials exactly the lists it names, and covers every family it matches', () => {
  const rule = criteria().tripwires.tripwires.find((t) => t.id === 'credential-var').rule;
  const src = (f) => readFileSync(new URL(f, ROOT), 'utf8');
  const applied = rule.split('; ')[0];
  const host = src('src/core/host-credentials.mjs');
  const stripSources = [host, ...[...host.matchAll(/from '\.\/([\w-]+\.mjs)'/g)].map((m) => src(`src/core/${m[1]}`))].join('\n');
  for (const name of applied.match(/\b[A-Z_]+_KEYS\b|\b[A-Z_]+_PREFIXES\b/g)) {
    assert.ok(stripSources.includes(name), `${name} is read by stripHostCredentials or the strips it imports`);
  }
  assert.ok(!host.includes('MODEL_CREDENTIAL_KEYS'));
  assert.ok(!applied.includes('MODEL_CREDENTIAL_KEYS'));
  assert.match(rule, /MODEL_CREDENTIAL_KEYS \(src\/core\/exec-env\/policy\.mjs\) stay on the server for a sandbox \(sandboxEnv\)/);
  assert.ok(src('src/core/exec-env/policy.mjs').includes('relayOwned(k)'));
  const pattern = new RegExp(criteria().tripwires.tripwires.find((t) => t.id === 'credential-var').pattern);
  const lists = rule.match(/\b[A-Z_]+_(?:KEYS|PREFIXES)\b/g).map((name) => {
    const m = [...stripSources.matchAll(new RegExp(`export const ${name} = Object\\.freeze\\(\\[([^\\]]*)\\]`, 'g'))][0];
    return m ? m[1] : '';
  });
  for (const v of ['WORCA_BB_SERVER_TOKEN', 'WORCA_ADO_BOARDS_TOKEN', 'WORCA_JIRA_TOKEN', 'WORCA_GH_READ_TOKEN']) {
    assert.match(v, pattern, v);
    assert.ok(lists.some((l) => l.includes(`'${v}'`)), `${v} is on a list the rule names`);
  }
});

test('the rules section says where the cost limit per review is set', () => {
  const doc = readFileSync(new URL('docs/pr-review.md', ROOT), 'utf8');
  const start = doc.indexOf('### The rules of this repository');
  const section = doc.slice(start, doc.indexOf('\n## ', start));
  assert.ok(start >= 0);
  assert.ok(section.includes('PR_REVIEW_COST_LIMIT_USD'));
  assert.ok(section.includes('Cost cap per run'));
  assert.ok(readFileSync(new URL('.github/workflows/pr-review.yml', ROOT), 'utf8').includes('PR_REVIEW_COST_LIMIT_USD'));
  assert.ok(readFileSync(new URL('src/core/automations.mjs', ROOT), 'utf8').includes("word: 'Cost cap per run'"));
});

test('rules: no pattern hangs on a hostile line, in the rules here and in the plugin defaults', () => {
  const units = ['a', ' ', 'a ', "'a (", 'isIP ', 'isIP, ', 'a.', 'https://a', '//#111', '( ', 'BEGIN ', 'join(', '> ', 'old', 'x!', 'delete btn '];
  const heads = ['', "'", '"https://', 'import { ', 'BEGIN PRIVATE KEY-----', 'MII'];
  const child = `
    const { readFileSync } = require('node:fs');
    const { units, heads, files } = JSON.parse(process.argv[1]);
    for (const file of files) for (const t of JSON.parse(readFileSync(file, 'utf8')).tripwires) {
      for (const p of [t.pattern, t.ignore]) if (p) {
        const re = new RegExp(p, t.flags || '');
        for (const h of heads) for (const u of units) { process.stdout.write(t.id + '\\n'); re.test((h + u.repeat(2000)).slice(0, 2000)); }
      }
    }`;
  const files = [new URL(`${RULES}/tripwires.json`, ROOT).pathname, `${DEFAULTS_DIR}/tripwires.json`];
  const r = spawnSync(process.execPath, ['-e', child, JSON.stringify({ units, heads, files })], { encoding: 'utf8', timeout: 60000, maxBuffer: 16 * 1024 * 1024 });
  assert.equal(r.status, 0, `stopped at ${r.stdout.trim().split('\n').pop()} ${r.stderr.slice(0, 300)}`);
});
