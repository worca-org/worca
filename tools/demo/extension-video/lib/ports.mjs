import net from 'node:net';

export const freePort = (host = '127.0.0.1') => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.once('error', reject);
  s.listen(0, host, () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

export const portFree = (port, host = '127.0.0.1') => new Promise((resolve) => {
  const s = net.createServer();
  s.once('error', () => resolve(false));
  s.listen(port, host, () => s.close(() => resolve(true)));
});
