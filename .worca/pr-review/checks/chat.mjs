import { randomBytes } from 'node:crypto';
import { passFirstVisit } from './first-visit.mjs';
import { isStop, readEnv, results, steps, userLib, writeThenClean } from './lib.mjs';

const env = readEnv();
const r = results(env.out);
const pages = [];

async function flow(openAsUser, { width, height, touch, prefix, namePrefix }) {
  const { step, troubles } = steps(r, prefix, namePrefix);
  const message = `hello from the check ${randomBytes(4).toString('hex')}`;
  const page = await openAsUser({ chrome: env.chrome, width, height, touch });
  pages.push(page);
  try {
    const shown = async () => {
      await page.see(message, { exact: true });
      await page.see(`[mock] ${message}`);
    };
    try {
      await step('open', 'Open Chat', async () => {
        await page.goto(new URL('/', env.base).toString());
        await passFirstVisit(page);
        if (!(await page.find('textbox', 'Message Chat', { timeout: 15000 }))) throw new Error('the message box "Message Chat" did not show up in 15 s');
      });
      await step('type', 'Click into the message box and type', async () => {
        await page.click('textbox', 'Message Chat');
        await page.type(message);
      });
      await step('send', 'Send a message', async () => {
        await page.click('button', 'Send');
        await page.see(message, { exact: true });
      });
      await step('reply', 'The reply arrives', () => page.see(`[mock] ${message}`));
      await step('reload', 'Still there after a reload', async () => {
        await page.reload();
        await passFirstVisit(page);
        await shown();
      });
    } catch (e) {
      if (!isStop(e)) throw e;
    }
    troubles(await page.trouble().catch(() => []));
  } finally {
    await page.close();
  }
}

try {
  const { openAsUser } = await userLib();
  await flow(openAsUser, { width: 1280, height: 800, touch: false, prefix: '', namePrefix: '' });
  await flow(openAsUser, { width: 375, height: 812, touch: true, prefix: 'narrow-', namePrefix: 'At 375 px: ' });
} catch (e) {
  r.fail('error', 'The chat check ran', e.message);
} finally {
  writeThenClean(r, () => pages.forEach((p) => p.close()));
}
