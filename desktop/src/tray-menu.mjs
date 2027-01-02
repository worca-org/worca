export function trayMenuTemplate({ platform, openAtLogin = false, ownsServer = false, onOpen, onToggleLogin, onQuit }) {
  const items = [
    { label: 'Open Worca', click: () => onOpen() },
    { type: 'separator' },
  ];
  if (platform !== 'linux') {
    items.push({ label: 'Launch at login', type: 'checkbox', checked: !!openAtLogin, click: () => onToggleLogin(!openAtLogin) });
    items.push({ type: 'separator' });
  }
  items.push({ label: ownsServer ? 'Quit Worca (stops the Worca server)' : 'Quit Worca', click: () => onQuit() });
  return items;
}
