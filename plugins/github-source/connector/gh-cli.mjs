import { execFileSync } from 'node:child_process';

const spawnGh = () =>
  execFileSync('gh', ['auth', 'token'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] });

export function ghAuthToken(run = spawnGh) {
  let detail;
  try {
    const out = String(run() || '').trim();
    if (out) return out;
    detail = 'gh auth token printed nothing';
  } catch (e) {
    detail = String(e?.stderr || '').trim() || e?.message || String(e);
  }
  throw Object.assign(
    new Error(`no GitHub token configured and the gh CLI could not supply one: ${detail}`),
    { kind: 'auth' },
  );
}
