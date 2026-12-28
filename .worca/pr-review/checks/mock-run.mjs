import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addProject, finishRun, openBrowser, readEnv, results, waitFor, writeThenClean } from './lib.mjs';

const env = readEnv();
const r = results(env.out);
const dir = mkdtempSync(join(tmpdir(), 'pr-review-mock-run-'));
let browser = null;

const pageState = (b) => waitFor(async () => b.evaluate("(() => { const el = document.querySelector('.run-state-line[data-state]'); return el ? el.dataset.state + '|' + (el.dataset.text || '') : ''; })()"), 20000);

try {
  const { path, added } = await addProject(env.base, dir, 'mock-run-check');
  if (added.status !== 200) r.fail('start', 'A run starts', `the project was refused (status ${added.status})`);
  else {
    const run = await finishRun(env.base, path, 'say hi');
    if (run.error && !run.runId) r.fail('start', 'A run starts', run.error);
    else {
      r.pass('start', 'A run starts');
      if (run.error?.includes('question')) r.fail('gate', 'The run reaches its question');
      else if (run.error?.includes('answer')) r.fail('gate', 'The run reaches its question', run.error);
      else r.pass('gate', 'The run reaches its question');
      if (!run.state || run.state.status !== 'done') r.fail('done', 'The run finishes', `the run ended as ${run.state?.status ?? 'unfinished'}`);
      else {
        r.pass('done', 'The run finishes');
        browser = await openBrowser(env.chrome, dir);
        await browser.goto(new URL(`/#running/${run.runId}`, env.base).toString());
        const first = await pageState(browser);
        await browser.reload();
        const second = await pageState(browser);
        const doneWord = (s) => ['done', 'ready', 'merged'].includes(s?.split('|')[0]);
        if (!first) r.fail('reload', 'The finished run survives a reload', 'the run page does not show the run');
        else if (!doneWord(first)) r.fail('reload', 'The finished run survives a reload', `the run page shows "${first}", not a finished run`);
        else if (!second) r.fail('reload', 'The finished run survives a reload', 'the run page is gone after a reload');
        else if (!doneWord(second)) r.fail('reload', 'The finished run survives a reload', `after a reload the run page shows "${second}"`);
        else r.pass('reload', 'The finished run survives a reload');
      }
    }
  }
} catch (e) {
  r.fail('error', 'The mock run check ran', e.message);
} finally {
  writeThenClean(r, () => browser?.close(), () => rmSync(dir, { recursive: true, force: true }));
}
