const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isExtensionWorker = (w) => w.url().startsWith('chrome-extension://');
const ready = () => typeof chrome !== 'undefined' && !!chrome.storage?.local && !!globalThis.__worcaTest;
const CLOSED = /Target (page, context or browser )?(has been )?closed|Worker (has been )?closed|Execution context was destroyed/i;

export async function extensionWorker(context, { timeout = 15_000, interval = 50 } = {}) {
  const deadline = Date.now() + timeout;
  let why = 'no chrome-extension:// service worker';
  while (Date.now() < deadline) {
    const w = context.serviceWorkers().find(isExtensionWorker);
    if (!w) {
      try { await context.waitForEvent('serviceworker', { predicate: isExtensionWorker, timeout: Math.max(1, deadline - Date.now()) }); } catch {}
      continue;
    }
    try {
      if (await w.evaluate(ready)) return w;
      why = `${w.url()}: chrome.storage.local / __worcaTest not bound yet`;
    } catch (e) { why = `${w.url()}: ${e.message}`; }
    await sleep(interval);
  }
  throw new Error(`extension service worker not ready in ${timeout} ms (${why})`);
}

export async function extensionWorkerHandle(context, opts = {}) {
  let current = await extensionWorker(context, opts);
  return {
    url: () => current.url(),
    async evaluate(fn, arg) {
      for (let attempt = 1; ; attempt += 1) {
        current = await extensionWorker(context, opts);
        try { return await current.evaluate(fn, arg); }
        catch (e) { if (attempt >= 3 || !CLOSED.test(e.message)) throw e; }
      }
    },
  };
}
