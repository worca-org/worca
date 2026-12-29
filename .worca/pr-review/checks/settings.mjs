import { passFirstVisit } from './first-visit.mjs';
import { api, isStop, readEnv, results, steps, userLib, writeThenClean } from './lib.mjs';

const env = readEnv();
const r = results(env.out);
const THEME = { role: 'group', name: 'Theme' };
let page = null;
let before = null;
let restored = false;
const restore = async () => {
  if (!restored) await api(env.base, 'POST', '/api/settings', { theme: before ?? 'system' });
};

async function openSettings() {
  await page.click('button', /^Profile/);
  await page.click('menuitem', /^Settings/);
  if (!(await page.find('group', 'Theme', { timeout: 15000 }))) throw new Error('the group "Theme" did not show up in 15 s');
}

try {
  const { openAsUser } = await userLib();
  const { step, troubles } = steps(r);
  page = await openAsUser({ chrome: env.chrome });
  before = (await api(env.base, 'GET', '/api/settings')).json?.theme ?? null;
  let start = null;
  let other = null;
  const pressedNow = async () => {
    for (const name of ['System', 'Light', 'Dark']) if ((await page.find('button', name, { within: THEME }))?.pressed) return name;
    return null;
  };
  try {
    await step('open', 'Open Settings', async () => {
      await page.goto(new URL('/', env.base).toString());
      await passFirstVisit(page);
      await openSettings();
    });
    await step('change', 'Change the theme by clicking', async () => {
      start = await pressedNow();
      other = start === 'Dark' ? 'Light' : 'Dark';
      await page.click('button', other, { within: THEME });
      if (!(await page.find('button', other, { within: THEME, timeout: 5000 }))?.pressed) throw new Error(`the button "${other}" was clicked but is not pressed`);
    });
    await step('kept', 'Still changed after a reload', async () => {
      await page.reload();
      await passFirstVisit(page);
      await openSettings();
      const now = await pressedNow();
      if (now !== other) throw new Error(`after a reload the theme is "${now}" again, not "${other}"`);
    });
    await step('back', 'Put the theme back', async () => {
      await page.click('button', start, { within: THEME });
      if (!(await page.find('button', start, { within: THEME, timeout: 5000 }))?.pressed) throw new Error(`the button "${start}" was clicked but is not pressed`);
      restored = true;
    });
  } catch (e) {
    if (!isStop(e)) throw e;
  }
  await restore();
  troubles(await page.trouble().catch(() => []));
} catch (e) {
  await restore();
  r.fail('error', 'The settings check ran', e.message);
} finally {
  writeThenClean(r, () => page?.close());
}
