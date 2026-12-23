// src/shared/project-key.mjs
/** The shape of a project's store key, `<slug>-<sha1[:8]>`, lowercase (src/core/store.mjs projectKey() makes them).
 *  Checked before a lookup or a path join, so a key can never name a folder outside the store. It lives here, with no
 *  file code, so the database modules that import no `fs` can share it. The labels that cut the hex off a key to show
 *  the project's name follow another rule. */
export const PROJECT_KEY_RE = /^[a-z0-9][a-z0-9-]*-[0-9a-f]{8}$/;
