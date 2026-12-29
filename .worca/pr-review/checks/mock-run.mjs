import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { passFirstVisit } from './first-visit.mjs';
import { addProject, isStop, readEnv, results, steps, userLib, writeThenClean } from './lib.mjs';

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const env = readEnv();
const r = results(env.out);
const dir = mkdtempSync(join(tmpdir(), 'pr-review-mock-run-'));
let page = null;
const FINISHED = 'No blocking issues flagged';

try {
  const { openAsUser } = await userLib();
  const { step, troubles } = steps(r);
  const suffix = randomBytes(4).toString('hex');
  const { path, added } = await addProject(env.base, dir, 'mock-run-check');
  if (added.status !== 200) r.fail('start', 'Start a run from the New run form', `the project was refused (status ${added.status})`);
  else {
    const projectName = added.json?.projects?.find((p) => p.path === path)?.name;
    page = await openAsUser({ chrome: env.chrome });
    try {
      await step('start', 'Start a run from the New run form', async () => {
        await page.goto(new URL('/', env.base).toString());
        await passFirstVisit(page);
        await page.click('button', /^Runs(:|$)/);
        await page.click('button', 'New run');
        await page.choose('Project', projectName);
        await page.click('textbox', 'Describe the software task to build…');
        await page.type(`say hi ${suffix}`);
        await page.click('button', 'Start run');
        if (!(await page.find('button', 'Accept & run', { timeout: 30000 }))) throw new Error('the run page did not offer "Accept & run" in 30 s');
      });
      await step('answer', 'Accept the workflow by clicking', async () => {
        await page.click('button', 'Accept & run');
        const until = Date.now() + 30000;
        while (await page.find('button', 'Accept & run')) {
          if (Date.now() > until) throw new Error('the button "Accept & run" did nothing: it is still there after 30 s');
          await sleep(200);
        }
      });
      await step('done', 'The run finishes', () => page.see(FINISHED, { timeout: 60000 }));
      await step('reload', 'Still finished after a reload', async () => {
        await page.reload();
        await passFirstVisit(page);
        await page.see(FINISHED);
      });
    } catch (e) {
      if (!isStop(e)) throw e;
    }
    troubles(await page.trouble().catch(() => []));
  }
} catch (e) {
  r.fail('error', 'The mock run check ran', e.message);
} finally {
  writeThenClean(r, () => page?.close(), () => rmSync(dir, { recursive: true, force: true }));
}
