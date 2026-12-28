import { isAbsolute } from 'node:path';
import { clip, eventText, cardEventPrompt, cardNoticeText } from './card-event-text.mjs';

const str =(v) => (typeof v === 'string' ? v.trim() : '');
const NAME_BAD_RE = /[\x00-\x1f\x7f-\x9f\u2028\u2029\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

export const HARDENED_ADD_TEXT = 'In the hardened box, add a project by cloning it from its remote: use propose_clone_project with its https:// URL. A folder here is on the box\'s own disk, not on your machine.';

export function createProjectChangeValidator(r) {
  return async function validateProjectProposal(input) {
    const inp = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const kind = str(inp.kind);
    if (kind === 'sandbox' && typeof r.sandbox === 'function') return r.sandbox(inp);
    if (kind !== 'create' && kind !== 'add') return { ok: false, errors: [`kind must be "create" or "add"${typeof r.sandbox === 'function' ? ', or "sandbox"' : ''}`] };
    if (kind === 'add' && typeof r.hardened === 'function' && r.hardened()) return { ok: false, errors: [HARDENED_ADD_TEXT] };
    if (inp.useGit !== undefined && typeof inp.useGit !== 'boolean') return { ok: false, errors: ['useGit must be true or false'] };
    const useGit = inp.useGit === true;
    const typed = kind === 'add' ? str(inp.name) : '';
    if (typed && [...typed].length > 100) return { ok: false, errors: ['the name may be up to 100 characters'] };
    if (typed && NAME_BAD_RE.test(typed)) return { ok: false, errors: ['the name cannot contain control characters'] };
    const rawPath = kind === 'add' ? str(inp.path) : '';
    if (rawPath && !rawPath.startsWith('~') && !isAbsolute(rawPath)) return { ok: false, errors: ['the path must be absolute or start with ~'] };
    let dry;
    try {
      dry = kind === 'create'
        ? await r.createProject({ name: inp.name, useGit, dryRun: true })
        : await r.addProjectFolder({ name: inp.name, path: inp.path, useGit, dryRun: true });
    } catch (err) {
      return { ok: false, errors: [String(err && err.message ? err.message : err)] };
    }
    const note = clip(str(inp.note), 200);
    const vcs = kind === 'create' ? (useGit ? 'git' : 'none') : dry.vcs;
    return { ok: true, card: {
      type: 'project', kind,
      summary: `${kind === 'create' ? 'Create' : 'Add'} ${dry.name}`,
      name: dry.name, path: dry.path, displayPath: dry.displayPath, vcs,
      ...(note ? { note } : {}),
      change: kind === 'create' ? { kind, name: dry.name, useGit } : { kind, name: dry.name, path: dry.path, useGit },
    } };
  };
}

export function projectEventPrompt(answer) {
  const { card, result } = answer;
  const p = result?.project;
  const where = p ? `; project ${eventText(p.name, 100)} at ${eventText(p.path, 300)}` : '';
  const scope = p && result.scope ? `; this chat now works in ${eventText(p.name, 100)}` : '';
  return cardEventPrompt('project', answer, { summary: 200, error: 300, code: true,
    applied: `: ${card?.kind === 'add' ? 'registered' : 'created and registered'}${where}${scope}` });
}

export function projectNoticeText(answer) {
  const add = answer.card?.kind === 'add';
  return cardNoticeText(answer, { summary: 160, verb: add ? 'add' : 'create', done: add ? 'Added' : 'Created', more: (r) => r?.project?.path });
}
