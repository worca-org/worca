import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { ENGINE_SETUP, MODELS_DOCS, engineSetup, engineSetupDocs, signInCommand } from '../src/shared/engine-setup.mjs';
import { CHAT_ENGINE_NAMES } from '../src/shared/engine-switch.mjs';
import { ENGINE_CLIS } from '../src/core/engines/cli-specs.mjs';
import { chatDescriptor } from '../src/core/engines/chat.mjs';
import { engineSetupStatus, engineCheckAgain } from '../src/core/engines/readiness.mjs';
import { inlineParts, renderEngineSetup, paintSetupDocsLink, setupDialogModel, withSignInAnswer } from '../ui/public/engine-setup.mjs';
import { findingText } from '../src/shared/cli-finding.mjs';
import { pickerEngineLabel } from '../ui/public/ask-engine.mjs';

const MODELS_MD = readFileSync(new URL('../docs/models.md', import.meta.url), 'utf8');
const slug = (h) => h.trim().toLowerCase().replace(/[^\w\s-]/g, '').replace(/\s+/g, '-');
function section(anchor) {
  const parts = MODELS_MD.split(/^## /m).slice(1);
  const hit = parts.find((p) => slug(p.split('\n')[0]) === anchor);
  return hit ? hit.slice(hit.indexOf('\n')) : null;
}

test('every chat engine has a setup entry, and nothing else does', () => {
  assert.deepEqual(Object.keys(ENGINE_SETUP).sort(), [...CHAT_ENGINE_NAMES].sort());
  assert.equal(engineSetup('cursor'), null, 'Cursor has no chat');
  assert.equal(engineSetup('constructor'), null, 'only own keys');
  assert.equal(engineSetup(null), null);
});

test('each entry\'s binary override is the one worca reads (cli-specs envVar)', () => {
  for (const [e, s] of Object.entries(ENGINE_SETUP)) assert.equal(s.binVar, ENGINE_CLIS[e].envVar, e);
});

test('each entry\'s commands are the ones its docs/models.md section gives (never invented)', () => {
  for (const [e, s] of Object.entries(ENGINE_SETUP)) {
    const text = section(s.docsAnchor);
    assert.ok(text, `${e}: docs/models.md has a section #${s.docsAnchor}`);
    for (const cmd of [...s.install, ...s.signIn.commands]) assert.ok(text.includes(cmd), `${e}: "${cmd}" is in #${s.docsAnchor}`);
    assert.ok(s.install.length > 0 && s.signIn.commands.length > 0, `${e}: an install and a sign-in command`);
  }
});

test('the dialog\'s docs link and each chat descriptor\'s not-ready link are the same section', () => {
  for (const e of CHAT_ENGINE_NAMES) {
    assert.equal(engineSetupDocs(e), `${MODELS_DOCS}#${ENGINE_SETUP[e].docsAnchor}`);
    if (e !== 'claude') assert.equal(chatDescriptor(e).notReady.docsUrl, engineSetupDocs(e), e);
  }
  assert.equal(engineSetupDocs('cursor'), `${MODELS_DOCS}#cursor`, 'an engine with no entry: its own section');
  assert.equal(engineSetupDocs('<x>'), MODELS_DOCS);
});

test('setup prose takes `code` and [links](https://…) only', () => {
  assert.deepEqual(inlineParts('Set `X_BIN` to its [path](https://example.test/a) now.'),
    [{ text: 'Set ' }, { code: 'X_BIN' }, { text: ' to its ' }, { link: 'path', href: 'https://example.test/a' }, { text: ' now.' }]);
  assert.deepEqual(inlineParts('a [link](javascript:alert(1)) <b>x</b>'), [{ text: 'a [link](javascript:alert(1)) <b>x</b>' }], 'no other link, no HTML');
  assert.deepEqual(inlineParts(''), []);
});

test('an entry keeps only the install and sign-in commands and the binary variable', () => {
  for (const [e, s] of Object.entries(ENGINE_SETUP)) {
    assert.deepEqual(Object.keys(s).sort(), ['binVar', 'docsAnchor', 'install', 'signIn'], e);
    assert.deepEqual(Object.keys(s.signIn), ['commands'], e);
  }
});

test('the foot\'s Docs ↗ link: the engine\'s setup section in a new tab, named for the engine', () => {
  const { document: doc } = new JSDOM('<a id="d" href="#">Docs <span aria-hidden="true">↗</span></a>').window;
  const a = doc.getElementById('d');
  for (const e of CHAT_ENGINE_NAMES) {
    assert.equal(paintSetupDocsLink(a, e), true, e);
    const name = `${pickerEngineLabel(e)} setup in the docs`;
    assert.deepEqual([a.textContent, a.href, a.target, a.rel, a.getAttribute('aria-label'), a.title],
      ['Docs ↗', engineSetupDocs(e), '_blank', 'noopener noreferrer', name, name], e);
  }
  assert.equal(a.getAttribute('aria-label'), 'Qwen Code setup in the docs');
  assert.equal(paintSetupDocsLink(a, 'cursor'), false, 'no setup: left as it was');
  assert.equal(a.getAttribute('aria-label'), 'Qwen Code setup in the docs');
  assert.equal(paintSetupDocsLink(null, 'codex'), false);
});

test('engineSetupStatus: a chat engine only; a missing CLI is said without a readiness check, path-free; else its readiness row', async () => {
  const asked = [];
  const finding = { engine: 'codex', state: 'missing', reason: 'not-found' };
  const readiness = async (o) => { asked.push(o); return [{ name: 'codex', ready: false, reason: 'not signed in' }, { name: 'goose', ready: false, reason: 'off', broker: true },
    { name: 'claude', ready: false, reason: 'x', cause: 'signin' }]; };
  const seams = (missing) => ({ notInstalled: (e) => (e === missing ? `${e} is not installed.` : null), readiness, env: { WORCA_CODEX_BIN: '/secret/dir/codex' },
    cliCheck: async () => finding, shellApplies: () => false });
  assert.equal(await engineSetupStatus('cursor', seams(null)), null, 'not a chat engine');
  assert.equal(await engineSetupStatus('nope', seams(null)), null);
  const gone = await engineSetupStatus('codex', seams('codex'));
  assert.deepEqual([gone.bin, gone.installed, gone.ready, gone.finding, gone.uses, gone.shell], ['codex', false, false, finding, ['WORCA_CODEX_BIN'], null]);
  assert.match(gone.missing, /wasn't found/);
  assert.ok(!JSON.stringify(gone).includes('/secret'), 'no path');
  assert.deepEqual(asked, [], 'nothing spawned for a CLI that is not there');
  const off = await engineSetupStatus('codex', { ...seams(null), force: true });
  assert.deepEqual([off.installed, off.ready, off.reason, off.finding], [true, false, 'not signed in', null]);
  assert.deepEqual(asked, [{ force: true, testEngine: 'codex' }], 'Check again skips the readiness cache and tests that one CLI');
  const broker = await engineSetupStatus('goose', seams(null));
  assert.deepEqual([broker.broker, broker.ready], [true, false]);
  assert.equal((await engineSetupStatus('qwen', seams(null))).ready, null, 'no readiness row: unknown, not ready');
  assert.deepEqual((await engineSetupStatus('claude', seams(null))).finding, { engine: 'claude', state: 'signin', reason: 'signed-out' });
});

test('engineSetupStatus: shell only for Claude when it applies; engineCheckAgain tests it and names the finding', async () => {
  const readiness = async () => [{ name: 'claude', ready: true, reason: null }, { name: 'codex', ready: true, reason: null }];
  const shellRead = () => ({ file: '~/.zshrc', replaces: ['git'], tested: false, fails: [] });
  const base = { notInstalled: () => null, readiness, shellRead, env: {} };
  assert.equal((await engineSetupStatus('claude', { ...base, shellApplies: () => false })).shell, null, 'hosted, container, identity header or isolation');
  assert.equal((await engineSetupStatus('codex', { ...base, shellApplies: () => true })).shell, null);
  assert.equal((await engineSetupStatus('claude', { ...base, shellApplies: () => true })).shell.tested, false);
  const again = await engineCheckAgain('claude', { ...base, shellApplies: () => true, shellTest: async () => ({ file: '~/.zshrc', replaces: ['git'], tested: true, fails: ['git'] }) });
  assert.deepEqual(again.shell.fails, ['git']);
  assert.deepEqual(again.finding, { engine: 'claude', state: 'shell', reason: 'shell-file', command: 'git', file: '~/.zshrc' });
  assert.equal((await engineCheckAgain('claude', { ...base, shellApplies: () => false, shellTest: async () => { throw new Error('ran'); } })).shell, null);
});

test('engineCheckAgain without an env tests the shell file with the spawn env', async () => {
  const had = process.env.WORCA_BROKER_SECRET;
  process.env.WORCA_BROKER_SECRET = 'x';
  let seen = null;
  try {
    await engineCheckAgain('claude', { notInstalled: () => null, readiness: async () => [{ name: 'claude', ready: true, reason: null }],
      shellRead: () => ({ file: '~/.zshrc', replaces: ['git'], tested: false, fails: [] }), shellApplies: () => true,
      shellTest: async (o) => { seen = o.env; return null; } });
  } finally { if (had === undefined) delete process.env.WORCA_BROKER_SECRET; else process.env.WORCA_BROKER_SECRET = had; }
  assert.ok(seen && !('WORCA_BROKER_SECRET' in seen));
});

test('a signed-out codex gets the signed-out finding', async () => {
  const readiness = async () => [{ name: 'codex', ready: false, reason: 'not signed in', cause: 'signin' }];
  const status = await engineSetupStatus('codex', { notInstalled: () => null, readiness, env: {}, shellApplies: () => false });
  assert.deepEqual(status.finding, { engine: 'codex', state: 'signin', reason: 'signed-out' });
});

const ready = (extra = {}) => ({ bin: 'claude', installed: true, ready: true, reason: null, finding: null, uses: [], shell: null, ...extra });
const finding = (reason, extra = {}) => ({ engine: 'claude', state: reason === 'not-found' ? 'missing' : reason === 'signed-out' ? 'signin' : 'cli', reason, ...extra });

test('setupDialogModel: no status yet reads Checking…', () => {
  const m = setupDialogModel('claude', null);
  assert.deepEqual([m.label, m.word, m.tone, m.lines, m.commands], ['Claude Code', 'Checking…', 'off', [], []]);
});

test('setupDialogModel: ready Claude, a verifiable engine, and the three engines whose sign-in cannot be checked', () => {
  const claude = setupDialogModel('claude', ready());
  assert.deepEqual([claude.word, claude.tone, claude.readyLine, claude.commands, claude.checkPrimary, claude.showCheck],
    ['Ready', 'ok', '`claude` is installed and signed in.', [], false, true]);
  const copilot = setupDialogModel('copilot', ready({ bin: 'copilot' }));
  assert.equal(copilot.readyLine, '`copilot` is installed.');
  assert.deepEqual(copilot.commands, ENGINE_SETUP.copilot.signIn.commands);
  assert.deepEqual(setupDialogModel('codex', ready({ bin: 'codex' })).commands, []);
});

test('setupDialogModel: Uses names both variables and never a value; the shell note names the file and the commands', () => {
  const m = setupDialogModel('claude', ready({ uses: ['WORCA_CLAUDE_BIN', 'ANTHROPIC_BASE_URL'],
    shell: { file: '~/.zshrc', replaces: ['git'], tested: false, fails: [] } }));
  assert.deepEqual(m.notes, ['Uses `WORCA_CLAUDE_BIN` and `ANTHROPIC_BASE_URL`.', '`~/.zshrc` has its own `git`. Check again tests it.']);
  assert.equal(setupDialogModel('claude', ready({ uses: ['A', 'B', 'C'] })).notes[0], 'Uses `A`, `B` and `C`.');
  assert.equal(setupDialogModel('claude', ready({ shell: { file: '~/.zshrc', replaces: ['git', 'node'], tested: false, fails: [] } })).notes[0],
    '`~/.zshrc` has its own `git` and `node`. Check again tests it.');
});

test('setupDialogModel: not found gives the install and sign-in commands, the hint and a primary Check again', () => {
  const f = finding('not-found');
  const m = setupDialogModel('claude', ready({ installed: false, ready: false, finding: f }));
  const t = findingText(f, { label: 'Claude Code', command: 'claude', surface: 'page' });
  assert.deepEqual([m.word, m.tone, m.lines[0].cause, m.lines[0].fix, m.hint], [t.word, t.tone, t.cause, t.fix, t.hint]);
  assert.deepEqual(m.commands, [...ENGINE_SETUP.claude.install, ...ENGINE_SETUP.claude.signIn.commands]);
  assert.deepEqual([m.checkPrimary, m.showCheck, m.readyLine, m.notes], [true, true, '', []]);
});

test('setupDialogModel: a CLI that cannot run and needs a restart has no commands and no Check again', () => {
  const m = setupDialogModel('claude', ready({ ready: false, finding: finding('var-no-file', { variable: 'WORCA_CLAUDE_BIN', fix: 'restart' }) }));
  assert.deepEqual([m.word, m.tone, m.commands, m.showCheck, m.lines[0].restart], ["Can't run", 'fail', [], false, true]);
  assert.match(m.lines[0].cause, /`WORCA_CLAUDE_BIN`/);
});

test('setupDialogModel: signed out is amber with the sign-in commands', () => {
  const m = setupDialogModel('codex', ready({ bin: 'codex', ready: false, finding: finding('signed-out', { engine: 'codex' }) }));
  assert.deepEqual([m.word, m.tone, m.commands], ['Not signed in', 'need', ENGINE_SETUP.codex.signIn.commands]);
});

test('setupDialogModel: a restart-only finding with a failing shell command keeps Check again and shows the worst first', () => {
  const m = setupDialogModel('claude', ready({ ready: false, finding: finding('var-no-file', { variable: 'WORCA_CLAUDE_BIN', fix: 'restart' }),
    shell: { file: '~/.zshrc', replaces: ['git'], tested: true, fails: ['git'] } }));
  assert.equal(m.lines.length, 2);
  assert.deepEqual([m.word, m.showCheck, m.checkPrimary, m.lines[1].tone], ["Can't run", true, true, 'need']);
  assert.match(m.lines[1].cause, /`~\/\.zshrc` replaces `git`/);
});

test('setupDialogModel: a shell finding the answer already names is not added twice', () => {
  const sf = { engine: 'claude', state: 'shell', reason: 'shell-file', command: 'git', file: '~/.zshrc' };
  const m = setupDialogModel('claude', ready({ finding: sf, shell: { file: '~/.zshrc', replaces: ['git'], tested: true, fails: ['git'] } }));
  assert.equal(m.lines.length, 1);
  assert.equal(m.word, 'git fails');
});

test('setupDialogModel: a broker lock is Locked with no Check again; another reason is Not ready', () => {
  const broker = setupDialogModel('goose', ready({ bin: 'goose', ready: false, broker: true, reason: 'This worca runs Claude Code only' }));
  assert.deepEqual([broker.word, broker.tone, broker.showCheck, broker.lines[0].cause], ['Locked', 'off', false, 'This worca runs Claude Code only']);
  const other = setupDialogModel('codex', ready({ bin: 'codex', ready: false, reason: 'No provider key seen' }));
  assert.deepEqual([other.word, other.tone, other.showCheck], ['Not ready', 'need', true]);
});

test('setupDialogModel: the checked line after a manual Check again', () => {
  const line = (status, checked) => setupDialogModel('claude', status, { checked }).checkedLine;
  assert.equal(line(ready(), null), '');
  assert.equal(line(ready(), { ok: false, error: 'An agent cannot run Check again.' }), "Couldn't check just now: An agent cannot run Check again.");
  const shellFail = ready({ shell: { file: '~/.zshrc', replaces: ['git'], tested: true, fails: ['git'] } });
  assert.equal(line(shellFail, { ok: true }), 'Checked just now: git still fails.');
  assert.equal(line(ready({ installed: false, ready: false, finding: finding('not-found') }), { ok: true }), 'Checked just now: still not found.');
  assert.equal(line(ready({ ready: false, finding: finding('var-no-file', { variable: 'X' }) }), { ok: true }), "Checked just now: still can't run.");
  assert.equal(line(ready({ ready: false, finding: finding('signed-out') }), { ok: true }), 'Checked just now: still not signed in.');
  assert.equal(line(ready({ shell: { file: '~/.zshrc', replaces: ['git'], tested: true, fails: [] } }), { ok: true }), 'Checked just now: `git` starts.');
  assert.equal(line(ready(), { ok: true }), 'Checked just now: ready.');
});

test('renderEngineSetup paints the head, the pairs, the commands with a copy button and the checked line', () => {
  const { document: doc } = new JSDOM('<span id="m"></span><h2 id="t"></h2><span id="s"></span><div id="g"></div><div id="c"></div><button id="b" class="btn btn-primary"></button>').window;
  const parts = { mark: doc.getElementById('m'), title: doc.getElementById('t'), state: doc.getElementById('s'), guide: doc.getElementById('g'), status: doc.getElementById('c'), check: doc.getElementById('b') };
  const status = ready({ installed: false, ready: false, finding: finding('not-found') });
  assert.equal(renderEngineSetup(doc, parts, 'claude', setupDialogModel('claude', status, { checked: { ok: true } })), true);
  assert.equal(parts.title.textContent, 'Claude Code');
  assert.deepEqual([parts.state.className, parts.state.textContent], ['mdl-st fail', 'Not found']);
  assert.equal(parts.mark.querySelectorAll('.mdl-mark').length, 1);
  assert.equal(parts.guide.querySelectorAll('.ob-setup-pair > .ob-setup-cause').length, 1);
  assert.equal(parts.guide.querySelectorAll('.ob-setup-pair > .ob-setup-fix').length, 1);
  assert.equal(parts.guide.querySelectorAll('.md-code pre.ob-setup-cmd code').length, 2);
  assert.equal(parts.guide.querySelectorAll('.md-code button[aria-label="Copy command"]').length, 2);
  assert.equal(parts.status.textContent, 'Checked just now: still not found.');
  assert.equal(parts.check.hidden, false);
  assert.equal(parts.check.classList.contains('btn-primary'), true);
  renderEngineSetup(doc, parts, 'claude', setupDialogModel('claude', ready({ ready: false, finding: finding('var-no-file', { variable: 'X', fix: 'restart' }) })));
  assert.equal(parts.check.hidden, true);
  assert.equal(renderEngineSetup(doc, parts, 'cursor', setupDialogModel('cursor', null)), false);
});

test('every note that left the Connect dialog is in its docs section', () => {
  const facts = {
    claude: ['WORCA_CLAUDE_BIN', 'native installer', 'desktop app'],
    codex: ['WORCA_CODEX_BIN', '0.162', 'codex login status'],
    copilot: ['WORCA_COPILOT_BIN', '1.0.100', 'COPILOT_GITHUB_TOKEN'],
    goose: ['WORCA_GOOSE_BIN', '1.56.0', 'GOOGLE_API_KEY'],
    opencode: ['WORCA_OPENCODE_BIN', '2.3.2', 'opencode auth list'],
    qwen: ['WORCA_QWEN_BIN', '0.26.1', '~/.qwen/.env'],
  };
  assert.deepEqual(Object.keys(facts).sort(), Object.keys(ENGINE_SETUP).sort());
  for (const [e, list] of Object.entries(facts)) {
    const text = section(ENGINE_SETUP[e].docsAnchor);
    for (const f of list) assert.ok(text.includes(f), `${e}: ${f}`);
  }
});

test('renderEngineSetup moves the focus from Check again to Close when it hides, unless the dialog is hidden', () => {
  const { document: doc } = new JSDOM('<div id="d"><button id="b"></button><button id="c"></button></div>').window;
  const check = doc.getElementById('b');
  const close = doc.getElementById('c');
  const model = setupDialogModel('claude', ready({ ready: false, finding: finding('var-no-file', { variable: 'X', fix: 'restart' }) }));
  check.focus();
  renderEngineSetup(doc, { check, close }, 'claude', model);
  assert.equal(doc.activeElement, close);
  check.hidden = false;
  doc.getElementById('d').classList.add('hidden');
  check.focus();
  renderEngineSetup(doc, { check, close }, 'claude', model);
  assert.notEqual(doc.activeElement, close);
  check.hidden = false;
  doc.getElementById('d').classList.remove('hidden');
  renderEngineSetup(doc, { check, close }, 'claude', model, { checkHadFocus: true });
  assert.equal(doc.activeElement, close);
});

test('withSignInAnswer: signed-out makes a Sign in finding, signed-in clears one; a cli finding, a missing CLI, a lock and unknown auth stay; the input is not changed', () => {
  const ready = { name: 'claude', installed: true, ready: true, reason: null, finding: null };
  const out = { claude: { auth: 'signed-out' } };
  const inn = { claude: { auth: 'signed-in' } };
  const frozen = Object.freeze({ ...ready });
  const signedOut = withSignInAnswer(frozen, out);
  assert.deepEqual([signedOut.ready, signedOut.finding], [false, { engine: 'claude', state: 'signin', reason: 'signed-out' }]);
  assert.equal(setupDialogModel('claude', signedOut).word, 'Not signed in');
  const cleared = withSignInAnswer(signedOut, inn);
  assert.deepEqual([cleared.ready, cleared.finding, cleared.reason], [true, null, null]);
  for (const status of [
    { ...ready, ready: false, finding: { engine: 'claude', state: 'cli', reason: 'other' } },
    { ...ready, installed: false, finding: { engine: 'claude', state: 'missing', reason: 'not-found' } },
    { ...ready, ready: false, broker: true },
  ]) assert.equal(withSignInAnswer(status, out), status);
  for (const o of [{ claude: { auth: null } }, { claude: { auth: 'unknown' } }, null, undefined]) assert.equal(withSignInAnswer(ready, o), ready);
  assert.equal(withSignInAnswer(null, out), null);
});

test('signInCommand reads the setup entry, then the CLI-only list', () => {
  assert.equal(signInCommand('codex'), 'codex login');
  assert.equal(signInCommand('claude'), 'claude');
  assert.equal(signInCommand('cursor'), 'cursor-agent login');
  assert.equal(signInCommand('gemini'), 'agy login');
  assert.equal(signInCommand('nope'), null);
  assert.equal(signInCommand(undefined), null);
});

test('a ready status with a reason says is installed and shows the reason as the first note', () => {
  const m = setupDialogModel('opencode', ready({ bin: 'opencode', uses: ['OPENCODE_X'], reason: "no provider credentials in the agent's environment." }));
  assert.equal(m.readyLine, '`opencode` is installed.');
  assert.equal(m.notes[0], "No provider credentials in the agent's environment.");
  assert.equal(m.notes[1], 'Uses `OPENCODE_X`.');
});

test('a ready status whose sign-in could not be checked says is installed', () => {
  const m = setupDialogModel('codex', ready({ bin: 'codex', reason: 'could not check the sign-in' }));
  assert.equal(m.readyLine, '`codex` is installed.');
  assert.deepEqual(m.notes, ['Could not check the sign-in.']);
});

test('no readiness row says is installed', () => {
  assert.equal(setupDialogModel('codex', ready({ bin: 'codex', ready: null })).readyLine, '`codex` is installed.');
});

test('setupDialogModel: other-side shows the install commands and Check again', () => {
  const m = setupDialogModel('claude', ready({ ready: false, finding: finding('other-side', { worcaIn: 'wsl' }) }));
  assert.deepEqual([m.word, m.showCheck, m.lines[0].fix], ["Can't run", true, 'Install Claude Code inside WSL.']);
  assert.ok(m.commands.length > 0);
});

test('setupDialogModel: other-side through a variable shows no commands and no Check again', () => {
  const m = setupDialogModel('claude', ready({ ready: false, finding: finding('other-side', { worcaIn: 'wsl', variable: 'WORCA_CLAUDE_BIN', fix: 'restart' }) }));
  assert.deepEqual(m.commands, []);
  assert.equal(m.showCheck, false);
  assert.equal(m.lines[0].fix, 'Correct it, then restart Worca.');
});
