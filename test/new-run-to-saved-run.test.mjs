import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { openServerPage } from './helpers/server-page.mjs';
import { waitFor } from './helpers/wait.mjs';

const { runs, pageErrors, page, api, saved, every, until, find, press, type } = await openServerPage(after);
const text = () => page.document.querySelector('main').textContent;

async function startRun(task) {
  await press('button', /^New run$/);
  const projects = await find('combobox', /^Project$/);
  const shop = await until(() => [...projects.options].find((o) => o.textContent.includes('shop')));
  projects.value = shop.value;
  projects.dispatchEvent(new page.Event('change', { bubbles: true }));
  type(await find('textbox', /^Describe the software task/), task);
  const start = await find('button', /^Start run$/);
  start.click();
  start.click();
  await find('button', /^Stop$/);
}

test('a person starts, answers, pauses, resumes, stops and reads runs in the page of a real server', async () => {
  await startRun('Add a colour');
  await press('button', /^Soft delete$/);
  type(every('textbox', /own answer/)[0], 'Ask the person');
  await press('button', /^Submit$/);
  assert.equal(runs.size, 1, 'two presses on Start make one run');
  const [first] = runs.values();
  await until(() => first.orch.state.steps.some((s) => s.nodeId === 'n_plan'), { step: 1 });
  await press('button', /^Pause$/);
  await press('button', /^Resume$/);

  await press('tab', /^Diff ?1$/);
  await until(() => /mock implementer/.test(text()));
  const [done, ...others] = await saved();
  assert.deepEqual([done.id, done.status, others], [first.pipelineId, 'done', []], 'the same run went on to its end');
  assert.ok(page.location.hash.startsWith(`#history/${done.projectKey}/${done.id}`), 'its saved page is open');
  const { clarify } = await api(`/api/history/${done.projectKey}/${done.id}`);
  assert.deepEqual(clarify.answers.map((a) => a.choice), ['Ask the person', 'Soft delete']);

  await startRun('Add a smell');
  await press('button', /^Stop$/);
  await press('button', /^Stop/, await find('dialog', /Stop/));
  const stopped = await until(async () => (await saved()).find((r) => r.id !== done.id && r.status === 'stopped'));
  const listed = () => every('link', /^Add a/).map((n) => n.getAttribute('href')).sort();
  const both = [done, stopped].map((r) => `#history/${r.projectKey}/${r.id}`).sort();
  await waitFor(() => listed().join() === both.join()).catch(() => assert.deepEqual(listed(), both, 'the Runs list shows both runs once, as ended'));
  assert.deepEqual(pageErrors, []);
});
