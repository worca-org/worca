// src/shared/ticket-files.mjs — the names of the files Worca generates from an imported ticket (its comments, its long
// description). Browser-safe, no imports: the server stores them and the New feature form names them, so both build the same
// name. A key is the tracker's own (SHOP-124, octo/shop#12); a path separator or a character a file system refuses becomes "-",
// so the name survives displayName whole. A Jira key has none of them and is unchanged.

/** The key as it may stand in a file name. */
export const ticketFileKey = (key) => String(key ?? '').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '-');

export const commentsFileName = (key) => `${ticketFileKey(key)} comments.md`;
export const descriptionFileName = (key) => `${ticketFileKey(key)} description.md`;
