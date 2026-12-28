
const PROXY_NAMES = ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy'];

export function setProxyEnv(vars) {
  const saved = Object.fromEntries(PROXY_NAMES.map((k) => [k, process.env[k]]));
  for (const k of PROXY_NAMES) delete process.env[k];
  Object.assign(process.env, vars);
  return () => {
    for (const k of PROXY_NAMES) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  };
}
