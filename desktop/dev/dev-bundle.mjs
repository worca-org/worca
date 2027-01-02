import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const RECIPE = 1;

export const ICON_SIZES = [16, 32, 128, 256, 512].flatMap((pt) => [
  { name: `icon_${pt}x${pt}.png`, px: pt },
  { name: `icon_${pt}x${pt}@2x.png`, px: pt * 2 },
]);

export const STALE_WORK_MS = 10 * 60 * 1000;

const NAME = 'Worca';
const ICNS = 'worca.icns';

export function bundlePaths({ desktopDir, electronBinary, workDir: givenWorkDir }) {
  const outDir = join(desktopDir, '.dev-app');
  const workDir = givenWorkDir || join(outDir, 'work');
  const app = join(outDir, `${NAME}.app`);
  return {
    stockApp: dirname(dirname(dirname(electronBinary))),
    outDir,
    workDir,
    app,
    tmpApp: join(workDir, `${NAME}.app`),
    iconset: join(workDir, 'worca.iconset'),
    stamp: join(outDir, 'stamp.json'),
    binary: join(app, 'Contents', 'MacOS', 'Electron'),
  };
}

export function wantedStamp({ electronVersion, iconBytes }) {
  return { recipe: RECIPE, electronVersion, iconSha256: createHash('sha256').update(iconBytes).digest('hex') };
}

export function needsRebuild({ stampText, wanted, binaryExists }) {
  if (!binaryExists || stampText == null) return true;
  let stamp;
  try { stamp = JSON.parse(stampText); } catch { return true; }
  return !stamp || ['recipe', 'electronVersion', 'iconSha256'].some((k) => stamp[k] !== wanted[k]);
}

export function bundleCommands(paths, { iconPath }) {
  const plist = join(paths.tmpApp, 'Contents', 'Info.plist');
  return [
    { step: 'copy', command: 'ditto', args: [paths.stockApp, paths.tmpApp] },
    ...ICON_SIZES.map(({ name, px }) => ({ step: 'icon', command: 'sips', args: ['-z', String(px), String(px), iconPath, '--out', join(paths.iconset, name)] })),
    { step: 'icns', command: 'iconutil', args: ['-c', 'icns', paths.iconset, '-o', join(paths.tmpApp, 'Contents', 'Resources', ICNS)] },
    ...[['CFBundleName', NAME], ['CFBundleDisplayName', NAME], ['CFBundleIconFile', ICNS]].map(([key, value]) => (
      { step: 'plist', command: 'plutil', args: ['-replace', key, '-string', value, plist] })),
    { step: 'sign', command: 'codesign', args: ['--force', '--deep', '--sign', '-', paths.tmpApp] },
  ];
}

const defaultRun = (command, args) => spawnSync(command, args, { encoding: 'utf8', shell: false });
const defaultFs = { existsSync, readFileSync, writeFileSync, rmSync, mkdirSync, mkdtempSync, readdirSync, statSync, renameSync };

function failed(step, message) {
  return Object.assign(new Error(message), { code: 'DEV_BUNDLE_FAILED', step });
}
const errText = (err) => (err && err.message ? err.message : String(err));
const lastLine = (text) => String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).at(-1) || '';

function removeStaleWork(outDir, fs, now) {
  for (const name of fs.readdirSync(outDir)) {
    if (!name.startsWith('work-')) continue;
    const dir = join(outDir, name);
    try {
      if (now - fs.statSync(dir).mtimeMs > STALE_WORK_MS) fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
}

export function ensureDevBundle({ desktopDir, electronBinary, electronVersion, iconPath, run = defaultRun, fs = defaultFs, now = Date.now }) {
  const base = bundlePaths({ desktopDir, electronBinary });
  let paths = base;
  let iconBytes;
  try { iconBytes = fs.readFileSync(iconPath); } catch (err) { throw failed('stamp', errText(err)); }
  let stampText = null;
  try { stampText = fs.readFileSync(paths.stamp, 'utf8'); } catch { stampText = null; }
  const wanted = wantedStamp({ electronVersion, iconBytes });
  if (!needsRebuild({ stampText, wanted, binaryExists: fs.existsSync(paths.binary) })) return { binary: paths.binary, rebuilt: false };

  const removeWork = () => fs.rmSync(paths.workDir, { recursive: true, force: true });
  try {
    try {
      fs.mkdirSync(base.outDir, { recursive: true });
      removeStaleWork(base.outDir, fs, now());
      paths = bundlePaths({ desktopDir, electronBinary, workDir: fs.mkdtempSync(join(base.outDir, 'work-')) });
      fs.mkdirSync(paths.iconset, { recursive: true });
    } catch (err) {
      throw failed('copy', errText(err));
    }
    for (const { step, command, args } of bundleCommands(paths, { iconPath })) {
      const r = run(command, args) || {};
      if (r.error) throw failed(step, `${command} could not start: ${errText(r.error)}`);
      if (r.status !== 0) {
        const line = lastLine(r.stderr);
        throw failed(step, `${command} exited ${r.status ?? r.signal}${line ? `: ${line}` : ''}`);
      }
    }
    try {
      fs.rmSync(paths.stamp, { force: true });
      fs.rmSync(paths.app, { recursive: true, force: true });
      fs.renameSync(paths.tmpApp, paths.app);
      fs.writeFileSync(paths.stamp, `${JSON.stringify(wanted)}\n`);
    } catch (err) {
      throw failed('install', errText(err));
    }
  } catch (err) {
    try { removeWork(); } catch {}
    throw err;
  }
  try { removeWork(); } catch {}
  return { binary: paths.binary, rebuilt: true };
}

export function launchPlan({ platform, env, electronBinary, ensure }) {
  if (platform !== 'darwin' || (env && env.WORCA_DESKTOP_DEV_BUNDLE === '0')) return { binary: electronBinary, bundled: false, warning: null };
  try {
    const { binary } = ensure();
    return { binary, bundled: true, warning: null };
  } catch (err) {
    const step = (err && err.step) || 'setup';
    return {
      binary: electronBinary,
      bundled: false,
      warning: `worca desktop: could not build the dev Worca.app (${step}): ${errText(err)}. Launching the stock Electron.app; the menu bar will say "Electron".`,
    };
  }
}
