import { realpathSync, statSync, accessSync, constants } from 'node:fs';
import { delimiter, dirname, isAbsolute, join } from 'node:path';

const STICKY = 0o1000;
const OTHERS_WRITE = 0o022;

export function unsafePath(path, { uid, stat = statSync }) {
  if (!isAbsolute(path)) return `${path} is not an absolute path`;
  let p = path;
  for (;;) {
    const st = stat(p);
    if (st.uid !== 0 && st.uid !== uid) return `${p} belongs to user ${st.uid}`;
    if (st.mode & OTHERS_WRITE && !(p !== path && st.mode & STICKY)) return `${p} is writable for others`;
    const up = dirname(p);
    if (up === p) return null;
    p = up;
  }
}

const isExecutable = (p) => {
  try { accessSync(p, constants.X_OK); return statSync(p).isFile(); } catch { return false; }
};

export function toolsProblem({ chrome, env = process.env, uid = process.getuid(), execPath = process.execPath, stat = statSync, realpath = realpathSync, isExec = isExecutable } = {}) {
  const dirs = String(env.PATH ?? '').split(delimiter);
  const find = (name) => dirs.filter((d) => d && isAbsolute(d)).map((d) => join(d, name)).find((p) => isExec(p)) ?? null;
  const found = [execPath];
  for (const name of ['git', 'sudo']) {
    const p = find(name);
    if (!p) return `${name} was not found on PATH`;
    found.push(p);
  }
  if (chrome) found.push(chrome);
  try {
    for (const p of found) {
      const why = unsafePath(realpath(p), { uid, stat });
      if (why) return why;
    }
    for (const dir of dirs) {
      if (!dir || !isAbsolute(dir)) return 'PATH holds a relative folder';
      let near = dir;
      for (;;) {
        try { stat(near); break; } catch { near = dirname(near); }
      }
      const why = unsafePath(realpath(near), { uid, stat });
      if (why) return why;
    }
  } catch (e) { return String(e?.message ?? e).slice(0, 200); }
  return null;
}
