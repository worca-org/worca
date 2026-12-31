import { passFirstVisit } from './first-visit.mjs';
import { isStop, readEnv, results, steps, userLib, writeThenClean } from './lib.mjs';

const env = readEnv();
const r = results(env.out);
const CORNER = /^Profile/;
const MENU = { role: 'menu', name: 'Account' };
let page = null;

async function menuShown() {
  if (!(await page.find('menu', MENU.name, { timeout: 5000 }))) throw new Error('the account menu did not show up in 5 s');
  for (const item of [/^Away/, /^Keep awake/]) {
    if (!(await page.find('menuitemcheckbox', item, { within: MENU }))) throw new Error(`the account menu shows no ${item}`);
  }
  if (!(await page.find('menuitem', /^Settings/, { within: MENU }))) throw new Error('the account menu shows no "Settings"');
}

async function closedByEscape() {
  await page.press('Escape');
  if (await page.find('menu', MENU.name)) throw new Error('Escape did not close the account menu');
  if (!(await page.find('button', CORNER))?.focused) throw new Error('after Escape the focus is not back on the profile button');
}

try {
  const { openAsUser } = await userLib();
  const { step, troubles } = steps(r);
  page = await openAsUser({ chrome: env.chrome });
  try {
    await step('open', 'The profile button is there', async () => {
      await page.goto(new URL('/', env.base).toString());
      await passFirstVisit(page);
      const corner = await page.find('button', CORNER, { timeout: 15000 });
      if (!corner) throw new Error('the profile button did not show up in 15 s');
      if (!/spend/.test(corner.name) || !/settings/.test(corner.name)) throw new Error(`the profile button does not say what it opens: "${corner.name}"`);
    });
    await step('hover', 'Resting on the profile button shows one tip', async () => {
      await page.hover('button', CORNER);
      const card = await page.find('group', /level$/, { timeout: 1500 });
      const { tip } = await page.find('button', CORNER);
      if (card && tip) throw new Error(`two tips show at once: the card "${card.name}" and "${tip}"`);
      if (!card && !tip) throw new Error('no tip shows');
    });
    await step('mouse', 'Open and close the menu with the mouse', async () => {
      await page.click('button', CORNER);
      await menuShown();
      await closedByEscape();
    });
    await step('keyboard', 'Open and close the menu with the keyboard', async () => {
      await page.reload();
      await passFirstVisit(page, { keyboard: true });
      await page.tabTo('button', CORNER);
      await page.press('Enter');
      await menuShown();
      await closedByEscape();
    });
    await step('settings', 'Settings opens from the menu', async () => {
      await page.click('button', CORNER);
      await page.click('menuitem', /^Settings/, { within: MENU });
      if (!(await page.find('group', 'Theme', { timeout: 15000 }))) throw new Error('Settings did not open in 15 s');
    });
  } catch (e) {
    if (!isStop(e)) throw e;
  }
  troubles(await page.trouble().catch(() => []));
} catch (e) {
  r.fail('error', 'The profile check ran', e.message);
} finally {
  writeThenClean(r, () => page?.close());
}
