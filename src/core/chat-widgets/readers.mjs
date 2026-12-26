import { findPipelineRowById } from '../runs/run-rows.mjs';
import { resolveIndexedArtifactFileForRow } from '../runs/artifact-index.mjs';
import { getAttachment } from '../ask/store.mjs';
import { checkThreadProposal } from '../ask/proposal-check.mjs';
import { readRunSequence } from '../run-sequences.mjs';

export const RUN_ID_RE = /^[0-9a-f]{8}$/;
export const SEQ_ID_RE = /^seq_[0-9a-f]{12}$/;
const ATTACHMENT_ID_RE = /^att_[0-9a-f]{8}$/;

function reachableRun(id) {
  if (typeof id !== 'string' || !RUN_ID_RE.test(id)) return null;
  const row = findPipelineRowById(id);
  return row && !row.deleted_at && !row.is_test ? row : null;
}

export function widgetTargetReaders({ viewer = null } = {}) {
  return {
    run: (id) => !!reachableRun(id),
    async artifact(run, path) {
      const row = reachableRun(run);
      if (!row || typeof path !== 'string' || !path) return false;
      try {
        const hit = await resolveIndexedArtifactFileForRow(row, path);
        return !!hit && hit.rel === path;
      } catch { return false; }
    },
    attachment: (threadId, id) => typeof id === 'string' && ATTACHMENT_ID_RE.test(id) && !!getAttachment(threadId, id),
    sequence: (id) => typeof id === 'string' && SEQ_ID_RE.test(id) && readRunSequence(id) !== null,
    async proposal(threadId, tool, input) {
      const r = await checkThreadProposal({ threadId, tool, input, viewer, turn: null });
      return r.ok ? { ok: true } : { ok: false, errors: r.errors };
    },
  };
}
