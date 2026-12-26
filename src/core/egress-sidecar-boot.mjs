import { readProxyLogin, clearProxyLoginPlain, proxyLoginFile } from './proxy-credentials.mjs';
import { sidecarConfigured, sidecarClient, SidecarError } from './egress-sidecar-client.mjs';
import { proxyUrlHasLogin } from './env-proxy.mjs';
import { existsSync } from 'node:fs';

export const IN_BOX_LOGIN_TEXT = 'Corporate proxy: the login is kept inside Worca\'s box (no egress sidecar), where agents can read it unless agent isolation is on. '
  + 'Start the box with `worca container up`, which adds the egress sidecar and keeps the login there (docs/network-proxy.md).';

export function inBoxLoginNotice({ env = process.env, home, exists = existsSync } = {}) {
  if (String(env.WORCA_CONTAINER || '') !== '1' || sidecarConfigured(env)) return null;
  const file = proxyLoginFile(home);
  const saved = !!file && exists(file);
  return saved || proxyUrlHasLogin(env) ? IN_BOX_LOGIN_TEXT : null;
}

function sidecarPatch(np) {
  const o = {};
  for (const k of ['upstream', 'auth', 'noProxy', 'timeouts']) if (np && np[k] !== undefined && np[k] !== null && np[k] !== '') o[k] = np[k];
  return o;
}

export async function moveBoxLoginToSidecar({ env = process.env, home, client = sidecarClient(env), networkProxy = () => ({}),
  log = () => {}, attempts = 12, delayMs = 5000 } = {}) {
  if (!sidecarConfigured(env)) return { moved: false, deleted: false, reason: 'no sidecar' };
  const rec = readProxyLogin(home !== undefined ? { home } : {});
  if (!rec) return { moved: false, deleted: false, reason: 'no login in the box' };
  if (rec.error) {
    const deleted = clearProxyLoginPlain(home !== undefined ? { home } : {});
    log('warn', `Corporate proxy: an old proxy login in the box cannot be used (${rec.error}), so it was deleted. Log in again: worca container proxy login`);
    return { moved: false, deleted, reason: rec.error };
  }
  for (let i = 0; i < attempts; i++) {
    try {
      const st = await client.status();
      if (st.status !== 200 || !st.body) throw new SidecarError(`the egress sidecar answered ${st.status}`);
      if (st.body.managed || st.body.login) {
        const deleted = clearProxyLoginPlain(home !== undefined ? { home } : {});
        log('info', `Corporate proxy: the egress sidecar already has a login${st.body.managed ? ' (managed by the operator)' : ''}, so the old login in the box was deleted`);
        return { moved: false, deleted, reason: 'sidecar has a login' };
      }
      if (st.body.state === 'not-configured') {
        const patch = sidecarPatch(networkProxy());
        if (patch.upstream) {
          const s = await client.saveSettings({ networkProxy: patch });
          if (s.status !== 200) {
            log('warn', `Corporate proxy: the old login in the box was not moved: the sidecar refused the proxy settings (${s.body && s.body.error ? s.body.error : s.status}); it stays in the box until the next start`);
            return { moved: false, deleted: false, reason: 'settings refused' };
          }
        }
      }
      const r = await client.login({ domain: rec.domain, user: rec.user, ntHash: rec.ntHash.toString('hex') });
      if (r.status !== 200) {
        log('warn', `Corporate proxy: the old login in the box was not moved (${r.body && r.body.error ? r.body.error : `the sidecar answered ${r.status}`}); it stays in the box until the next start`);
        return { moved: false, deleted: false, reason: 'login refused' };
      }
      const deleted = clearProxyLoginPlain(home !== undefined ? { home } : {});
      log('info', `Corporate proxy: moved the login for ${rec.domain ? `${rec.domain}\\${rec.user}` : rec.user} from the box to the egress sidecar and deleted it here. An older image needs a new login after this.`);
      return { moved: true, deleted, reason: 'moved' };
    } catch (err) {
      if (!(err instanceof SidecarError)) throw err;
      if (err.code === 'SIDECAR_CONFIG' || err.code === 'SIDECAR_SECRET' || i === attempts - 1) {
        log('warn', `Corporate proxy: the old login in the box was not moved: ${err.message}; it stays in the box until the next start`);
        return { moved: false, deleted: false, reason: err.code };
      }
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  return { moved: false, deleted: false, reason: 'unreachable' };
}

export function startSidecarBoot({ env = process.env, networkProxy, log }) {
  const notice = inBoxLoginNotice({ env });
  if (notice) log('warn', notice);
  if (!sidecarConfigured(env)) return Promise.resolve(null);
  return moveBoxLoginToSidecar({ env, networkProxy, log }).catch((err) => {
    log('warn', `Corporate proxy: moving the old login to the egress sidecar failed (${err && err.message ? err.message : err})`);
    return null;
  });
}
