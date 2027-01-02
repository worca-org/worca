import realNet from 'node:net';

export const PREFERRED_PORT = 4317;

export function isPortFree(port, host = '127.0.0.1', { net = realNet } = {}) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', (err) => {
      if (err && (err.code === 'EADDRINUSE' || err.code === 'EACCES')) resolve(false);
      else reject(err);
    });
    srv.listen(port, host, () => srv.close(() => resolve(true)));
  });
}

export async function choosePort({ preferred = PREFERRED_PORT, host = '127.0.0.1', isFree = isPortFree } = {}) {
  return (await isFree(preferred, host)) ? preferred : 0;
}
