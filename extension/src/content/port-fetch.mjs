export function createPortFetch(connect) {
  return function portFetch(_url, opts = {}) {
    return new Promise((resolve, reject) => {
      let body;
      try { body = JSON.parse(String(opts.body ?? '{}')); } catch { reject(new TypeError('invalid Pinpoint request')); return; }
      if (opts.signal?.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
      const port = connect();
      const enc = new TextEncoder();
      let ctl = null;
      let settled = false;
      let ended = false;
      const stream = new ReadableStream({ start(c) { ctl = c; }, cancel() { try { port.disconnect(); } catch {} } });
      const fail = (msg) => { if (!settled) { settled = true; reject(new TypeError(msg)); } else { try { ctl.error(new Error(msg)); } catch {} } };
      port.onMessage.addListener((m) => {
        if (!m || typeof m.type !== 'string') return;
        if (m.type === 'head') {
          settled = true;
          if (m.ok) resolve(new Response(stream, { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } }));
          else { resolve(new Response(m.text || '', { status: m.status || 500, headers: { 'Content-Type': 'application/json' } })); try { port.disconnect(); } catch {} }
        } else if (m.type === 'chunk') { try { ctl.enqueue(enc.encode(String(m.text ?? ''))); } catch {} }
        else if (m.type === 'end') { ended = true; try { ctl.close(); } catch {} try { port.disconnect(); } catch {} }
        else if (m.type === 'fail') fail(m.error || 'Worca is not reachable');
      });
      port.onDisconnect.addListener(() => {
        if (!settled) { fail('Worca is not reachable'); return; }
        if (ended) { try { ctl.close(); } catch {} } else fail('Worca is not reachable');
      });
      if (opts.signal) {
        opts.signal.addEventListener('abort', () => {
          // Why: Chrome fires no onDisconnect on the side that disconnects: without this a read waits forever.
          try { port.disconnect(); } catch {}
          if (!settled) { settled = true; reject(new DOMException('Aborted', 'AbortError')); }
          else if (!ended) { try { ctl.error(new DOMException('Aborted', 'AbortError')); } catch {} }
        }, { once: true });
      }
      port.postMessage({ type: 'pinpoint', body });
    });
  };
}
