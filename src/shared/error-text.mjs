// src/shared/error-text.mjs — the one way to turn a thrown value into text, for the server and the
// browser alike. No imports, so any module can take it (src/core/ask/tools.mjs stays import-free and
// plugins never import it: they keep their own copies).

/** The error's message when it is a non-empty string, '' for null or undefined, else String(value). Never throws: a
 *  thrown value with no text form (`Object.create(null)`) must not break the answer that reports it. */
export function errText(err) {
  if (err == null) return '';
  if (typeof err.message === 'string' && err.message) return err.message;
  try { return String(err); } catch { return 'unknown error'; }
}

/** The first non-blank line of errText(err), trimmed and cut to `max` characters. */
export function firstLine(err, max) {
  const line = errText(err).split(/\r?\n/).find((l) => l.trim()) ?? '';
  return line.trim().slice(0, max);
}
