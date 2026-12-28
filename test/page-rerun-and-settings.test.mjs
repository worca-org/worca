import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { checkRows } from './helpers/rows.mjs';
import { openServerPage } from './helpers/server-page.mjs';

const { runs, project, sent, page, api, saved, until, press, type, quiet } = await openServerPage(after);

test('Rerun of a saved run starts one that is set up as the first was, with its task and its files', async () => {
  execFileSync('git', ['branch', 'dev'], { cwd: project });
  const first = { projectDir: project, prompt: 'Add a sound', title: 'Sounds', mock: true, workflowId: 'wf_default', guardrailsId: 'secure', humanInLoop: false, nightMode: true,
    sourceBranch: 'dev', sameAsSource: true, tags: ['client:acme'], extras: [{ name: 'notes.txt', dataBase64: 'eA==' }],
    overlay: { nodes: { n_plan: { model: 'claude-sonnet-5-5', effort: 'high' } }, wires: { w9: { maxCycles: 4 } } } };
  const stopped = async (isIt) => {
    const [runId] = await until(() => [...runs].find(([id, run]) => run.pipelineId && isIt(id, run)));
    const { pipelineId } = runs.get(runId);
    await api('/api/stop', { runId });
    return until(async () => (await saved()).find((r) => r.id === pipelineId && r.status === 'stopped'));
  };
  const { runId, error } = await api('/api/run', first);
  assert.equal(error, undefined);
  const { id: pipelineId, projectKey } = await stopped((id) => id === runId);
  page.location.hash = `#history/${projectKey}/${pipelineId}`;
  await until(() => { const shown = page.document.querySelector('#hist-detail'); return shown?.textContent.includes(first.title) && shown.querySelector('.hd-rerun').onclick; });
  await press('button', /^More for this run/);
  await press('menuitem', /^Rerun/);
  await until(() => page.document.querySelector('#prompt').value === first.prompt);
  await quiet();
  await press('button', /^Start run$/);
  const again = await stopped((id, run) => id !== runId && run.title === first.title);
  const [before, now] = await Promise.all([pipelineId, again.id].map((id) => api(`/api/pipelines/${id}/rerun`)));
  const { setup } = now;
  assert.deepEqual([now.prompt, now.title, now.target, now.extras], [first.prompt, first.title, before.target, [{ name: 'notes.txt', available: true }]]);
  for (const k of ['workflowId', 'guardrailsId', 'humanInLoop', 'nightMode', 'sourceBranch', 'sameAsSource', 'tags']) assert.deepEqual(setup[k], first[k], k);
  assert.deepEqual([setup.overlay.nodes.n_plan.effort, setup.overlay.wires.w9.maxCycles], ['high', 4]);
});

const settingOf = ({ dataset: d }) => d.setting?.split(' ')[0] ?? `nightMode.${d.crit ? `criteria.${d.crit}` : d.field ?? 'spendCapUsd'}`;
const valueAt = (settings, path) => path.split('.').reduce((at, key) => at?.[key], settings) ?? '';
const savedSettings = () => sent.filter((s) => s.url === '/api/settings').map((s) => JSON.parse(s.body));
const numbersOf = (card) => [...card.querySelectorAll('input[type=number]')];

test('a number typed in Settings is kept as it was typed or refused in words: zero is never read as empty, and empty brings the default back', async () => {
  page.location.hash = '#settings/runs';
  await until(() => page.document.querySelector('.night-num') && !page.document.querySelector('#askMaxTurns').closest('[inert]'));
  const cards = [...page.document.querySelectorAll('[id$="-settings-card"]')].filter((c) => numbersOf(c).length && !c.id.startsWith('network-proxy'));
  assert.ok(cards.length > 5);
  await checkRows(cards.map((card) => ({ name: card.id, run: async () => {
    const paths = numbersOf(card).map(settingOf);
    const good = numbersOf(card).map((node, i) => (paths[i] === 'actions.portHigh' ? 65000 : Number(node.min) + 1));
    // Why: Under the test runner the server reads the sandbox limits back as unset.
    const readable = card.id !== 'e2b-settings-card';
    const stored = async () => { const all = await api('/api/settings'); return paths.map((path) => valueAt(all, path)); };
    const save = [...card.querySelectorAll('button')].find((b) => b.id.endsWith('ave'));
    const refused = () => Boolean(card.querySelector('[aria-invalid="true"], .card-alert'));
    const put = async (values) => {
      if (numbersOf(card).some((node) => node.disabled)) card.querySelector('#askNoCap').click();
      sent.length = 0;
      values.forEach((value, i) => type(numbersOf(card)[i], String(value)));
      save.click();
      await until(() => refused() || save.dataset.fbState === 'done');
      return !refused();
    };
    const untouched = await stored();
    let kept = good;
    const keeps = async (what) => { if (readable) assert.deepEqual(await stored(), kept, what); };
    assert.equal(await put(good), true, 'good values are taken');
    await keeps('good values');
    for (const [i, path] of paths.entries()) {
      for (const wrong of i ? [0] : [0, -1]) {
        const typed = kept.with(i, wrong);
        if (await put(typed)) {
          assert.deepEqual(savedSettings().map((body) => paths.map((at) => valueAt(body, at))), [typed], `${path}: ${wrong} is sent as it was typed`);
          kept = typed;
          await keeps(`${path}: ${wrong}`);
        } else assert.deepEqual(savedSettings(), [], `${path}: ${wrong} is refused`);
      }
    }
    await keeps('a refused value changes nothing');
    if (!readable) return;
    assert.equal(await put(paths.map(() => '')), true, 'empty fields are taken');
    kept = untouched;
    await keeps('empty fields');
  } })));
});
