import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

const PROJECT = '/tmp/proj';

const bootFetch = (u) => Promise.resolve(String(u).includes('/api/projects')
  ? { ok: true, status: 200, json: async () => ({ projects: [{ name: 'proj', path: PROJECT, exists: true }] }) }
  : { ok: true, status: 200,
    json: async () => ({ config: { steps: {}, customModels: [] }, models: [], efforts: [], pipelines: 0, projects: 0, workspaces: 0 }) });

const app = useSharedApp({ before, beforeEach, after }, { fetchHandler: bootFetch });

const ID = 'auth-fix';

async function boot({ fetchHandler } = {}) {
  await app.fresh(fetchHandler ? { fetchHandler } : {});
  return { window: app.window, calls: app.calls, recv: app.recv };
}

async function settle(window, n = 3) {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
}

function go(window, hash) {
  window.location.hash = hash;
  window.dispatchEvent(new window.Event('hashchange'));
}

const live = (runId, extra = {}) => ({
  runId, title: runId, projectDir: PROJECT, status: 'running', kind: 'run',
  startedAt: '10:00:00', pendingQuestion: null, ...extra,
});

async function openDetail(extra = {}) {
  const ctx = await boot(extra.bootOpts || {});
  ctx.recv({ type: 'hello', runs: [live(ID, extra.run || {})] });
  await settle(ctx.window);
  go(ctx.window, `running/${ID}`);
  await settle(ctx.window);
  ctx.screen = ctx.window.document.querySelector('#run-detail');
  return ctx;
}

const clarify = (id = 'q1') => ({
  id, kind: 'clarify',
  questions: [
    { id: 'q1a', question: 'Which auth flow?', options: ['OAuth', 'Magic link', ''] },
    { id: 'q1b', question: 'Anything else?', options: [] },
  ],
});

test('an unrelated live frame does not wipe the answers already picked on the detail panel', async () => {
  const posts = [];
  const ctx = await openDetail({
    bootOpts: {
      fetchHandler: (u, opts) => {
        if (u.includes('/api/answer')) {
          posts.push(JSON.parse(opts.body));
          return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
        }
        return null;
      },
    },
  });
  const { window, recv } = ctx;
  recv({ type: 'question', runId: ID, ...clarify() });
  await settle(window);

  const panel = () => window.document.querySelector('#run-detail .rd-questions .qpanel');
  panel().querySelectorAll('.qopt')[0].dispatchEvent(new window.Event('click', { bubbles: true }));
  const free = panel().querySelectorAll('.qfree')[1];
  assert.ok(free, 'the second question ships a free-text field');
  free.value = 'typed by hand';
  free.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal(panel().querySelectorAll('.qopt.sel').length, 1, 'one option is picked');

  recv({ type: 'run-created', runId: 'other', title: 'Other', projectDir: PROJECT,
         status: 'running', startedAt: '2026-08-19T11:00:00Z', kind: 'run' });
  recv({ type: 'log', runId: 'other', source: 'planner', level: 'info', text: 'noise', ts: 0, stepIndex: 0, cycle: 1 });
  recv({ type: 'state', runId: ID, status: 'running', steps: [], stepper: null });
  await settle(window, 4);

  assert.equal(panel().querySelectorAll('.qopt.sel').length, 1,
    'the picked option survives an unrelated repaint');
  assert.equal(panel().querySelectorAll('.qfree')[1].value, 'typed by hand',
    'and so does the free text being typed');

  panel().querySelector('.btn-primary').dispatchEvent(new window.Event('click', { bubbles: true }));
  await settle(window, 5);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].payload.answers[0].choice, 'OAuth',
    'the slots the clicks wrote into were not rebuilt out from under them');
  assert.equal(posts[0].payload.answers[1].choice, 'typed by hand',
    'and the typed slot posted its own text');
});

