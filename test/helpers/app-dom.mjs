// test/helpers/app-dom.mjs
// The browser stubs ui/public/app.js needs in a jsdom window: scrollIntoView, which jsdom does not have, and a
// WebSocket a test can push server frames through. A boot helper installs them before it loads app.js. The fetch stub
// stays with each boot: their handler chains and default bodies differ.

/**
 * Install the stubs on `window`.
 * @param {Window} window  the jsdom window app.js will run in
 * @param {{ onSocketMessage?: (data: string) => void }} [options]  called with a 'message' event's data before the
 *   app's own listeners see it
 * @returns {{ wsBox: { ws: object|null } }}  `wsBox.ws` is the last socket the app opened; `ws.dispatch(type, evt)`
 *   delivers an event to its listeners
 */
export function installAppDom(window, { onSocketMessage = null } = {}) {
  window.Element.prototype.scrollIntoView = function () {};

  const wsBox = { ws: null };
  window.WebSocket = class {
    constructor() {
      this.readyState = 1; // OPEN: app.js gates backfill subscribes on wsReady
      this._listeners = {};
      wsBox.ws = this;
    }
    send() {}
    close() {}
    addEventListener(type, fn) { (this._listeners[type] ||= []).push(fn); }
    dispatch(type, evt) {
      if (type === 'message') onSocketMessage?.(evt?.data);
      (this._listeners[type] || []).forEach((fn) => fn(evt));
    }
  };
  return { wsBox };
}
