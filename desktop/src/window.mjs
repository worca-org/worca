import { chromeWindowOptions } from './title-bar.mjs';

const ALLOWED_PERMISSIONS = new Set(['media', 'notifications', 'clipboard-sanitized-write', 'fullscreen']);
const EXTERNAL_SCHEMES = new Set(['http:', 'https:', 'mailto:']);

export function windowOptions({ title = 'Worca', icon, preload, chrome = 'native', scheme = 'light', rail = false } = {}) {
  return {
    title,
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    show: false,
    ...(icon ? { icon } : {}),
    ...chromeWindowOptions({ chrome, scheme, rail }),
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      webSecurity: true,
      spellcheck: true,
      ...(preload ? { preload, additionalArguments: [`--worca-chrome=${chrome}`] } : {}),
    },
  };
}

function originOf(value) {
  try { return new URL(String(value)).origin; } catch { return null; }
}

export function linkPolicy(url, appOrigin) {
  let u;
  try { u = new URL(String(url)); } catch { return 'deny'; }
  if (appOrigin && u.origin === appOrigin) return 'internal';
  if (EXTERNAL_SCHEMES.has(u.protocol)) return 'external';
  return 'deny';
}

export function permissionAllowed(permission, requestingUrl, appOrigin) {
  const origin = originOf(requestingUrl);
  return !!appOrigin && origin === appOrigin && ALLOWED_PERMISSIONS.has(permission);
}

export function applyContentsPolicy(contents, { getAppOrigin, openExternal, getScheme = () => 'light' }) {
  contents.setWindowOpenHandler((details) => {
    const url = details && details.url;
    const policy = linkPolicy(url, getAppOrigin());
    if (policy === 'internal') return { action: 'allow', overrideBrowserWindowOptions: { ...windowOptions({ scheme: getScheme() }), show: true } };
    if (policy === 'external') openExternal(url);
    return { action: 'deny' };
  });
  const guard = (event, url) => {
    const target = url ?? event?.url;
    const policy = linkPolicy(target, getAppOrigin());
    if (policy === 'internal') return;
    event.preventDefault();
    if (policy === 'external') openExternal(target);
  };
  contents.on('will-navigate', guard);
  contents.on('will-redirect', guard);
}
