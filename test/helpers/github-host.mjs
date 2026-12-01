// test/helpers/github-host.mjs — a `d.callSource` for Requirements tests that run the REAL github-source connector against the fake
// GitHub (test/helpers/fake-github-issues.mjs), so the host's calls (searchTickets, importTicket, downloadAttachment, with their
// `projects` argument) meet the connector's own coverage rules. Any other plugin goes to `other` (default: the shim's mock answers).
// Every call is recorded in `calls`.
import createTaskSource from '../../plugins/github-source/connector/index.mjs';
import { callSource as shimCallSource } from '../../src/core/plugin-shim.mjs';

export const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
/** The file host the fake answers: a ranged GET is sized, a plain GET sends the PNG; `private` paths answer 404. */
export const pngHost = (privatePaths = []) => (u, init) => {
  if (privatePaths.some((p) => u.pathname.includes(p))) return new Response('nope', { status: 404 });
  const range = Object.entries(init.headers || {}).some(([k]) => k.toLowerCase() === 'range');
  return range ? new Response(null, { status: 206, headers: { 'content-type': 'image/png', 'content-range': `bytes 0-0/${PNG.length}` } })
    : new Response(PNG, { status: 200, headers: { 'content-type': 'image/png', 'content-length': String(PNG.length) } });
};

export function githubHost({ gh, other = shimCallSource, token = 'tok' } = {}) {
  const calls = [];
  const callSource = async (o) => {
    calls.push(o);
    if (o.plugin !== 'github-source') return other(o);
    const src = createTaskSource({ apiVersion: 1, config: { token }, log: () => {}, state: { get: async () => null, set: async () => {} } }, { fetch: gh.fetch });
    if (typeof src[o.op] !== 'function') throw Object.assign(new Error(`op ${o.op} is not implemented`), { kind: 'unimplemented' });
    return src[o.op](o.args || {});
  };
  return { callSource, calls, ofOp: (op) => calls.filter((c) => c.op === op) };
}
