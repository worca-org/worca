import { randomBytes } from 'node:crypto';
import { passFirstVisit } from './first-visit.mjs';
import { isStop, readEnv, results, steps, userLib, writeThenClean } from './lib.mjs';

const env = readEnv();
const r = results(env.out);
let page = null;

async function openProjects() {
  await page.tabTo('button', 'Projects');
  await page.press('Enter');
}

try {
  const { openAsUser } = await userLib();
  const { step, troubles } = steps(r);
  const name = `check-project-${randomBytes(4).toString('hex')}`;
  page = await openAsUser({ chrome: env.chrome });
  try {
    await step('open', 'Open Projects with the keyboard', async () => {
      await page.goto(new URL('/', env.base).toString());
      await passFirstVisit(page, { keyboard: true });
      await openProjects();
    });
    await step('add', 'Add a project with the keyboard', async () => {
      await page.tabTo('button', 'Add project');
      await page.press('Enter');
      if (!(await page.find('dialog', 'Add project', { timeout: 15000 }))) throw new Error('the dialog "Add project" did not show up in 15 s');
      await page.tabTo('textbox', 'Name');
      await page.type(name);
      await page.press('Enter');
    });
    await step('listed', 'The project shows in the list', () => page.see(name));
    await step('reload', 'Still there after a reload', async () => {
      await page.reload();
      await passFirstVisit(page, { keyboard: true });
      await openProjects();
      await page.see(name);
    });
  } catch (e) {
    if (!isStop(e)) throw e;
  }
  troubles(await page.trouble().catch(() => []));
} catch (e) {
  r.fail('error', 'The projects check ran', e.message);
} finally {
  writeThenClean(r, () => page?.close());
}
