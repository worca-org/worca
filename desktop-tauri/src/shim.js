(() => {
  const internals = window.__TAURI_INTERNALS__;
  if (!internals || window.top !== window) return;
  const COMMANDS = {
    'worca:shell-state': (p) => ['shell_state', { state: p }],
    'worca:badge': (p) => ['badge', { state: p }],
    'worca:title-dblclick': () => ['title_dblclick', {}],
    'worca:title-drag': () => ['title_drag', {}],
  };
  const listeners = {};
  const ipcRenderer = {
    dragByMouse: true,
    send(channel, payload) {
      const [name, args] = COMMANDS[channel](payload);
      internals.invoke(name, args).catch(() => {});
    },
    on(channel, fn) { (listeners[channel] ||= []).push(fn); },
  };
  Object.defineProperty(window, '__worcaShell', { value: (channel, payload) => { for (const fn of listeners[channel] || []) fn(null, payload); } });
  const css = __CSS__;
  if (css) {
    const add = () => { const s = document.createElement('style'); s.textContent = css; document.head.append(s); };
    if (document.head) add(); else document.addEventListener('DOMContentLoaded', add, { once: true });
  }
  const require = () => ({ ipcRenderer });
  const process = { argv: ['--worca-chrome=__CHROME__'] };
  __PRELOAD__
})();
