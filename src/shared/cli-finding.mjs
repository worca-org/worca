import { engineLabel } from './engine-switch.mjs';
import { signInCommand } from './engine-setup.mjs';
import { dueTime } from './format.mjs';

export const FINDING_STATES = Object.freeze(['missing', 'cli', 'signin', 'network', 'shell']);
export const SHELL_COMMANDS = Object.freeze(['git', 'node', 'npm', 'gh']);

export const CLI_COMMANDS = Object.freeze({ claude: 'claude', copilot: 'copilot', codex: 'codex', opencode: 'opencode', gemini: 'agy', qwen: 'qwen', goose: 'goose', cursor: 'cursor-agent' });

const signInFix = ({ engine = 'claude' }, lead) => {
  const command = engine === 'claude' ? null : signInCommand(engine);
  if (engine === 'claude') return `${lead ? 'Install it, start it' : 'Start it'}, then type \`/login\`.`;
  return command ? `${lead ? 'Install it, then run' : 'Run'} \`${command}\`.` : `${lead ? 'Install it, start it' : 'Start it'} and sign in.`;
};

const RESTART_BIN = 'Correct the path, then restart Worca.';

const REASONS = {
  'not-found': {
    state: 'missing', word: 'Not found', tone: 'fail', title: ({ label }) => `${label} wasn't found`,
    cause: ({ command }) => `\`${command}\` isn't on the \`PATH\` Worca started with.`,
    fix: (f) => signInFix(f, true),
  },
  'var-no-file': {
    state: 'cli', word: "Can't run", tone: 'fail', title: ({ label }) => `${label} can't run`,
    cause: (f) => `\`${f.variable}\` leads to a file that doesn't exist.`,
    fix: () => RESTART_BIN,
  },
  'var-not-on-path': {
    state: 'cli', word: "Can't run", tone: 'fail', title: ({ label }) => `${label} can't run`,
    cause: (f) => `The command in \`${f.variable}\` isn't on the \`PATH\` Worca started with.`,
    fix: () => 'Correct it, then restart Worca.',
  },
  'var-wrong-program': {
    state: 'cli', word: "Can't run", tone: 'fail', title: ({ label }) => `${label} can't run`,
    cause: (f) => `\`${f.variable}\` leads to another program.`,
    fix: () => RESTART_BIN,
  },
  'wrong-program': {
    state: 'cli', word: "Can't run", tone: 'fail', title: ({ label }) => `${label} can't run`,
    cause: ({ command }) => `The \`${command}\` Worca found is another program.`,
    fix: ({ label }) => `Install ${label} again, then restart Worca.`,
  },
  'not-executable': {
    state: 'cli', word: "Can't run", tone: 'fail', title: ({ label }) => `${label} can't run`,
    cause: ({ command }) => `The \`${command}\` file Worca found can't be run.`,
    fix: ({ label }) => `Check its permissions, or install ${label} again.`,
  },
  'node-missing': {
    state: 'cli', word: "Can't run", tone: 'fail', title: ({ label }) => `${label} can't run`,
    cause: () => "It needs Node.js, which isn't on the `PATH` Worca started with.",
    fix: () => 'Start Worca from a terminal where `node` works.',
  },
  'other-side': {
    state: 'cli', word: "Can't run", tone: 'fail', commands: (f) => (f.variable ? null : 'install'), title: ({ label }) => `${label} can't run`,
    cause: (f) => {
      const lead = f.variable ? `\`${f.variable}\` leads to the ${f.worcaIn === 'windows' ? 'WSL' : 'Windows'} version, and` : `It's the ${f.worcaIn === 'windows' ? 'WSL' : 'Windows'} version, and`;
      return `${lead} Worca runs ${f.worcaIn === 'windows' ? 'on Windows' : 'in WSL'}.`;
    },
    fix: ({ label, worcaIn, variable }) => (variable ? 'Correct it, then restart Worca.' : worcaIn === 'windows' ? `Install ${label} on Windows.` : `Install ${label} inside WSL.`),
  },
  other: {
    state: 'cli', word: "Can't run", tone: 'fail', title: ({ label }) => `${label} can't run`,
    cause: (f) => (f.detail ? `It stopped with "\`${f.detail}\`".` : 'It stopped.'),
    fix: () => '',
  },
  address: {
    state: 'network', word: "Can't connect", tone: 'fail', title: ({ label }) => `${label} can't connect`,
    cause: (f) => `The address in \`${f.variable}\`${f.file ? ` (set in \`${f.file}\`)` : ''} didn't answer.`,
    fix: (f) => (f.file ? `Check your VPN. Wrong address: correct it in \`${f.file}\`, then Retry.` : 'Check your VPN. Wrong address: correct it, then restart Worca.'),
  },
  'signed-out': {
    state: 'signin', word: 'Not signed in', tone: 'need', title: ({ label }) => `${label} isn't signed in`,
    cause: ({ command }) => `\`${command}\` is installed, but not signed in.`,
    fix: (f) => signInFix(f, false),
  },
  'shell-file': {
    state: 'shell', word: null, tone: 'need', title: (f) => `${f.command} fails inside Claude Code`,
    cause: (f) => `\`${f.file}\` replaces \`${f.command}\` with a function that fails.`,
    fix: () => 'Fix or rename the function.',
  },
};

const COMMANDS = { missing: 'install', signin: 'signin' };
const noticeNotFoundFix = (command) => `Install it, or start Worca from a terminal where ${command} works.`;

export function findingText(finding, { label = 'Claude Code', command = 'claude', surface = 'page' } = {}) {
  if (!finding) return { state: null, word: 'Ready', tone: 'ok', title: '', cause: '', fix: '', restart: false, commands: null, hint: '' };
  const row = REASONS[finding.reason];
  if (!row) {
    return { state: 'cli', word: "Can't run", tone: 'fail', title: `${label} can't run`, cause: 'It stopped.', fix: '', restart: false, commands: null, hint: '' };
  }
  const ctx = { label, command, ...finding };
  const notFound = finding.reason === 'not-found';
  const fix = notFound && surface !== 'page' ? noticeNotFoundFix(command) : row.fix(ctx);
  return {
    state: row.state,
    word: row.word ?? `${finding.command} fails`,
    tone: row.tone,
    title: row.title(ctx),
    cause: row.cause(ctx),
    fix,
    restart: finding.fix === 'restart',
    commands: typeof row.commands === 'function' ? row.commands(ctx) : row.commands ?? COMMANDS[row.state] ?? null,
    hint: notFound && surface === 'page' ? `Already installed? Start Worca from a terminal where \`${command}\` works.` : '',
  };
}

const plain = (s) => String(s).replace(/`/g, '');

export function noticeLine(finding, opts) {
  const t = findingText(finding, opts);
  return plain(`${t.title}: ${t.cause}${t.fix ? ` ${t.fix}` : ''}`);
}

const SIDE_TEXTS = {
  wsl: { word: 'On the Windows drive', title: 'Projects are on the Windows drive', where: 'Worca runs in WSL', target: 'a WSL folder, such as `~/src`' },
  windows: { word: 'In WSL', title: 'Projects are in WSL', where: 'Worca runs on Windows', target: 'a Windows folder, such as `C:\\src`' },
};

const SIDE_NAMES_MAX = 3;

export function sideText({ worcaIn, projects } = {}) {
  const t = SIDE_TEXTS[worcaIn] ?? SIDE_TEXTS.wsl;
  const names = (projects || []).map(String);
  const one = names.length === 1;
  const many = names.length > SIDE_NAMES_MAX;
  const who = many ? `${names.length} projects` : one ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return {
    word: t.word,
    tone: 'need',
    title: t.title,
    cause: `${t.where}, where ${who} ${one ? 'opens' : 'open'} slower.`,
    fix: `Move ${one ? 'it' : 'them'} to ${t.target}.`,
  };
}

export function sideLine(facts) {
  if (!facts || !facts.worcaIn || !(facts.projects || []).length) return '';
  const t = sideText(facts);
  return plain(`${t.title}: ${t.cause} ${t.fix}`);
}

export function folderNote(otherSide) {
  if (otherSide === 'windows') return 'This folder is on the Windows drive. Worca runs in WSL, where it opens slower.';
  if (otherSide === 'wsl') return 'This folder is in WSL. Worca runs on Windows, where it opens slower.';
  return '';
}

export function findingTextFor(finding, { surface = 'page' } = {}) {
  if (!finding) return findingText(null);
  return findingText(finding, { label: engineLabel(finding.engine), command: CLI_COMMANDS[finding.engine] ?? finding.engine, surface });
}

export function recoveryText(finding, { until = null, now = Date.now() } = {}) {
  const t = findingTextFor(finding);
  if (finding?.reason === 'address' && new Date(until ?? NaN).getTime() > now) {
    const hint = finding.file
      ? `Wrong address? Correct it in \`${finding.file}\`, then Retry.`
      : 'Wrong address? Pause, correct it, then restart Worca.';
    return { title: t.title, cause: t.cause, fix: `Check your VPN. Worca retries by itself when it answers (until ${dueTime(until, now)}).`, hint };
  }
  return { title: t.title, cause: t.cause, fix: t.fix, hint: '' };
}

export function findingNote(finding) {
  const t = findingTextFor(finding);
  return [t.title, t.cause.replace(/\s+/g, ' '), t.fix].filter(Boolean).join('\n');
}

const NOTE_VERBS = ["can't run", "wasn't found", "can't connect", "isn't signed in"];
const NOTE_HEADS = new Set(Object.keys(CLI_COMMANDS).flatMap((e) => NOTE_VERBS.map((v) => `${engineLabel(e)} ${v}`)));

export function pauseNoteOf(text) {
  const shell = shellNoteOf(text);
  if (shell) return shell;
  const lines = String(text ?? '').split('\n');
  if (lines.length < 2 || lines.length > 3 || !NOTE_HEADS.has(lines[0]) || !lines[1].endsWith('.')) return null;
  return { before: lines[0], cause: lines[1], fix: lines[2] ?? '' };
}

export function pauseDetailLine(text) {
  const note = pauseNoteOf(text);
  if (!note) return String(text ?? '');
  const before = note.before.replace(/\.$/, '');
  return plain(`${before}. ${note.cause}${note.fix ? ` ${note.fix}` : ''}`);
}

export function chatLine(finding) {
  const t = findingTextFor(finding, { surface: 'notice' });
  return plain(`${t.title}. ${t.cause}${t.fix ? ` ${t.fix}` : ''}`);
}

const SHELL_FIX = 'Fix or rename the function, then Resume.';

export function shellNote(finding) {
  const t = findingText(finding);
  return `${t.cause}\n${SHELL_FIX}`;
}

export function shellNoteOf(text) {
  const lines = String(text ?? '').split('\n');
  if (lines.length < 3 || lines[lines.length - 1] !== SHELL_FIX) return null;
  const cause = lines[lines.length - 2];
  if (!/^`[^`]+` replaces `[^`]+` with a function that fails\.$/.test(cause)) return null;
  return { before: lines.slice(0, -2).join('\n'), cause, fix: SHELL_FIX };
}

export function findingSignature(finding) {
  if (!finding) return '';
  return `${finding.engine}:${finding.reason}:${finding.variable ?? ''}`;
}

export function worstFinding(rows, { runEngine, chatEngine } = {}) {
  const list = (rows || []).filter((r) => r && r.finding && (r.finding.state === 'cli' || r.finding.state === 'missing'));
  if (!list.length) return null;
  const rank = (r) => (r.finding.state === 'cli' ? 0 : 1) * 10 + (r.name === runEngine ? 0 : r.name === chatEngine ? 1 : 2);
  return list.reduce((best, r) => (rank(r) < rank(best) ? r : best));
}
