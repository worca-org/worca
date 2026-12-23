// ui/server/comments.mjs — the comments on a run's diff. The routes of a run and of a workspace's run answer alike.
import { readRunArtifactText } from '../../src/core/runs/artifact-index.mjs';
import { lookupPipelineRow } from '../../src/core/runs/run-rows.mjs';
import { DIFF_PATCH_FILE } from '../../src/core/results.mjs';
import { protectedSectionKeys } from '../../src/core/diff-anchor.mjs';
import {
  addDiffComment, addDiffCommentReply, listDiffComments, getDiffComment, setDiffCommentResolved, deleteDiffComment, DiffCommentError, DC_ID_RE,
} from '../../src/core/diff-comments.mjs';
import { actorOf } from '../../src/core/identity.mjs';
import { badRequest, sendError } from '../routes/http.mjs';

export function createComments(ctx) {
const commentIdParam = (res, value) => {
  if (typeof value !== 'string' || !DC_ID_RE.test(value)) {
    res.status(400).json({ error: 'invalid comment id' });
    return null;
  }
  return value;
};
const commentsFail = (res, err) => sendError(res, err);

/** The run row for a store key + id, or null after answering 404. */
function commentRun(res, storeKey, id) {
  const row = lookupPipelineRow(storeKey, id);
  if (!row) { res.status(404).json({ error: 'pipeline not found' }); return null; }
  return row;
}

async function commentsList(res, storeKey, id) {
  try {
    const row = commentRun(res, storeKey, id);
    if (!row) return;
    // The UI needs to know whether the '+' affordance may appear at all; a run
    // whose patch is gone (archived, or never captured) can only read and delete.
    const patchText = await readRunArtifactText(storeKey, row.id, DIFF_PATCH_FILE);
    res.json({
      comments: listDiffComments(storeKey, row.id),
      patchAvailable: !!patchText,
      // Section keys the protected-path floor will refuse whatever the line, so the
      // browser can drop the '+' up front instead of surfacing a 400 on submit. The
      // preset itself never leaves the server.
      protectedPaths: protectedSectionKeys(patchText),
    });
  } catch (err) { commentsFail(res, err); }
}

async function commentsCreate(req, res, storeKey, id) {
  try {
    const row = commentRun(res, storeKey, id);
    if (!row) return;
    const body = req.body || {};
    const patchText = await readRunArtifactText(storeKey, row.id, DIFF_PATCH_FILE);
    // `!patchText` covers BOTH null (absent/unreadable) and '' (present but empty):
    // addDiffComment refuses the empty string too, and it must surface as 409, not
    // as the 400 an anchor failure would get.
    if (!patchText) {
      // 409, not 400: the request is well-formed, the RUN is no longer commentable.
      return res.status(409).json({ error: 'this run has no stored diff, so comments cannot be created on it' });
    }
    const comment = addDiffComment({
      storeKey, pipelineId: row.id, patchText,
      project: body.project ?? null, path: body.path, side: body.side, line: body.line,
      body: body.body, author: 'user', authorName: actorOf(req),
    });
    res.status(201).json({ comment });
  } catch (err) {
    if (err instanceof DiffCommentError) return badRequest(res, err.message);
    commentsFail(res, err);
  }
}

/** A comment reached through a run URL must BELONG to that run — never id alone. */
function commentOfRun(res, storeKey, id, cid) {
  const row = commentRun(res, storeKey, id);
  if (!row) return null;
  const comment = getDiffComment(cid);
  if (!comment || comment.storeKey !== storeKey || comment.pipelineId !== row.id) {
    res.status(404).json({ error: 'comment not found' });
    return null;
  }
  return comment;
}

function commentsPatch(req, res, storeKey, id, cid) {
  try {
    // Existence BEFORE shape: an unknown run must 404 on every verb, including a
    // PATCH whose body happens to be malformed.
    if (!commentOfRun(res, storeKey, id, cid)) return;
    const raw = (req.body || {}).resolved;
    if (typeof raw !== 'boolean') return badRequest(res, 'resolved must be a boolean');
    res.json({ comment: setDiffCommentResolved(cid, raw) });
  } catch (err) {
    // A reply id: the store refuses (D2) and the browser shows the reason inline.
    if (err instanceof DiffCommentError) return badRequest(res, err.message);
    commentsFail(res, err);
  }
}

/** Reply inside a thread. The parent must belong to THIS run (commentOfRun); the
 *  store enforces one level, the body cap and the author. No patch gate: a reply
 *  anchors to nothing new, so there is no anchor to re-resolve and no patch to read
 *  it from. (Not an archived-run affordance — archiving deletes a run's comments,
 *  src/core/pipeline-delete.mjs.) */
function commentsReply(req, res, storeKey, id, cid) {
  try {
    if (!commentOfRun(res, storeKey, id, cid)) return;
    const comment = addDiffCommentReply({ parentId: cid, body: (req.body || {}).body, author: 'user', authorName: actorOf(req) });
    res.status(201).json({ comment });
  } catch (err) {
    if (err instanceof DiffCommentError) return badRequest(res, err.message);
    commentsFail(res, err);
  }
}

function commentsDelete(res, storeKey, id, cid) {
  try {
    if (!commentOfRun(res, storeKey, id, cid)) return;
    deleteDiffComment(cid);
    res.json({ ok: true });
  } catch (err) { commentsFail(res, err); }
}

return { commentIdParam, commentsFail, commentsList, commentsCreate, commentsPatch, commentsReply, commentsDelete };
}
