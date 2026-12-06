// test/helpers/lazy-log-server.mjs
// The server's half of lazy run logs, for app.js tests that fake the socket. The page subscribes to a hello's live
// runs without their log lines and asks (`{type:'logs', runId}`) when it shows one; ui/server.mjs answers with every
// buffered line as one `log-batch` frame (sendLogBatch). This numbers the `log` frames a test delivers, as the
// server's buffer does, and answers those asks from them.

export function lazyLogServer() {
  const lines = new Map();
  let seq = 0;
  return {
    /** A frame on its way to the page: a `log` frame gets a seq (unless it has one) and is kept for its run. */
    stamp(obj) {
      if (!obj || obj.type !== 'log' || !obj.runId) return obj;
      const framed = obj.seq == null ? { ...obj, seq: ++seq } : obj;
      if (!lines.has(framed.runId)) lines.set(framed.runId, []);
      lines.get(framed.runId).push(framed);
      return framed;
    },
    /** What the page sent: a `logs` ask is answered on the next tick through `deliver`. */
    reply(data, deliver) {
      let msg;
      try { msg = JSON.parse(data); } catch { return; }
      if (msg && msg.type === 'logs') setTimeout(() => deliver({ type: 'log-batch', runId: msg.runId, lines: lines.get(msg.runId) || [] }), 0);
    },
  };
}
