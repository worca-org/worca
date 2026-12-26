import { randomBytes } from 'node:crypto';

export const PREVIEW_TTL_MS = 43_200_000;
export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export function createPreviewGrants({ now = Date.now, ttlMs = PREVIEW_TTL_MS } = {}) {
  const grants = new Map();

  return {
    mint({ designId, owner }) {
      const t = now();
      for (const [token, g] of grants) if (t >= g.expiresAt) grants.delete(token);
      const token = randomBytes(32).toString('base64url');
      const expiresAt = t + ttlMs;
      grants.set(token, { designId, owner: owner ?? null, expiresAt });
      return { token, expiresAt };
    },
    check(token) {
      if (typeof token !== 'string' || !TOKEN_RE.test(token)) return null;
      const g = grants.get(token);
      if (!g) return null;
      if (now() >= g.expiresAt) { grants.delete(token); return null; }
      return { designId: g.designId, owner: g.owner, expiresAt: g.expiresAt };
    },
    revokeDesign(designId) {
      let n = 0;
      for (const [token, g] of grants) if (g.designId === designId) { grants.delete(token); n += 1; }
      return n;
    },
    size() {
      return grants.size;
    },
  };
}

export const previewGrants = createPreviewGrants();
