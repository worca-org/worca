import { chmodSync, chownSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { worcaHome } from '../projects.mjs';
import { agentIdentity } from '../agent-user.mjs';
import { canonicalJson, defDigest } from './definitions.mjs';

export const API_DEF_DIRNAME = 'mcp-api';
export const DIGEST_RE = /^[0-9a-f]{64}$/;

export function apiDefDir() { return join(worcaHome(), API_DEF_DIRNAME); }
export const apiDefPath = (dir, digest) => join(dir, `${digest}.json`);

function shareRead(p, id, mode) {
  if (!id || id.gid == null || process.platform === 'win32') return;
  try {
    chmodSync(p, mode);
    chownSync(p, -1, id.gid);
  } catch {}
}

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
      try { current = readFileSync(file, 'utf8'); } catch {}
      if (current === text) continue;
      const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
      writeFileSync(tmp, text, { mode: id ? 0o640 : 0o600, flag: 'wx' });
      shareRead(tmp, id, 0o640);
      renameSync(tmp, file);
      written.push(digest);
    }
  } catch (err) {
    console.warn(`[worca] API server definition files could not be written in ${dir}: ${err.message}`);
  }
  return written;
}
