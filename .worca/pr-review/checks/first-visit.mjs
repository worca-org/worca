const SETUP = 'Start with what’s on this machine';
const WELCOME = 'Your pipelines, on autopilot.';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function passFirstVisit(page, { keyboard = false } = {}) {
  const choose = async (dialog, button) => {
    const within = { role: 'dialog', name: dialog };
    if (!keyboard) return page.click('button', button, { within });
    await page.tabTo('button', button);
    return page.press('Enter');
  };
  const until = Date.now() + 10000;
  let quietSince = Date.now();
  while (Date.now() < until) {
    if (await page.find('dialog', SETUP)) {
      await choose(SETUP, 'Skip all');
      quietSince = Date.now();
    } else if (await page.find('dialog', WELCOME)) {
      await choose(WELCOME, 'Skip');
      quietSince = Date.now();
    } else if (Date.now() - quietSince >= 1500) break;
    await sleep(150);
  }
  if (!keyboard) await dismissNotices(page);
}

async function errorShown(page) {
  try {
    return Boolean(await page.find('alert', /^/));
  } catch {
    return true;
  }
}

async function dismissNotices(page) {
  for (let i = 0; i < 5; i += 1) {
    try {
      if (await errorShown(page)) return;
      if (!(await page.find('button', 'Dismiss'))) return;
      await page.click('button', 'Dismiss');
    } catch {
      return;
    }
  }
}
