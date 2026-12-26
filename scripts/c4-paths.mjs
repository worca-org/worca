import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export function c4Roots(ctx = {}) {
  const members = ctx.workspace && Array.isArray(ctx.workspace.members) ? ctx.workspace.members.filter((m) => m && m.key) : [];
  const nameOf = (key) => (members.find((m) => m.key === key) || {}).name || key;
  if (Array.isArray(ctx.repos) && ctx.repos.length) return ctx.repos.filter((r) => r && r.dir).map((r) => ({ key: r.key, name: nameOf(r.key), dir: r.dir }));
  const withDir = members.filter((m) => m.dir);
  if (withDir.length) return withDir.map((m) => ({ key: m.key, name: m.name || m.key, dir: m.dir }));
  const dir = ctx.cwd || process.cwd();
  const key = basename(ctx.projectDir || dir);
  return [{ key, name: key, dir }];
}

export function toPosixRel(root, file) {
  return relative(root, file).split(sep).join('/');
}

export function resolveC4Path(env, ctx = {}) {
  const p = typeof env?.path === 'string' ? env.path.trim() : '';
  if (!p) return null;
  if (isAbsolute(p)) return p;
  const roots = c4Roots(ctx);
  const root = (env.project && roots.find((r) => r.key === env.project)) || roots[0];
  return join(root.dir, ...p.split('/'));
}

export function c4CheckCommand() {
  const cli = fileURLToPath(new URL('./c4-check-cli.mjs', import.meta.url));
  return `"${process.execPath}" "${cli}" <FILE>`;
}
