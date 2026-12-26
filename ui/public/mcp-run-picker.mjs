const keyOf = (m) => `${m.setId}|${m.serverId}`;
const skillKeyOf = (s) => `${s.setId}|${s.id}`;
const CHOICES = new Set(['off', 'needs-consent', 'opted-out', 'chat-off']);

export function mcpSkipView(s) {
  return {
    name: s.copy ?? s.serverId,
    why: s.reason === 'needs-consent' && s.why ? `off: ${s.why}` : (s.why || s.reason),
    problem: !CHOICES.has(s.reason),
  };
}

export function renderRunSkills(mount, { doc = globalThis.document } = {}) {
  if (!mount || typeof mount !== 'object') return null;
  const plugins = Array.isArray(mount.plugins) ? mount.plugins : [];
  const skipped = Array.isArray(mount.skipped) ? mount.skipped : [];
  const blocked = mount.layer?.blocked || null;
  const root = doc.createElement('div');
  root.className = 'hd-ov-mem hd-ov-skills';
  const line = (cls, text) => {
    const d = doc.createElement('div');
    d.className = cls;
    d.textContent = text;
    root.append(d);
  };
  line('hd-ov-label', 'SKILLS FROM SETS');
  const names = Array.isArray(mount.names) ? mount.names
    : plugins.flatMap((p) => (Array.isArray(p.skills) ? p.skills : []).map((s) => `${p.pluginName}:${s}`));
  if (blocked) line('hint hd-ov-skills-blocked', `skills from sets not loaded: ${mount.layer.text || blocked}`);
  else if (names.length) line('mono hd-ov-skills-names', names.join(', '));
  if (skipped.length) line('hint hd-ov-skills-skipped', `skipped: ${skipped.map((s) => `${s.qualifiedName ?? s.name} (${s.setName}: ${s.why || s.reason})`).join(', ')}`);
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  if (blocked !== 'engine-no-skill-mount') line('hint', blocked ? 'Your personal Claude Code skills still load.'
    : mount.rel ? `${plural(names.length, 'set skill')} in ${mount.rel} · plus your project and personal skills`
    : `${plural(names.length, 'set skill')} in ${plural(plugins.length, 'plugin')} · plus your personal Claude Code skills`);
  return root;
}

export function mcpCopyNote(preview, c) {
  const tools = (preview.skippedTools || []).filter((t) => t.name === c.name).map((t) => t.reason);
  return [c.provisional && 'name provisional', ...tools].filter(Boolean).join(' · ');
}

export function skillSkipView(s) {
  return {
    name: s.qualifiedName ?? (s.pluginName ? `${s.pluginName}:${s.name}` : s.name),
    why: s.reason === 'needs-consent' && s.why ? `off: ${s.why}` : (s.why || s.reason),
    problem: !CHOICES.has(s.reason),
  };
}

export function mcpRunsLabel(preview, optOut) {
  const off = new Set(optOut);
  const m = preview.copies.length;
  const n = preview.copies.filter((c) => !off.has(keyOf(c))).length;
  const skills = preview.skills?.mounted || [];
  if (!skills.length) return `${n} of ${m} MCP server${m === 1 ? '' : 's'}`;
  const l = skills.length;
  const k = preview.skills.layer?.blocked ? 0 : skills.filter((s) => !off.has(skillKeyOf(s))).length;
  return `${n} of ${m} server${m === 1 ? '' : 's'} · ${k} of ${l} skill${l === 1 ? '' : 's'}`;
}

export function renderMcpRunsPop(preview, optOut, { doc = globalThis.document, projectName = null, onToggle }) {
  const off = new Set(optOut);
  const root = doc.createElement('div');
  root.className = 'mcp-runs-pop';
  const box = (checked, keys, kind) => {
    const input = doc.createElement('input');
    input.type = 'checkbox';
    input.checked = checked;
    input.dataset.keys = keys.join(' ');
    input.dataset.kind = kind;
    input.addEventListener('change', () => onToggle(keys, input.checked));
    return input;
  };
  const row = (name, lead, why, cls = '') => {
    const r = doc.createElement('label');
    r.className = `mcp-runs-row${cls}`;
    const n = doc.createElement('span');
    n.className = 'mono';
    n.textContent = name;
    r.append(...(lead ? [lead, n] : [n]));
    if (why) {
      const h = doc.createElement('span');
      h.className = 'hint';
      h.textContent = why;
      r.append(h);
    }
    root.append(r);
  };
  const blocked = preview.skills?.layer?.blocked || null;
  if (blocked) {
    const line = doc.createElement('div');
    line.className = 'mcp-runs-row is-skipped mcp-runs-blocked';
    line.textContent = `skills from sets not loaded: ${preview.skills.layer.text || blocked}`;
    root.append(line);
  }
  const skillsOn = !blocked && preview.skills ? preview.skills : { mounted: [], skipped: [] };
  for (const set of preview.sets) {
    const startable = preview.copies.filter((c) => c.setId === set.id);
    const skipped = preview.skipped.filter((s) => s.setId === set.id && s.reason !== 'opted-out');
    const skills = (skillsOn.mounted || []).filter((s) => s.setId === set.id);
    const skippedSkills = (skillsOn.skipped || []).filter((s) => s.setId === set.id && s.reason !== 'opted-out');
    if (!startable.length && !skipped.length && !skills.length && !skippedSkills.length) continue;
    const keys = [...startable.map(keyOf), ...skills.map(skillKeyOf)];
    const on = keys.filter((k) => !off.has(k)).length;
    const head = doc.createElement('label');
    head.className = 'mcp-runs-set';
    const setBox = box(keys.length > 0 && on === keys.length, keys, 'set');
    setBox.indeterminate = on > 0 && on < keys.length;
    setBox.disabled = !keys.length;
    const projects = projectName ? set.routes.map((r) => projectName(r.project)) : [];
    head.append(setBox, doc.createTextNode(projects.length ? `${set.name} · ${projects.join(', ')}` : set.name));
    root.append(head);
    for (const c of startable) row(c.copy, box(!off.has(keyOf(c)), [keyOf(c)], 'row'), mcpCopyNote(preview, c));
    for (const s of skipped) {
      const v = mcpSkipView(s);
      row(v.name, null, v.why, ` is-skipped${v.problem ? ' is-problem' : ''}`);
    }
    for (const s of skills) row(s.agentName || s.qualifiedName, box(!off.has(skillKeyOf(s)), [skillKeyOf(s)], 'row'), '', ' is-skill');
    for (const s of skippedSkills) {
      const v = skillSkipView(s);
      row(v.name, null, v.why, ` is-skill is-skipped${v.problem ? ' is-problem' : ''}`);
    }
  }
  return root;
}
