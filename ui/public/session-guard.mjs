const PROBE_MIN_MS = 10_000;

export function installSessionGuard({ win = window, doc = document, reload = () => win.location.reload() } = {}) {
  if (win.__worcaSessionGuard) return win.__worcaSessionGuard;
  const origFetch = win.fetch.bind(win);
  let lastProbe = 0;
  let probing = null;
  let shown = false;

  const sameOrigin = (input) => {
    try {
      const url = new URL(typeof input === 'string' ? input : input?.url ?? String(input), win.location.href);
      return url.origin === win.location.origin;
    } catch { return false; }
  };

  function showBanner(reason) {
    if (shown) return;
    shown = true;
    const bar = doc.createElement('div');
    bar.className = 'session-expired';
    bar.setAttribute('role', 'alert');
    bar.dataset.reason = reason;
    const text = doc.createElement('span');
    text.className = 'se-text';
    text.textContent = reason === 'unauthorized'
      ? 'Worca could not confirm your sign-in.'
      : 'Your sign-in has expired.';
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'se-reload';
    btn.textContent = 'Sign in again';
    btn.addEventListener('click', () => reload());
    bar.append(text, btn);
    doc.body.prepend(bar);
  }

  function check() {
    if (shown || probing) return probing || Promise.resolve();
    const now = Date.now();
    if (now - lastProbe < PROBE_MIN_MS) return Promise.resolve();
    lastProbe = now;
    probing = origFetch('/api/health', { redirect: 'manual', cache: 'no-store', credentials: 'same-origin' })
      .then((r) => { if (r.type === 'opaqueredirect' || r.status === 401) showBanner('expired'); })
      .catch(() => {})
      .finally(() => { probing = null; });
    return probing;
  }

  win.fetch = async (input, init) => {
    try {
      const res = await origFetch(input, init);
      if (res.status === 401 && sameOrigin(input)) showBanner('unauthorized');
      return res;
    } catch (err) {
      // Why: An expired sign-in fails like a dead server here: only this check tells the person to sign in again.
      if (sameOrigin(input) && err?.name !== 'AbortError') check();
      throw err;
    }
  };

  win.__worcaSessionGuard = { check };
  return win.__worcaSessionGuard;
}
