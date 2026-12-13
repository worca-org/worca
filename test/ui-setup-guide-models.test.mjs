// test/ui-setup-guide-models.test.mjs
// ui/public/setup-assistant/step-models.mjs and copilot-flow.mjs — the setup guide's Models step in jsdom (boards 06–08,
// 17, 21, 33–39): the built-in card and its sign-in, GitHub Copilot (plan, GHE.com host, device sign-in, the asks, the
// credential broker), OpenAI-compatible and Anthropic-compatible, the model checklist, the right panel and "Keys are
// saved". Ported from the old dialog's rows (test/ui-setup-assistant.test.mjs, line numbers in each name's comment) with
// the "Model access" → "Models" and "sa-" → "sg-" word changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { checkRows } from './helpers/rows.mjs';
import { pressEscape, discardPrompt } from './helpers/popups.mjs';
import { GHE_HOST_LINE, COPILOT_MOVE_LINE } from '../ui/public/setup-assistant/answers.mjs';
import { vaultChoiceView } from '../ui/public/setup-assistant/step-models.mjs';
import {
  open, reply, deferred, settle, focus, providerReads, check, SETTINGS, PROVIDERS, BROKER, CATALOG, DETECT, STEPS3, COPILOT_ROUTES,
} from './helpers/setup-guide-rig.mjs';

const builtin = (h) => h.$('.sg-provider[data-provider="builtin"]');
/** A connected Copilot card folds its plan behind Change plan: open it. */
async function showPlan(h) { if (h.$('.sg-cp-plan')) await h.click('.sg-cp-plan'); }
/** The names the Copilot checklist offers (it is opened first). */
async function offered(h) {
  const t = h.$('.sg-pick-toggle[data-value="copilot"]');
  if (t && t.getAttribute('aria-expanded') !== 'true') await h.click(t);
  return h.$$('.sg-pick[data-kind="copilot"] .sg-pick-name').map((n) => n.textContent).join(' | ');
}
/**
 * A change that Apply sends: the per-run limit 5 → 7, then Review and Apply. The Preferences painter lands with Task 9,
 * so the answer is written the way its field writes it (the guide's answers), not typed.
 */
async function applyLimit(h, value = 7) {
  h.state().answers.work.pipelineCostLimitUsd = value;
  await h.nav('review');
  await h.click('.sg-primary');
}

// ── Models › the built-in card (Claude Code) ──

// :1076
test('Models › Claude: Sign in again shows the terminal steps; Check again reads past the cache', async () => {
  let signedIn = true;
  const recheck = () => reply({ checks: [check('claude', signedIn ? 'ok' : 'no'), check('git', 'ok'), check('direct', 'ok')] });
  const h = await open({ entry: 'rerun', routes: { '/api/setup/detect?recheck=1': () => recheck() } });
  try {
    await h.goTo('models');
    assert.equal(builtin(h).querySelector('.sg-provider-name').textContent, 'Built in to Claude Code');
    assert.equal(builtin(h).querySelector('.badge').textContent, 'Included');
    await h.click('.sg-claude-relogin');
    assert.match(builtin(h).textContent, /run claude, then \/logout and \/login/);
    await h.click('.sg-recheck');
    assert.ok(h.log.some((r) => r.url === '/api/setup/detect?recheck=1'));
    assert.match(builtin(h).textContent, /Checked just now: signed in\./);
    assert.equal(h.$('.sg-recheck'), null, 'the steps close once it is signed in');
    signedIn = false;
    await h.click('.sg-claude-relogin');
    await h.click('.sg-recheck');
    assert.match(builtin(h).textContent, /Run claude, then \/login, in a terminal/, 'signed out now: the sign-in steps');
    assert.match(builtin(h).textContent, /Checked just now: still not signed in\./);
    assert.equal(builtin(h).querySelector('.badge').textContent, 'Optional');
  } finally { h.close(); }
});

// :1097
test('Models › Claude: Check again is busy while it checks, then says what it found every time, and why when it fails', async () => {
  const dir = '/tmp/scratch-home/.claude';
  const signedOut = { checks: [check('claude', 'no', { facts: { configDirectory: dir } }), check('git', 'ok'), check('direct', 'ok')] };
  let gate = null; let fail = false;
  const answer = async () => { if (gate) await gate.promise; return fail ? reply({ error: 'detect broke' }, 500) : reply(signedOut); };
  const h = await open({ entry: 'rerun', detect: signedOut, routes: { '/api/setup/detect?recheck=1': () => answer() } });
  try {
    await h.goTo('models');
    const where = () => builtin(h).querySelector('.sg-claude-where')?.textContent;
    await h.click('.sg-claude-signin');
    assert.equal(where(), `Worca checked ${dir}. If your terminal is signed in, Worca may be running with a different HOME or CLAUDE_CONFIG_DIR.`);
    gate = deferred();
    const b = h.$('.sg-recheck'); b.focus();
    await h.click(b);
    assert.equal(b.textContent, 'Checking…');
    assert.equal(b.disabled, true, 'busy while the detect runs');
    assert.equal(h.doc.activeElement, b, 'the pressed button keeps the focus');
    b.dispatchEvent(new h.window.Event('click', { bubbles: true }));   // a press on the disabled button still dispatches
    await h.settle();
    await h.goTo('models');                                             // a repaint while it checks
    assert.equal(h.$('.sg-recheck').textContent, 'Checking…', 'a repaint keeps it busy');
    assert.equal(h.$('.sg-recheck').disabled, true);
    gate.resolve(); gate = null; await h.settle();
    assert.equal(h.log.filter((r) => r.url === '/api/setup/detect?recheck=1').length, 1, 'one check for the two presses');
    assert.equal(h.$('.sg-recheck').textContent, 'Check again');
    assert.equal(h.$('.sg-recheck').disabled, false);
    assert.match(builtin(h).textContent, /Checked just now: still not signed in\./, 'an unchanged answer still shows it was asked');
    assert.ok(where(), 'still signed out: where it was checked stays');
    fail = true;
    await h.click('.sg-recheck');
    assert.match(builtin(h).textContent, /Couldn't check just now: detect broke/);
    assert.doesNotMatch(builtin(h).textContent, /Checked just now/, 'the old answer is replaced');
    assert.equal(h.$('.sg-recheck').disabled, false, 'usable again after a failure');
    fail = false;
    signedOut.checks = [check('claude', 'ok'), check('git', 'ok'), check('direct', 'ok')];
    await h.click('.sg-recheck');
    assert.match(builtin(h).textContent, /Included.*Checked just now: signed in\./);
    assert.equal(where(), undefined, 'signed in: no folder line');
  } finally { h.close(); }
});

// :1138
test('Models › Claude: a sign-in panel that names no folder (CLI not found) shows no "Worca checked" line', async () => {
  const notFound = { checks: [check('claude', 'no'), check('git', 'ok'), check('direct', 'ok')] };
  const h = await open({ entry: 'rerun', detect: notFound });
  try {
    await h.goTo('models');
    await h.click('.sg-claude-signin');
    assert.ok(builtin(h).querySelector('.sg-recheck'), 'the sign-in panel is shown');
    assert.equal(builtin(h).querySelector('.sg-claude-where'), null);
    assert.doesNotMatch(builtin(h).textContent, /Worca checked/);
  } finally { h.close(); }
});

// ── Models › GitHub Copilot ──

test('Models › Copilot: Use another account asks first, signs out, then runs the device sign-in here', async () => {
  const providers = { ...PROVIDERS, copilot: { connected: true, accountType: 'individual', login: 'jdoe' } };
  const h = await open({ entry: 'rerun', providers, routes: { ...COPILOT_ROUTES([reply({ ok: true, login: 'acme-dev' })]), '/api/providers/copilot/logout': reply({ ok: true }) } });
  try {
    await h.goTo('models');
    assert.match(h.$('.sg-cp').textContent, /Connected as @jdoe/);
    await h.click('.sg-cp-switch');
    assert.match(h.$('.sg-cp').textContent, /Models bridged through Copilot stop working until you sign in again\./);
    assert.equal(h.log.some((r) => r.url === '/api/providers/copilot/logout'), false, 'nothing happens before the confirm');
    await h.click('.sg-cp-switch-go');
    assert.ok(h.log.some((r) => r.url === '/api/providers/copilot/logout' && r.method === 'POST'));
    assert.equal(h.$('.mv-cp-code').textContent, 'ABCD-1234', 'the device sign-in starts in the dialog');
    await h.flush();
    assert.match(h.$('.sg-cp').textContent, /Connected as @acme-dev/);
  } finally { h.close(); }
});

test('Models › Copilot: the waiting line names the host the sign-in started on; github.com when the answer names none', async () => {
  const tenant = { ...COPILOT_ROUTES(), '/api/providers/copilot/login': reply({ deviceCode: 'd1', userCode: 'ABCD-1234', interval: 0, host: 'acme.ghe.com', verificationUri: 'https://acme.ghe.com/login/device' }) };
  const h = await open({ routes: tenant });
  try {
    await h.goTo('models');
    await h.click('.sg-cp-signin');
    assert.equal(h.$('.mv-cp-status').textContent, 'Waiting for approval on acme.ghe.com…');
    assert.equal(h.$('.mv-cp-open').href, 'https://acme.ghe.com/login/device');
  } finally { h.close(); }
  const plain = await open({ routes: COPILOT_ROUTES() });
  try {
    await plain.goTo('models');
    await plain.click('.sg-cp-signin');
    assert.equal(plain.$('.mv-cp-status').textContent, 'Waiting for approval on github.com…');
  } finally { plain.close(); }
});

// ── Models › Copilot › a GHE.com tenant ──

const copilotOn = (over = {}) => ({ ...PROVIDERS, copilot: { connected: false, login: null, accountType: 'individual', enterpriseHost: null, githubHost: 'github.com', ...over } });
/** What the server answers once the tenant is saved: the PATCH answer is providersState(). */
const TENANT = (over = {}) => copilotOn({ accountType: 'ghe-com', enterpriseHost: 'acme.ghe.com', githubHost: 'acme.ghe.com', ...over });
const TENANT_LOGIN = { deviceCode: 'd1', userCode: 'ABCD-1234', verificationUri: 'https://acme.ghe.com/login/device', interval: 0, host: 'acme.ghe.com' };
/** The Copilot routes for a tenant: PATCH /api/providers/copilot, then the login and its polls on acme.ghe.com. */
const TENANT_ROUTES = ({ patch = reply(TENANT()), pollAnswers = [reply({ ok: true, login: 'jdoe' })] } = {}) => ({
  ...COPILOT_ROUTES(pollAnswers), '/api/providers/copilot': patch, '/api/providers/copilot/login': reply(TENANT_LOGIN),
});
const planButton = (h, plan) => h.$(`.sg-copilot .sg-cp-plans button[data-value="${plan}"]`);
const hostField = (h) => h.field('access.copilot.enterpriseHost');
/** Pick a plan; a connected card shows its plans after Change plan. */
const plan = async (h, v) => { await showPlan(h); await h.click(planButton(h, v)); };
const patches = (h) => h.log.filter((r) => r.url === '/api/providers/copilot' && r.method === 'PATCH');
const logins = (h) => h.log.filter((r) => r.url === '/api/providers/copilot/login' && r.method === 'POST');

test('Models › Copilot › GHE.com tenant: host field for GHE.com only; Sign in PATCHes plan and host before the login; the wait and the link name the tenant; Apply sends no account change', async () => {
  const h = await open({ entry: 'rerun', routes: { ...TENANT_ROUTES(), '/api/setup/apply': reply({ id: 'stp_1', steps: STEPS3 }, 202) } });
  try {
    await h.goTo('models');
    assert.deepEqual(h.$$('.sg-copilot .sg-cp-plans button').map((b) => b.textContent), ['Individual', 'Business', 'Enterprise', 'GHE.com tenant']);
    assert.equal(hostField(h), undefined, 'no host field for Individual');
    await plan(h, 'ghe-com');
    assert.equal(planButton(h, 'ghe-com').getAttribute('aria-pressed'), 'true');
    assert.equal(hostField(h).closest('.field').querySelector('label').textContent, 'GHE.com host');
    assert.equal(hostField(h).placeholder, 'acme.ghe.com');
    assert.match(hostField(h).closest('.field').textContent, /Your tenant\. Sign-in, models and quota then use it\./);
    assert.equal(h.status().textContent, GHE_HOST_LINE, 'Next waits for a host');
    await h.type('access.copilot.enterpriseHost', ' https://Acme.ghe.com/ ');
    await h.click('.sg-cp-signin');
    assert.equal(patches(h).length, 1);
    assert.deepEqual(patches(h)[0].body, { accountType: 'ghe-com', enterpriseHost: 'acme.ghe.com', agreedSignOut: null });
    assert.ok(h.log.indexOf(patches(h)[0]) < h.log.indexOf(logins(h)[0]), 'the plan is saved before the sign-in starts');
    assert.equal(h.$('.mv-cp-status').textContent, 'Waiting for approval on acme.ghe.com…');
    assert.equal(h.$('.mv-cp-open').getAttribute('href'), 'https://acme.ghe.com/login/device');
    assert.equal(h.$('.mv-cp-open').textContent, 'Open acme.ghe.com/login/device');
    await h.flush();
    assert.match(h.$('.sg-copilot').textContent, /Connected as @jdoe/);
    assert.equal(h.status().textContent, '', 'signed in on the tenant: nothing asks to move');
    await h.goTo('review');
    await h.click('.sg-primary');
    assert.deepEqual(h.applies().at(-1).body.access.copilot, { signIn: true }, 'the tenant is saved already: Apply sends no account change');
  } finally { h.close(); }
});

test('GHE.com without a valid host: Sign in refuses with GHE_HOST_LINE, the host field marked aria-invalid, and no PATCH or login sent', async () => {
  const h = await open({ entry: 'rerun', routes: TENANT_ROUTES() });
  try {
    await h.goTo('models');
    await plan(h, 'ghe-com');
    for (const typed of ['', 'acme.ghe.com/x']) {
      if (typed) await h.type('access.copilot.enterpriseHost', typed);
      await h.click('.sg-cp-signin');
      assert.equal(h.status().textContent, GHE_HOST_LINE, JSON.stringify(typed));
      assert.ok(h.status().classList.contains('err'), 'shown as the error');
      assert.equal(hostField(h).getAttribute('aria-invalid'), 'true');
      assert.equal(h.doc.activeElement, hostField(h));
      assert.equal(patches(h).length, 0); assert.equal(logins(h).length, 0);
      assert.equal(h.$('.mv-cp-code'), null);
      assert.equal(h.$('.sg-cp-signin').disabled, false, 'nothing is in flight');
    }
  } finally { h.close(); }
});

test('Sign in with the saved plan and host sends no PATCH; a refused PATCH shows its message and starts no login', async () => {
  const same = await open({ entry: 'rerun', providers: TENANT(), routes: TENANT_ROUTES() });
  try {
    await same.goTo('models');
    assert.equal(hostField(same).value, 'acme.ghe.com', 'the saved host fills the field');
    await same.click('.sg-cp-signin');
    assert.equal(patches(same).length, 0, 'the saved plan and host: nothing to save');
    assert.equal(logins(same).length, 1);
    assert.equal(same.$('.mv-cp-status').textContent, 'Waiting for approval on acme.ghe.com…');
  } finally { same.close(); }
  // Only a refusal that names the host marks the host field; any other (a settings write error) leaves it alone.
  const HOST_ERROR = 'enterpriseHost must be a GHE.com host like acme.ghe.com, with no path, port or credentials';
  for (const [patch, text, marked] of [[reply({ error: 'Not allowed here' }, 400), 'Not allowed here', false], [reply({ error: HOST_ERROR }, 400), HOST_ERROR, true],
    [reply({}, 200), "Couldn't save the GitHub Copilot plan", false]]) {
    const refused = await open({ entry: 'rerun', routes: TENANT_ROUTES({ patch }) });
    try {
      await refused.goTo('models');
      await plan(refused, 'ghe-com');
      await refused.type('access.copilot.enterpriseHost', 'acme.ghe.com');
      await refused.click('.sg-cp-signin');
      assert.equal(patches(refused).length, 1);
      assert.equal(logins(refused).length, 0, 'no login after a refused save, or an answer that is not the providers state');
      assert.equal(refused.status().textContent, text);
      assert.equal(hostField(refused).getAttribute('aria-invalid'), marked ? 'true' : null, text);
      assert.equal(refused.$('.sg-cp-signin').disabled, false, 'Sign in is ready again');
      assert.equal(refused.$('.mv-cp-code'), null);
    } finally { refused.close(); }
  }
});

const polls = (h) => h.log.filter((r) => r.url.startsWith('/api/providers/copilot/login/'));

test('a plan pick or a host edit while a code is pending cancels it: the code box goes, no poll runs, no answer changes', async () => {
  const pick = await open({ entry: 'rerun', providers: TENANT(), routes: TENANT_ROUTES() });
  try {
    await pick.goTo('models');
    await pick.click('.sg-cp-signin');
    assert.equal(pick.$('.mv-cp-code').textContent, 'ABCD-1234');
    assert.equal(pick.queue.length, 1, 'the poll is armed');
    await plan(pick, 'business');
    assert.equal(pick.$('.mv-cp-code'), null, 'the code box is gone');
    assert.equal(pick.queue.length, 0, 'no poll timer is left');
    await pick.flush();
    assert.equal(polls(pick).length, 0, 'the dropped code is never polled');
    assert.doesNotMatch(pick.$('.sg-copilot').textContent, /Connected as/);
    assert.equal(pick.$('.sg-cp-signin').disabled, false);
  } finally { pick.close(); }

  const edit = await open({ entry: 'rerun', providers: TENANT(), routes: TENANT_ROUTES() });
  try {
    await edit.goTo('models');
    await edit.click('.sg-cp-signin');
    assert.equal(edit.queue.length, 1);
    await edit.type('access.copilot.enterpriseHost', 'globex.ghe.com');
    assert.equal(edit.$('.mv-cp-code'), null, 'a host edit drops the code too');
    assert.equal(edit.queue.length, 0);
    await edit.flush();
    assert.equal(polls(edit).length, 0);
    assert.equal(hostField(edit).value, 'globex.ghe.com', 'what was typed stays');
    assert.equal(edit.log.some((r) => r.url === '/api/providers/copilot/models'), false);
  } finally { edit.close(); }

  // A poll already on the wire when the plan changes: its approval must not connect the answer or load models.
  const gate = deferred();
  const inFlight = await open({ entry: 'rerun', providers: TENANT(), routes: { ...TENANT_ROUTES(), '/api/providers/copilot/login/': () => gate.promise } });
  try {
    await inFlight.goTo('models');
    await inFlight.click('.sg-cp-signin');
    const flushing = inFlight.flush();
    await inFlight.settle();
    assert.equal(polls(inFlight).length, 1, 'the poll is on the wire');
    await plan(inFlight, 'business');
    gate.resolve(reply({ ok: true, login: 'jdoe' }));
    await flushing; await inFlight.settle();
    assert.doesNotMatch(inFlight.$('.sg-copilot').textContent, /Connected as/);
    assert.equal(inFlight.log.some((r) => r.url === '/api/providers/copilot/models'), false, 'no models for a superseded sign-in');
    assert.equal(inFlight.queue.length, 0);
  } finally { inFlight.close(); }
});

test('a plan change while the save is in flight starts no login; the Sign in button stays disabled until that save answers', async () => {
  const save = deferred();
  const h = await open({ entry: 'rerun', routes: { ...TENANT_ROUTES(), '/api/providers/copilot': (_o, n) => (n === 1 ? save.promise : reply(copilotOn({ accountType: 'business' }))) } });
  try {
    await h.goTo('models');
    await plan(h, 'ghe-com');
    await h.type('access.copilot.enterpriseHost', 'acme.ghe.com');
    await h.click('.sg-cp-signin');
    assert.equal(patches(h).length, 1);
    assert.equal(h.$('.sg-cp-signin').disabled, true, 'busy while the save is out');
    await plan(h, 'business');
    assert.equal(h.$('.sg-cp-signin').disabled, true, 'a plan change does not free the button before the save answers');
    save.resolve(reply(TENANT()));
    await h.settle();
    assert.equal(logins(h).length, 0, 'the overtaken sign-in starts no login');
    assert.equal(h.$('.mv-cp-code'), null);
    assert.equal(h.$('.sg-cp-signin').disabled, false, 'free once the save answered');
    assert.equal(planButton(h, 'business').getAttribute('aria-pressed'), 'true', 'the screen keeps the new plan');
    await h.click('.sg-cp-signin');
    assert.equal(patches(h).length, 2);
    assert.deepEqual(patches(h)[1].body, { accountType: 'business', agreedSignOut: null }, 'the saved tenant is replaced by what the screen shows');
    assert.equal(logins(h).length, 1);
  } finally { h.close(); }
});

const moveAsk = (h) => h.$('.sg-cp-move');

test('connected on github.com: picking GHE.com asks inline (sign-out line names @jdoe and github.com), blocks Next with COPILOT_MOVE_LINE and sends nothing; Cancel restores Individual and the saved host; Switch and sign in PATCHes once and signs in on the tenant', async () => {
  const h = await open({ entry: 'rerun', providers: copilotOn({ connected: true, login: 'jdoe' }), routes: TENANT_ROUTES() });
  try {
    await h.goTo('models');
    assert.match(h.$('.sg-copilot').textContent, /Connected as @jdoe/);
    assert.equal(moveAsk(h), null, 'nothing asked yet');
    await plan(h, 'ghe-com');
    assert.ok(moveAsk(h), 'the ask shows');
    assert.ok(moveAsk(h).querySelector('.badge.amber'));
    assert.equal(moveAsk(h).querySelector('.sg-cp-move-title').textContent, 'Switch to your GHE.com tenant?', 'no valid host yet');
    assert.match(moveAsk(h).textContent, /This signs you out of GitHub Copilot \(@jdoe\), because the sign-in belongs to github\.com\./);
    assert.equal(h.$('.sg-cp-switch'), null, 'Use another account is not offered while the ask is up');
    assert.equal(h.writes().length, 0, 'nothing sent by a pick');
    // A confirm while the host is not valid sends nothing.
    await h.click('.sg-cp-move-go');
    assert.equal(h.status().textContent, GHE_HOST_LINE); assert.ok(h.status().classList.contains('err'));
    assert.equal(hostField(h).getAttribute('aria-invalid'), 'true');
    assert.equal(h.writes().length, 0);
    // The title follows the typed host in place, without rebuilding the field.
    const field = hostField(h); const title = moveAsk(h).querySelector('.sg-cp-move-title');
    await h.type('access.copilot.enterpriseHost', ' https://Acme.ghe.com/ ');
    assert.equal(hostField(h), field, 'the host field is not rebuilt by typing');
    assert.equal(title.isConnected, true);
    assert.equal(title.textContent, 'Switch to acme.ghe.com?');
    assert.equal(h.status().textContent, COPILOT_MOVE_LINE);
    assert.equal(h.next().disabled, true, 'Next waits for the choice');
    assert.equal(h.writes().length, 0);
    // Cancel: back to Individual and the saved host, nothing sent.
    await h.click('.sg-cp-move-cancel');
    assert.equal(planButton(h, 'individual').getAttribute('aria-pressed'), 'true');
    assert.equal(moveAsk(h), null); assert.equal(hostField(h), undefined);
    assert.ok(h.$('.sg-cp-switch'), 'Use another account is back');
    assert.equal(h.writes().length, 0, 'Cancel sends nothing');
    assert.equal(h.next().disabled, false);
    await plan(h, 'ghe-com');
    assert.equal(hostField(h).value, '', 'the saved host (none) came back, not the cancelled text');
    // Switch and sign in: one PATCH, then the device flow on the tenant.
    await h.type('access.copilot.enterpriseHost', 'acme.ghe.com');
    await h.click('.sg-cp-move-go');
    assert.equal(patches(h).length, 1, 'one save, no second one from the sign-in');
    assert.deepEqual(patches(h)[0].body, { accountType: 'ghe-com', enterpriseHost: 'acme.ghe.com', agreedSignOut: { host: 'github.com', login: 'jdoe' } });
    assert.equal(logins(h).length, 1);
    assert.ok(h.log.indexOf(patches(h)[0]) < h.log.indexOf(logins(h)[0]));
    assert.equal(moveAsk(h), null);
    assert.equal(h.$('.mv-cp-code').textContent, 'ABCD-1234');
    assert.equal(h.$('.mv-cp-status').textContent, 'Waiting for approval on acme.ghe.com…');
    await h.flush();
    assert.match(h.$('.sg-copilot').textContent, /Connected as @jdoe/);
    assert.equal(moveAsk(h), null, 'signed in on the tenant: no ask');
    assert.equal(h.next().disabled, false);
  } finally { h.close(); }
});

test('connected: a Business pick (same GitHub host) asks nothing and keeps Use another account', async () => {
  const h = await open({ entry: 'rerun', providers: copilotOn({ connected: true, login: 'jdoe' }), routes: TENANT_ROUTES() });
  try {
    await h.goTo('models');
    await plan(h, 'business');
    assert.equal(moveAsk(h), null);
    assert.ok(h.$('.sg-cp-switch'), 'Use another account stays');
    assert.equal(h.next().disabled, false);
    assert.equal(h.writes().length, 0);
  } finally { h.close(); }
});

test('connected: leaving a tenant for Individual asks, and a server that keeps the sign-in (a token from the shell) starts no new flow', async () => {
  const h = await open({ entry: 'rerun', providers: TENANT({ connected: true, login: 'jdoe' }),
    routes: { ...TENANT_ROUTES({ patch: reply(copilotOn({ connected: true, login: 'jdoe' })) }) } });
  try {
    await h.goTo('models');
    await showPlan(h);
    assert.equal(hostField(h).value, 'acme.ghe.com');
    await plan(h, 'individual');
    assert.equal(moveAsk(h).querySelector('.sg-cp-move-title').textContent, 'Switch to github.com?');
    assert.match(moveAsk(h).textContent, /because the sign-in belongs to acme\.ghe\.com\./);
    await h.click('.sg-cp-move-go');
    assert.deepEqual(patches(h).map((r) => r.body), [{ accountType: 'individual', agreedSignOut: { host: 'acme.ghe.com', login: 'jdoe' } }]);
    assert.equal(logins(h).length, 0, 'the server still holds a sign-in: nothing to sign in to');
    assert.match(h.$('.sg-copilot').textContent, /Connected as @jdoe/);
    assert.equal(moveAsk(h), null);
    assert.equal(h.$('.mv-cp-code'), null);
  } finally { h.close(); }
});

test('Skip step and the ask\'s Cancel wait while a Copilot save is in flight: the move goes on, on the answers on screen, and signs in once', async () => {
  const save = deferred();
  const h = await open({ entry: 'rerun', providers: copilotOn({ connected: true, login: 'jdoe' }), routes: { ...TENANT_ROUTES(), '/api/providers/copilot': () => save.promise } });
  try {
    await h.goTo('models');
    await plan(h, 'ghe-com');
    await h.type('access.copilot.enterpriseHost', 'acme.ghe.com');
    await h.click('.sg-cp-move-go');
    assert.equal(patches(h).length, 1);
    assert.equal(h.$('.sg-second').textContent, 'Skip step');
    assert.equal(h.$('.sg-second').disabled, true, 'Skip would reset the answers the save and the sign-in are about to use');
    assert.equal(h.$('.sg-cp-move-cancel').disabled, true, 'the save is already out: Cancel cannot send nothing');
    await h.click('.sg-second'); await h.click('.sg-cp-move-cancel');
    assert.equal(h.title(), 'Give Claude Code its models', 'still on the step');
    assert.equal(planButton(h, 'ghe-com').getAttribute('aria-pressed'), 'true');
    save.resolve(reply(TENANT()));
    await h.settle();
    assert.equal(patches(h).length, 1, 'no second save');
    assert.equal(logins(h).length, 1);
    assert.equal(h.$('.mv-cp-code').textContent, 'ABCD-1234');
    assert.equal(h.$('.sg-second').disabled, false, 'free once the save answered');
  } finally { h.close(); }
});

test('Skip step with a code pending drops the code and its poll, so nothing connects the reset answers; a poll already on the wire is ignored', async () => {
  const pending = await open({ entry: 'rerun', providers: copilotOn(), routes: TENANT_ROUTES() });
  try {
    await pending.goTo('models');
    await plan(pending, 'ghe-com');
    await pending.type('access.copilot.enterpriseHost', 'acme.ghe.com');
    await pending.click('.sg-cp-signin');
    assert.equal(pending.queue.length, 1, 'the poll is armed');
    await pending.click('.sg-second');
    assert.equal(pending.queue.length, 0, 'no poll timer is left');
    await pending.flush();
    assert.equal(polls(pending).length, 0);
    await pending.goTo('models');
    assert.equal(pending.$('.mv-cp-code'), null);
    assert.equal(planButton(pending, 'ghe-com').getAttribute('aria-pressed'), 'true', 'the reset answers are the saved tenant');
    assert.equal(hostField(pending).value, 'acme.ghe.com');
    assert.equal(pending.$('.sg-cp-signin').disabled, false);
  } finally { pending.close(); }

  const gate = deferred();
  const inFlight = await open({ entry: 'rerun', providers: TENANT(), routes: { ...TENANT_ROUTES(), '/api/providers/copilot/login/': () => gate.promise } });
  try {
    await inFlight.goTo('models');
    await inFlight.click('.sg-cp-signin');
    const flushing = inFlight.flush(); await inFlight.settle();
    assert.equal(polls(inFlight).length, 1, 'the poll is on the wire');
    await inFlight.click('.sg-second');
    gate.resolve(reply({ ok: true, login: 'jdoe' }));
    await flushing; await inFlight.settle();
    await inFlight.goTo('models');
    assert.doesNotMatch(inFlight.$('.sg-copilot').textContent, /Connected as/);
    assert.equal(inFlight.log.some((r) => r.url === '/api/providers/copilot/models'), false, 'no models for a superseded sign-in');
  } finally { inFlight.close(); }
});

const OLD_MODELS = { models: [{ id: 'old-model', name: 'Old Account Model', catalogId: 'copilot-old-model', inCatalog: false }] };

test('a model list on the wire when a move overtakes it is dropped: the old account\'s models never show, and the next Models step asks again', async () => {
  // The sign-in's own list: its poll answered ok, /models is pending, then Individual → GHE.com tenant is confirmed.
  const tail = deferred();
  const h = await open({ entry: 'rerun', providers: copilotOn(), routes: { ...TENANT_ROUTES(), '/api/providers/copilot/models': (_o, n) => (n === 1 ? tail.promise : reply({ models: [] })) } });
  try {
    await h.goTo('models');
    await h.click('.sg-cp-signin');
    const flushing = h.flush(); await h.settle();
    await plan(h, 'ghe-com');
    await h.type('access.copilot.enterpriseHost', 'acme.ghe.com');
    await h.click('.sg-cp-move-go');
    assert.equal(logins(h).length, 2, 'the move signs in on the tenant');
    tail.resolve(reply(OLD_MODELS));
    await flushing; await h.settle();
    assert.equal(h.state().copilotModels.some((m) => m.id === 'old-model'), false, 'the overtaken list never lands');
    await h.goTo('models');
    assert.doesNotMatch(await offered(h), /Old Account Model/);
  } finally { h.close(); }

  // The Models step's own fetch: opening Models again and a host edit overtake it.
  const list = deferred();
  const step = await open({ entry: 'rerun', providers: copilotOn({ connected: true, login: 'jdoe' }),
    routes: { ...TENANT_ROUTES(), '/api/providers/copilot/models': (_o, n) => (n === 1 ? list.promise : reply({ models: [{ ...OLD_MODELS.models[0], id: 'new-model', name: 'New Account Model', catalogId: 'copilot-new-model' }] })) } });
  const modelReads = () => step.log.filter((r) => r.url === '/api/providers/copilot/models').length;
  try {
    await step.goTo('models');
    assert.equal(modelReads(), 1);
    await step.goTo('models');
    await plan(step, 'ghe-com');
    list.resolve(reply(OLD_MODELS)); await step.settle();
    await step.goTo('models');
    assert.equal(modelReads(), 2, 'the dropped list leaves the step free to ask again');
    assert.doesNotMatch(await offered(step), /Old Account Model/);
    assert.match(await offered(step), /New Account Model/);
  } finally { step.close(); }
});

test('a refusal on screen goes with the plan pick or the ask\'s Cancel that makes it moot', async () => {
  const ask = await open({ entry: 'rerun', providers: copilotOn({ connected: true, login: 'jdoe' }), routes: TENANT_ROUTES() });
  try {
    await ask.goTo('models');
    for (const leave of [() => ask.click('.sg-cp-move-cancel'), () => ask.click(planButton(ask, 'individual'))]) {
      await plan(ask, 'ghe-com');
      await ask.click('.sg-cp-move-go');
      assert.equal(ask.status().textContent, GHE_HOST_LINE);
      await leave();
      assert.equal(ask.status().textContent, '', 'the host line is stale once the plan is not GHE.com');
      assert.equal(ask.status().classList.contains('err'), false);
      assert.equal(ask.next().disabled, false);
    }
  } finally { ask.close(); }
  const signIn = await open({ entry: 'rerun', routes: TENANT_ROUTES() });
  try {
    await signIn.goTo('models');
    await plan(signIn, 'ghe-com');
    await signIn.click('.sg-cp-signin');
    assert.equal(signIn.status().textContent, GHE_HOST_LINE);
    await plan(signIn, 'individual');
    assert.equal(signIn.status().textContent, 'Sign in to GitHub Copilot to continue', 'only the gate speaks now');
    assert.equal(signIn.status().classList.contains('err'), false);
  } finally { signIn.close(); }
});

test('Use another account: one sign-out at a time (the button waits for its answer); a plan pick meanwhile leaves the account signed out and starts no sign-in', async () => {
  const out = deferred();
  const providers = { ...PROVIDERS, copilot: { connected: true, accountType: 'individual', login: 'jdoe' } };
  const h = await open({ entry: 'rerun', providers, routes: { ...COPILOT_ROUTES(), '/api/providers/copilot/logout': () => out.promise } });
  const logouts = () => h.log.filter((r) => r.url === '/api/providers/copilot/logout').length;
  try {
    await h.goTo('models');
    await h.click('.sg-cp-switch');
    await h.click('.sg-cp-switch-go');
    assert.equal(logouts(), 1);
    assert.equal(h.$('.sg-cp-switch-go').disabled, true, 'a second click is refused while the first is out');
    await h.click('.sg-cp-switch-go');
    assert.equal(logouts(), 1);
    await plan(h, 'business');
    out.resolve(reply({ ok: true })); await h.settle();
    assert.equal(logins(h).length, 0, 'overtaken: no sign-in the person did not ask for');
    assert.equal(h.$('.mv-cp-code'), null);
    assert.doesNotMatch(h.$('.sg-copilot').textContent, /Connected as/, 'the server is signed out, and the screen says so');
    assert.equal(h.$('.sg-cp-signin').disabled, false);
  } finally { h.close(); }
});

// ── Models › Copilot › a GHE.com tenant: the saved sign-in is never dropped unasked ──

const HOST_FIELD = 'access.copilot.enterpriseHost';
const ON_TENANT = { connected: true, accountType: 'ghe-com', enterpriseHost: 'acme.ghe.com', githubHost: 'acme.ghe.com', login: 'jdoe' };
/**
 * The provider side of the server: PATCH /api/providers/copilot saves the host (a host change signs out), the device
 * flow answers for the SAVED host, and an approved poll connects it. `st.copilot` is what GET /api/providers returns.
 */
function copilotServer(copilot = PROVIDERS.copilot, { patch = null, routes = {} } = {}) {
  const st = { copilot: { ...copilot }, patches: [] };
  const hostOf = (c) => (c.accountType === 'ghe-com' ? c.enterpriseHost : 'github.com');
  const view = () => ({ ...PROVIDERS, copilot: { ...st.copilot, githubHost: hostOf(st.copilot) || null } });
  return { st, routes: {
    ...COPILOT_ROUTES(),
    '/api/providers': () => (st.down ? reply({ error: 'Down.' }, 500) : reply(view())),
    '/api/providers/copilot': (o) => {
      st.patches.push(o.body);
      if (patch) return patch(o);
      const was = hostOf(st.copilot);
      const enterpriseHost = o.body.accountType === 'ghe-com' ? o.body.enterpriseHost.toLowerCase().replace(/^https:\/\//, '').replace(/\/$/, '') : null;
      st.copilot = { ...st.copilot, accountType: o.body.accountType, enterpriseHost };
      if (hostOf(st.copilot) !== was) Object.assign(st.copilot, { connected: false, login: null });
      return reply(view());
    },
    '/api/providers/copilot/login': () => {
      const host = hostOf(st.copilot);
      return reply({ deviceCode: 'd1', userCode: 'ABCD-1234', interval: 0, host, verificationUri: `https://${host}/login/device` });
    },
    '/api/providers/copilot/login/': () => { Object.assign(st.copilot, { connected: true, login: 'jdoe' }); return reply({ ok: true, login: 'jdoe' }); },
    ...routes,
  } };
}
/** The plan on screen; a connected card folds it behind Change plan, so its answer then. */
const pressedPlan = (h) => h.$('.sg-copilot .sg-cp-plans button[aria-pressed="true"]')?.dataset.value ?? h.state().answers.access.copilotAccount;
const copilotWrites = (h) => h.writes().filter((r) => r.url.startsWith('/api/providers/')).map((r) => `${r.method} ${r.url}`);
const SAVE = 'PATCH /api/providers/copilot'; const LOGIN = 'POST /api/providers/copilot/login';
async function onAccess(server, { entry = 'rerun' } = {}) {
  const h = await open({ entry, providers: { ...PROVIDERS, copilot: server.st.copilot }, routes: server.routes });
  await h.goTo('models');
  await showPlan(h);
  return h;
}

test('Models › Copilot: Sign in saves the tenant first, then runs the device flow there; every line names it', async () => {
  const server = copilotServer(undefined, { routes: { '/api/setup/apply': reply({ id: 'stp_1', steps: STEPS3 }, 202) } });
  const h = await onAccess(server, { entry: 'first' });
  try {
    await plan(h, 'ghe-com');
    await h.type(HOST_FIELD, 'https://Acme.ghe.com/');
    await h.click('.sg-cp-signin');
    assert.deepEqual(copilotWrites(h), [SAVE, LOGIN]);
    assert.deepEqual(server.st.patches, [{ accountType: 'ghe-com', enterpriseHost: 'acme.ghe.com', agreedSignOut: null }]);
    assert.equal(h.$('.mv-cp-status').textContent, 'Waiting for approval on acme.ghe.com…');
    assert.match(h.$('.mv-cp-signin-box').textContent, /enter it on acme\.ghe\.com/);
    assert.equal(h.$('.mv-cp-open').href, 'https://acme.ghe.com/login/device');
    assert.doesNotMatch(h.$('.sg-copilot').textContent, /github\.com/);
    assert.equal(h.$('.sg-cp-saved').textContent, 'GitHub Copilot is saved on acme.ghe.com. It stays saved if you close setup.');
    await h.flush();
    assert.match(h.$('.sg-cp').textContent, /Connected as @jdoe · acme\.ghe\.com/);
    assert.equal(h.next().disabled, false);
    await h.goTo('review');
    const row = h.$('.sg-review tr[data-step="models"]');
    assert.match(row.textContent, /GitHub Copilot \(acme\.ghe\.com\)/);
    assert.equal(row.querySelector('.sg-review-marks .badge.amber').textContent, 'Changed', 'Apply still checks the sign-in');
    await h.click('.sg-primary');
    assert.deepEqual(h.applies()[0].body.access, { copilot: { signIn: true } }, 'the tenant is saved already: Apply sends no account change');
  } finally { h.close(); }
});

test('Models › Copilot: a saved GHE.com tenant is selected with its host editable; the same host saves nothing', async () => {
  const h = await onAccess(copilotServer(ON_TENANT));
  try {
    assert.equal(pressedPlan(h), 'ghe-com');
    assert.equal(h.field(HOST_FIELD).value, 'acme.ghe.com');
    assert.equal(h.field(HOST_FIELD).disabled, false);
    assert.match(h.$('.sg-cp').textContent, /Connected as @jdoe · acme\.ghe\.com/);
    assert.equal(h.$('.sg-cp-signin'), null);
    await h.type(HOST_FIELD, 'https://ACME.ghe.com/');
    assert.equal(h.$('.sg-cp-signin'), null, 'the same host, typed another way');
    assert.equal(h.next().disabled, false);
  } finally { h.close(); }
  const off = copilotServer({ ...ON_TENANT, connected: false });
  const g = await onAccess(off);
  try {
    await g.click('.sg-cp-signin');
    assert.deepEqual(copilotWrites(g), [LOGIN], 'nothing to save');
    assert.equal(g.$('.mv-cp-status').textContent, 'Waiting for approval on acme.ghe.com…');
  } finally { g.close(); }
  const none = await onAccess(copilotServer({ ...ON_TENANT, connected: false, enterpriseHost: null }));
  try {
    assert.equal(pressedPlan(none), 'ghe-com');
    assert.equal(none.field(HOST_FIELD).value, '');
    assert.match(none.$('.sg-copilot').textContent, /No valid GHE\.com host is saved\./);
  } finally { none.close(); }
});

test('Models › Copilot: a move names the signed-in account in its question and in the save; Cancel changes nothing', async () => {
  const PLAIN = { connected: true, accountType: 'individual', login: 'jdoe' };
  await checkRows([
    { name: 'plan → tenant', from: PLAIN, pick: 'ghe-com', host: 'acme.ghe.com', to: 'acme.ghe.com', was: 'github.com', body: { accountType: 'ghe-com', enterpriseHost: 'acme.ghe.com' } },
    { name: 'tenant → plan', from: ON_TENANT, pick: 'business', to: 'github.com', was: 'acme.ghe.com', body: { accountType: 'business' } },
    { name: 'tenant A → tenant B', from: ON_TENANT, host: 'other.ghe.com', to: 'other.ghe.com', was: 'acme.ghe.com', body: { accountType: 'ghe-com', enterpriseHost: 'other.ghe.com' } },
  ].map((c) => ({ name: c.name, run: async () => {
    const server = copilotServer(c.from);
    const h = await onAccess(server);
    const move = async () => { if (c.pick) await plan(h, c.pick); if (c.host) await h.type(HOST_FIELD, c.host); };
    try {
      await move();
      assert.equal(h.status().textContent, COPILOT_MOVE_LINE);
      const ask = h.$('.sg-cp-move').textContent;
      assert.ok(ask.includes(`Switch to ${c.to}?`), ask);
      assert.ok(ask.includes(`This signs you out of GitHub Copilot (@jdoe), because the sign-in belongs to ${c.was}.`), ask);
      await h.click('.sg-cp-move-cancel');
      assert.equal(h.$('.sg-cp-move'), null);
      assert.deepEqual(copilotWrites(h), []);
      assert.match(h.$('.sg-cp').textContent, /Connected as @jdoe/);
      await move();
      await h.click('.sg-cp-move-go');
      assert.deepEqual(copilotWrites(h), [SAVE, LOGIN]);
      assert.deepEqual(server.st.patches, [{ ...c.body, agreedSignOut: { host: c.was, login: 'jdoe' } }]);
      assert.equal(h.$('.mv-cp-status').textContent, `Waiting for approval on ${c.to}…`);
      assert.equal(h.$('.sg-cp'), null, 'signed out');
      assert.equal(h.next().disabled, true);
    } finally { h.close(); }
  } })));
});

test('Models › Copilot: a sign-in made elsewhere since the dialog opened is asked about too', async () => {
  const server = copilotServer();
  const h = await onAccess(server);
  try {
    await plan(h, 'ghe-com');
    await h.type(HOST_FIELD, 'acme.ghe.com');
    Object.assign(server.st.copilot, { connected: true, login: 'jdoe' });        // another tab signs in on github.com
    await h.click('.sg-cp-signin');
    assert.match(h.$('.sg-cp-move').textContent, /\(@jdoe\), because the sign-in belongs to github\.com\./);
    assert.equal(h.doc.activeElement, h.$('.sg-cp-move-cancel'), 'the question takes the focus, on its safe answer');
    assert.deepEqual(copilotWrites(h), []);
    await h.type(HOST_FIELD, 'other.ghe.com');
    assert.equal(h.$('.sg-cp-move-title').textContent, 'Switch to other.ghe.com?');
    assert.deepEqual(copilotWrites(h), []);
  } finally { h.close(); }
});

const PLAIN_OUT = { connected: false, accountType: 'individual', login: null };
const PLAIN_IN = { connected: true, accountType: 'individual', login: 'jdoe' };
// Signed out at open: Sign in reads the move and writes nothing. Signed in at open: the switch saves the same host, which signs nobody out.
const MOVED_ELSEWHERE = [
  { name: 'Sign in', from: PLAIN_OUT, press: '.sg-cp-signin', writes: [] },
  { name: 'Switch and sign in', from: PLAIN_IN, press: '.sg-cp-move-go', writes: [SAVE] },
];

test('Models › Copilot: a host already moved and signed in elsewhere shows that sign-in, with no new code', async () => {
  await checkRows(MOVED_ELSEWHERE.map((c) => ({ name: c.name, run: async () => {
    const server = copilotServer(c.from);
    const h = await onAccess(server);
    try {
      await plan(h, 'ghe-com');
      await h.type(HOST_FIELD, 'acme.ghe.com');
      server.st.copilot = { ...ON_TENANT, login: 'acme-dev' };    // another tab switched and signed in
      await h.click(c.press);
      assert.deepEqual(copilotWrites(h), c.writes);
      assert.match(h.$('.sg-cp').textContent, /Connected as @acme-dev · acme\.ghe\.com/);
      assert.equal(h.$('.mv-cp-code'), null);
      assert.equal(h.next().disabled, false);
    } finally { h.close(); }
  } })));
});

test('Models › Copilot: Use another account signs out only the account the row names', async () => {
  const server = copilotServer({ connected: true, accountType: 'individual', login: 'jdoe' }, { routes: { '/api/providers/copilot/logout': reply({ ok: true }) } });
  const h = await onAccess(server);
  try {
    await h.click('.sg-cp-switch');
    server.st.copilot = { ...ON_TENANT, login: 'carol' };                     // another tab, while the question is up
    await h.click('.sg-cp-switch-go');
    assert.deepEqual(copilotWrites(h), []);
    assert.match(h.$('.sg-cp').textContent, /Connected as @carol · acme\.ghe\.com/);
    assert.equal(pressedPlan(h), 'ghe-com', 'an untouched pick follows what is saved');
    assert.equal(h.$('.sg-cp-switch-go'), null);
    assert.ok(h.$('.sg-cp-switch'), 'it can be asked again, about this account');
  } finally { h.close(); }
});

const CHANGED = reply({ error: 'The sign-in changed.', code: 'COPILOT_SIGN_IN_CHANGED' }, 409);

test('Models › Copilot: a save the server refuses for another sign-in reads again and asks about it', async () => {
  const PLAIN = { connected: true, accountType: 'individual', login: 'jdoe' };
  await checkRows([
    { name: 'after the yes', from: PLAIN, asked: true },
    { name: 'with no question asked: signed out at the read', from: { ...PLAIN, connected: false, login: null }, asked: false },
  ].map((c) => ({ name: c.name, run: async () => {
    // @carol signs in on github.com between the dialog's read and its first save.
    let refused = false;
    const server = copilotServer(c.from, { patch: () => {
      if (!refused) { refused = true; Object.assign(server.st.copilot, { connected: true, login: 'carol' }); return CHANGED; }
      Object.assign(server.st.copilot, { accountType: 'ghe-com', enterpriseHost: 'acme.ghe.com', connected: false, login: null });
      return reply({ ...PROVIDERS, copilot: { ...server.st.copilot, githubHost: 'acme.ghe.com' } });
    } });
    const h = await onAccess(server);
    try {
      await plan(h, 'ghe-com');
      await h.type(HOST_FIELD, 'acme.ghe.com');
      await h.click(c.asked ? '.sg-cp-move-go' : '.sg-cp-signin');
      assert.ok(h.$('.sg-cp-move').textContent.includes('(@carol), because the sign-in belongs to github.com.'), h.$('.sg-cp-move').textContent);
      assert.deepEqual(copilotWrites(h), [SAVE], 'no sign-in started');
      assert.equal(h.$('.sg-cp-saved'), null);
      await h.click('.sg-cp-move-go');
      assert.deepEqual(copilotWrites(h), [SAVE, SAVE, LOGIN]);
      assert.deepEqual(server.st.patches.map((p) => p.agreedSignOut),
        [c.asked ? { host: 'github.com', login: 'jdoe' } : null, { host: 'github.com', login: 'carol' }]);
    } finally { h.close(); }
  } })));
});

test('Models › Copilot: a sign-out the server refuses for another account shows that account and starts no sign-in', async () => {
  const sent = [];
  const server = copilotServer({ connected: true, accountType: 'individual', login: 'jdoe' }, { routes: {
    '/api/providers/copilot/logout': (o) => { sent.push(o.body); server.st.copilot = { ...ON_TENANT, login: 'carol' }; return CHANGED; },
  } });
  const h = await onAccess(server);
  try {
    await h.click('.sg-cp-switch');
    await h.click('.sg-cp-switch-go');
    assert.deepEqual(sent, [{ agreedSignOut: { host: 'github.com', login: 'jdoe' } }]);
    assert.deepEqual(copilotWrites(h), ['POST /api/providers/copilot/logout'], 'no sign-in started');
    assert.match(h.$('.sg-cp').textContent, /Connected as @carol · acme\.ghe\.com/);
    assert.equal(h.$('.sg-cp-switch-go'), null);
  } finally { h.close(); }
});

test('Models › Copilot: a host moved and signed in elsewhere leaves nothing to discard', async () => {
  await checkRows(MOVED_ELSEWHERE.map((c) => ({ name: c.name, run: async () => {
    const server = copilotServer(c.from);
    const h = await open({ entry: 'fix', step: 'models', providers: { ...PROVIDERS, copilot: server.st.copilot }, routes: server.routes });
    try {
      await plan(h, 'ghe-com');
      await h.type(HOST_FIELD, 'https://acme.ghe.com');
      server.st.copilot = { ...ON_TENANT, login: 'acme-dev' };
      await h.click(c.press);
      await h.click('.sg-later');
      assert.equal(discardPrompt(h.doc), null);
      assert.deepEqual(h.closes, ['later']);
    } finally { h.close(); }
  } })));
});

test('Models › Copilot: the dialog stays open while the sign-out is being saved', async () => {
  const gate = deferred();
  const server = copilotServer({ connected: true, accountType: 'individual', login: 'jdoe' }, { patch: () => gate.promise });
  const h = await onAccess(server);
  try {
    await plan(h, 'business');
    await plan(h, 'ghe-com');
    await h.type(HOST_FIELD, 'acme.ghe.com');
    await h.click('.sg-cp-move-go');
    await h.click('.sg-later');
    assert.equal(discardPrompt(h.doc), null);
    h.doc.activeElement.dispatchEvent(new h.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await h.settle();
    assert.equal(discardPrompt(h.doc), null);
    assert.deepEqual(h.closes, []);
    await h.nav('review');
    assert.equal(h.step(), 'models', 'no step opens while the Copilot write is out');
    await h.goTo('roles');
    assert.equal(h.step(), 'models', 'nor through the handle');
    gate.resolve(reply({ error: 'Settings are read-only here.' }, 400));
    await h.settle();
    await h.click('.sg-later');
    assert.ok(discardPrompt(h.doc), 'once the save answered, closing asks as before');
  } finally { h.close(); }
});

test('Models › Copilot: an Apply refused for moving a sign-in reads the settings again and shows who is signed in', async () => {
  const refusal = 'GitHub Copilot is signed in on acme.ghe.com, and Apply never signs you out.';
  const server = copilotServer({ connected: true, accountType: 'individual', login: 'jdoe' },
    { routes: { '/api/setup/apply': reply({ field: 'access.copilot', code: 'COPILOT_HOST_MOVE', error: refusal }, 400) } });
  const h = await onAccess(server);
  try {
    await plan(h, 'business');
    server.st.copilot = { ...ON_TENANT, login: 'carol' };                     // another tab moves and signs in
    await h.goTo('review');
    await h.click('.sg-primary');
    assert.equal(h.title(), 'Give Claude Code its models');
    assert.equal(h.status().textContent, refusal);
    assert.match(h.$('.sg-cp').textContent, /Connected as @carol · acme\.ghe\.com/);
    assert.doesNotMatch(h.$('.sg-copilot').textContent, /jdoe/);
    assert.ok(h.$('.sg-cp-move'), 'the kept pick is on another host: it asks before moving');
  } finally { h.close(); }
});

test('Models › Copilot: a host saved at Sign in is kept by Cancel, named on Review and counted as applied', async () => {
  const server = copilotServer();
  const h = await open({ entry: 'fix', step: 'models', routes: server.routes });   // Copilot is on as it opens
  try {
    await plan(h, 'ghe-com');
    await h.type(HOST_FIELD, 'acme.ghe.com');
    await h.click('.sg-cp-signin');
    await h.click('.mv-cp-cancel');
    await h.click('.sg-later');
    assert.equal(discardPrompt(h.doc), null, 'nothing unsaved is left to discard');
    assert.deepEqual(h.closes, ['later']);
  } finally { h.close(); }
  const g = await onAccess(copilotServer(ON_TENANT));
  try {
    await plan(g, 'individual');
    await g.click('.sg-cp-move-go');
    await g.click('.sg-second');                               // signed out: Skip step keeps the saved host
    await g.goTo('review');
    assert.equal(g.status().textContent, 'GitHub Copilot is saved on github.com. Nothing else to change.');
    await g.click('.sg-primary');
    await g.click('.sg-finish');
    assert.equal(g.closeInfos.at(-1).applied, true);
  } finally { g.close(); }
});

test('Models › Copilot: the saved line goes once another tab moves the saved host', async () => {
  const server = copilotServer();
  const h = await onAccess(server);
  try {
    await plan(h, 'ghe-com');
    await h.type(HOST_FIELD, 'acme.ghe.com');
    await h.click('.sg-cp-signin');
    await h.click('.mv-cp-cancel');
    assert.equal(h.$('.sg-cp-saved').textContent, 'GitHub Copilot is saved on acme.ghe.com. It stays saved if you close setup.');
    server.st.copilot = { connected: true, accountType: 'individual', login: 'carol' };   // another tab moves it back and signs in
    await h.click('.sg-cp-signin');
    assert.match(h.$('.sg-cp').textContent, /Connected as @carol/);
    assert.equal(pressedPlan(h), 'individual', 'an untouched pick follows what is saved');
    assert.equal(h.$('.sg-cp-saved'), null, 'nothing is saved on acme.ghe.com any more');
    await h.goTo('review');
    assert.doesNotMatch(h.status().textContent, /acme\.ghe\.com/);
    assert.doesNotMatch(h.$('.sg-review tr[data-step="models"] .sg-review-marks')?.textContent || '', /Saved/);
  } finally { h.close(); }
});

test('Models › Copilot: a refusal that answers an overtaken save shows the sign-in read, not the refusal, and takes no focus', async () => {
  await checkRows([
    // Signed out elsewhere: there is nothing new to ask about, and the refusal is for a pick the person left.
    { name: 'signed out elsewhere', now: { connected: false, login: null }, check: (h) => {
      assert.notEqual(h.status().textContent, 'The sign-in changed.');
      assert.doesNotMatch(h.$('.sg-copilot').textContent, /Connected as/);
    } },
    // Another account elsewhere: the move question is drawn about it, and the person keeps typing the host.
    { name: 'another account elsewhere', now: { login: 'carol' }, check: (h) => {
      assert.ok(h.$('.sg-cp-move').textContent.includes('(@carol)'), h.$('.sg-cp-move').textContent);
    } },
  ].map((c) => ({ name: c.name, run: async () => {
    const gate = deferred();
    const server = copilotServer({ connected: true, accountType: 'individual', login: 'jdoe' }, { patch: () => gate.promise });
    const h = await onAccess(server);
    try {
      await plan(h, 'ghe-com');
      await h.type(HOST_FIELD, 'acme.ghe.com');
      await h.click('.sg-cp-move-go');                         // the save is out, agreeing to sign @jdoe out
      h.field(HOST_FIELD).focus();
      await h.type(HOST_FIELD, 'other.ghe.com');               // the person moves on: that save is overtaken
      Object.assign(server.st.copilot, c.now);                 // another tab changed the sign-in meanwhile
      gate.resolve(CHANGED); await h.settle();
      c.check(h);
      assert.equal(h.doc.activeElement, h.field(HOST_FIELD), 'the focus stays in the host field');
      assert.equal(h.field(HOST_FIELD).value, 'other.ghe.com');
      assert.deepEqual(copilotWrites(h), [SAVE], 'no sign-in started');
    } finally { h.close(); }
  } })));
});

test('Models › Copilot: the broker keeps the sign-in, so no Plan, host or save', async () => {
  const providers = { ...BROKER('set'), copilot: ON_TENANT };
  const h = await open({ entry: 'fix', step: 'models', providers });
  try {
    assert.equal(h.$('.sg-copilot .seg'), null);
    assert.equal(h.$('.sg-cp-plan'), null, 'no Change plan: the broker keeps the plan');
    assert.equal(h.field(HOST_FIELD), undefined);
    assert.equal(h.$('.sg-cp-signin'), null);
    assert.equal(h.next().disabled, false);
  } finally { h.close(); }
});

test('Models › Copilot: after a re-read, an untouched account follows what is saved; a picked one stays', async () => {
  for (const [picked, expected] of [[null, 'ghe-com'], ['business', 'business']]) {
    const server = copilotServer(undefined, { routes: { '/api/setup/apply': reply({ error: 'Changed elsewhere.', code: 'SETTINGS_CHANGED' }, 409) } });
    const h = await open({ entry: 'rerun', routes: server.routes });
    try {
      if (picked) {
        await h.goTo('models');                              // a link to this step switches Copilot on
        await plan(h, picked);
        await h.click('.sg-provider-close[data-value="copilot"]');   // closed again: the pick is kept, nothing blocks Apply
      }
      server.st.copilot = { ...ON_TENANT };                     // another tab saves a tenant
      await applyLimit(h);                                   // 409 SETTINGS_CHANGED: reload, keep the answers
      await h.goTo('models');
      await showPlan(h);
      assert.equal(pressedPlan(h), expected);
      if (!picked) assert.equal(h.field(HOST_FIELD).value, 'acme.ghe.com');
    } finally { h.close(); }
  }
});


test('Models › a saved API key: the field says how to replace it', async () => {
  const providers = { ...PROVIDERS, openai: { configured: true, baseUrl: 'https://llm.example.com/v1', keyMasked: 'sk-…1234' } };
  const h = await open({ entry: 'rerun', providers });
  try {
    await h.goTo('models');
    if (!h.$('.sg-key')) await h.click('.sg-connect[data-value="openai"]');
    assert.match(h.$('.sg-key').closest('.field').textContent, /A key is saved\. Type a new one to replace it\./);
    assert.equal(h.$('.sg-key').placeholder, 'sk-…1234');
  } finally { h.close(); }
});


test('credential broker: no key input, no Copilot sign-in, the key page link only for http(s) (security-1-2, security-1-3)', async () => {
  for (const [keyPage, href] of [['https://keys.acme.example/', 'https://keys.acme.example/'], ['javascript:x', null], ['data:text/html,x', null], ['//evil.example', null]]) {
    const providers = { ...PROVIDERS, openai: { configured: true, baseUrl: 'https://llm.acme.example/v1' }, anthropic: { configured: true, baseUrl: 'https://a.acme.example' },
      broker: { enabled: true, keyPage } };
    const h = await open({ entry: 'fix', step: 'models', providers });
    try {
      assert.ok(h.$('.sg-provider[data-provider="openai"] .sg-provider-close')); assert.ok(h.$('.sg-provider[data-provider="anthropic"] .sg-provider-close'));
      assert.equal(h.$$('.sg-key').length, 0, 'no API key input');
      assert.equal(h.field('access.openai.apiKey'), undefined);
      assert.equal(h.$('.sg-cp-signin'), null, 'no Copilot sign-in');
      const links = h.$$('.sg-broker a.link');
      if (href) {
        assert.equal(links.length, 3);
        for (const a of links) { assert.equal(a.getAttribute('href'), href); assert.equal(a.rel, 'noopener noreferrer'); assert.equal(a.target, '_blank'); }
      } else assert.equal(links.length, 0, keyPage);
    } finally { h.close(); }
  }
});

// ── the Copilot sign-in kept by the credential broker ──

const bySeq = (...answers) => (_o, n) => answers[Math.min(n, answers.length) - 1];
const copilotRow = (h) => h.$('.sg-cp');
const SIGNED_IN = /signed in on the key page/;

test('broker: a key-page sign-in is picked up when the window regains focus (saved and answers)', async () => {
  const route = () => ({ '/api/providers': bySeq(reply(BROKER('missing')), reply(BROKER('set'))) });
  const h = await open({ entry: 'fix', step: 'models', routes: route() });
  try {
    assert.equal(h.status().textContent, 'Sign in to GitHub Copilot to continue'); assert.equal(h.next().disabled, true);
    assert.match(copilotRow(h).textContent, /Sign in on the key page, then come back here\./);
    assert.equal(providerReads(h), 1);
    await focus(h);
    assert.equal(providerReads(h), 2);
    assert.match(copilotRow(h).textContent, SIGNED_IN); assert.ok(copilotRow(h).querySelector('.badge.green'));
    assert.equal(h.status().textContent, ''); assert.equal(h.next().disabled, false);
    pressEscape(h.window);
    assert.equal(discardPrompt(h.doc), null, 'a refresh alone never makes the dialog dirty');
    assert.deepEqual(h.closes, ['later']);
  } finally { h.close(); }
  // The saved providers follow too: Skip resets the step from them.
  const g = await open({ entry: 'fix', step: 'models', routes: route() });
  try {
    await focus(g);
    await g.click('.sg-connect[data-value="openai"]');
    assert.equal(g.next().disabled, true);
    await g.click('.sg-second');
    await g.goTo('models');
    assert.match(copilotRow(g).textContent, SIGNED_IN);
    assert.equal(g.next().disabled, false);
  } finally { g.close(); }
});

test('broker: Check again re-reads the sign-in; one read at a time', async () => {
  const held = deferred();
  const h = await open({ entry: 'fix', step: 'models', routes: { '/api/providers': bySeq(reply(BROKER('missing')), held.promise, reply(BROKER('set'))) } });
  try {
    assert.equal(h.$('.sg-cp-recheck').disabled, false);
    await h.click('.sg-cp-recheck');
    assert.equal(h.$('.sg-cp-recheck').disabled, true);
    await focus(h);
    assert.equal(providerReads(h), 2, 'a focus during a read sends no second one');
    held.resolve(reply(BROKER('missing'))); await h.settle();
    assert.equal(h.$('.sg-cp-recheck').disabled, false);
    assert.match(copilotRow(h).textContent, /Checked again just now\./);
    assert.equal(h.next().disabled, true);
    await h.click('.sg-cp-recheck');
    assert.match(copilotRow(h).textContent, SIGNED_IN);
    assert.equal(h.next().disabled, false);
  } finally { h.close(); }
  const f = await open({ entry: 'fix', step: 'models', routes: { '/api/providers': bySeq(reply(BROKER('missing')), reply({ error: 'The broker is down.' }, 500)) } });
  try {
    await f.click('.sg-cp-recheck');
    assert.equal(f.status().textContent, 'The broker is down.');
    assert.doesNotMatch(copilotRow(f).textContent, /Checked again just now\./);
    assert.equal(f.$('.sg-cp-recheck').disabled, false, 'the button is usable again');
    assert.equal(f.next().disabled, true);
  } finally { f.close(); }
});

test('broker: no refresh during an apply, none after close', async () => {
  const held = deferred();
  const h = await open({ entry: 'rerun', providers: BROKER('set'), routes: { '/api/setup/apply': () => held.promise } });
  try {
    await applyLimit(h);
    assert.equal(h.applies().length, 1);
    const before = providerReads(h);
    await focus(h);
    assert.equal(providerReads(h), before, 'none while the apply POST is held');
    held.resolve(reply({ id: 'stp_1', steps: STEPS3 }, 202)); await h.settle();
    assert.equal(h.step(), 'apply');
    await focus(h);
    assert.equal(providerReads(h), before, 'none on the Apply step');
    const removed = []; const off = h.window.removeEventListener.bind(h.window);
    h.window.removeEventListener = (type, ...rest) => { removed.push(type); return off(type, ...rest); };
    h.handle.close();
    assert.ok(removed.includes('focus'), 'the focus listener is removed on close');
    await focus(h);
    assert.equal(providerReads(h), before, 'none after close');
  } finally { h.window.close(); }
});

test('no broker: focus does not re-read the providers', async () => {
  const h = await open({ entry: 'rerun' });
  try {
    await h.goTo('models');
    assert.equal(providerReads(h), 1);
    await focus(h);
    assert.equal(providerReads(h), 1);
  } finally { h.close(); }
});

test('broker: Copilot models load on Models and Apply imports them without a sign-in', async () => {
  const h = await open({ entry: 'rerun', providers: BROKER('set'), routes: { ...COPILOT_ROUTES(), '/api/setup/apply': reply({ id: 'stp_1', steps: STEPS3 }, 202) } });
  try {
    await h.goTo('models'); await h.flush();
    assert.ok(h.log.some((r) => r.url === '/api/providers/copilot/models'), 'the models were requested');
    assert.match(await offered(h), /Claude Opus 5\.5/, 'the checklist offers the Copilot models');
    await h.toggle('.sg-pick-cb[value="claude-opus-5-5"]');
    await h.goTo('review');
    await h.click('.sg-primary');
    assert.deepEqual(h.applies()[0].body.access.copilot, { importModels: ['claude-opus-5-5'] });
  } finally { h.close(); }
});

test('broker: a sign-in found on focus while on Models fetches the Copilot models', async () => {
  const h = await open({ entry: 'fix', step: 'models', routes: { ...COPILOT_ROUTES(), '/api/providers': bySeq(reply(BROKER('missing')), reply(BROKER('set'))) } });
  try {
    await h.goTo('models'); await h.flush();
    assert.equal(h.log.some((r) => r.url === '/api/providers/copilot/models'), false, 'not connected: no request');
    await focus(h); await h.flush();
    assert.ok(h.log.some((r) => r.url === '/api/providers/copilot/models'));
    assert.match(await offered(h), /Claude Opus 5\.5/, 'the checklist offers the Copilot models');
  } finally { h.close(); }
});

test('broker: a keep-answers reload (409 SETTINGS_CHANGED) syncs the Copilot answers', async () => {
  const h = await open({ entry: 'rerun', routes: { '/api/providers': bySeq(reply(BROKER('missing')), reply(BROKER('set'))),
    '/api/setup/apply': reply({ code: 'SETTINGS_CHANGED', error: 'Your settings changed elsewhere.' }, 409) } });
  try {
    await h.goTo('models');
    assert.equal(h.next().disabled, true);
    await applyLimit(h);
    assert.equal(h.title(), 'Check it, then apply');
    await h.goTo('models');
    assert.match(copilotRow(h).textContent, SIGNED_IN);
    assert.equal(h.next().disabled, false);
  } finally { h.close(); }
});


// ── Models: the new layout (boards 06–08, 17, 21, 33–39) ──

/** Five Claude Code built-ins and three role defaults: the card names three and "2 more". */
const BIG = [['claude-opus-5-5', 'Opus 5.5'], ['claude-sonnet-5-5', 'Sonnet 5.5'], ['claude-haiku-5-5', 'Haiku 5.5'], ['claude-opus-5-1', 'Opus 5.1'], ['claude-sonnet-5-1', 'Sonnet 5.1']]
  .map(([id, label]) => ({ id, label, custom: false }));
const ROLE_DEFAULTS = { claude: { deep: { model: 'claude-opus-5-5' }, everyday: { model: 'claude-sonnet-5-5' }, quick: { model: 'claude-haiku-5-5' } } };
/** Claude Code and OpenAI Codex both ready; a saved Codex role picks Codex too. */
const CODEX = [...BIG, { id: 'gpt-6', label: 'GPT-6', custom: false, engine: 'codex' }];
const DETECT_CODEX = { checks: [check('claude', 'ok'), check('harnesses', 'ok', { facts: { engines: [{ name: 'claude', ready: true }, { name: 'codex', ready: true }] } }), check('git', 'ok'), check('direct', 'ok')] };
const CODEX_SETTINGS = { ...SETTINGS, roleDefaults: ROLE_DEFAULTS, modelRoles: { codex: { deep: { model: 'gpt-6' } } } };
const CONNECTED = { ...PROVIDERS, copilot: { connected: true, accountType: 'individual', login: 'jdoe' } };
const cpModel = (name, over = {}) => ({ id: name.toLowerCase(), name, catalogId: `copilot-${name.toLowerCase()}`, inCatalog: false, ...over });
/** Copilot's list: three to pick, one already in the catalogue, one GitHub's picker hides. */
const CP_LIST = [cpModel('Alpha'), cpModel('Beta'), cpModel('Gamma'), cpModel('Delta', { inCatalog: true }), cpModel('Old', { pickerEnabled: false })];
const cpRoutes = (list = CP_LIST) => ({ ...COPILOT_ROUTES(), '/api/providers/copilot/models': reply({ models: list }), '/api/setup/apply': reply({ id: 'stp_1', steps: STEPS3 }, 202) });
const pickRows = (h, kind = 'copilot') => h.$$(`.sg-pick[data-kind="${kind}"] .sg-pick-row`).map((li) => {
  const cb = li.querySelector('.sg-pick-cb');
  return `${li.querySelector('.sg-pick-name').textContent}:${cb.checked ? 'on' : 'off'}${cb.disabled ? ':fixed' : ''}`;
});
const openPick = async (h, kind = 'copilot') => {
  const t = h.$(`.sg-pick-toggle[data-value="${kind}"]`);
  if (t.getAttribute('aria-expanded') !== 'true') await h.click(t);
};
const access = (h) => h.state().answers.access;

test('Models: the built-in card states: Included with three names, Optional with Sign in, unknown with Check', async () => {
  const signedIn = await open({ entry: 'rerun', settings: { ...SETTINGS, roleDefaults: ROLE_DEFAULTS }, routes: { '/api/config': reply({ models: BIG }) } });
  try {
    await signedIn.goTo('models');
    const c = builtin(signedIn);
    assert.equal(c.querySelector('.sg-provider-line').textContent, 'Opus 5.5, Sonnet 5.5, Haiku 5.5 and 2 more');
    assert.equal(c.querySelector('.badge').textContent, 'Included');
    assert.ok(c.querySelector('.badge.green'));
    assert.equal(c.querySelector('.sg-claude-relogin').textContent, 'Sign in again');
    assert.equal(c.querySelector('.sg-signin'), null, 'the sign-in panel is folded');
  } finally { signedIn.close(); }
  const out = { checks: [check('claude', 'no', { facts: { installed: true, auth: 'signed-out' } }), check('git', 'ok'), check('direct', 'ok')] };
  const signedOut = await open({ entry: 'rerun', detect: out });
  try {
    await signedOut.goTo('models');
    const c = () => builtin(signedOut);
    assert.equal(c().querySelector('.sg-provider-line').textContent, 'Its own models come with a sign-in. Optional.');
    assert.ok(c().querySelector('.badge.grey'));
    assert.equal(c().querySelector('.badge').textContent, 'Optional');
    await signedOut.click('.sg-claude-signin');
    assert.equal(c().querySelector('.sg-signin-line').textContent, 'Run claude, then /login, in a terminal. Then check again here.');
    assert.equal(c().querySelector('.sg-command-text').textContent, 'claude');
    assert.equal(signedOut.$('.sg-claude-signin'), null, 'the head button goes while the panel is open');
    await signedOut.click('.sg-claude-cancel');
    assert.equal(c().querySelector('.sg-signin'), null, 'Cancel folds it');
    assert.ok(signedOut.$('.sg-claude-signin'));
  } finally { signedOut.close(); }
  const unsure = { checks: [check('claude', 'warn', { facts: { installed: true, auth: 'unknown' } }), check('git', 'ok'), check('direct', 'ok')] };
  const unknown = await open({ entry: 'rerun', detect: unsure, routes: { '/api/setup/detect?recheck=1': reply(DETECT) } });
  try {
    await unknown.goTo('models');
    const c = () => builtin(unknown);
    assert.equal(c().querySelector('.sg-provider-line').textContent, 'Worca couldn’t tell whether it is signed in.');
    assert.ok(c().querySelector('.badge.amber'));
    assert.equal(c().querySelector('.badge').textContent, 'Check');
    assert.equal(c().querySelector('.sg-claude-check').textContent, 'Check');
    await unknown.click('.sg-claude-check');
    assert.equal(unknown.log.filter((r) => r.url === '/api/setup/detect?recheck=1').length, 1, 'Check reads past the cache');
    assert.equal(c().querySelector('.badge').textContent, 'Included', 'the answer repaints the card');
    assert.match(c().textContent, /Checked just now: signed in\./);
  } finally { unknown.close(); }
});

test('Models: non-Claude tabs say Not for {name} yet for Copilot, OpenAI-compatible and Anthropic-compatible', async () => {
  const h = await open({ entry: 'rerun', settings: CODEX_SETTINGS, detect: DETECT_CODEX, routes: { '/api/config': reply({ models: CODEX }) } });
  try {
    await h.nav('models');
    assert.deepEqual(h.$$('.sg-panel .sg-tabs button').map((b) => b.textContent), ['Claude Code', 'OpenAI Codex']);
    assert.deepEqual(h.$$('.sg-main .sg-not-yet'), [], 'the Claude Code tab offers every provider');
    assert.equal(h.$$('.sg-main .sg-connect').length, 3);
    await h.click('.sg-panel .sg-tabs button[data-value="codex"]');
    assert.equal(h.$('.sg-panel .sg-tabs button[data-value="codex"]').getAttribute('aria-pressed'), 'true');
    assert.equal(builtin(h).querySelector('.sg-provider-name').textContent, 'Built in to OpenAI Codex');
    assert.equal(builtin(h).querySelector('.sg-provider-line').textContent, 'GPT-6');
    for (const name of ['copilot', 'openai', 'anthropic']) {
      const card = h.$(`.sg-provider[data-provider="${name}"]`);
      assert.ok(card.classList.contains('sg-provider-off'), name);
      assert.equal(card.querySelector('.sg-not-yet').textContent, 'Not for OpenAI Codex yet', name);
      assert.equal(card.querySelector('button'), null, `${name}: nothing to connect`);
    }
    await h.click('.sg-claude-relogin');
    assert.equal(builtin(h).querySelector('.sg-signin-line').textContent, 'Sign in once in a terminal. Then check again here.');
    assert.equal(builtin(h).querySelector('.sg-command-text').textContent, 'codex login');
    assert.equal(h.$('.sg-panel-name').textContent, 'OpenAI Codex');
  } finally { h.close(); }
});

// Review M4: a fix-it link opens Models for Copilot; the Copilot card lives on Claude Code's tab, so that tab shows (and
// opens first) even when only Codex is picked, and stays after the sign-in. Never a gate on a card that is not on screen.
test('Models: a fix-it open for Copilot with only Codex picked shows Claude Code\'s tab with the Copilot card; the sign-in clears the gate', async () => {
  const settings = { ...SETTINGS, runEngine: 'codex' };
  const h = await open({ entry: 'fix', step: 'models', settings, detect: DETECT_CODEX,
    routes: { '/api/config': reply({ models: CODEX }), ...COPILOT_ROUTES() } });
  try {
    assert.deepEqual(h.state().answers.harness.picked, ['codex']);
    assert.deepEqual(h.$$('.sg-panel .sg-tabs button').map((b) => b.textContent), ['Claude Code', 'OpenAI Codex']);
    assert.equal(h.$('.sg-panel .sg-tabs button[data-value="claude"]').getAttribute('aria-pressed'), 'true');
    assert.equal(h.title(), 'Give Claude Code its models');
    assert.equal(h.$('.sg-provider[data-provider="copilot"] .sg-not-yet'), null, 'the Copilot card is live');
    assert.equal(h.status().textContent, 'Sign in to GitHub Copilot to continue');
    assert.equal(h.next().disabled, true);
    await h.click('.sg-panel .sg-tabs button[data-value="codex"]');
    assert.equal(h.title(), 'Give OpenAI Codex its models');
    await h.click('.sg-panel .sg-tabs button[data-value="claude"]');
    await h.click('.sg-cp-signin');
    await h.flush();
    assert.equal(h.state().answers.access.copilotConnected, true);
    assert.deepEqual(h.$$('.sg-panel .sg-tabs button').map((b) => b.textContent), ['Claude Code', 'OpenAI Codex'], 'the tab stays after the sign-in');
    assert.equal(h.next().disabled, false);
  } finally { h.close(); }
  // The handle's goTo('models') (a second fix-it open over a re-run) does the same, for a Copilot signed in already too.
  const g = await open({ entry: 'rerun', settings, detect: DETECT_CODEX, providers: { ...PROVIDERS, copilot: { connected: true, accountType: 'individual', login: 'jdoe' } },
    routes: { '/api/config': reply({ models: CODEX }), ...COPILOT_ROUTES() } });
  try {
    await g.nav('models');
    assert.deepEqual(g.$$('.sg-panel .sg-tabs button').map((b) => b.textContent), [], 'one harness: no tabs');
    await g.goTo('models');
    assert.deepEqual(g.$$('.sg-panel .sg-tabs button').map((b) => b.textContent), ['Claude Code', 'OpenAI Codex']);
    assert.equal(g.title(), 'Give Claude Code its models');
  } finally { g.close(); }
});

// Review cycle 2, issue 3: the OpenAI address and GHE.com host gates sit on cards drawn on Claude Code's tab too, so that
// tab shows (and opens) while one would block, even with Claude Code unticked; it stays while its card is open.
test('Models: with only Codex picked, an open OpenAI-compatible card with no address, or a GHE.com plan with no host, shows Claude Code\'s tab with the card', async () => {
  const settings = { ...SETTINGS, runEngine: 'codex' };
  const h = await open({ entry: 'rerun', settings, detect: DETECT_CODEX, routes: { '/api/config': reply({ models: CODEX }) } });
  try {
    assert.deepEqual(h.state().answers.harness.picked, ['codex']);
    h.state().answers.access.openai = true;   // connected on Claude Code's tab, then Claude Code unticked on Harness
    await h.nav('models');
    assert.deepEqual(h.$$('.sg-panel .sg-tabs button').map((b) => b.textContent), ['Claude Code', 'OpenAI Codex']);
    assert.equal(h.$('.sg-panel .sg-tabs button[data-value="claude"]').getAttribute('aria-pressed'), 'true');
    assert.equal(h.title(), 'Give Claude Code its models');
    assert.ok(h.field('access.openai.baseUrl'), 'the address field is on screen');
    assert.equal(h.status().textContent, 'Enter the server address');
    await h.type('access.openai.baseUrl', 'http://llm.local/v1');
    assert.equal(h.next().disabled, false);
    await h.nav('roles'); await h.nav('models');
    assert.deepEqual(h.$$('.sg-panel .sg-tabs button').map((b) => b.textContent), ['Claude Code', 'OpenAI Codex'], 'the tab stays while its card is open');
    await h.click('.sg-provider-close[data-value="openai"]');
    await h.nav('roles'); await h.nav('models');
    assert.deepEqual(h.$$('.sg-panel .sg-tabs button').map((b) => b.textContent), [], 'its card closed: one harness, no tabs');
  } finally { h.close(); }
  const g = await open({ entry: 'rerun', settings, detect: DETECT_CODEX, providers: { ...PROVIDERS, copilot: { connected: true, accountType: 'ghe-com', login: 'jdoe' } },
    routes: { '/api/config': reply({ models: CODEX }), ...COPILOT_ROUTES() } });
  try {
    await g.nav('models');
    assert.equal(g.status().textContent, GHE_HOST_LINE);
    assert.deepEqual(g.$$('.sg-panel .sg-tabs button').map((b) => b.textContent), ['Claude Code', 'OpenAI Codex']);
    assert.equal(g.$('.sg-provider[data-provider="copilot"] .sg-not-yet'), null, 'the Copilot card is live');
    assert.ok(g.$('.sg-cp-plan'), 'Change plan opens the host field');
  } finally { g.close(); }
});

test('Models: OpenAI Find models: the key rides in the header only, the picks ride access.openaiImportModels, in-catalog rows are checked and disabled, a row that is not importable is disabled with its reason', async () => {
  const url = 'http://llm.local/v1';
  const find = `/api/providers/openai/models?baseUrl=${encodeURIComponent(url)}`;
  const rows = [{ id: 'llama-3', name: 'Llama 3', catalogId: 'openai-llama-3', inCatalog: false, importable: true },
    { id: 'gpt-x', name: 'GPT X', catalogId: 'openai-gpt-x', inCatalog: true, importable: true },
    { id: 'embed-1', name: 'Embed 1', catalogId: 'openai-embed-1', inCatalog: false, importable: false, blocked: 'Not a chat model' }];
  const h = await open({ entry: 'rerun', routes: { [find]: reply({ models: rows }), '/api/setup/apply': reply({ id: 'stp_1', steps: STEPS3 }, 202) } });
  try {
    await h.nav('models');
    await h.click('.sg-connect[data-value="openai"]');
    assert.equal(h.$('.sg-find').disabled, true, 'no address yet');
    assert.equal(h.status().textContent, 'Enter the server address');
    await h.type('access.openai.baseUrl', url);
    assert.equal(h.$('.sg-find').disabled, false, 'the address enables Find models in place');
    await h.type('access.openai.apiKey', 'sk-secret');
    await h.click('.sg-find');
    const asked = h.log.filter((r) => r.url.startsWith('/api/providers/openai/models'));
    assert.equal(asked.length, 1);
    assert.equal(asked[0].url, find);
    assert.doesNotMatch(asked[0].url, /sk-secret/, 'the key never rides in the address');
    assert.deepEqual(asked[0].headers, { 'x-worca-endpoint-key': 'sk-secret' });
    assert.equal(h.$('.sg-provider[data-provider="openai"] .sg-provider-line').textContent, '3 models on offer');
    assert.equal(h.$('.sg-pick-toggle[data-value="openai"]').textContent, 'Pick from 2 models');
    await openPick(h, 'openai');
    assert.deepEqual(pickRows(h, 'openai'), ['Llama 3:off', 'GPT X:on:fixed', 'Embed 1:off:fixed']);
    const why = h.$$('.sg-pick[data-kind="openai"] .sg-pick-row')[2];
    assert.equal(why.querySelector('label').title, 'Not a chat model');
    assert.equal(why.querySelector('.sg-pick-why').textContent, 'Not a chat model');
    await h.click('.sg-pick[data-kind="openai"] .sg-pick-all');
    assert.deepEqual(access(h).openaiImportModels, ['llama-3'], 'Add all skips the catalogue row and the one that cannot be imported');
    await h.click('.sg-pick[data-kind="openai"] .sg-pick-clear');
    assert.deepEqual(access(h).openaiImportModels, []);
    await h.toggle('.sg-pick-cb[value="llama-3"]');
    assert.deepEqual(access(h).openaiImportModels, ['llama-3']);
    assert.equal(h.$('.sg-pick-toggle[data-value="openai"]').textContent, '1 of 2 models added');
    assert.ok(h.$('.sg-panel .sg-group[data-source="openai"] .sg-model[data-id="openai-llama-3"]'), 'the pick shows on the right by its catalog id');
    await h.type('access.openai.apiKey', '');
    await h.click('.sg-find');
    assert.equal(h.log.filter((r) => r.url === find).at(-1).headers, undefined, 'no key typed: no header');
    await h.nav('review');
    await h.click('.sg-primary');
    assert.deepEqual(h.applies()[0].body.access.openai, { baseUrl: url, importModels: ['llama-3'] });
  } finally { h.close(); }
  const failed = await open({ entry: 'rerun', routes: { [find]: reply({ error: 'The server did not answer.' }, 502) } });
  try {
    await failed.goTo('models');
    await failed.click('.sg-connect[data-value="openai"]');
    await failed.type('access.openai.baseUrl', url);
    await failed.click('.sg-find');
    assert.equal(failed.$('.sg-find-line').textContent, 'The server did not answer.');
    assert.equal(failed.$('.sg-pick[data-kind="openai"]'), null);
  } finally { failed.close(); }
  // Ollama found by the check: the closed card says so, and Connect fills its address.
  const ollama = await open({ entry: 'rerun', detect: { checks: [...DETECT.checks, check('ollama', 'ok', { facts: { models: 2 } })] } });
  try {
    await ollama.goTo('models');
    assert.equal(ollama.$('.sg-provider[data-provider="openai"] .sg-provider-line').textContent, 'Any server with the OpenAI API. Ollama found here.');
    await ollama.click('.sg-connect[data-value="openai"]');
    assert.equal(ollama.field('access.openai.baseUrl').value, 'http://127.0.0.1:11434/v1');
    assert.equal(ollama.$('.sg-find').disabled, false);
  } finally { ollama.close(); }
});

// Review M3: an OpenAI-compatible model a role names is never dropped from the import, Clear included (its row stays
// checked and disabled, "In use on Roles"), so Apply never names a model it does not import.
test('Models: OpenAI-compatible: a row a role names reads In use on Roles, and Clear keeps it in the import', async () => {
  const url = 'http://llm.local/v1';
  const find = `/api/providers/openai/models?baseUrl=${encodeURIComponent(url)}`;
  const rows = [{ id: 'llama-3', name: 'Llama 3', catalogId: 'openai-llama-3', inCatalog: false, importable: true },
    { id: 'qwen-2', name: 'Qwen 2', catalogId: 'openai-qwen-2', inCatalog: false, importable: true }];
  const h = await open({ entry: 'rerun', routes: { [find]: reply({ models: rows }), '/api/setup/apply': reply({ id: 'stp_1', steps: STEPS3 }, 202) } });
  try {
    await h.nav('models');
    await h.click('.sg-connect[data-value="openai"]');
    await h.type('access.openai.baseUrl', url);
    await h.click('.sg-find');
    await openPick(h, 'openai');
    await h.click('.sg-pick[data-kind="openai"] .sg-pick-all');
    assert.deepEqual(access(h).openaiImportModels, ['llama-3', 'qwen-2']);
    h.state().answers.models.modelRoles.claude = { deep: { model: 'openai-llama-3' } };   // Roles names one of them
    await h.nav('roles'); await h.nav('models');
    await openPick(h, 'openai');
    assert.deepEqual(pickRows(h, 'openai'), ['Llama 3:on:fixed', 'Qwen 2:on']);
    assert.equal(h.$$('.sg-pick[data-kind="openai"] .sg-pick-row')[0].querySelector('.sg-pick-why').textContent, 'In use on Roles');
    await h.click('.sg-pick[data-kind="openai"] .sg-pick-clear');
    assert.deepEqual(access(h).openaiImportModels, ['llama-3'], 'Clear keeps the model a role names');
    assert.deepEqual(pickRows(h, 'openai'), ['Llama 3:on:fixed', 'Qwen 2:off']);
    await h.nav('review');
    await h.click('.sg-primary');
    assert.deepEqual(h.applies()[0].body.access.openai.importModels, ['llama-3']);
    assert.equal(h.applies()[0].body.models.modelRoles.claude.deep.model, 'openai-llama-3');
  } finally { h.close(); }
});

// Review cycle 2, issue 2: Close on a card whose pick a role names would drop that import, and the Apply would name a
// model it does not import (a 400 on Roles). Close is disabled, "In use on Roles", until no role names one.
test('Models: Close on the OpenAI-compatible or Copilot card is disabled while a role names one of its imports', async () => {
  const url = 'http://llm.local/v1';
  const find = `/api/providers/openai/models?baseUrl=${encodeURIComponent(url)}`;
  const rows = [{ id: 'llama-3', name: 'Llama 3', catalogId: 'openai-llama-3', inCatalog: false, importable: true }];
  const h = await open({ entry: 'rerun', routes: { [find]: reply({ models: rows }), '/api/setup/apply': reply({ id: 'stp_1', steps: STEPS3 }, 202) } });
  try {
    await h.nav('models');
    await h.click('.sg-connect[data-value="openai"]');
    await h.type('access.openai.baseUrl', url);
    await h.click('.sg-find');
    await openPick(h, 'openai');
    await h.toggle('.sg-pick-cb[value="llama-3"]');
    const close = () => h.$('.sg-provider-close[data-value="openai"]');
    assert.equal(close().disabled, false, 'no role names it yet');
    h.state().answers.models.modelRoles.claude = { deep: { model: 'openai-llama-3' } };
    await h.nav('roles'); await h.nav('models');
    assert.equal(close().disabled, true);
    assert.equal(close().title, 'In use on Roles');
    close().dispatchEvent(new h.window.Event('click')); await settle();   // a click event still reaches a disabled button: the handler refuses too
    assert.equal(access(h).openai, true, 'the card stays open');
    await h.nav('review');
    await h.click('.sg-primary');
    assert.deepEqual(h.applies()[0].body.access.openai.importModels, ['llama-3'], 'the role\'s model is imported');
  } finally { h.close(); }
  const g = await open({ entry: 'rerun' });
  try {
    Object.assign(g.state().answers.access, { copilot: true, importModels: ['opus-x'] });
    g.state().answers.models.modelRoles.claude = { quick: { model: 'copilot-opus-x' } };
    await g.nav('models');
    const close = g.$('.sg-provider-close[data-value="copilot"]');
    assert.equal(close.disabled, true);
    assert.equal(close.title, 'In use on Roles');
    g.state().answers.models.modelRoles.claude = {};
    await g.nav('roles'); await g.nav('models');
    assert.equal(g.$('.sg-provider-close[data-value="copilot"]').disabled, false);
    await g.click('.sg-provider-close[data-value="copilot"]');
    assert.equal(access(g).copilot, false);
  } finally { g.close(); }
});

test('Models: Copilot checklist: search, Add all, Clear, No model matches., the trigger counts; picks fill access.pickedImports and, through syncImports, access.importModels; a row a role names reads In use on Roles; 200 at most', async () => {
  const settings = { ...SETTINGS, modelRoles: { claude: { deep: { model: 'copilot-gamma' } } } };
  const h = await open({ entry: 'rerun', settings, providers: CONNECTED, routes: cpRoutes() });
  try {
    await h.goTo('models'); await h.flush();
    const toggle = () => h.$('.sg-pick-toggle[data-value="copilot"]');
    assert.equal(toggle().textContent, '1 of 3 models added', 'the role pick counts; Delta is in the catalogue, Old is not offered');
    assert.equal(toggle().getAttribute('aria-expanded'), 'false');
    await openPick(h);
    assert.equal(toggle().getAttribute('aria-expanded'), 'true');
    assert.deepEqual(pickRows(h), ['Alpha:off', 'Beta:off', 'Gamma:on:fixed', 'Delta:on:fixed']);
    const gamma = h.$$('.sg-pick[data-kind="copilot"] .sg-pick-row')[2];
    assert.equal(gamma.querySelector('label').title, 'In use on Roles');
    assert.equal(gamma.querySelector('.sg-pick-why').textContent, 'In use on Roles');
    const search = h.$('.sg-pick-search');
    assert.equal(search.placeholder, 'Search models');
    search.focus();
    await h.type(search, 'alp');
    assert.deepEqual(pickRows(h), ['Alpha:off']);
    assert.equal(h.doc.activeElement, search, 'the search keeps its focus');
    assert.equal(h.$('.sg-pick-none').hidden, true);
    await h.type(search, 'zzz');
    assert.equal(h.$('.sg-pick-none').hidden, false);
    assert.equal(h.$('.sg-pick-none').textContent, 'No model matches.');
    await h.type(search, '');
    await h.click('.sg-pick-all');
    assert.deepEqual(access(h).pickedImports, ['alpha', 'beta']);
    assert.deepEqual(access(h).importModels, ['alpha', 'beta', 'gamma'], 'syncImports adds the role pick');
    assert.equal(toggle().textContent, '3 of 3 models added');
    await h.click('.sg-pick-clear');
    assert.deepEqual(access(h).pickedImports, []);
    assert.deepEqual(access(h).importModels, ['gamma'], 'Clear never drops a model a role names');
    await h.toggle('.sg-pick-cb[value="beta"]');
    assert.deepEqual(access(h).pickedImports, ['beta']);
    await h.nav('review');
    await h.click('.sg-primary');
    assert.deepEqual(h.applies()[0].body.access.copilot.importModels, ['beta', 'gamma']);
  } finally { h.close(); }
  // 200 at most: the role pick counts toward it, so Add all stops at 199 of its own.
  const many = Array.from({ length: 205 }, (_, i) => cpModel(`M${String(i).padStart(3, '0')}`));
  const cap = await open({ entry: 'rerun', settings: { ...SETTINGS, modelRoles: { claude: { deep: { model: 'copilot-m204' } } } }, providers: CONNECTED, routes: cpRoutes(many) });
  try {
    await cap.goTo('models'); await cap.flush();
    await openPick(cap);
    assert.equal(cap.$('.sg-pick-cap'), null);
    await cap.click('.sg-pick-all');
    assert.equal(access(cap).pickedImports.length, 199);
    assert.equal(access(cap).importModels.length, 200);
    assert.ok(access(cap).importModels.includes('m204'), 'the role pick is never pushed out');
    assert.equal(cap.$('.sg-pick-cap').textContent, '200 models at most.');
    const off = cap.$$('.sg-pick-cb').filter((cb) => !cb.checked);
    assert.ok(off.length > 0 && off.every((cb) => cb.disabled), 'the unchecked rows are disabled at the cap');
  } finally { cap.close(); }
});

test('Models: the right panel: tabs with two harnesses, groups with counts, Built in folded to its three featured rows, Show all / Show fewer, the remove button only on this session\'s picks', async () => {
  const saved = { id: 'copilot-delta', label: 'Delta (Copilot)', custom: true, bridged: 'copilot' };
  const settings = { ...CODEX_SETTINGS, modelRoles: { ...CODEX_SETTINGS.modelRoles, claude: { deep: { model: 'copilot-gamma' } } } };
  const h = await open({ entry: 'rerun', settings, detect: DETECT_CODEX, providers: CONNECTED, routes: { ...cpRoutes(), '/api/config': reply({ models: [...CODEX, saved] }) } });
  try {
    await h.goTo('models'); await h.flush();
    assert.equal(h.$('.sg-panel .sg-tabs').getAttribute('aria-label'), 'Harness');
    assert.equal(h.$('.sg-panel-name').textContent, 'Claude Code');
    assert.equal(h.$('.sg-panel-count').textContent, '6 models', '5 built in and the saved Delta');
    const group = (src) => h.$(`.sg-panel .sg-group[data-source="${src}"]`);
    const ids = (src) => [...group(src).querySelectorAll('.sg-model')].map((li) => li.dataset.id);
    assert.deepEqual(h.$$('.sg-panel .sg-group').map((g) => g.dataset.source), ['built-in', 'copilot']);
    assert.equal(group('built-in').querySelector('.sg-group-name').textContent, 'Built in');
    assert.equal(group('built-in').querySelector('.badge.grey').textContent, '5');
    assert.deepEqual(ids('built-in'), ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'], 'folded to the featured three');
    assert.equal(group('built-in').querySelector('.sg-show-all').textContent, 'Show all 5');
    await h.click(group('built-in').querySelector('.sg-show-all'));
    assert.equal(ids('built-in').length, 5);
    assert.equal(group('built-in').querySelector('.sg-show-all').textContent, 'Show fewer');
    await h.click(group('built-in').querySelector('.sg-show-all'));
    assert.equal(ids('built-in').length, 3);
    assert.equal(group('copilot').querySelector('.sg-group-name').textContent, 'GitHub Copilot');
    assert.deepEqual(ids('copilot'), ['copilot-delta']);
    assert.deepEqual(h.$$('.sg-panel .sg-remove'), [], 'a saved model cannot go here');
    await openPick(h);
    await h.toggle('.sg-pick-cb[value="alpha"]');
    assert.deepEqual(ids('copilot'), ['copilot-delta', 'copilot-alpha', 'copilot-gamma'], 'the pick, and the model a role names (syncImports)');
    assert.equal(h.$('.sg-panel-count').textContent, '8 models');
    const rm = h.$$('.sg-panel .sg-remove');
    assert.equal(rm.length, 1, 'only this session\'s pick: not the saved one, not the one a role names');
    assert.equal(rm[0].getAttribute('aria-label'), 'Remove Alpha (Copilot)');
    assert.equal(rm[0].closest('.sg-model').dataset.id, 'copilot-alpha');
    await h.click(rm[0]);
    assert.deepEqual(access(h).pickedImports, []);
    assert.deepEqual(ids('copilot'), ['copilot-delta', 'copilot-gamma']);
    await h.click('.sg-panel .sg-tabs button[data-value="codex"]');
    assert.equal(h.$('.sg-panel-name').textContent, 'OpenAI Codex');
    assert.equal(h.$('.sg-panel-count').textContent, '1 model');
    assert.deepEqual(ids('built-in'), ['gpt-6']);
    assert.equal(group('built-in').querySelector('.sg-show-all'), null, 'nothing folded');
  } finally { h.close(); }
});

test('Models: the per-harness gate: Claude with nothing reads Claude Code has no models yet…; Copilot connected clears it', async () => {
  const out = { checks: [check('claude', 'no', { facts: { installed: true, auth: 'signed-out' } }), check('git', 'ok'), check('direct', 'ok')] };
  const h = await open({ entry: 'rerun', step: 'models', detect: out, routes: cpRoutes() });
  try {
    assert.equal(h.status().textContent, 'Claude Code has no models yet. Connect a provider or sign in.');
    assert.equal(h.next().disabled, true);
    assert.equal(h.$('.sg-panel-empty').textContent, 'No models yet. Connect a provider, or sign in.');
    assert.equal(h.$('.sg-panel-count').textContent, '0 models');
    await h.click('.sg-connect[data-value="copilot"]');
    assert.equal(h.status().textContent, 'Sign in to GitHub Copilot to continue');
    await h.click('.sg-cp-signin');
    await h.flush();
    assert.match(h.$('.sg-cp').textContent, /Connected as @jdoe/);
    assert.equal(h.status().textContent, 'Claude Code has no models yet. Connect a provider or sign in.', 'connected, but nothing picked to import');
    await openPick(h);
    await h.toggle('.sg-pick-cb[value="alpha"]');
    assert.equal(h.status().textContent, '');
    assert.equal(h.next().disabled, false);
    assert.equal(h.$('.sg-panel-empty'), null);
  } finally { h.close(); }
});

test('Models: Skip step and Use saved values put access back, empty the checklist picks, keep a model a role names, and drop a device code on screen', async () => {
  const settings = { ...SETTINGS, modelRoles: { claude: { deep: { model: 'copilot-gamma' } } } };
  const h = await open({ entry: 'rerun', settings, providers: CONNECTED, routes: cpRoutes() });
  try {
    await h.goTo('models'); await h.flush();
    await openPick(h);
    await h.click('.sg-pick-all');
    assert.deepEqual(access(h).importModels, ['alpha', 'beta', 'gamma']);
    await h.click('.sg-connect[data-value="anthropic"]');
    await h.type('access.anthropic.baseUrl', 'https://llm.example.com');
    assert.equal(h.$('.sg-second').textContent, 'Use saved values');
    await h.click('.sg-second');
    assert.deepEqual(access(h).pickedImports, [], 'the checklist picks are emptied');
    assert.deepEqual(access(h).importModels, ['gamma'], 'a model a role names stays');
    assert.equal(access(h).anthropic, false, 'access is put back');
    assert.ok(h.$('.sg-connect[data-value="anthropic"]'));
    assert.equal(h.$('.sg-pick-toggle[data-value="copilot"]').textContent, '1 of 3 models added');
  } finally { h.close(); }
  const code = await open({ entry: 'rerun', routes: cpRoutes() });
  const polls = () => code.log.filter((r) => r.url.startsWith('/api/providers/copilot/login/')).length;
  try {
    await code.goTo('models');
    await code.click('.sg-cp-signin');
    assert.equal(code.$('.mv-cp-code').textContent, 'ABCD-1234');
    assert.equal(code.$('.sg-second').textContent, 'Skip step');
    await code.click('.sg-second');
    assert.equal(code.$('.mv-cp-code'), null, 'the code on screen goes');
    assert.equal(access(code).copilot, false, 'access is back to what is saved');
    const before = polls();
    await code.flush();
    assert.equal(polls(), before, 'its poll never runs');
    assert.equal(access(code).copilotConnected, false);
  } finally { code.close(); }
});

test('keys: the vault choice shows only with an offer; Move sends access.vault; on reads the vault line', async () => {
  const { window } = new JSDOM('<!doctype html><body></body>');
  const doc = window.document;
  for (const vault of [undefined, null, { state: 'container' }, { state: 'disabled' }, { state: 'unavailable' }, { state: 'kept' }]) {
    assert.equal(vaultChoiceView(doc, { vault }), null, JSON.stringify(vault));
  }
  const on = vaultChoiceView(doc, { vault: { offer: false, state: 'on', label: 'macOS Keychain' } });
  assert.equal(on.querySelector('.sg-section-title').textContent, 'Keys are saved');
  assert.equal(on.querySelector('.sg-keys-line').textContent, 'Secret vault is on. Saved keys are encrypted, with the key in macOS Keychain.');
  assert.equal(on.querySelector('.seg'), null, 'nothing to pick');
  assert.equal(on.querySelector('.sg-keys-docs a').textContent, 'Secrets and the vault');
  const one = vaultChoiceView(doc, { vault: { offer: true, state: 'off', label: 'macOS Keychain', inFiles: 1 } });
  assert.equal(one.querySelector('.sg-keys-line').textContent, '1 saved secret stays in its file, readable only by your user.');
  const picks = [];
  const moving = vaultChoiceView(doc, { vault: { offer: true, state: 'off', label: 'macOS Keychain', inFiles: 1 }, value: 'move', onPick: (v) => picks.push(v) });
  assert.equal(moving.querySelector('.sg-keys-line').textContent, 'Worca checks macOS Keychain first, then moves 1 saved secret into the vault.');
  moving.querySelector('button[data-value="move"]').click();
  assert.deepEqual(picks, [], 'the pick on screen sends nothing');
  moving.querySelector('button[data-value="keep"]').click();
  assert.deepEqual(picks, [undefined]);
  window.close();
  // In the guide: In files is the default and sends nothing; In the vault rides access.vault.
  const detect = { ...DETECT, vault: { offer: true, state: 'off', label: 'macOS Keychain', inFiles: 3 } };
  const h = await open({ entry: 'rerun', detect, routes: { '/api/setup/apply': reply({ id: 'stp_1', steps: STEPS3 }, 202) } });
  try {
    await h.goTo('models');
    assert.deepEqual(h.$$('.sg-keys-pick button').map((b) => `${b.textContent}:${b.getAttribute('aria-pressed')}`), ['In files:true', 'In the vault:false']);
    assert.equal(h.$('.sg-keys-line').textContent, '3 saved secrets stay in their files, readable only by your user.');
    await h.click('.sg-keys-pick button[data-value="move"]');
    assert.equal(h.$('.sg-keys-line').textContent, 'Worca checks macOS Keychain first, then moves 3 saved secrets into the vault.');
    assert.equal(access(h).vault, 'move');
    await h.nav('review');
    await h.click('.sg-primary');
    assert.equal(h.applies()[0].body.access.vault, 'move');
  } finally { h.close(); }
  const kept = await open({ entry: 'rerun', detect: { ...DETECT, vault: { offer: false, state: 'on', label: 'Windows Credential Manager', settingsKeys: true } } });
  try {
    await kept.goTo('models');
    assert.equal(kept.$('.sg-keys-line').textContent, 'Secret vault is on. Saved keys are encrypted, with the key in Windows Credential Manager.');
  } finally { kept.close(); }
  const none = await open({ entry: 'rerun' });
  try {
    await none.goTo('models');
    assert.equal(none.$('.sg-keys'), null, 'no vault answer: no section');
  } finally { none.close(); }
});

// :375, the rest (T10): after the network part (test/ui-setup-guide-network.test.mjs), the device sign-in, a role on a
// Copilot model still to import, Review and Apply, all in one dialog.
test('corporate Copilot path: device sign-in → roles → Apply, in one dialog', async () => {
  const { netServer, DETECT_PROXY } = await import('./helpers/setup-guide-rig.mjs');
  const net = netServer();
  const h = await open({ detect: DETECT_PROXY, routes: { ...COPILOT_ROUTES(), ...net.routes } });
  try {
    await h.click('.sg-primary');                                      // Start → Network
    await h.click('.sg-test');
    await h.click('.sg-primary');                                      // Continue: the network-only apply
    await net.done(h);
    assert.equal(h.step(), 'harness');
    await h.goTo('models');                                            // the fix-it link's way in: Copilot on
    await h.click('.sg-cp-signin');
    assert.equal(h.$('.mv-cp-code').textContent, 'ABCD-1234', 'the device sign-in runs in the guide');
    await h.flush();
    assert.match(h.$('.sg-cp').textContent, /Connected as @jdoe/);
    assert.equal(h.next().disabled, false);
    await h.nav('roles');
    const trigger = h.$('.sg-role-card[data-harness="claude"][data-role="deep"] button.sg-role-pick');
    await h.click(trigger);
    const pop = h.doc.querySelector('.mdl-pick-pop');
    let group = ''; let row = null;
    for (const n of pop.children) {
      if (n.classList.contains('ask-pop-subgroup')) group = n.textContent;
      else if (n.classList.contains('ask-model-item') && group === 'GitHub Copilot' && n.querySelector('.ask-model-name').textContent === 'Claude Opus 5.5') row = n;
    }
    assert.ok(row, 'the Copilot model still to import is offered under GitHub Copilot');
    row.click(); await h.settle();
    await h.nav('review');
    const netRow = h.$('.sg-review tr[data-step="network"]');
    assert.equal(netRow.querySelector('.badge.green').textContent, 'Saved', 'saved on Continue');
    assert.equal(netRow.querySelector('.badge.amber'), null);
    assert.equal(h.$('.sg-review tr[data-step="models"] .badge.amber').textContent, 'Changed');
    assert.equal(h.$('.sg-review tr[data-step="roles"] .badge.amber').textContent, 'Changed');
    assert.equal(h.$('.sg-test-roles').checked, true, 'a changed role: the role tests are offered');
    assert.equal(h.next().textContent, 'Apply');
    await h.click('.sg-primary');
    const urls = h.log.map((r) => r.url);
    assert.equal(urls.includes('/api/providers/copilot/acknowledge'), false, 'no acknowledge call');
    assert.ok(h.log.indexOf(h.applies()[0]) < urls.indexOf('/api/providers/copilot/login'), 'the network applied before the Copilot calls');
    assert.equal(h.log.some((r) => r.url === '/api/settings' && r.method === 'POST'), false, 'no POST /api/settings');
    assert.equal(h.doc.documentElement.dataset.level, 'simple');
    const body = h.applies()[1].body;
    assert.equal(body.access.copilot.signIn, true);
    assert.equal('acknowledgeTerms' in body.access.copilot, false);
    assert.ok(body.access.copilot.importModels.includes('claude-opus-5-5'));
    assert.equal(body.models.modelRoles.claude.deep.model, 'copilot-claude-opus-5-5');
    assert.equal(body.models.testRoles, true);
    assert.equal(body.work?.uiLevel, undefined);
    assert.equal(body.network, undefined, 'the final Apply sends no network group');
    assert.equal(h.step(), 'apply');
    assert.equal(h.title(), 'Applying your setup');
    assert.deepEqual(h.$$('ul.sg-apply li.sg-row').map((r) => r.dataset.step), STEPS3.map((s) => s.id));
    assert.equal(h.applies().length, 2, 'one dialog: the network apply, then the final Apply');
  } finally { h.close(); }
});
