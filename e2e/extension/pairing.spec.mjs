import { test, expect, configure, openSidebar, rawCall } from './fixtures.mjs';

test('pairing: the Worca UI prompt shows the same code; approve connects the sidebar', async ({ context, sw, extensionId, freshWorca, site }) => {
  await configure(sw, freshWorca);
  const page = await context.newPage(); await page.goto(site.url);
  const sidebar = await openSidebar(context, sw, extensionId, page);
  await sidebar.getByRole('button', { name: 'Connect' }).click();
  await expect(sidebar.locator('.wx-code')).toHaveText(/^\d{3} \d{3}$/);
  const code = (await sidebar.locator('.wx-code').textContent()).trim();
  const ui = await context.newPage();
  await ui.goto(freshWorca.url);
  await expect(ui.getByText(`Code: ${code}`)).toBeVisible();
  await ui.getByRole('button', { name: 'Approve' }).click();
  await expect(sidebar.locator('textarea.ask-input')).toBeVisible();
  await ui.goto(`${freshWorca.url}/#settings`);
  await expect(ui.locator('#extensionPairingsHost .xp-row')).toHaveCount(1);
});

test('deny: the sidebar says so and can ask again', async ({ context, sw, extensionId, freshWorca, site }) => {
  await configure(sw, freshWorca);
  const page = await context.newPage(); await page.goto(site.url);
  const sidebar = await openSidebar(context, sw, extensionId, page);
  await sidebar.getByRole('button', { name: 'Connect' }).click();
  await expect(sidebar.locator('.wx-code')).toBeVisible();
  const { pending } = await (await fetch(`${freshWorca.url}/api/extension/pairings`)).json();
  await fetch(`${freshWorca.url}/api/extension/pair/${pending[0].requestId}/deny`, { method: 'POST' });
  await expect(sidebar.getByText('Pairing was declined')).toBeVisible();
  await expect(sidebar.getByRole('button', { name: 'Ask again' })).toBeVisible();
});

test('refusals from the extension origin, and from a plain web origin', async ({ context, sw, worca, site }) => {
  await configure(sw, worca);
  const r = await sw.evaluate(async (url) => {
    const s = async (path, { token = null, method = 'GET' } = {}) => {
      try { return (await fetch(url + path, { method, headers: token ? { Authorization: `Bearer ${token}` } : {} })).status; }
      catch { return 'rejected'; }
    };
    return {
      none: await s('/api/ask/threads'),
      bogus: await s('/api/ask/threads', { token: 'wex_bogus' }),
      settings: await s('/api/settings'),
      health: await s('/api/health'),
      cards: await s('/api/ask/threads/askt_x/cards/card_x', { method: 'POST' }),
      settingsWithToken: await s('/api/settings', { token: 'wex_bogus' }),
    };
  }, worca.url);
  expect(r).toEqual({ none: 401, bogus: 401, settings: 403, health: 403, cards: 403, settingsWithToken: 'rejected' });

  const origin = `chrome-extension://${new URL(sw.url()).host}`;
  expect((await rawCall(worca, 'GET', '/api/settings', { origin })).body.code).toBe('extension-route');
  expect((await rawCall(worca, 'POST', '/api/ask/threads/askt_x/cards/card_x', { origin })).body.code).toBe('extension-route');

  const page = await context.newPage(); await page.goto(site.openUrl);
  const fromPage = await page.evaluate(async (url) => { try { await fetch(`${url}/api/projects`); return 'read'; } catch { return 'blocked'; } }, worca.url);
  expect(fromPage).toBe('blocked');
  const direct = await rawCall(worca, 'GET', '/api/projects', { origin: site.origin });
  expect(direct.status).toBe(403);
  expect(direct.headers['access-control-allow-origin']).toBeUndefined();
});
