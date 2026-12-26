import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isSignInEnvKey } from './engines/claude-sign-in.mjs';

export function userClaudeSignIn({ env = process.env, home, read = (p) => readFileSync(p, 'utf8') } = {}) {
  try {
    const dir = typeof env?.CLAUDE_CONFIG_DIR === 'string' && env.CLAUDE_CONFIG_DIR.trim()
      ? env.CLAUDE_CONFIG_DIR.trim() : join(home ?? homedir(), '.claude');
    let raw;
    try { raw = String(read(join(dir, 'settings.json'))); } catch (err) {
      return !(err && (err.code === 'ENOENT' || err.code === 'ENOTDIR'));
    }
    const text = raw.charCodeAt(0) === 0xFEFF ? raw.slice(1) : raw;
    if (!text.trim()) return false;
    let s;
    try { s = JSON.parse(text); } catch { return true; }
    if (!s || typeof s !== 'object' || Array.isArray(s)) return false;
    for (const key of ['apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport']) if (typeof s[key] === 'string' && s[key] !== '') return true;
    const e = s.env;
    return !!e && typeof e === 'object' && !Array.isArray(e) && Object.keys(e).some(isSignInEnvKey);
  } catch { return false; }
}
