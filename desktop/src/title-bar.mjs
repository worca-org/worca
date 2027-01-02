import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const TOP_BAR_HEIGHT = 48;

export const THEME_COLORS = Object.freeze({
  light: Object.freeze({ background: '#F1F1EF', overlay: '#FFFFFF', symbol: '#19191B' }),
  dark: Object.freeze({ background: '#000000', overlay: '#151515', symbol: '#EDEDED' }),
});

export const TRAFFIC_LIGHTS = Object.freeze({
  expanded: Object.freeze({ x: 18, y: 17 }),
  rail: Object.freeze({ x: 4, y: 9 }),
});
export const TRAFFIC_LIGHTS_SIZE = Object.freeze({ width: 52, height: 14 });

export const TITLE_DBLCLICK_CHANNEL = 'worca:title-dblclick';

export const DESKTOP_SHELL_CSS = Object.freeze(['ui', 'public', 'shell', 'desktop-shell.css']);

const MODES = new Set(['system', 'light', 'dark']);
const SCHEMES = new Set(['light', 'dark']);
const PREFS_FILE = 'window-shell.json';
const DEFAULT_PREFS = Object.freeze({ mode: 'system', rail: false });

export function readDesktopShellCss(serverRoot, { readFile = readFileSync } = {}) {
  try {
    const text = String(readFile(join(serverRoot, ...DESKTOP_SHELL_CSS), 'utf8'));
    return text ? text : null;
  } catch {
    return null;
  }
}

export function titleDoubleClickAction({ platform, appleAction } = {}) {
  if (platform !== 'darwin') return 'maximize';
  if (appleAction === 'Minimize') return 'minimize';
  if (appleAction === 'None') return 'none';
  return 'maximize';
}

export function titleBarChrome(platform) {
  if (platform === 'darwin') return 'inset';
  if (platform === 'win32') return 'overlay';
  return 'native';
}

const isPlainObject = (v) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};
const own = (o, k) => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);

export function parseShellState(value) {
  if (!isPlainObject(value)) return null;
  const mode = own(value, 'mode');
  const scheme = own(value, 'scheme');
  const rail = own(value, 'rail');
  if (!MODES.has(mode) || !SCHEMES.has(scheme) || typeof rail !== 'boolean') return null;
  return { mode, scheme, rail };
}

export function resolveScheme(mode, systemDark) {
  if (mode === 'light' || mode === 'dark') return mode;
  return systemDark ? 'dark' : 'light';
}

export function chromeWindowOptions({ chrome, scheme, rail } = {}) {
  const colors = THEME_COLORS[SCHEMES.has(scheme) ? scheme : 'light'];
  if (chrome === 'inset') return { backgroundColor: colors.background, titleBarStyle: 'hidden', trafficLightPosition: { ...TRAFFIC_LIGHTS[rail ? 'rail' : 'expanded'] } };
  if (chrome === 'overlay') return { backgroundColor: colors.background, titleBarStyle: 'hidden', titleBarOverlay: { color: colors.overlay, symbolColor: colors.symbol, height: TOP_BAR_HEIGHT } };
  return { backgroundColor: colors.background };
}

export function readShellPrefs(userDataDir) {
  try {
    const v = JSON.parse(readFileSync(join(userDataDir, PREFS_FILE), 'utf8'));
    if (isPlainObject(v) && MODES.has(own(v, 'mode')) && typeof own(v, 'rail') === 'boolean') return { mode: v.mode, rail: v.rail };
  } catch {}
  return { ...DEFAULT_PREFS };
}

export function writeShellPrefs(userDataDir, { mode, rail }, { onError = () => {} } = {}) {
  try {
    mkdirSync(userDataDir, { recursive: true });
    writeFileSync(join(userDataDir, PREFS_FILE), `${JSON.stringify({ mode, rail })}\n`);
  } catch (err) {
    try { onError(err); } catch {}
  }
}
