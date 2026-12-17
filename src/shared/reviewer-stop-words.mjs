// src/shared/reviewer-stop-words.mjs — the one sentence for a run the reviewer stopped, shared by the run page, the Runs
// list, the run sequences, the chat's event and the chat's stop card. Pure. The reason is a model's text: callers set the result with
// textContent, title or as plain prompt text, never as markup.

export const REVIEWER_STOP_WORDS = 'Stopped by the reviewer';

/** The reviewer's reason without its own closing full stops and spaces; '' for a non-string. */
export function reviewReasonText(reason) {
  return typeof reason === 'string' ? reason.replace(/[.\s]+$/, '') : '';
}

/** "Stopped by the reviewer: {reason}." The reason is cut to `max` characters with "…" when it is longer. */
export function reviewerStopSentence(reason, { max = Infinity } = {}) {
  const text = reviewReasonText(reason);
  const cut = text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text;
  return `${REVIEWER_STOP_WORDS}: ${cut}.`;
}

/** The reason as one line (every whitespace run one space), then as reviewReasonText; '' for a non-string. */
export function reviewReasonLine(reason) {
  return typeof reason === 'string' ? reviewReasonText(reason.replace(/\s+/g, ' ').trim()) : '';
}
