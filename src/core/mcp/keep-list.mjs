const POSIX_NAMES = ['HOME', 'LOGNAME', 'PATH', 'SHELL', 'TERM', 'USER', 'TMPDIR', 'PWTEST_SOCKETS_DIR', 'LANG'];
const WIN32_NAMES = ['APPDATA', 'HOMEDRIVE', 'HOMEPATH', 'LOCALAPPDATA', 'PATH', 'PATHEXT', 'COMSPEC',
  'PROCESSOR_ARCHITECTURE', 'SYSTEMDRIVE', 'SYSTEMROOT', 'TEMP', 'TMP', 'USERNAME', 'USERPROFILE', 'PROGRAMFILES'];
const NET_NAMES = ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy',
  'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'REQUESTS_CA_BUNDLE'];

export function keepListNames(env = process.env, platform = process.platform) {
  const win = platform === 'win32';
  const fold = (k) => (win ? k.toUpperCase() : k);
  const wanted = new Set([...(win ? WIN32_NAMES : POSIX_NAMES), ...NET_NAMES].map(fold));
  return Object.keys(env)
    .filter((k) => typeof env[k] === 'string' && (wanted.has(fold(k)) || (!win && k.startsWith('LC_'))))
    .sort();
}

export function keepListEnv(env = process.env, platform = process.platform) {
  const out = {};
  for (const k of keepListNames(env, platform)) out[k] = env[k];
  return out;
}
