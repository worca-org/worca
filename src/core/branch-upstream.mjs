const UNTRUSTED_UPSTREAMS = new Set(['dev', 'main', 'master']);

export function createBranchUpstream({ run, listRemotes, scopedRefTips, refScopeOnce, refKey }) {
  async function branchPushedTo(projectDir, branch, { remote: only = null } = {}) {
    const snap = await scopedRefTips(projectDir);
    let refs;
    if (snap) {
      const tail = `/${branch}`;
      refs = [...snap.keys()].filter((ref) => ref.startsWith('refs/remotes/') && ref.endsWith(tail)
        && /^[^/]+$/.test(ref.slice('refs/remotes/'.length, -tail.length)));
    } else {
      const r = await run('git', ['for-each-ref', '--format=%(refname)', `refs/remotes/*/${branch}`], { cwd: projectDir });
      if (!r.ok) return null;
      refs = (r.stdout || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    }
    const remotes = refs.map((ref) => ref.slice('refs/remotes/'.length, ref.length - branch.length - 1)).filter((n) => !only || n === only);
    if (!remotes.length) return null;
    return { remote: remotes.includes('origin') ? 'origin' : remotes[0] };
  }

  async function readUpstreams(projectDir) {
    try {
      const r = await run('git', ['for-each-ref', '--format=%(refname)%00%(upstream:remotename)%00%(upstream:remoteref)', 'refs/heads'], { cwd: projectDir });
      if (!r.ok) return null;
      const map = new Map();
      for (const line of String(r.stdout || '').split(/\r?\n/)) {
        const [ref, remote, remoteRef] = line.split('\0');
        if (ref?.startsWith('refs/heads/') && remote && remoteRef) map.set(ref.slice('refs/heads/'.length), [remote, remoteRef]);
      }
      return map;
    } catch { return null; }
  }

  async function remoteDefaultBranch(projectDir, remote) {
    const read = async () => {
      try {
        const r = await run('git', ['symbolic-ref', '--quiet', '--short', `refs/remotes/${remote}/HEAD`], { cwd: projectDir });
        const out = r.ok ? String(r.stdout || '').trim() : '';
        return out.startsWith(`${remote}/`) ? out.slice(remote.length + 1) : null;
      } catch { return null; }
    };
    return refScopeOnce(`remote-head\0${refKey(projectDir)}\0${remote}`, read) || read();
  }

  async function branchUpstream(projectDir, branch, { base = null } = {}) {
    if (!projectDir || !branch) return null;
    try {
      const all = await refScopeOnce(`upstreams\0${refKey(projectDir)}`, () => readUpstreams(projectDir));
      let remote;
      let ref;
      if (all) [remote, ref] = all.get(branch) || [];
      else {
        const r = await run('git', ['for-each-ref', '--format=%(upstream:remotename)%00%(upstream:remoteref)', `refs/heads/${branch}`], { cwd: projectDir });
        if (!r.ok) return null;
        [remote, ref] = String(r.stdout || '').split(/\r?\n/)[0].split('\0');
      }
      const name = remote && remote !== '.' && ref?.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : '';
      if (!name || UNTRUSTED_UPSTREAMS.has(name) || [name, `${remote}/${name}`].includes(base)) return null;
      if (name === await remoteDefaultBranch(projectDir, remote)) return null;
      return name !== branch && await branchPushedTo(projectDir, branch) ? null : { remote, name };
    } catch { return null; }
  }

  async function publishedHead(projectDir, branch, opts = {}) {
    const up = await branchUpstream(projectDir, branch, opts);
    return up ? { name: up.name, remote: up.remote } : { name: branch, remote: null };
  }

  async function prSearchTarget({ projectDir, head, base, published, withOwner }) {
    const { name, remote } = published || await publishedHead(projectDir, head, { base });
    const owner = withOwner && remote && name !== head ? (await listRemotes(projectDir)).remotes.find((r) => r.name === remote)?.owner || null : null;
    return { head: name, owner };
  }

  return { branchPushedTo, branchUpstream, publishedHead, prSearchTarget };
}
