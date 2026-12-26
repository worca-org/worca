import { spawn } from 'node:child_process';

const PROMPTS = Object.freeze({
  project: 'Select a project folder',
  export: 'Select the project folder to export into',
  plugin: 'Select the plugin folder',
  repos: 'Select repositories or a folder of repositories',
});
// Why: A closed set: the title goes into a script command line, where a caller's text could run as code.
const promptFor = (purpose) => PROMPTS[purpose] || PROMPTS.project;
const DIALOG_TIMEOUT_MS = 5 * 60 * 1000;

function defaultRun(cmd, args, { timeout = DIALOG_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ ok: false, stdout: '', stderr: err.message, code: -1, timedOut: false });
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      done({ ok: false, stdout, stderr: 'dialog timed out', code: -1, timedOut: true });
    }, timeout);
    child.stdout?.on('data', (b) => (stdout += b.toString()));
    child.stderr?.on('data', (b) => (stderr += b.toString()));
    child.on('error', (err) => done({ ok: false, stdout, stderr: stderr || err.message, code: -1, timedOut: false }));
    child.on('close', (code) => done({ ok: code === 0, stdout, stderr, code: code ?? -1, timedOut: false }));
  });
}

const _ov = { runner: null, platform: null, env: null };
let _inFlight = false;

export const _testing = {
  set({ runner = _ov.runner, platform = _ov.platform, env = _ov.env } = {}) {
    _ov.runner = runner;
    _ov.platform = platform;
    _ov.env = env;
  },
  reset() {
    _ov.runner = null;
    _ov.platform = null;
    _ov.env = null;
    _inFlight = false;
  },
};

export async function pickFolderNative({ purpose, multiple = false } = {}) {
  if (_inFlight) return { status: 'busy' };
  _inFlight = true;
  try {
    const platform = _ov.platform || process.platform;
    const env = _ov.env || process.env;
    const run = _ov.runner || defaultRun;
    const prompt = promptFor(purpose);
    const multi = multiple === true;
    if ((env.WORCA_NO_NATIVE_DIALOG || '') === '1') return { status: 'unsupported' };
    let r = { status: 'unsupported' };
    if (platform === 'darwin') r = purpose === 'repos' ? await pickMacRepos(run, prompt) : await pickMac(run, prompt, multi);
    else if (platform === 'win32') r = await pickWindows(run, prompt);
    else if (platform === 'linux') r = await pickLinux(run, env, prompt, multi);
    if (r.status !== 'picked') return r;
    return multi ? { status: 'picked', path: r.paths[0], paths: r.paths } : { status: 'picked', path: r.paths[0] };
  } finally {
    _inFlight = false;
  }
}

function parsePicked(stdoutRaw) {
  const paths = [];
  for (const line of String(stdoutRaw || '').split(/\r?\n/)) {
    const raw = line.trim();
    if (!raw) continue;
    const path = raw === '/' ? raw : raw.replace(/\/+$/, '');
    if (!paths.includes(path)) paths.push(path);
  }
  return paths.length ? { status: 'picked', paths } : { status: 'canceled' };
}

async function pickMac(run, prompt, multiple) {
  const pick = multiple
    ? [
        '-e', `set picked to (choose folder with prompt "${prompt}" with multiple selections allowed)`,
        '-e', 'set out to ""',
        '-e', 'repeat with f in picked',
        '-e', 'set out to out & (POSIX path of f) & linefeed',
        '-e', 'end repeat',
        '-e', 'return out',
      ]
    : ['-e', `POSIX path of (choose folder with prompt "${prompt}")`];
  const r = await run('osascript', ['-e', 'tell application "System Events" to activate', ...pick]);
  if (r.ok) return parsePicked(r.stdout);
  if (/-128|User cancell?ed/i.test(r.stderr || '')) return { status: 'canceled' };
  return { status: 'unsupported' };
}

const MAC_REPOS_JXA = [
  "ObjC.import('AppKit');",
  "Application('System Events').activate();",
  'const app = $.NSApplication.sharedApplication;',
  'app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);',
  'app.activateIgnoringOtherApps(true);',
  'const panel = $.NSOpenPanel.openPanel;',
  'panel.setCanChooseFiles(true);',
  'panel.setCanChooseDirectories(true);',
  'panel.setAllowsMultipleSelection(true);',
  'panel.setCanCreateDirectories(false);',
  "panel.setAllowedFileTypes($(['code-workspace']));",
  "panel.setMessage($('Select repositories, folders of repositories or a .code-workspace file'));",
  // Why: osascript hands NSInteger constants over as strings: with `===` every pick would read as a cancel.
  "panel.runModal == $.NSModalResponseOK ? ObjC.unwrap(panel.URLs).map((u) => u.path.js).join('\\n') : '';",
].join('\n');

async function pickMacRepos(run, prompt) {
  const r = await run('osascript', ['-l', 'JavaScript', '-e', MAC_REPOS_JXA]);
  if (r.ok) return parsePicked(r.stdout);
  if (/-128|User cancell?ed/i.test(r.stderr || '')) return { status: 'canceled' };
  if (r.timedOut) return { status: 'unsupported' };
  return pickMac(run, prompt, true);
}

async function pickWindows(run, prompt) {
  const script =
    'Add-Type -AssemblyName System.Windows.Forms | Out-Null; ' +
    '$o = New-Object System.Windows.Forms.Form; $o.TopMost = $true; $o.ShowInTaskbar = $false; ' +
    "$o.FormBorderStyle = 'None'; $o.Opacity = 0; $o.StartPosition = 'CenterScreen'; " +
    '$o.Size = New-Object System.Drawing.Size(1, 1); $o.Show(); ' +
    // Why: Windows opens a dialog without an owner behind the browser; the owner must be shown, not only TopMost.
    '$d = New-Object System.Windows.Forms.FolderBrowserDialog; ' +
    `$d.Description = '${prompt}'; $d.ShowNewFolderButton = $true; ` +
    "if ($d.ShowDialog($o) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.WriteLine($d.SelectedPath) }";
  const r = await run('powershell.exe', ['-NoProfile', '-STA', '-Command', script]);
  if (!r.ok) return { status: 'unsupported' };
  const path = r.stdout.trim();
  return path ? { status: 'picked', paths: [path] } : { status: 'canceled' };
}

async function pickLinux(run, env, prompt, multiple) {
  if (!env.DISPLAY && !env.WAYLAND_DISPLAY) return { status: 'unsupported' };
  const zenArgs = ['--file-selection', '--directory', `--title=${prompt}`];
  if (multiple) zenArgs.push('--multiple', '--separator=\n');
  const zen = await run('zenity', zenArgs);
  if (zen.ok) return parsePicked(zen.stdout);
  if (zen.code === 1 && !zen.timedOut) return { status: 'canceled' };
  const kd = await run('kdialog', ['--title', prompt, '--getexistingdirectory', env.HOME || '/']);
  if (kd.ok) return parsePicked(kd.stdout);
  if (kd.code === 1 && !kd.timedOut) return { status: 'canceled' };
  return { status: 'unsupported' };
}

const APP_PROMPTS = Object.freeze({ editor: 'Select your editor or IDE', terminal: 'Select your terminal app' });

export async function pickAppNative({ kind } = {}) {
  if (_inFlight) return { status: 'busy' };
  _inFlight = true;
  try {
    const platform = _ov.platform || process.platform;
    const env = _ov.env || process.env;
    const run = _ov.runner || defaultRun;
    const prompt = APP_PROMPTS[kind] || APP_PROMPTS.editor;
    if ((env.WORCA_NO_NATIVE_DIALOG || '') === '1') return { status: 'unsupported' };
    let r = { status: 'unsupported' };
    if (platform === 'darwin') {
      const out = await run('osascript', ['-e', 'tell application "System Events" to activate',
        '-e', `POSIX path of (choose application with prompt "${prompt}" as alias)`]);
      if (out.ok) r = parsePicked(out.stdout);
      else r = /-128|User cancell?ed/i.test(out.stderr || '') ? { status: 'canceled' } : { status: 'unsupported' };
    } else if (platform === 'win32') {
      const script =
        'Add-Type -AssemblyName System.Windows.Forms | Out-Null; ' +
        '$o = New-Object System.Windows.Forms.Form; $o.TopMost = $true; $o.ShowInTaskbar = $false; ' +
        "$o.FormBorderStyle = 'None'; $o.Opacity = 0; $o.StartPosition = 'CenterScreen'; " +
        '$o.Size = New-Object System.Drawing.Size(1, 1); $o.Show(); ' +
        '$d = New-Object System.Windows.Forms.OpenFileDialog; ' +
        `$d.Title = '${prompt}'; $d.Filter = 'Programs (*.exe;*.cmd;*.bat)|*.exe;*.cmd;*.bat|All files (*.*)|*.*'; ` +
        '$d.InitialDirectory = $env:ProgramFiles; ' +
        "if ($d.ShowDialog($o) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.WriteLine($d.FileName) }";
      const out = await run('powershell.exe', ['-NoProfile', '-STA', '-Command', script]);
      if (!out.ok) r = { status: 'unsupported' };
      else { const p = out.stdout.trim(); r = p ? { status: 'picked', paths: [p] } : { status: 'canceled' }; }
    } else if (platform === 'linux') {
      if (!env.DISPLAY && !env.WAYLAND_DISPLAY) r = { status: 'unsupported' };
      else {
        const zen = await run('zenity', ['--file-selection', `--title=${prompt}`, '--filename=/usr/bin/']);
        if (zen.ok) r = parsePicked(zen.stdout);
        else if (zen.code === 1 && !zen.timedOut) r = { status: 'canceled' };
        else {
          const kd = await run('kdialog', ['--title', prompt, '--getopenfilename', '/usr/bin']);
          if (kd.ok) r = parsePicked(kd.stdout);
          else r = kd.code === 1 && !kd.timedOut ? { status: 'canceled' } : { status: 'unsupported' };
        }
      }
    }
    return r.status === 'picked' ? { status: 'picked', path: r.paths[0] } : r;
  } finally {
    _inFlight = false;
  }
}

export function nativeDialogAvailable({ platform = _ov.platform || process.platform, env = _ov.env || process.env } = {}) {
  if ((env.WORCA_NO_NATIVE_DIALOG || '') === '1') return false;
  if (platform === 'darwin' || platform === 'win32') return true;
  return platform === 'linux' && !!(env.DISPLAY || env.WAYLAND_DISPLAY);
}
