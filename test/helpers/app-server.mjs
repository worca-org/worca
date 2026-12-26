import http from 'node:http';

export function appServer(app) {
  const srv = http.createServer(app);
  // Why: By default Node closes an idle socket after 5 s: a slow test's next request then fails ECONNRESET.
  srv.keepAliveTimeout = 0;
  return srv;
}
