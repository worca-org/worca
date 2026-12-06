// src/core/ask/follows.mjs — what a chat follows (chat flow plan C10, D10, D13): one card beside the chat per run it
// holds a link to, and one per run sequence it started. A sequence's member is never a card of its own (its
// sequence's card shows it), so a link of origin `sequence` is never listed: that holds for a retried member's old
// link too, whose run is no member any more. The key never moves: a link with a card is keyed by the card (its link is
// written before the run has a pipeline id, and a resumed run takes the link over under a new live id), any other link
// by its pipeline id, a sequence by its id. Live ones come first, oldest first; then the newest ended ones.
// Pure: the route hands the links (listRunLinks), the sequences (sequencesOfThread) and the two probes in.

/** How many ended runs and sequences the column keeps, newest first. */
export const FOLLOWS_ENDED_KEPT = 3;
/** The most cards the column holds. */
export const FOLLOWS_MAX = 12;

/** A stored run status that means the run has ended (run-model's ENDED, which it does not export). */
const ENDED_STATUS = new Set(['done', 'stopped', 'error']);
/** A sequence that has ended (a stopped one waits on an answer). */
const ENDED_SEQUENCE = new Set(['done', 'canceled']);

const str = (v) => (typeof v === 'string' ? v : '');
const atMs = (iso) => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : 0;
};

/**
 * @param {{links?:object[], sequences?:object[], runOf?:(link:object)=>({title?:string, status?:string,
 *   project?:string|null}|null), isLive?:(q:{id:string|null, pipelineId:string|null})=>boolean}} input
 *   `links`: the chat's run links; `sequences`: the views of its sequences; `runOf(link)`: the run's stored row (its
 *   title, status and project's or workspace's name), null while it has none; `isLive`: the server's live probe.
 * @returns {Array<{key:string, kind:'run'|'sequence', run:string|null, liveId:string|null, sequence:string|null,
 *   title:string, project:string|null, origin:string, cardId:string|null, ended:boolean, at:string}>}
 */
export function followsOf({ links = [], sequences = [], runOf = () => null, isLive = () => false } = {}) {
  const out = [];
  for (const l of Array.isArray(links) ? links : []) {
    if (!l || typeof l !== 'object' || l.origin === 'sequence') continue;
    const cardId = str(l.cardId) || null;
    const run = str(l.pipelineId) || null;
    const liveId = str(l.runId) || null;
    const key = cardId ? `card:${cardId}` : `run:${run || liveId || ''}`;
    let row = null;
    try { row = runOf(l) || null; } catch { row = null; }
    const live = !!isLive({ id: liveId, pipelineId: run });
    // With a row, the run ended when it is not live and its stored status says so. With no row yet, the link's own
    // status decides; and a link with no row, no live run and no ended status is ended too: its run is gone.
    const ended = row ? !live && ENDED_STATUS.has(str(row.status)) : ENDED_STATUS.has(str(l.status)) || !live;
    out.push({ key, kind: 'run', run, liveId, sequence: null, title: str(row && row.title) || 'Run',
      project: (row && str(row.project)) || null, origin: str(l.origin) || 'track', cardId, ended, at: str(l.createdAt) });
  }
  for (const v of Array.isArray(sequences) ? sequences : []) {
    if (!v || typeof v !== 'object' || !str(v.id)) continue;
    out.push({ key: `seq:${v.id}`, kind: 'sequence', run: null, liveId: null, sequence: v.id, title: str(v.title),
      project: str(v.project) || null, origin: 'sequence', cardId: str(v.askCardId) || null,
      ended: ENDED_SEQUENCE.has(str(v.state)), at: str(v.createdAt) });
  }
  const byAt = (a, b) => atMs(a.at) - atMs(b.at) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  const going = out.filter((f) => !f.ended).sort(byAt);
  const ended = out.filter((f) => f.ended).sort((a, b) => byAt(b, a)).slice(0, FOLLOWS_ENDED_KEPT);
  return [...going, ...ended].slice(0, FOLLOWS_MAX);
}
