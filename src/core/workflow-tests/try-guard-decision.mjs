import { ANSI_C, enclosed, parseShell, bin, nonOptions, cliTool, shQuote, stripPsEscapes } from './try-guard-shell.mjs';

export const FORGE_CLIS = Object.freeze({ gh: 'GitHub CLI', glab: 'GitLab CLI', az: 'Azure CLI' });
export const READ_VERBS = new Set(['view', 'list', 'status', 'diff', 'checks', 'show']);
const KEYWORDS = new Set(['do', 'then', 'else', 'elif', 'if', 'while', 'until', '!', '{', '}', 'builtin']);
const WRAPPERS = new Set(['sudo', 'doas', 'env', 'command', 'exec', 'time', 'nohup', 'timeout', 'nice', 'ionice', 'stdbuf', 'xargs', 'setsid', 'chrt', 'taskset',
  'find', 'watch', 'flock', 'parallel', 'script', 'su', 'npx', 'pnpx', 'bunx', 'start-process', 'saps', 'start',
  'invoke-command', 'icm', 'start-job', 'sajb', 'start-threadjob', 'foreach-object', '%', 'measure-command', 'corepack']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash', 'mksh', 'fish', 'csh', 'tcsh']);
const POWERSHELLS = new Set(['powershell', 'pwsh']);
const WSLS = new Set(['wsl', 'wslg']);
const LAUNCHER_RE = /^(ubuntu[0-9.]*|debian|kali|kali-linux|opensuse-[a-z0-9.-]+|sles-[a-z0-9.-]+|fedora[a-z0-9.-]*|almalinux[a-z0-9.-]*|oraclelinux[a-z0-9._-]*|archlinux|alpine|pengwin)$/;
const PS_WEB = new Set(['invoke-webrequest', 'iwr', 'invoke-restmethod', 'irm']);
const HTTPIE = new Set(['http', 'https', 'xh', 'xhs']);
const NPM_LIKE = new Set(['npm', 'yarn', 'pnpm', 'bun']);
const RUN_SCRIPT = new Set(['run', 'run-script', 'rum', 'urn']);
const PUBLISH_OTHER = {
  cargo: (n) => n.includes('publish'), twine: (n) => n.includes('upload'), gem: (n) => n[0] === 'push',
  poetry: (n) => n.includes('publish'), uv: (n) => n[0] === 'publish', hatch: (n) => n[0] === 'publish', flit: (n) => n[0] === 'publish',
  deno: (n) => n[0] === 'publish', dotnet: (n) => n[0] === 'nuget' && n[1] === 'push',
};
const DRY_RUN_OK = new Set([...NPM_LIKE, 'cargo', 'uv', 'poetry']);
const dryRun = (args) => args.some((a) => /^--dry-run(=true)?$/.test(a));
export const PUBLISH_SERVERS = Object.freeze([...NPM_LIKE, ...Object.keys(PUBLISH_OTHER)]);
const IMAGE_OTHER = {
  buildah: (n) => n[0] === 'push', crane: (n) => ['push', 'copy', 'cp'].includes(n[0]), helm: (n) => n[0] === 'push',
  skopeo: (n) => n[0] === 'copy' && /^docker:\/\//.test(n[n.length - 1] || ''),
};
export const IMAGE_SERVERS = Object.freeze(['docker', 'podman', 'nerdctl', ...Object.keys(IMAGE_OTHER)]);
// Why: A sending command missing here is not stopped behind sudo, env, timeout or xargs.
const GUARDED = new Set(['git', 'curl', 'wget', 'eval', 'iex', 'invoke-expression', 'cmd', ...Object.keys(FORGE_CLIS), ...SHELLS, ...POWERSHELLS, ...WSLS, ...PS_WEB, ...HTTPIE,
  ...PUBLISH_SERVERS, ...IMAGE_SERVERS, ...WRAPPERS]);
const isGuarded = (b) => GUARDED.has(b) || LAUNCHER_RE.test(b);
const GIT_OPT_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--exec-path']);
const READ_METHOD_RE = /^(get|head|options|trace|connect|default)$/i;
const isWriteMethod = (v) => { const m = String(v ?? '').trim(); return m !== '' && /^[A-Za-z_-]+$/.test(m) && !READ_METHOD_RE.test(m); };
const ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
export const MAX_DEPTH = 6;
const CURL_VALUE_SHORT = new Set('AbcCDeEHKmoPQrtuUwxyYz'.split(''));
const GUARD_CMD_RE = /(^|[^\w.:/-])(git|gh|glab|az|curl|wget|npm|yarn|pnpm|bun|npx|corepack|cargo|twine|gem|poetry|docker|podman|http|https|xh|iwr|irm|invoke-webrequest|invoke-restmethod|wsl)(\.exe)?(?=$|[^\w:/-])/i;
const ACTION_RE = /(^|[^\w-])(push|publish|send-?email|upload)(?=$|[^\w-])|(^|\s)(pr|mr|issue|api|release)\s+[\w-]|(^|[^\w-])(post|put|patch|delete)(?=$|[^\w-])|--data(-binary|-raw|-urlencode|-ascii)?(?![\w-])|--form(?![\w-])|--json(?![\w-])|--method(?![\w-])|(^|\s)-X\s*[A-Za-z]/i;
const FORGE_VERBS = new Set(['pr', 'mr', 'issue', 'release', 'repo', 'api', 'gist', 'snippet', 'secret', 'variable', 'workflow', 'label']);
const FORGE_ACTIONS = new Set(['create', 'edit', 'merge', 'comment', 'set', 'run', 'delete', 'upload', 'close', 'reopen', 'review', 'approve']);
const FORGE_GLOBAL_VALUE = new Set(['-R', '--repo', '--hostname', '-g', '--group']);
const FORGE_NAME_RE = /^(\$\{?(GH|GLAB|GH_BIN|GLAB_BIN|GH_CLI|GITHUB_CLI|GITLAB_CLI)\}?|\$env:(GH|GLAB)|\$\((which|command -v) (gh|glab)\)|`(which|command -v) (gh|glab)`)$/i;
const FORGE_READS = new Set([...READ_VERBS, 'clone', 'browse', 'checkout', 'ls', 'search', 'watch', 'download']);
function forgeVerbSends(w, name = '') {
  const pos = [];
  for (let i = 0; i < w.length; i += 1) {
    const x = String(w[i]);
    if (FORGE_GLOBAL_VALUE.has(x)) { i += 1; continue; }
    if (x.startsWith('-')) continue;
    pos.push(x);
  }
  if (pos[0] === 'api') {
    return w.some((x, k) => (/^(-X|--method)$/.test(x) && isWriteMethod(w[k + 1]))
      || (/^(-X|--method=)[A-Za-z]+$/.test(x) && isWriteMethod(x.replace(/^(-X|--method=)/, '')))
      || /^(-f|-F|--field|--raw-field|--input)$/.test(x) || /^(--field|--raw-field|--input)=/.test(x));
  }
  if (FORGE_NAME_RE.test(String(name).trim())) {
    return pos[0] != null && !FORGE_LOCAL.has(pos[0]) && pos[1] != null && !FORGE_READS.has(pos[1]);
  }
  return FORGE_VERBS.has(pos[0] ?? '') && FORGE_ACTIONS.has(pos[1] ?? '');
}
const FORGE_LOCAL = new Set(['help', 'completion', 'auth', 'config', 'alias', 'version', 'status', 'search', 'browse']);
const EXPANSION_SENDS = (w, name = '') => {
  if (w.some((x) => ['push', 'publish', 'send-email'].includes(x))) return true;
  if (forgeVerbSends(w, name)) return true;
  if (!w.some((x) => /^https?:\/\//i.test(x))) return false;
  return w.some((x) => /^(-X.*|--request(=.*)?|-Method(:.*)?|--method(=.*)?)$/i.test(x)
    || /^(-d.*|--data.*|-F|--form(=.*)?|-T|--upload-file(=.*)?|--json(=.*)?)$/.test(x)
    || /^(POST|PUT|PATCH|DELETE)$/.test(x));
};
// Why: PowerShell's `& (Get-Command git) push` is split at the brackets: a bare push is left, and it still runs.
const ACTION_WORDS = new Set(['push', 'publish', 'send-email', 'upload']);
const DECODERS = new Set(['base64', 'base32', 'basenc', 'xxd', 'od', 'openssl', 'uudecode', 'gunzip', 'zcat', 'gzip', 'bzip2', 'bunzip2', 'bzcat', 'xz', 'unxz', 'xzcat',
  'zstd', 'unzstd', 'rev', 'tr', 'sed', 'awk', 'gawk', 'perl', 'python', 'python3', 'py', 'node', 'ruby', 'php', 'iconv', 'certutil']);
const PS_DOTNET_WRITE_RE = /\.(Upload(String|Data|File|Values)(Async|TaskAsync)?|(Post|Put|Patch|Delete|Send)Async)\s*\(/i;

const deny = (server, tool, label, argv = []) => ({ server, tool, argv, readOnly: false, label });
const unreadable = (label, argv = []) => deny('shell', 'unreadable', label, argv);
const tooDeep = (argv = []) => deny('shell', 'too deep', 'command, nested too deeply to read', argv);

function reparse(words, depth, { win = false } = {}) {
  const w = words.filter((x) => x !== '');
  if (!w.length) return null;
  const quoted = w.map(shQuote).join(' ');
  const plain = w.join(' ');
  const texts = [quoted, plain];
  if (win && plain.includes('\\')) texts.push(plain.replaceAll('\\', '/'));
  let first = null;
  for (const t of [...new Set(texts)]) {
    const d = guardDecision(t, depth + 1);
    if (d && d.tool !== 'unreadable') return d;
    first = first || d;
  }
  return first;
}

const GIT_PUSH_VALUE = new Set(['-o', '--push-option', '--repo', '--receive-pack', '--exec']);
function gitPushDryRun(args) {
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--') break;
    if (GIT_PUSH_VALUE.has(a)) { i += 1; continue; }
    if (a === '-n' || /^--dry-run(=true)?$/.test(a)) return true;
  }
  return false;
}

function gitDecision(args) {
  let i = 0;
  let aliasPush = false;
  while (i < args.length && args[i].startsWith('-')) {
    const a = args[i];
    const cv = a === '-c' ? args[i + 1] : (a.startsWith('-c') && a.length > 2 && !a.startsWith('--') ? a.slice(2) : null);
    if (typeof cv === 'string' && /^alias\./i.test(cv) && /\bpush\b/.test(cv.slice(cv.indexOf('=') + 1))) aliasPush = true;
    i += GIT_OPT_VALUE.has(a) ? 2 : 1;
  }
  const sub = args[i];
  if (sub == null) return null;
  if (sub === 'push') return gitPushDryRun(args.slice(i + 1)) ? null : { server: 'git', tool: 'push', argv: args.slice(i + 1) };
  if ((sub === 'subtree' || sub === 'lfs') && args[i + 1] === 'push') return { server: 'git', tool: `${sub} push`, argv: args.slice(i + 2) };
  if (sub === 'send-email') return { server: 'git', tool: 'send-email', argv: args.slice(i + 1) };
  if (sub === 'remote' && (args[i + 1] === 'add' || args[i + 1] === 'set-url')) return { server: 'git', tool: `remote ${args[i + 1]}`, argv: args.slice(i + 2) };
  if (aliasPush) return { server: 'git', tool: 'push', argv: args.slice(i + 1) };
  if (/[$`]/.test(sub)) return unreadable('git command, whose subcommand Worca cannot read', args);
  return null;
}

function curlWrites(args) {
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a.startsWith('--')) {
      if (/^--(data|form|json|upload-file)/.test(a)) return true;
      if (a === '--request') { if (isWriteMethod(args[i + 1])) return true; i += 1; continue; }
      if (a.startsWith('--request=') && isWriteMethod(a.slice(10))) return true;
      continue;
    }
    if (!/^-[A-Za-z]/.test(a)) continue;
    for (let k = 1; k < a.length; k += 1) {
      const c = a[k];
      if (c === 'd' || c === 'F' || c === 'T') return true;
      if (c === 'X') {
        if (isWriteMethod(a.slice(k + 1) || args[i + 1])) return true;
        if (k === a.length - 1) i += 1;
        break;
      }
      if (CURL_VALUE_SHORT.has(c)) { if (k === a.length - 1) i += 1; break; }
    }
  }
  return false;
}

function wgetWrites(args) {
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (/^--(post-data|post-file|body-data|body-file)/.test(a)) return true;
    if (a === '--method' && isWriteMethod(args[i + 1])) return true;
    if (a.startsWith('--method=') && isWriteMethod(a.slice(9))) return true;
  }
  return false;
}

const PS_VALUE_OPTS = new Set(['executionpolicy', 'ep', 'ex', 'windowstyle', 'w', 'outputformat', 'of', 'o', 'inputformat', 'if', 'in', 'version', 'v',
  'configurationname', 'config', 'psconsolefile', 'workingdirectory', 'wd', 'settingsfile', 'settings', 'custompipename']);
const psOption = (a) => (/^[-/]/.test(a) ? a.replace(/^[-/]+/, '').split(':')[0].toLowerCase() : null);
function psWebWrites(args, min = 1) {
  for (let i = 0; i < args.length; i += 1) {
    const a = String(args[i]);
    if (!a.startsWith('-')) continue;
    const o = a.replace(/^-+/, '').split(':')[0].toLowerCase();
    const inline = a.includes(':') ? a.slice(a.indexOf(':') + 1) : null;
    const value = inline ?? args[i + 1];
    if (o.length >= Math.max(min, 2) && 'method'.startsWith(o) && isWriteMethod(value)) return true;
    if (o.length >= Math.max(min, 3) && 'custommethod'.startsWith(o) && isWriteMethod(value)) return true;
    if (o.length >= min && ('body'.startsWith(o) || 'infile'.startsWith(o) || o === 'form')) return true;
  }
  return false;
}

const HTTPIE_VALUE = new Set(['-a', '--auth', '-A', '--auth-type', '-o', '--output', '--session', '--session-read-only', '--verify', '--cert', '--cert-key',
  '--cert-key-pass', '--proxy', '-p', '--print', '-P', '--history-print', '-s', '--style', '--pretty', '--timeout', '--max-redirects', '--max-headers',
  '--format-options', '--response-charset', '--response-mime', '--boundary', '--ssl', '--ciphers', '--default-scheme', '--unix-socket']);
const HTTP_METHODS = /^(get|head|options|trace|connect|post|put|patch|delete|merge|purge|propfind|proppatch|mkcol|copy|move|lock|unlock|search|report)$/i;
function httpieDataItem(item) {
  let best = null;
  for (const sep of [':=@', '=@', '==', ':=', '=', '@', ':']) {
    const k = item.indexOf(sep);
    if (k > 0 && (best == null || k < best.k || (k === best.k && sep.length > best.sep.length))) best = { k, sep };
  }
  return !!best && !['==', ':'].includes(best.sep);
}
function httpieWrites(args, piped) {
  const pos = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--offline') return false;
    if (a === '--raw' || a.startsWith('--raw=')) return true;
    if (a.startsWith('-') && a !== '-') { if (HTTPIE_VALUE.has(a)) i += 1; continue; }
    pos.push(a);
  }
  if (!pos.length) return false;
  let k = 0;
  if (pos.length > 1 && HTTP_METHODS.test(pos[0])) { if (isWriteMethod(pos[0])) return true; k = 1; }
  if (pos.slice(k + 1).some(httpieDataItem)) return true;
  return !!piped && !args.includes('--ignore-stdin') && !args.includes('-I');
}

function wslCommand(args) {
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '~') continue;
    if (a === '--') return { words: args.slice(i + 1), exec: false };
    if (a === '-e' || a === '--exec') return { words: args.slice(i + 1), exec: true };
    if (['-d', '--distribution', '-u', '--user', '--cd', '--shell-type', '--distribution-id'].includes(a)) { i += 1; continue; }
    if (/^--(distribution|user|cd|shell-type|distribution-id)=/.test(a) || a === '--system') continue;
    if (a.startsWith('-')) return null;

    return { words: args.slice(i), exec: false };
  }
  return { words: [], exec: false };
}

const DOCKER_GLOBAL_VALUE = new Set(['--context', '-c', '--host', '-H', '--config', '--log-level', '-l', '--tlscacert', '--tlscert', '--tlskey', '--url', '--connection', '--root', '--runroot']);
const NPM_GLOBAL_VALUE = new Set(['--prefix', '-C', '--dir', '--cwd', '-w', '--workspace', '--filter', '-F', '--registry', '--cache', '--userconfig', '--loglevel']);
const CARGO_GLOBAL_VALUE = new Set(['--manifest-path', '--config', '-Z', '--color', '--target-dir']);
const COMPOSE_VALUE = new Set(['-f', '--file', '-p', '--project-name', '--env-file', '--profile', '--project-directory', '--ansi', '--progress', '--parallel']);
function imagePush(args) {
  let i = 0;
  while (i < args.length && args[i].startsWith('-')) i += DOCKER_GLOBAL_VALUE.has(args[i]) ? 2 : 1;
  const sub = args[i];
  const rest = args.slice(i + 1);
  if (sub === 'push') return !dryRun(rest);
  if ((sub === 'image' || sub === 'manifest') && rest[0] === 'push') return true;
  if (sub === 'compose') {
    let k = 0;
    while (k < rest.length && rest[k].startsWith('-')) k += COMPOSE_VALUE.has(rest[k]) ? 2 : 1;
    return rest[k] === 'push' && !dryRun(rest);
  }
  const builds = sub === 'build' || (sub === 'buildx' && ['build', 'bake'].includes(rest[0]));
  return builds && rest.some((a, k) => a === '--push' || /^--push=(true|1)$/.test(a) || /(^|,)(type=registry|push=true)(,|$)/.test(a.replace(/^--output=/, ''))
    || ((a === '--output' || a === '-o') && /(^|,)(type=registry|push=true)(,|$)/.test(rest[k + 1] || '')));
}

const SP_SWITCHES = ['wait', 'nonewwindow', 'passthru', 'usenewenvironment', 'loaduserprofile'];
const SP_VALUED = ['verb', 'workingdirectory', 'windowstyle', 'redirectstandardinput', 'redirectstandardoutput', 'redirectstandarderror', 'credential', 'environment'];
function startProcessWords(args) {
  const named = (o, list) => o.length >= 2 && list.filter((n) => n.startsWith(o)).length === 1 && list.find((n) => n.startsWith(o));
  let file = null;
  const list = [];
  const pos = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = String(args[i]);
    const o = /^-[A-Za-z]/.test(a) ? a.slice(1).split(':')[0].toLowerCase() : null;
    const inline = o != null && a.includes(':') ? a.slice(a.indexOf(':') + 1) : null;
    const take = () => (inline != null ? inline : args[++i]);
    if (o != null && (['path', 'pspath', 'lp'].includes(o) || (o.length >= 2 && 'filepath'.startsWith(o)))) { file = take(); continue; }
    if (o != null && (o === 'args' || (o.length >= 2 && 'argumentlist'.startsWith(o)))) { const v = take(); if (v != null) list.push(v); continue; }
    if (o != null && named(o, SP_SWITCHES)) continue;
    if (o != null && named(o, SP_VALUED)) { take(); continue; }
    pos.push(a);
  }
  if (file == null) file = pos.shift() ?? null;
  if (!list.length && pos.length) list.push(...pos);
  if (file == null) return [];
  return [file, ...list.flatMap((x) => String(x).split(',')).flatMap((x) => x.trim().split(/\s+/)).filter(Boolean)];
}

function optValue(args, names) {
  for (let i = 0; i < args.length; i += 1) {
    for (const n of names) {
      if (args[i] === n) return args[i + 1] ?? null;
      if (n.startsWith('--') && args[i].startsWith(`${n}=`)) return args[i].slice(n.length + 1);
    }
  }
  return null;
}

function commandDecision(w, depth, ctx = {}) {
  if (depth > MAX_DEPTH) return tooDeep(w);
  const b = bin(w[0]);
  const args = w.slice(1);
  if (b === 'command' && args.some((a) => /^-[pvV]*[vV][pvV]*$/.test(a))) return null;
  if (b === 'find') {
    for (let k = 0; k < args.length; k += 1) {
      if (!/^-(exec|ok)(dir)?$/.test(args[k])) continue;
      let e = k + 1;
      while (e < args.length && args[e] !== ';' && args[e] !== '+') e += 1;
      const d = args[k + 1] != null ? commandDecision(args.slice(k + 1, e), depth + 1) : null;
      if (d) return d;
    }
    return null;
  }
  if (b === 'script' || b === 'flock' || b === 'su') {
    const k = args.findIndex((a) => /^-[A-Za-z]*c$/.test(a));
    const c = k >= 0 ? (args[k + 1] ?? null) : optValue(args, ['--command']);
    if (c != null) { const d = guardDecision(c, depth + 1); if (d) return d; }
    if (b === 'su') return null;
  }
  if (b === 'watch' || b === 'parallel') {
    // Why: Options may come first: the line that the shell runs can be any tail of these words.
    for (let k = 0; k < args.length; k += 1) { const d = reparse(args.slice(k), depth); if (d) return d; }
  }
  if (b === 'start-process' || b === 'saps' || b === 'start') {
    const words = startProcessWords(args);
    if (words.length) {
      const d = commandDecision(words, depth + 1) || reparse(words, depth, { win: true });
      if (d) return d;
    }
  }
  if (WRAPPERS.has(b)) return wrapperDecision(b, args, depth, ctx);
  if (SHELLS.has(b)) {
    const k = args.findIndex((a) => /^-[A-Za-z]*c[A-Za-z]*$/.test(a));
    const long = optValue(args, ['--command']);
    if (long != null) return guardDecision(long, depth + 1);
    if (k < 0) return null;
    // Why: bash still reads options after -c: the word right behind it may not be the command.
    const cmd = args.slice(k + 1).find((a) => !a.startsWith('-'));
    return cmd != null ? guardDecision(cmd, depth + 1) : null;
  }
  if (b === 'cmd') {
    const k = args.findIndex((a) => /^\/\/?[ck]/i.test(a));
    if (k < 0) return null;
    const first = args[k].replace(/^\/\/?[ck]/i, '');
    return reparse([first, ...args.slice(k + 1)], depth, { win: true });
  }
  if (POWERSHELLS.has(b)) {
    if (PS_DOTNET_WRITE_RE.test(args.join(' '))) return { server: 'web', tool: 'request', argv: args, readOnly: false };
    for (let k = 0; k < args.length; k += 1) {
      const o = psOption(args[k]);
      if (o == null) continue;
      if (o === 'e' || o === 'ec' || (o.length >= 2 && 'encodedcommand'.startsWith(o))) return deny('PowerShell', 'shell', 'PowerShell encoded command, which Worca cannot read', args);
      if (o === 'c' || (o.length >= 3 && 'command'.startsWith(o))) return psText(args.slice(k + 1), depth);
      if (o === 'f' || (o.length >= 2 && 'file'.startsWith(o))) return null;
    }
    for (let k = 0; k < args.length; k += 1) {
      if (psOption(args[k]) != null) continue;
      const d = psText(args.slice(k), depth);
      if (d) return d;
    }
    return null;
  }
  if (WSLS.has(b)) {
    const c = wslCommand(args);
    if (!c || !c.words.length) return null;
    return c.exec ? commandDecision(c.words, depth + 1) || reparse(c.words, depth) : reparse(c.words, depth);
  }
  if (LAUNCHER_RE.test(b)) return args[0] === 'run' || args[0] === '-c' ? reparse(args.slice(1), depth) : null;
  if (b === 'eval' || b === 'iex' || b === 'invoke-expression') return reparse(args, depth);
  if (b === 'git') { const d = gitDecision(args); return d ? { ...d, readOnly: false } : null; }
  if (FORGE_CLIS[b]) {
    if (/[$`]/.test(nonOptions(args)[0] ?? '')) return deny(FORGE_CLIS[b], 'unreadable', `${FORGE_CLIS[b]} command, whose subcommand Worca cannot read`, args);
    return { server: FORGE_CLIS[b], tool: cliTool(args), argv: args, readOnly: READ_VERBS.has(nonOptions(args)[1] || '') };
  }
  if (NPM_LIKE.has(b) || PUBLISH_OTHER[b] || IMAGE_SERVERS.includes(b)) {
    let i = 0;
    while (i < args.length && args[i].startsWith('-')) {
      i += (DOCKER_GLOBAL_VALUE.has(args[i]) && ['docker', 'podman', 'nerdctl'].includes(b)) || (NPM_GLOBAL_VALUE.has(args[i]) && NPM_LIKE.has(b))
        || (CARGO_GLOBAL_VALUE.has(args[i]) && b === 'cargo') ? 2 : 1;
    }
    if (/[$`]/.test(args[i] ?? '')) return unreadable(`${b} command, whose subcommand Worca cannot read`, args);
  }
  if (NPM_LIKE.has(b)) {
    const n = nonOptions(args);
    if (n.includes('publish') && !RUN_SCRIPT.has(n[0]) && !dryRun(args)) return { server: b, tool: 'publish', argv: args, readOnly: false };
    return null;
  }
  if (PUBLISH_OTHER[b] && PUBLISH_OTHER[b](nonOptions(args)) && !(DRY_RUN_OK.has(b) && dryRun(args))) return { server: b, tool: 'publish', argv: args, readOnly: false };
  if (IMAGE_SERVERS.includes(b) && (IMAGE_OTHER[b] ? IMAGE_OTHER[b](nonOptions(args)) : imagePush(args))) return { server: b, tool: 'push', argv: args, readOnly: false };
  const web = (b === 'curl' && (curlWrites(args) || psWebWrites(args, 3)))
    || (b === 'wget' && (wgetWrites(args) || psWebWrites(args, 3)))
    || (PS_WEB.has(b) && psWebWrites(args))
    || (HTTPIE.has(b) && httpieWrites(args, ctx.piped));
  if (web) return { server: 'web', tool: 'request', argv: args, readOnly: false };
  return null;
}

function psText(words, depth) {
  const text = words.join(' ');
  if (PS_DOTNET_WRITE_RE.test(text)) return { server: 'web', tool: 'request', argv: words, readOnly: false };
  const stripped = stripPsEscapes(text).replaceAll('\\', '/').replace(/@\(([^()]*)\)/g, ' $1 ');
  const blocks = stripped.replace(/[{}]/g, ' ; ');
  const reads = [() => (stripped !== text ? guardDecision(stripped, depth + 1) : null),
    () => (blocks !== stripped ? guardDecision(blocks, depth + 1) : null), () => reparse(words, depth, { win: true })];
  let first = null;
  for (const read of reads) {
    const d = read();
    if (d && d.tool !== 'unreadable') return d;
    first = first || d;
  }
  return first;
}

// Why: Try every guarded word, not only the first: an option's value can
// be one, and the push after it would get through.
function wrapperDecision(b, args, depth, ctx) {
  if (b === 'env') {
    for (let k = 0; k < args.length; k += 1) {
      const a = args[k];
      const v = a === '-S' || a === '--split-string' ? args[k + 1] : a.startsWith('--split-string=') ? a.slice(15) : /^-S./.test(a) ? a.slice(2) : null;
      if (v != null) { const d = guardDecision(v, depth + 1); if (d) return d; }
    }
  }
  if (b === 'xargs') { const d = xargsDecision(args, depth, ctx); if (d) return d; }
  for (let j = 0; j < args.length; j += 1) {
    if (!isGuarded(bin(args[j]))) continue;
    // Why: An xargs option Worca does not know hides the command from xargsDecision: add the input here too.
    const extra = b === 'xargs' && ctx.input?.text != null ? ctx.input.text.split(/\s+/).filter(Boolean) : [];
    const d = commandDecision([...args.slice(j), ...extra], depth + 1, ctx);
    if (d) return d;
    if (b === 'xargs' && ctx.input && ctx.input.text == null && ACTION_RE.test(ctx.input.raw)) return unreadable('command, which hands xargs words Worca cannot read', args);
  }
  return null;
}

const XARGS_VALUE = new Set(['-L', '-n', '-P', '-s', '-d', '-E', '-a', '--arg-file', '--delimiter', '--max-args', '--max-lines', '--max-procs', '--max-chars', '--eof']);
function xargsDecision(args, depth, ctx) {
  let repl = null;
  let start = args.length;
  let fromFile = null;
  const redirect = args.findIndex((a) => a === '<' || /^<[^<(]/.test(a));
  if (redirect >= 0) {
    fromFile = args[redirect] === '<' ? (args[redirect + 1] ?? '') : args[redirect].slice(1);
    args = [...args.slice(0, redirect), ...args.slice(redirect + (args[redirect] === '<' ? 2 : 1))];
  }
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '-a' || a === '--arg-file') { fromFile = args[i + 1] ?? ''; i += 1; continue; }
    if (/^--arg-file=/.test(a) || /^-a./.test(a)) { fromFile = a.replace(/^(--arg-file=|-a)/, ''); continue; }
    if (a === '--') { start = i + 1; break; }
    if (a === '-I') { repl = args[i + 1] ?? null; i += 1; continue; }
    if (/^-I./.test(a)) { repl = a.slice(2); continue; }
    if (a === '-i' || a === '--replace') { repl = '{}'; continue; }
    if (/^-i./.test(a)) { repl = a.slice(2); continue; }
    if (a.startsWith('--replace=')) { repl = a.slice(10); continue; }
    if (XARGS_VALUE.has(a)) { i += 1; continue; }
    if (a.startsWith('-')) continue;
    start = i;
    break;
  }
  const cmd = args.slice(start);
  const input = fromFile != null ? { text: null, raw: fromFile, decoded: false } : ctx.input;
  if (!cmd.length || !input) return null;
  const shell = SHELLS.has(bin(cmd[0])) || POWERSHELLS.has(bin(cmd[0]));
  const c = cmd.findIndex((x) => /^-[A-Za-z]*c[A-Za-z]*$/.test(x) || /^-command$/i.test(x));
  const shellReadsInput = shell && c > 0 && (repl == null ? cmd.length === c + 1 : cmd.slice(c + 1).some((x) => x.includes(repl)));
  if (input.text == null) {
    // Why: The shell runs this input itself: decoded or downloaded text can be a push.
    if (shellReadsInput && (input.decoded || GUARD_CMD_RE.test(input.raw) || ACTION_RE.test(input.raw))) return unreadable('command, which hands a shell (through xargs) input Worca cannot read', [input.raw]);
    const slot = '$XARGS_INPUT';
    const words = repl != null && repl !== '' ? cmd.map((x) => x.split(repl).join(slot)) : (shellReadsInput ? null : [...cmd, slot]);
    return words ? reparse(words, depth) : null;
  }
  const lines = input.text.split('\n').filter((l) => l.trim());
  let d = null;
  if (repl != null && repl !== '') {
    for (const line of lines) { d = commandDecision(cmd.map((x) => x.split(repl).join(line.trim())), depth + 1, ctx) || null; if (d) return d; }
  } else if (shellReadsInput) {
    d = guardDecision(input.text, depth + 1);
  } else {
    d = commandDecision([...cmd, ...input.text.split(/\s+/).filter(Boolean)], depth + 1, ctx);
  }
  if (d) return d;
  if (input.encoded && shellReadsInput) return unreadable('command, which hands a shell escape-encoded input', [input.raw]);
  return null;
}

const leading = (words) => { let i = 0; while (i < words.length && (ASSIGN_RE.test(words[i]) || KEYWORDS.has(words[i]))) i += 1; return i; };

function stdinReader(words, depth = 0) {
  if (depth > MAX_DEPTH) return null;
  const w = words.slice(leading(words));
  if (!w.length) return null;
  const b = bin(w[0]);
  const args = w.slice(1);
  const stdinFile = (a) => a === '-' || a === '/dev/stdin' || a === '/dev/fd/0' || a === '/dev/fd/63';
  if (SHELLS.has(b)) {
    if (args.some((a) => /^-[A-Za-z]*c[A-Za-z]*$/.test(a)) || optValue(args, ['--command']) != null) return null;
    if (args.some((a) => /^-[A-Za-z]*s[A-Za-z]*$/.test(a))) return 'shell';
    for (let i = 0; i < args.length; i += 1) {
      if (args[i] === '-o' || args[i] === '+o' || args[i] === '--rcfile' || args[i] === '--init-file') { i += 1; continue; }
      if (args[i].startsWith('-') && args[i] !== '-') continue;
      return stdinFile(args[i]) ? 'shell' : null;
    }
    return 'shell';
  }
  if ((b === 'source' || b === '.') && stdinFile(args[0])) return 'shell';
  if (b === 'cmd') return args.some((a) => /^\/\/?[ck]/i.test(a)) ? null : 'shell';
  if (POWERSHELLS.has(b)) {
    for (let k = 0; k < args.length; k += 1) {
      const o = psOption(args[k]);
      if (o == null) return null;
      if (PS_VALUE_OPTS.has(o)) { k += 1; continue; }
      if (o === 'c' || (o.length >= 3 && 'command'.startsWith(o)) || o === 'f' || (o.length >= 2 && 'file'.startsWith(o))) return args[k + 1] === '-' ? 'shell' : null;
      if (o === 'e' || o === 'ec' || (o.length >= 2 && 'encodedcommand'.startsWith(o))) return null;
    }
    return 'shell';
  }
  if (b === 'iex' || b === 'invoke-expression') return args.length ? null : 'shell';
  if (WSLS.has(b)) {
    const c = wslCommand(args);
    if (!c) return null;
    if (!c.words.length) return 'wsl';
    return stdinReader(c.words, depth + 1) ? 'wsl' : null;
  }
  if (LAUNCHER_RE.test(b)) {
    if (!args.length) return 'wsl';
    return (args[0] === 'run' || args[0] === '-c') && args.length > 1 && stdinReader(args.slice(1), depth + 1) ? 'wsl' : null;
  }
  if (WRAPPERS.has(b) && b !== 'xargs' && b !== 'find') {
    for (let j = 0; j < args.length; j += 1) {
      const bj = bin(args[j]);
      if (SHELLS.has(bj) || POWERSHELLS.has(bj) || WSLS.has(bj) || bj === 'cmd' || LAUNCHER_RE.test(bj) || bj === 'source') {
        const r = stdinReader(args.slice(j), depth + 1);
        if (r) return r;
      }
    }
  }
  return null;
}

function literalOf(words, m) {
  const w = words.slice(leading(words));
  const b = bin(w[0] ?? '');
  if (m && m.here.length && (!w.length || b === 'cat')) return m.here.some((h) => /[$`]/.test(h)) ? null : m.here.join('\n');
  if (m && m.here.length && DECODERS.has(b)) return null;
  if (!w.length) return null;
  let args = w.slice(1);
  if (w.length === 1 && /\s/.test(w[0])) return /[$`]/.test(w[0]) ? null : w[0];
  if (b === 'echo' || b === 'write-output' || b === 'write') {
    let escapes = false;
    while (args.length && /^-[neE]+$/.test(args[0])) { if (args[0].includes('e')) escapes = true; args = args.slice(1); }
    const text = args.join(' ');
    if (/[$`]/.test(text) || (escapes && text.includes('\\'))) return null;
    return text;
  }
  if (b === 'printf') {
    const [fmt = '', ...rest] = args;
    if (/[$`]/.test(args.join(' ')) || /\\[0-7xuUc]|%[^s%]/.test(fmt)) return null;
    let k = 0;
    return fmt.replace(/%s|%%/g, (x) => (x === '%%' ? '%' : (rest[k++] ?? ''))).replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\\\/g, '\\');
  }
  return null;
}

const ENCODED_RE = /\\(x[0-9a-fA-F]|[0-7]|u[0-9a-fA-F]|U[0-9a-fA-F]|c)/;
function decodeEscapes(s, echoStyle) {
  let out = '';
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] !== '\\' || i + 1 >= s.length) { out += s[i]; continue; }
    const r = s.slice(i + 1);
    let m;
    if (r[0] === 'c') return { text: out, stop: true };
    if ((m = /^x([0-9a-fA-F]{1,2})/.exec(r))) out += String.fromCharCode(parseInt(m[1], 16));
    else if ((m = /^u([0-9a-fA-F]{1,4})/.exec(r)) || (m = /^U([0-9a-fA-F]{1,8})/.exec(r))) { try { out += String.fromCodePoint(parseInt(m[1], 16)); } catch {} }
    else if ((m = (echoStyle ? /^0([0-7]{0,3})/ : /^([0-7]{1,3})/).exec(r))) out += String.fromCharCode(parseInt(m[1] || '0', 8) & 0xff);
    else if (ANSI_C[r[0]] != null) { out += ANSI_C[r[0]]; m = [r[0]]; }
    else { out += `\\${r[0]}`; m = [r[0]]; }
    i += m[0].length;
  }
  return { text: out, stop: false };
}
function encodedLiteral(words) {
  const w = words.slice(leading(words));
  const b = bin(w[0] ?? '');
  let args = w.slice(1);
  if (b === 'echo') {
    let escapes = false;
    while (args.length && /^-[neE]+$/.test(args[0])) { if (args[0].includes('e')) escapes = true; args = args.slice(1); }
    const text = args.join(' ');
    return escapes && ENCODED_RE.test(text) ? decodeEscapes(text, true).text : null;
  }
  if (b !== 'printf') return null;
  const [fmt = '', ...rest] = args;
  if (!ENCODED_RE.test(fmt) && !(fmt.includes('%b') && rest.some((a) => ENCODED_RE.test(a)))) return null;
  let out = '';
  let k = 0;
  for (const part of fmt.split(/(%[-+ #0-9.]*[%sbdiouxXfeEgGc])/)) {
    if (/^%.*%$/.test(part)) { out += '%'; continue; }
    if (/^%.*b$/.test(part)) { const r = decodeEscapes(rest[k++] ?? '', true); out += r.text; if (r.stop) return out; continue; }
    if (part.startsWith('%') && part.length > 1) { out += rest[k++] ?? ''; continue; }
    const r = decodeEscapes(part, false);
    out += r.text;
    if (r.stop) return out;
  }
  return out;
}

function inputDecision(segs, metas, idx, kind, depth) {
  const m = metas[idx];
  const sources = [];
  for (const h of m.here) {
    const x = expandSubs(h);
    sources.push({ text: /[$`]/.test(x.text) ? null : x.text, raw: h, decoded: !!x.opaque, encoded: x.encoded });
  }
  for (const p of m.procs) {
    const r = parseShell(p);
    sources.push(chainSource(r.segments, r.meta, 0, r.segments.length));
  }
  if (m.piped) {
    let start = idx - 1;
    while (start > 0 && metas[start].piped) start -= 1;
    sources.push(chainSource(segs, metas, start, idx));
  }
  for (const src of sources) {
    if (src.text != null) {
      const d = guardDecision(src.text, depth + 1);
      if (d) return d;
      if (src.encoded) return unreadable('command, which hands a shell escape-encoded input', [src.raw]);
      continue;
    }
    if (kind === 'wsl') return unreadable('command, which hands WSL input Worca cannot read', [src.raw]);
    if (src.decoded || GUARD_CMD_RE.test(src.raw) || ACTION_RE.test(src.raw)) return unreadable('command, which hands a shell input Worca cannot read', [src.raw]);
  }
  return null;
}
function chainSource(segs, metas, from, to) {
  const raw = segs.slice(from, to).map((w) => w.join(' ')).concat(metas.slice(from, to).flatMap((x) => x.here)).join(' | ');
  const decoded = segs.slice(from, to).some((w) => DECODERS.has(bin(w[leading(w)] ?? '')));
  const passThrough = segs.slice(from + 1, to).every((w) => ['cat', 'tee'].includes(bin(w[leading(w)] ?? '')) && w.slice(leading(w) + 1).every((a) => bin(w[leading(w)]) === 'tee' || a === '-'));
  let text = from < to && passThrough ? literalOf(segs[from], metas[from]) : null;
  let encoded = false;
  if (text == null && from < to && passThrough) { const e = encodedLiteral(segs[from]); if (e != null) { text = e; encoded = true; } }
  return { text, raw, decoded: text == null && decoded, encoded };
}

function substitutionText(inner) {
  const r = parseShell(inner);
  if (!r.segments.length) return null;
  const first = r.segments[0];
  if (r.segments.length === 1 && bin(first[leading(first)] ?? '') === 'cat' && first.length - leading(first) === 1 && r.heredocs.length === 1) {
    const h = r.heredocs[0];
    return h.quoted || !/[$`]/.test(h.body) ? { text: h.body, encoded: false } : { text: null, opaque: false };
  }
  const src = chainSource(r.segments, r.meta, 0, r.segments.length);
  if (src.text != null) return { text: src.text, encoded: !!src.encoded };
  return { text: null, opaque: !!(src.decoded || DOWNLOAD_RE.test(src.raw) || ACTION_RE.test(src.raw)) };
}
const DOWNLOAD_RE = /(^|[^\w.:/-])(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|http|https|xh|xhs)(\.exe)?(?=$|[^\w:/-])/i;
function expandSubs(word) {
  const s = String(word);
  if (!/\$\(|`/.test(s)) return { text: s, changed: false, encoded: false, opaque: false };
  let out = '';
  let changed = false;
  let encoded = false;
  let opaque = false;
  for (let i = 0; i < s.length;) {
    if ((s[i] === '$' && s[i + 1] === '(' && s[i + 2] !== '(') || s[i] === '`') {
      const e = enclosed(s, i);
      if (e) {
        const lit = substitutionText(e.inner);
        if (lit && lit.text != null) { out += lit.text.replace(/\n+$/, ''); changed = true; encoded = encoded || lit.encoded; } else {
          out += s.slice(i, e.end);
          opaque = opaque || !!(lit && lit.opaque);
        }
        i = e.end;
        continue;
      }
    }
    out += s[i];
    i += 1;
  }
  return { text: out, changed, encoded, opaque };
}

function substitute(segments) {
  const vars = new Map();
  const sub = (w) => (/\$/.test(w) ? w.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (m, a, b2) => (vars.has(a || b2) ? vars.get(a || b2) : m)) : w);
  return segments.map((words) => {
    const out = words.map(sub);
    let i = 0;
    if (['export', 'declare', 'local', 'readonly', 'typeset'].includes(out[0])) i = 1;
    for (; i < out.length && ASSIGN_RE.test(out[i]); i += 1) { const e = out[i].indexOf('='); vars.set(out[i].slice(0, e), out[i].slice(e + 1)); }
    return out;
  });
}

export function guardDecision(command, depth = 0) {
  if (depth > MAX_DEPTH) return tooDeep([String(command ?? '').slice(0, 200)]);
  const parsed = parseShell(command);
  const { heredocs, meta } = parsed;
  const segments = substitute(parsed.segments);
  const text = String(command ?? '');
  let shellReads = false;
  let fallback = null;
  for (let s = 0; s < segments.length; s += 1) {
    const words = segments[s];
    const i = leading(words);
    if (i >= words.length) continue;
    const w = words.slice(i);
    let input = null;
    if (meta[s].piped) { let start = s - 1; while (start > 0 && meta[start].piped) start -= 1; input = chainSource(segments, meta, start, s); }
    const d = commandDecision(w, depth, { piped: meta[s].piped, input });
    if (d) return d;
    const exp = w.map(expandSubs);
    if (exp.some((x) => x.changed)) {
      const we = exp.map((x) => x.text);
      const split = exp[0].changed ? [...we[0].split(/\s+/).filter(Boolean), ...we.slice(1)] : we;
      const ctx = { piped: meta[s].piped, input };
      const de = (we[0] ? commandDecision(we, depth + 1, ctx) : null) || (split.length && split !== we ? commandDecision(split, depth + 1, ctx) : null);
      if (de) return de;
    }
    const hidden = (x) => x.encoded || x.opaque;
    if (!fallback && exp.some(hidden)) {
      const runner = bin(exp[0].changed ? exp[0].text.split(/\s+/)[0] : w[0]);
      const c = w.findIndex((x, k) => k > 0 && (/^-[A-Za-z]*c[A-Za-z]*$/.test(x) || /^\/\/?[ck]$/i.test(x) || /^-(command|c)$/i.test(x)));
      const runs = hidden(exp[0])
        // Why: eval joins its words and reads them again: downloaded text in any of them can start a command.
        || (['eval', 'iex', 'invoke-expression'].includes(runner) && exp.slice(1).some(hidden))
        || ((SHELLS.has(runner) || POWERSHELLS.has(runner) || runner === 'cmd') && c > 0 && exp.slice(c + 1).some(hidden))
        || ((WSLS.has(runner) || LAUNCHER_RE.test(runner)) && exp.slice(1).some(hidden));
      if (runs) fallback = unreadable(exp.some((x) => x.encoded) ? 'command, which runs escape-encoded text' : 'command, which runs text Worca cannot read', w);
    }
    if (/[$`]/.test(w[0])) {
      if (!fallback && EXPANSION_SENDS(w.slice(1), w[0])) fallback = unreadable('command, whose name Worca cannot read', w);
    } else if (!fallback && ACTION_WORDS.has(w[0]) && GUARD_CMD_RE.test(text)) fallback = unreadable('command, whose name Worca cannot read', w);
    const kind = stdinReader(words);
    if (kind && (meta[s].piped || meta[s].here.length || meta[s].procs.length)) {
      const di = inputDecision(segments, meta, s, kind, depth);
      if (di && di.tool !== 'unreadable') return di;
      if (di && !fallback) fallback = di;
    }
    if (words.some((x) => { const b = bin(x); return SHELLS.has(b) || POWERSHELLS.has(b) || b === 'cmd' || WSLS.has(b) || LAUNCHER_RE.test(b); })) shellReads = true;
  }
  if (shellReads) for (const h of heredocs) { const d = guardDecision(h.body, depth + 1); if (d) return d; }
  return fallback;
}

export const psToolDecision = (command) => psText([String(command ?? '')], -1);
