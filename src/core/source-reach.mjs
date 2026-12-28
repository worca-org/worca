const SENTENCE_KINDS = new Set(['network', 'rate-limit', 'plugin']);
const NOT_COPY = /[\r\n]|\bat\s+\S+\s+\(|\b(?:file|node):|[A-Za-z]:\\|(?:^|[\s'"(=])\/[\w.-]+\/|^plugin "|^\w*Error\b|^Cannot read propert|is not (?:a function|defined)/;
const isSentence = (m) => typeof m === 'string' && !!m.trim() && m.length <= 300 && !NOT_COPY.test(m);
function limitWords(message) {
  const ms = Number((/exceeded (\d+)ms/.exec(String(message || '')) || [])[1]);
  if (!ms || ms === 60000) return 'a minute';
  const s = Math.max(1, Math.round(ms / 1000));
  return s === 1 ? '1 second' : `${s} seconds`;
}

export function reachReason(err, name) {
  const kind = err && err.kind;
  const message = err && err.message;
  const plugin = name ? `the ${name} plugin` : "the tracker's plugin";
  if (kind === 'auth') return 'the API token was refused';
  if (kind === 'timeout') return `it did not answer within ${limitWords(message)}`;
  if (kind === 'protocol') return `${plugin} gave an answer Worca could not read`;
  if (kind && !(SENTENCE_KINDS.has(kind) && isSentence(message))) return `${plugin} stopped unexpectedly`;
  return String(message || 'it did not answer').trim().replace(/\.+$/, '');
}
export const reachSentence = (name, err) => `Worca could not reach ${name || 'the tracker'}: ${reachReason(err, name)}.`;
