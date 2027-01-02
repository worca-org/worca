export function windowIconFile(platform) {
  return platform === 'darwin' ? null : 'icon.png';
}

export function trayImageFile({ platform, darkSystemUI }) {
  if (platform === 'darwin') return 'trayTemplate.png';
  return darkSystemUI ? 'tray-white.png' : 'tray-black.png';
}

export function systemUIDark(nativeTheme) {
  const t = nativeTheme || {};
  if (typeof t.shouldUseDarkColorsForSystemIntegratedUI === 'boolean') return t.shouldUseDarkColorsForSystemIntegratedUI;
  return !!t.shouldUseDarkColors;
}
