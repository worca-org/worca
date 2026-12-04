// src/core/run-sequence-pr.mjs — the body of a run sequence's one pull request (plan 04 C11, README S18, D15), 04-4.
// Pure: the caller reads each finished run's summary (its last implementation review) and hands it in.

/** A summary is cut to this many characters, as the feature's one PR cuts each slice's. */
const SUMMARY_MAX = 600;

/**
 * "This pull request holds the {n} runs of “{title}”, each built on the one before." then a section per member: its
 * summary when it finished, "Skipped." when it was skipped.
 * @param {{ title: string, members: Array<{ position: number, title: string, state: string }> }} view  a SequenceView
 * @param {Record<number, string>} [summaries]  by position
 * @returns {string}
 */
export function sequencePrBody(view, summaries = {}) {
  const members = [...(view.members || [])].sort((a, b) => a.position - b.position);
  const parts = [`This pull request holds the ${members.length} runs of “${view.title}”, each built on the one before.`];
  for (const m of members) {
    parts.push(`## ${m.position}. ${m.title}`);
    const text = m.state === 'skipped' ? 'Skipped.' : String((summaries && summaries[m.position]) || '').trim().slice(0, SUMMARY_MAX);
    if (text) parts.push(text);
  }
  return parts.join('\n\n');
}
