import { LINE_BREAK } from './text.mjs';

const MAX_LINES = 2;
const MAX_CHARACTERS = 200;

const READ_BY_A_PROGRAM = [
  /^#!/,
  /^<!--\s*worca[:-]/,
  /^\/\*\s*[#@]__PURE__\s*\*\/$/,
];

const LICENCE = /^(?:\/\/|\/\*+!?|<!--)\s*(?:@license\b|SPDX-License-Identifier:)/;

const NAMES_LIKE_CODES = /\b(?:(?:AES|CSS|ES|ISO|MD|RFC|SHA|TLS|UTF|WIN)-?\d+|C[01]|EC2|F\d{1,2}|H[1-6]|IPv?[46]|MV3|S3|V8|X11)\b/gi;

const CITATIONS = [
  /§/,
  /#\d{2,}/,
  /\b(?:plan|slice|finding|issue|task|step)\s*#?\d/,
  /\b[A-Z]{1,3}-?\d{1,3}(?:\.\d+)?\b(?!-)/,
  /\b20\d\d-\d\d/,
  /\.(?:mjs|cjs|js|css|html):\d/,
];

export function wordsOf(text) {
  return text.split(LINE_BREAK)
    .map((line) => line.replace(/^\s*(?:\/\/+|\/\*+|<!--|\*(?!\/))?\s*/, '').replace(/\s*(?:\*+\/|-->)?\s*$/, ''))
    .filter(Boolean)
    .join(' ');
}

const cites = (words) => CITATIONS.some((citation) => citation.test(words.replace(NAMES_LIKE_CODES, '')));
const startsFromCommandLine = (source) => source.startsWith('#!') || /\bprocess\.argv\b/.test(source);

function labelledWords(text) {
  const isDocBlock = text.startsWith('/**');
  const [, label = null, words = ''] = (!isDocBlock && /^(Why|Usage): (.+)$/.exec(wordsOf(text))) || [];
  return { label, words };
}

export const labelOf = (text) => labelledWords(text).label;

export function refusalOf(text, source) {
  if (LICENCE.test(text) || READ_BY_A_PROGRAM.some((pattern) => pattern.test(text))) return null;
  const { label, words } = labelledWords(text);
  if (!label) return 'only "Why: " and "Usage: " may start a comment';
  if (text.split(LINE_BREAK).length > MAX_LINES) return `longer than ${MAX_LINES} lines`;
  if (label === 'Usage') return startsFromCommandLine(source) ? null : 'this file is not started from the command line';
  if (words.length > MAX_CHARACTERS) return `longer than ${MAX_CHARACTERS} characters`;
  if (cites(words)) return 'cites a plan, an issue, a date or a line number';
  return null;
}
