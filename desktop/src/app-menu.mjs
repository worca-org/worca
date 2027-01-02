import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const APP_NAME = 'Worca';

const SEP = { type: 'separator' };

export function appMenuTemplate({ appName = APP_NAME, packaged }) {
  return [
    {
      label: appName,
      submenu: [
        { role: 'about', label: `About ${appName}` },
        { ...SEP },
        { role: 'services' },
        { ...SEP },
        { role: 'hide', label: `Hide ${appName}` },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { ...SEP },
        { role: 'quit', label: `Quit ${appName}` },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { ...SEP },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'pasteAndMatchStyle' },
        { role: 'delete' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { ...SEP },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { ...SEP },
        { role: 'togglefullscreen' },
        ...(packaged ? [] : [{ ...SEP }, { role: 'toggleDevTools' }]),
      ],
    },
    {
      label: 'Window',
      role: 'window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { role: 'close' },
        { ...SEP },
        { role: 'front' },
      ],
    },
  ];
}

export function aboutPanelOptions({ appName = APP_NAME, version, iconPath }) {
  return { applicationName: appName, applicationVersion: version, version, ...(iconPath ? { iconPath } : {}) };
}

export function readRootVersion(desktopDir, { read = readFileSync } = {}) {
  try {
    const pkg = JSON.parse(read(resolve(desktopDir, '..', 'package.json'), 'utf8'));
    return pkg && typeof pkg.version === 'string' && pkg.version ? pkg.version : null;
  } catch {
    return null;
  }
}

export function aboutVersion({ packaged, appVersion, rootVersion }) {
  if (packaged) return appVersion;
  return rootVersion || appVersion;
}

export function devIconPath(desktopDir) {
  return join(desktopDir, 'build-resources', 'icon.png');
}
