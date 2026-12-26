import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

export default async function ({ outputs, params, ctx, log }) {
  const explicit = typeof params.ref === 'string' && params.ref.trim() ? params.ref.trim() : '';
  const stat = params.stat === true;
  const repos = Array.isArray(ctx.repos) && ctx.repos.length ? ctx.repos : null;
  if (!repos && ctx.workMode && ctx.workMode !== 'git') {
    const out = outputs.diff?.path;
    if (!out) throw new Error('the diff output has no path');
    writeFileSync(out, ctx.workMode === 'folder' && ctx.pipelineDir
      ? `# Diff\n\nThis run works on a copy of the project's folder, with no git: its changes are in \`${join(ctx.pipelineDir, 'changes.patch')}\`.\n`
      : '# Diff\n\nThis run has no repository, so there is no diff.\n', 'utf8');
    return { summary: 'no repository' };
  }
  const own = (r) => (typeof r?.checkpointRef === 'string' ? r.checkpointRef.trim() : '');
  // Why: A member never gets ctx.checkpointRef: that commit is in another repository, so its diff reads empty.
  const refs = repos ? repos.map((r) => explicit || own(r)) : [explicit || ctx.checkpointRef || ''];
  for (const ref of refs) if (ref.startsWith('-')) throw new Error(`a ref must not start with "-": ${ref}`);
  const section = (dir, label, ref) => {
    const args = ['diff', ...(stat ? ['--stat'] : []), ...(ref ? [ref] : [])];
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0) log('warn', `git ${args.join(' ')} in ${dir}: ${(r.stderr || '').trim() || `exit ${r.status}`}`);
    const body = (r.stdout || '').trimEnd();
    const head = label ? `## ${label}\n\n${ref ? `Base: \`${ref}\`\n\n` : ''}` : '';
    return `${head}\`\`\`${stat ? 'text' : 'diff'}\n${body || '(no changes)'}\n\`\`\`\n`;
  };
  const folderSection = (r) => `## ${r.key}\n\nFolder project (no git): its changes are in \`${r.changesPatch}\`.\n`;
  const md = repos
    ? repos.map((r, i) => (r.workMode === 'folder' ? folderSection(r) : section(r.dir, r.key, refs[i]))).join('\n')
    : section(ctx.cwd, '', refs[0]);
  const out = outputs.diff?.path;
  if (!out) throw new Error('the diff output has no path');
  const against = explicit || (repos ? 'each project\'s diff base' : refs[0]) || 'the working tree';
  writeFileSync(out, `# Diff against ${against}\n\n${md}`, 'utf8');
  return { summary: `diff written (${md.length} chars${repos ? `, ${repos.length} repos` : ''})` };
}
