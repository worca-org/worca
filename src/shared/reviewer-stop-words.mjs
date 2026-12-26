export const REVIEWER_STOP_WORDS = 'Stopped by the reviewer';

// Why: The reason is a model's text: a page must set it as text, as markup it could add its own elements.
export function reviewReasonText(reason) {
  return typeof reason === 'string' ? reason.replace(/[.\s]+$/, '') : '';
}

export const REVIEW_REASON_SHOWN_MAX = 500;

export function reviewReasonShown(reason, { max = REVIEW_REASON_SHOWN_MAX } = {}) {
  const text = reviewReasonText(reason);
  return text.length > max ? `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…` : text;
}

export function endSentence(text) {
  if (!text || text.endsWith('…')) return text;
  return `${text}.`;
}

export function reviewReasonSentence(reason, { max } = {}) {
  return endSentence(reviewReasonShown(reason, { max }));
}

export function reviewerStopSentence(reason, { max = REVIEW_REASON_SHOWN_MAX } = {}) {
  return `${REVIEWER_STOP_WORDS}: ${reviewReasonSentence(reason, { max })}`;
}

export function reviewReasonLine(reason) {
  return typeof reason === 'string' ? reviewReasonText(reason.replace(/\s+/g, ' ').trim()) : '';
}
