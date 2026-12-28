import { join, dirname } from 'node:path';

export const NPM_CLAUDE_EXE_SEGMENTS = Object.freeze(['node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe']);

const seg = (path) => Object.freeze(path.split('/'));

export const CLAUDE_CLI = Object.freeze({
  id: 'claude', label: 'Claude Code', envVar: 'WORCA_CLAUDE_BIN',
  candidates: Object.freeze([NPM_CLAUDE_EXE_SEGMENTS]),
  allowNode: false,
  placeholderHint: (p) => `Worca would run the package's native binary instead, but ${p} is still npm's placeholder; ` +
    `the package's postinstall did not run (--ignore-scripts / --omit=optional). Run: node ${join(dirname(dirname(p)), 'install.cjs')}, ` +
    'or reinstall Claude Code without those flags.',
  noNativeHint: 'Install the native Windows build (irm https://claude.ai/install.ps1 | iex), or set WORCA_CLAUDE_BIN to the full path of claude.exe.',
});

export const COPILOT_CLI = Object.freeze({
  id: 'copilot', label: 'GitHub Copilot CLI', envVar: 'WORCA_COPILOT_BIN', install: 'install the GitHub Copilot CLI (npm i -g @github/copilot)',
  candidates: Object.freeze([
    seg('node_modules/@github/copilot/node_modules/@github/copilot-win32-{arch}/copilot.exe'),
    seg('node_modules/@github/copilot-win32-{arch}/copilot.exe'),
  ]),
  allowNode: true,
  // Why: VS Code's Copilot Chat puts a `copilot` launcher on PATH that Worca cannot drive.
  lastResortDirs: Object.freeze(['copilot-shim']),
});

export const CODEX_CLI = Object.freeze({
  id: 'codex', label: 'Codex CLI', envVar: 'WORCA_CODEX_BIN', install: 'install codex',
  candidates: Object.freeze([
    seg('node_modules/@openai/codex/node_modules/@openai/codex-win32-{arch}/vendor/{triple}/codex/codex.exe'),
    seg('node_modules/@openai/codex-win32-{arch}/vendor/{triple}/codex/codex.exe'),
    seg('node_modules/@openai/codex/vendor/{triple}/codex/codex.exe'),
  ]),
  allowNode: true,
});

export const OPENCODE_CLI = Object.freeze({
  id: 'opencode', label: 'OpenCode', envVar: 'WORCA_OPENCODE_BIN', install: 'install OpenCode (opencode.ai)',
  candidates: Object.freeze([
    seg('node_modules/opencode-ai/node_modules/opencode-windows-{arch}/bin/opencode.exe'),
    seg('node_modules/opencode-windows-{arch}/bin/opencode.exe'),
    seg('node_modules/@opencode/cli/node_modules/@opencode/cli-windows-{arch}/bin/opencode.exe'),
    seg('node_modules/@opencode/cli-windows-{arch}/bin/opencode.exe'),
  ]),
  allowNode: true,
});

export const GEMINI_CLI = Object.freeze({ id: 'gemini', label: 'Antigravity (AGY)', envVar: 'WORCA_AGY_BIN', install: 'install Antigravity CLI (`agy`)', candidates: Object.freeze([]), allowNode: true });
export const agyBinOf = (env = process.env) => env?.WORCA_AGY_BIN || env?.WORCA_GEMINI_BIN || 'agy';
export const isRetiredGeminiBin = (bin) => /^gemini(?:\.(?:cmd|exe|js|mjs))?$/i.test(String(bin || '').split(/[\\/]/).pop());
export const RETIRED_GEMINI_HINT = 'it names Gemini CLI, which the gemini engine no longer runs: install Antigravity CLI (`agy`) and point WORCA_AGY_BIN at it, or unset WORCA_GEMINI_BIN';
export const QWEN_CLI = Object.freeze({ id: 'qwen', label: 'Qwen Code', envVar: 'WORCA_QWEN_BIN', install: 'install Qwen Code (npm i -g @qwen-code/qwen-code)', candidates: Object.freeze([]), allowNode: true });
export const GOOSE_CLI = Object.freeze({ id: 'goose', label: 'Goose CLI', envVar: 'WORCA_GOOSE_BIN', install: 'install the Goose CLI (brew install block-goose-cli)', candidates: Object.freeze([]), allowNode: true });
export const CURSOR_CLI = Object.freeze({ id: 'cursor', label: 'Cursor CLI', envVar: 'WORCA_CURSOR_BIN', install: 'install the Cursor CLI (cursor-agent)', candidates: Object.freeze([]), allowNode: true });

export const ENGINE_CLIS = Object.freeze({
  claude: CLAUDE_CLI, codex: CODEX_CLI, copilot: COPILOT_CLI, cursor: CURSOR_CLI,
  gemini: GEMINI_CLI, qwen: QWEN_CLI, goose: GOOSE_CLI, opencode: OPENCODE_CLI,
});
