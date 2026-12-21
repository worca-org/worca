// src/core/mcp/api-defs.mjs
// The files the API bridge reads its definition from (plans/api-servers-plan.md): `<WORCA_HOME>/mcp-api/<digest>.json`,
// the canonical JSON of one `api` definition, named by its digest (defDigest). A definition holds no secret, so the
// file holds none either; the bridge gets the digest on its command line and refuses a file that does not match.
//
// A file, not an env variable: Windows caps a process's whole environment at 32,767 characters, and Codex hands all
// its servers one environment. A sibling of mcp/ rather than inside it: under agent isolation stdio servers run as the
// agent user, who may traverse worca's home (0711) but never read mcp/ (secrets.json); this folder alone joins the
// shared group, read-only, as plugin code does (plugin-store.mjs shareVersionDir).
//
// The files are a cache of the registry: every resolve and every Test writes the ones its catalog needs
// (ensureApiDefs), so a hand edit, a removed file or a new Worca home heals on the next use. Nothing deletes them.

import { chmodSync, chownSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { worcaHome } from '../projects.mjs';
import { agentIdentity } from '../agent-user.mjs';
import { canonicalJson, defDigest } from './definitions.mjs';

export const API_DEF_DIRNAME = 'mcp-api';
export const DIGEST_RE = /^[0-9a-f]{64}$/;

export function apiDefDir() { return join(worcaHome(), API_DEF_DIRNAME); }
/** The file of the definition with this digest, under `dir`. */
export const apiDefPath = (dir, digest) => join(dir, `${digest}.json`);

/** Give a path to the shared agent group, without group write: no-op without isolation or on Windows. */
function shareRead(p, id, mode) {
  if (!id || id.gid == null || process.platform === 'win32') return;
  try {
    chmodSync(p, mode);            // modes first: never a group-writable moment
    chownSync(p, -1, id.gid);
  } catch { /* the bridge reports what it cannot read */ }
}

/**
 * Write the definition file of every `api` entry in `catalog` that is missing or differs. Never throws: a failure is
 * logged once per call and the bridge reports the missing file when it starts.
 * @param {Array<{def: object}>} catalog
 * @param {{ dir?: string, id?: object|null }} [o]  test seams
 * @returns {string[]} the digests written
 */
export function ensureApiDefs(catalog, { dir = apiDefDir(), id = agentIdentity() } = {}) {
  const defs = (catalog ?? []).map((e) => e?.def).filter((d) => d && d.type === 'api');
  if (!defs.length) return [];
  const written = [];
  try {
    mkdirSync(dir, { recursive: true, mode: id ? 0o710 : 0o700 });
    shareRead(dir, id, 0o710);
    for (const def of defs) {
      const text = canonicalJson(def);
      const digest = defDigest(def);
      const file = apiDefPath(dir, digest);
      let current = null;
      try { current = readFileSync(file, 'utf8'); } catch { /* not there yet */ }
      if (current === text) continue;
      const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
      writeFileSync(tmp, text, { mode: id ? 0o640 : 0o600 });
      shareRead(tmp, id, 0o640);
      renameSync(tmp, file);
      written.push(digest);
    }
  } catch (err) {
    console.warn(`[worca] API server definition files could not be written in ${dir}: ${err.message}`);
  }
  return written;
}
