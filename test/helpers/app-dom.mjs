export function installAppDom(window, { onSocketMessage = null } = {}) {
  window.Element.prototype.scrollIntoView = function () {};

  const wsBox = { ws: null };
  const bufferedLogs = [];
  const answerLogsAsk = (ws, data) => {
    const msg = JSON.parse(data);
    if (msg.type !== 'logs') return;
    const lines = bufferedLogs.filter((line) => line.runId === msg.runId);
    setTimeout(() => ws.dispatch('message', { data: JSON.stringify({ type: 'log-batch', runId: msg.runId, lines }) }), 0);
  };
  window.WebSocket = class {
    constructor() {
      this.readyState = 1;
      this._listeners = {};
      wsBox.ws = this;
    }
    send(data) { answerLogsAsk(this, data); }
    close() {}
    addEventListener(type, fn) { (this._listeners[type] ||= []).push(fn); }
    dispatch(type, evt) {
      if (type === 'message') {
        onSocketMessage?.(evt?.data);
        const msg = JSON.parse(evt.data);
        if (msg.type === 'log') bufferedLogs.push({ seq: bufferedLogs.length + 1, ...msg });
      }
      (this._listeners[type] || []).forEach((fn) => fn(evt));
    }
  };
  return { wsBox };
}
