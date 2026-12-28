import assert from 'node:assert/strict';
import http from 'node:http';

export async function withPortRangeNoOtherAppUses(post, fn) {
  const quiet = http.createServer((q, s) => { s.writeHead(200, { 'content-type': 'text/plain' }); s.end('quiet'); });
  await new Promise((r) => quiet.listen(0, '127.0.0.1', r));
  const p = quiet.address().port;
  assert.equal((await post('/api/settings', { actions: { portLow: p, portHigh: p, previewPorts: 'range' } })).status, 200);
  try { return await fn(p); } finally {
    await post('/api/settings', { actions: { portLow: 4400, portHigh: 4499, previewPorts: null } });
    quiet.closeAllConnections();
    await new Promise((r) => quiet.close(r));
  }
}
