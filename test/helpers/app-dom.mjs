export function installAppDom(window, { onSocketMessage = null } = {}) {
  window.Element.prototype.scrollIntoView = function () {};

  const wsBox = { ws: null };
  window.WebSocket = class {
    constructor() {
      this.readyState = 1;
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
