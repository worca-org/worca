export const WS_HIGH_WATER = 4 * 1024 * 1024;
export const WS_LOW_WATER = 512 * 1024;
const RESYNC_POLL_MS = 250;

export function createTerminalFanout({ sockets, replayFrame, high = WS_HIGH_WATER, low = WS_LOW_WATER, poll = RESYNC_POLL_MS }) {
  const isOpen = (ws) => ws.readyState === ws.OPEN;
  const sendText = (ws, text) => { try { ws.send(text); } catch {} };

  function resync(ws, sessionId) {
    ws.termLagging ||= new Set();
    if (ws.termLagging.has(sessionId)) return;
    ws.termLagging.add(sessionId);
    const tick = () => {
      if (!isOpen(ws) || !ws.termAttached?.has(sessionId)) { ws.termLagging.delete(sessionId); return; }
      if (ws.bufferedAmount > low) { setTimeout(tick, poll).unref?.(); return; }
      ws.termLagging.delete(sessionId);
      const frame = replayFrame(sessionId);
      if (frame) sendText(ws, JSON.stringify(frame));
    };
    setTimeout(tick, poll).unref?.();
  }

  return {
    toAttached(sessionId, frame) {
      let text = null;
      for (const ws of sockets) {
        if (!ws.termAttached?.has(sessionId) || !isOpen(ws)) continue;
        if (frame.type === 'term-data') {
          if (ws.termLagging?.has(sessionId)) continue;
          if (ws.bufferedAmount > high) { resync(ws, sessionId); continue; }
        }
        sendText(ws, text ??= JSON.stringify(frame));
      }
    },
    toAllowed(frame) {
      let text = null;
      for (const ws of sockets) {
        if (ws.terminalAllowed && isOpen(ws)) sendText(ws, text ??= JSON.stringify(frame));
      }
    },
  };
}
