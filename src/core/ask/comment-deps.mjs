import {
  addDiffComment, addDiffCommentReply, listDiffComments, getDiffComment, setDiffCommentResolved, deleteDiffComment,
} from '../diff-comments.mjs';
import { hunkContext } from '../diff-anchor.mjs';

export const COMMENT_CONTEXT_RADIUS = 3;

export function defaultCommentDeps() {
  return {
    comments: {
      list: (storeKey, pipelineId, { status = 'all', path = null, patchText = null, keep = null } = {}) => {
        const rows = listDiffComments(storeKey, pipelineId, { status, path });
        const kept = typeof keep === 'function' ? rows.filter(keep) : rows;
        return kept.map((c) => ((patchText == null || c.parentId) ? c : {
          ...c,
          context: hunkContext(patchText, { project: c.projectKey, path: c.path, side: c.side, line: c.line },
            COMMENT_CONTEXT_RADIUS),
        }));
      },
      add: (input) => addDiffComment({ ...input, author: 'ask' }),
      reply: (input) => addDiffCommentReply({ ...input, author: 'ask' }),
      get: (id) => getDiffComment(id),
      setResolved: (id, resolved) => setDiffCommentResolved(id, resolved),
      remove: (id) => deleteDiffComment(id),
    },
  };
}
