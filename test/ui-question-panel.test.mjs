import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { runPageOn, runPanel, openRunPanel } from './helpers/run-page-boot.mjs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

const app = useSharedApp({ before, beforeEach, after });
const boot = runPageOn(app);

const RUN_ID = 'run-qp-1';
const click = (ctx, el) => el.dispatchEvent(new ctx.window.Event('click', { bubbles: true }));
const answers = (ctx) => ctx.calls.filter((c) => c.url.includes('/api/answer'));

const CLARIFY = {
  id: 'clarify-1', kind: 'clarify',
  questions: [
    { id: 'q1', question: 'Where to store sessions?', options: ['Redis', 'Postgres', ''], allowFreeText: true },
  ],
};

test('setPanelBusy covers every control while an answer is in flight', async () => {
  const ctx = await boot();
  const panel = await openRunPanel(ctx, { runId: RUN_ID, question: CLARIFY });

  click(ctx, panel.querySelector('.btn-primary'));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(answers(ctx).length, 1, 'the answer was posted');
  assert.equal(panel.querySelector('.btn-primary').disabled, true, 'the primary is disabled');
  assert.equal(panel.querySelector('.qopt').disabled, true, 'options are disabled');
  assert.equal(panel.querySelector('.qfree').disabled, true, 'free text is disabled');
});

test('a panel built while an answer is in flight comes up busy, not dead', async () => {
  const ctx = await boot();
  const first = await openRunPanel(ctx, { runId: RUN_ID, question: CLARIFY });

  click(ctx, first.querySelector('.btn-primary'));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(answers(ctx).length, 1, 'the first panel posted');

  ctx.go('new');
  await ctx.settle();
  ctx.go(`running/${RUN_ID}`);
  await ctx.settle();

  const panel = runPanel(ctx);
  assert.ok(panel, 'the run page rendered a panel');
  assert.notEqual(panel, first, 'a freshly minted panel, not the one that posted');
  const go = panel.querySelector('.btn-primary');
  assert.equal(go.disabled, true, 'the freshly built primary is disabled, not offered');
  assert.equal(go.textContent, 'Resuming…', 'and reads the in-flight affordance');
  assert.equal(panel.querySelector('.qopt').disabled, true, 'its options are disabled too');

  click(ctx, go);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(answers(ctx).length, 1, 'still exactly one POST');
});

test('a busy recovery panel keeps its Retry label', async () => {
  const ctx = await boot();
  const panel = await openRunPanel(ctx, { runId: RUN_ID, question: { id: 'rec-1', kind: 'recovery', recovery: { cls: 'transient', message: 'boom' } } });
  click(ctx, panel.querySelector('.recovery-pause'));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(answers(ctx).length, 1, 'the pause was posted');
  const retry = panel.querySelector('.recovery-retry');
  assert.equal(retry.disabled, true, 'busy');
  assert.equal(retry.textContent, 'Retry', 'Retry is not relabelled');
});

const NOT_TAKEN = 'the answer was not taken: the question is no longer pending or the answer does not fit it';
const answerStub = (statuses) => {
  let n = 0;
  return (url) => {
    if (!url.includes('/api/answer')) return null;
    const status = statuses[Math.min(n, statuses.length - 1)];
    n += 1;
    return Promise.resolve(status === 200
      ? { ok: true, status: 200, json: async () => ({ ok: true }) }
      : { ok: false, status, json: async () => ({ error: NOT_TAKEN }) });
  };
};
const tick = () => new Promise((r) => setTimeout(r, 0));
const notTaken = (panel) => [...panel.querySelectorAll('[data-answer-err]')];
const pickAndSubmit = async (ctx, panel) => {
  const opt = panel.querySelector('.qopt');
  if (opt.getAttribute('aria-pressed') !== 'true') click(ctx, opt);
  click(ctx, panel.querySelector('.btn-primary'));
  await tick(); await tick();
};

test("a 409 answer shows the server's reason on the panel and the panel is usable again", async () => {
  const ctx = await boot({ fetchHandler: answerStub([409]) });
  const panel = await openRunPanel(ctx, { runId: RUN_ID, question: CLARIFY });
  await pickAndSubmit(ctx, panel);
  const lines = notTaken(panel);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].hidden, false);
  assert.equal(lines[0].textContent, `Not sent: ${NOT_TAKEN}`);
  assert.equal(lines[0].getAttribute('role'), 'alert');
  assert.equal(panel.querySelector('.btn-primary').disabled, false);
  assert.notEqual(panel.querySelector('.btn-primary').textContent, 'Resuming…');
  assert.equal(panel.querySelector('.qopt').disabled, false);
  assert.equal(runPanel(ctx), panel, 'the panel was not rebuilt');
  assert.equal(panel.querySelector('.qopt').getAttribute('aria-pressed'), 'true', 'the picked option stays');
  await pickAndSubmit(ctx, panel);
  assert.equal(notTaken(panel).length, 1, 'one line per panel');
});

test('a 200 answer shows no not-taken line', async () => {
  const ctx = await boot({ fetchHandler: answerStub([200]) });
  const panel = await openRunPanel(ctx, { runId: RUN_ID, question: CLARIFY });
  await pickAndSubmit(ctx, panel);
  assert.equal(answers(ctx).length, 1);
  assert.equal(notTaken(panel).length, 0);
});

test('the not-taken line goes when the next answer is sent and when the question changes', async () => {
  const ctx = await boot({ fetchHandler: answerStub([409, 200, 409]) });
  const panel = await openRunPanel(ctx, { runId: RUN_ID, question: CLARIFY });
  await pickAndSubmit(ctx, panel);
  assert.equal(notTaken(panel).length, 1);
  await pickAndSubmit(ctx, panel);
  assert.equal(notTaken(panel).length, 0, 'a 200 leaves no line');
  const panel2 = await openRunPanel(ctx, { runId: 'run-qp-2', question: { ...CLARIFY, id: 'clarify-2' } });
  await pickAndSubmit(ctx, panel2);
  assert.equal(notTaken(panel2).length, 1);
  ctx.dispatch({ type: 'question', runId: 'run-qp-2', ...CLARIFY, id: 'clarify-3' });
  await ctx.settle();
  assert.equal(notTaken(runPanel(ctx)).length, 0, 'a new question rebuilds the panel without the line');
});

test('a question that comes while the answer to an earlier one is still on its way can be answered', async () => {
  const ctx = await boot({ fetchHandler: (url) => (url.includes('/api/answer') ? new Promise(() => {}) : null) });
  await pickAndSubmit(ctx, await openRunPanel(ctx, { runId: RUN_ID, question: CLARIFY }));
  ctx.dispatch({ type: 'question', runId: RUN_ID, ...CLARIFY, id: 'clarify-2' });
  await ctx.settle();
  await pickAndSubmit(ctx, runPanel(ctx));
  assert.deepEqual(answers(ctx).map((c) => JSON.parse(c.opts.body).id), ['clarify-1', 'clarify-2']);
});

function chatCard(t, ctx) {
  const { chatRunControls } = ctx.window.__np;
  const host = ctx.window.document.createElement('div');
  host.innerHTML = '<div class="qpanel hidden"></div>';
  ctx.window.document.body.append(host);
  t.after(() => { chatRunControls.releaseQuestion(host); host.remove(); });
  const paint = () => chatRunControls.paintQuestion({ runId: RUN_ID }, host);
  paint();
  assert.ok(host.querySelector('.qopt'), 'the chat card draws the question');
  return { host, paint };
}

test('a question asked again under the same id right after it was resolved is drawn again in its chat card', async (t) => {
  const ctx = await boot();
  await openRunPanel(ctx, { runId: RUN_ID, question: CLARIFY });
  const { host, paint } = chatCard(t, ctx);
  ctx.dispatch({ type: 'question-resolved', runId: RUN_ID, id: CLARIFY.id });
  ctx.dispatch({ type: 'question', runId: RUN_ID, ...CLARIFY });
  paint();
  assert.equal(host.querySelector('.qpanel').classList.contains('hidden'), false);
  assert.equal(host.querySelectorAll('.qopt').length, 2);
});

test('with two panels open on one question, Submit sends the answers picked in the panel it was pressed in', async (t) => {
  const ctx = await boot();
  const panel = await openRunPanel(ctx, { runId: RUN_ID, question: CLARIFY });
  chatCard(t, ctx);
  await pickAndSubmit(ctx, panel);
  assert.deepEqual(answers(ctx).map((c) => JSON.parse(c.opts.body).payload.answers[0].choice), ['Redis']);
});

test('a recovery question with a finding: the card head is the finding title and the foot has no Retry when the options leave it out', async () => {
  const ctx = await boot();
  const finding = { engine: 'claude', state: 'cli', reason: 'var-no-file', variable: 'WORCA_CLAUDE_BIN', fix: 'restart' };
  const panel = await openRunPanel(ctx, { runId: RUN_ID, question: { id: 'rec-2', kind: 'recovery', recovery: { cls: 'cli', message: 'x', options: [{ id: 'pause' }], finding } } });
  assert.match(panel.textContent, /Claude Code can't run/);
  assert.equal(panel.querySelector('.recovery-retry'), null);
  assert.ok(panel.querySelector('.recovery-pause'));
});
