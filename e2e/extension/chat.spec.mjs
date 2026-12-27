import { test, expect, pairedSidebar, snapshotOf, SLOW } from './fixtures.mjs';

const send = (sidebar) => sidebar.getByRole('button', { name: 'Send' });
const stop = (sidebar) => sidebar.getByRole('button', { name: 'Stop' });
const lastAssistant = (snap) => snap.messages.filter((m) => m.role === 'assistant').at(-1);

test('a message carries the page to Worca, and its answer streams back', async ({ context, sw, extensionId, worca, site }) => {
  const sidebar = await pairedSidebar({ context, sw, extensionId, worca, site });
  await expect(sidebar.locator('.wx-page-chip')).toContainText('Rate limits — ACME API docs');
  await expect(sidebar.locator('.wx-sends')).toContainText('page URL, title, your selection');
  await sidebar.locator('.wx-page-chip').click();
  await expect(sidebar.locator('.wx-sends')).toContainText('the page text');
  await sidebar.locator('textarea.ask-input').fill(`${SLOW} Summarise the limits on this page`);
  await send(sidebar).click();
  await expect(sidebar.locator('.ask-user-bubble').last()).toHaveText(`${SLOW} Summarise the limits on this page`);
  await expect(stop(sidebar)).toBeVisible();
  await expect(sidebar.locator('.ask-msg-assistant .ask-answer').last()).toContainText('[mock]');
  await expect(stop(sidebar)).toBeVisible();
  await expect(send(sidebar)).toBeVisible({ timeout: 30_000 });
  await expect(sidebar.locator('.wx-page-chip')).toHaveAttribute('aria-pressed', 'false');
  const snap = await snapshotOf(worca, sidebar);
  expect(snap.attachments.map((a) => a.name).sort()).toEqual(['page-context.md', 'page-text.md']);
  const ctxAtt = snap.attachments.find((a) => a.name === 'page-context.md');
  const text = await (await fetch(`${worca.url}/api/ask/threads/${snap.thread.id}/attachments/${ctxAtt.id}`)).text();
  expect(text).toContain(site.url);
  expect(text).toContain('token bucket per API key');
});

test('Stop ends a live answer', async ({ context, sw, extensionId, worca, site }) => {
  const sidebar = await pairedSidebar({ context, sw, extensionId, worca, site });
  await sidebar.locator('textarea.ask-input').fill(`${SLOW} a long answer please`);
  await send(sidebar).click();
  await expect(stop(sidebar)).toBeVisible();
  await expect.poll(async () => (await snapshotOf(worca, sidebar)).inFlight ?? null).not.toBeNull();
  await stop(sidebar).click();
  await expect(send(sidebar)).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => lastAssistant(await snapshotOf(worca, sidebar)).status).toBe('stopped');
  const snap = await snapshotOf(worca, sidebar);
  expect(lastAssistant(snap).reason).toBe('user');
  expect(snap.inFlight ?? null).toBeNull();
});
