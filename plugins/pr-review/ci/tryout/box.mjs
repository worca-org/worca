import { spawn as nodeSpawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const MAX_ANSWER = 16 * 1024 * 1024;
const APP_UID = 64001;
const BROWSER_UID = 64002;
const PORT = 8080;
const BESIDE_PORT = 8081;
const CI_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Why: every container gets this. Without a network, a capability or a host folder that can be written, code from a pull request reaches only itself.
export function sealArgs({ uid, network, memory, nodeDir, exists = existsSync }) {
  const system = ['/usr', '/opt/google', '/etc/fonts', '/etc/alternatives', '/etc/ld.so.cache'].filter((p) => exists(p));
  return [
    '--rm', '--network', network, '--user', `${uid}:${uid}`, '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--read-only', '--ipc', 'private', '--pids-limit', '1024', '--memory', memory, '--memory-swap', memory, '--cpus', '2', '--log-driver', 'none',
    '--tmpfs', `/tmp:rw,exec,nosuid,nodev,size=1g,uid=${uid},gid=${uid},mode=0700`,
    '--tmpfs', `/home/box:rw,exec,nosuid,nodev,size=1g,uid=${uid},gid=${uid},mode=0700`,
    ...system.flatMap((p) => ['-v', `${p}:${p}:ro`]), '-v', `${nodeDir}:/opt/node:ro`,
  ];
}

const plainEnv = (extra) => Object.entries({ PATH: '/opt/node/bin:/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8', CI: 'true', HOME: '/home/box', TMPDIR: '/tmp', ...extra }).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
const appDir = (uid) => ['--tmpfs', `/app:rw,exec,nosuid,nodev,size=4g,uid=${uid},gid=${uid},mode=0700`];
const LAY_DOWN = `node -e 'const fs=require("fs"),path=require("path");for(const [name,text] of Object.entries(JSON.parse(require("zlib").gunzipSync(Buffer.from(process.env.BEFORE_PACK,"base64"))))){const at=path.join("/tmp/before",name);fs.mkdirSync(path.dirname(at),{recursive:true});fs.writeFileSync(at,text)}'\nunset BEFORE_PACK\nexport BEFORE_FILES=/tmp/before\n`;
export const packOf = (files) => gzipSync(JSON.stringify(files)).toString('base64');
const FILL_MS = 60000;
const FILLED = 'before: ';
const FIRST = `printf %s "$BEFORE_START" | node --input-type=module - 2> /tmp/before.log || echo "it ended with an error" >> /tmp/before.log\ngrep -vE '^ *(at .*)?$' /tmp/before.log | tail -n 8 | sed 's/^/${FILLED}/' >&2\nunset BEFORE_START\n`;
export const startOf = (config) => `${config.files ? LAY_DOWN : ''}${config.before ? FIRST : ''}${config.start}`;
const unpackThen = (cmd) => `tar -x -C /app -f - && cd /app && { ${cmd}\n} < /dev/null`;

// Why: the sample data is made inside the same wait, so a slow machine must not lose the whole look for it.
export const readyMs = (config) => config.timeouts.readyMs + (config.before ? FILL_MS : 0);

export function linesOfBefore(stream, say, most = 8) {
  let told = 0;
  createInterface({ input: stream }).on('line', (l) => { if (l.startsWith(FILLED) && (told += 1) <= most) say(l); });
}

export function talkTo(child, { maxAnswer = MAX_ANSWER } = {}) {
  const waiting = new Map();
  let rest = [];
  let size = 0;
  let next = 0;
  let over = null;
  const end = (why) => {
    over ??= why;
    for (const w of waiting.values()) { clearTimeout(w.timer); w.reject(new Error(over)); }
    waiting.clear();
  };
  const take = (line) => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    const w = waiting.get(msg?.id);
    if (!w) return;
    waiting.delete(msg.id);
    clearTimeout(w.timer);
    if (msg.ok === true) w.resolve(msg.value);
    else w.reject(new Error(String(msg.error ?? 'it failed').slice(0, 1500)));
  };
  child.stdout.on('data', (chunk) => {
    if (over) return;
    let from = 0;
    for (let at = chunk.indexOf(10); at !== -1; at = chunk.indexOf(10, from)) {
      take(Buffer.concat([...rest, chunk.subarray(from, at)]).toString('utf8'));
      rest = [];
      size = 0;
      from = at + 1;
    }
    rest.push(chunk.subarray(from));
    size += chunk.length - from;
    if (size > maxAnswer) { end('the browser answered with too much data'); child.kill('SIGKILL'); }
  });
  child.stdin.on('error', () => {});
  child.on('error', () => end('the browser did not start'));
  child.on('exit', () => end('the browser stopped'));
  return (action, args = {}, ms = 45000) => new Promise((resolvePromise, reject) => {
    if (over) { reject(new Error(over)); return; }
    const id = ++next;
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error('the page did not answer in time')); }, ms);
    waiting.set(id, { resolve: resolvePromise, reject, timer });
    child.stdin.write(`${JSON.stringify({ id, action, args })}\n`);
  });
}

function makeImage(run) {
  const dir = mkdtempSync(join(tmpdir(), 'pr-review-box-'));
  try {
    for (const d of ['usr', 'opt/google', 'opt/node', 'opt/ci', 'etc/fonts', 'etc/alternatives', 'app', 'home/box', 'tmp', 'dev', 'proc', 'sys']) mkdirSync(join(dir, d), { recursive: true });
    for (const d of ['bin', 'sbin', 'lib', 'lib64']) symlinkSync(`usr/${d}`, join(dir, d));
    writeFileSync(join(dir, 'etc/ld.so.cache'), '');
    writeFileSync(join(dir, 'etc/passwd'), `root:x:0:0::/:/usr/sbin/nologin\napp:x:${APP_UID}:${APP_UID}::/nonexistent:/bin/sh\nbrowser:x:${BROWSER_UID}:${BROWSER_UID}::/nonexistent:/bin/sh\n`);
    writeFileSync(join(dir, 'etc/group'), `root:x:0:\napp:x:${APP_UID}:\nbrowser:x:${BROWSER_UID}:\n`);
    const tar = execFileSync('tar', ['-C', dir, '-c', '.'], { maxBuffer: 64 * 1024 * 1024 });
    return run(['import', '-'], { input: tar }).trim();
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export function dockerBoxes({ bundleDir, chrome, say = () => {}, spawn = nodeSpawn, node = process.execPath, run = (args, opts = {}) => execFileSync('docker', args, { encoding: 'utf8', timeout: 120000, stdio: ['pipe', 'pipe', 'pipe'], ...opts }) }) {
  const tag = `pr-review-box-${randomBytes(4).toString('hex')}`;
  const nodeDir = resolve(dirname(realpathSync(node)), '..');
  const names = [];
  let image = null;

  const container = (name, args, cmd, { tar, quiet = true } = {}) => {
    names.push(name);
    const child = spawn('docker', ['run', '-i', '--name', name, ...args, image, ...cmd], { stdio: ['pipe', quiet ? 'ignore' : 'pipe', 'pipe'] });
    child.said = '';
    child.stderr.on('data', (d) => { child.said = `${child.said}${d}`.slice(-600); });
    child.ended = new Promise((r) => { child.on('close', r); });
    child.on('error', () => {});
    child.stdin.on('error', () => {});
    if (tar) createReadStream(tar).on('error', () => child.kill('SIGKILL')).pipe(child.stdin);
    return child;
  };
  const running = async (name) => {
    for (let i = 0; i < 100; i += 1) {
      try { if (run(['inspect', '-f', '{{.State.Running}}', name]).trim() === 'true') return; } catch {}
      await sleep(200);
    }
    throw new Error('the box did not start');
  };

  return {
    async start(side, config) {
      const tar = join(bundleDir, `${side}.tar`);
      if (!existsSync(tar)) throw new Error('its build is not there');
      image ??= makeImage(run);
      const url = config.url.replace('{port}', String(PORT));
      const entry = config.beside ? `http://127.0.0.1:${BESIDE_PORT}/` : url;
      const name = `${tag}-${side}${config.name ? `-${config.name.replaceAll(' ', '-')}` : ''}`;
      const app = `${name}-app`;
      const server = container(app, [...sealArgs({ uid: APP_UID, network: 'none', memory: '6g', nodeDir }), ...appDir(APP_UID), ...plainEnv({ PORT: String(PORT), ...(config.beside ? { BESIDE_PORT: String(BESIDE_PORT) } : {}), ...(config.before ? { BEFORE_START: config.before } : {}), ...(config.files ? { BEFORE_PACK: packOf(config.files) } : {}) })], ['/bin/sh', '-c', unpackThen(startOf(config))], { tar });
      linesOfBefore(server.stderr, (l) => say(`the app of the ${side === 'base' ? 'base' : 'pull request'}${config.name ? ` ${config.name}` : ''}, ${l}`));
      const died = server.ended.then((code) => { throw new Error(`it ended with ${code}: ${server.said}`); });
      died.catch(() => {});
      await Promise.race([running(app), died]);
      const beside = { uid: BROWSER_UID, network: `container:${app}`, nodeDir };
      if (config.beside) {
        const helper = container(`${name}-beside`, [...sealArgs({ ...beside, memory: '1g' }), ...plainEnv({ PORT: String(BESIDE_PORT), APP_URL: url })], ['/bin/sh', '-c', 'cat > /tmp/beside.mjs && exec node /tmp/beside.mjs < /dev/null']);
        helper.stdin.end(config.beside);
      }
      const browser = container(`${name}-browser`, [
        ...sealArgs({ ...beside, memory: '4g' }), '-v', `${CI_DIR}:/opt/ci:ro`,
        ...plainEnv({ PR_REVIEW_BASE_URL: entry, CHROME_BIN: chrome, CHROME_NO_SANDBOX: '1' }),
      ], ['/opt/node/bin/node', '/opt/ci/tryout/page.mjs'], { quiet: false });
      const send = talkTo(browser);
      await Promise.race([send('ready', { path: config.readyPath, ms: readyMs(config) }, readyMs(config) + 5000), died]);
      if (config.prepare && existsSync(join(bundleDir, 'base.tar'))) {
        const prepare = container(`${name}-prepare`, [...sealArgs({ ...beside, memory: '4g' }), ...appDir(BROWSER_UID), ...plainEnv({ PORT: '0', PR_REVIEW_BASE_URL: url })],
          ['/bin/sh', '-c', unpackThen(`node "./${config.prepare}"`)], { tar: join(bundleDir, 'base.tar') });
        await Promise.race([prepare.ended, sleep(60000)]);
      }
      return send;
    },
    close() {
      for (const n of names) { try { run(['rm', '-f', n]); } catch {} }
      if (image) { try { run(['rmi', '-f', image]); } catch {} }
    },
  };
}
