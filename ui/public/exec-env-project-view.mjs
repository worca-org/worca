import { failedTitle } from './action-errors.mjs';
import { notify, cardAlert } from './feedback.mjs';
import { renderSpecEditor } from './exec-env-spec-editor.mjs';
import { h as el } from './dom.mjs';
import { jsonFetch } from './http.mjs';

const when = (iso) => { try { return new Date(iso).toLocaleString(); } catch { return iso; } };

export function mountExecEnvPanel(host, { projectKey, fetchFn = (u, o) => fetch(u, o), pollMs = 2000, confirm = null,
  schedule = (f, ms) => setTimeout(f, ms), cancel = (t) => clearTimeout(t) }) {
  const doc = host.ownerDocument;
  const base = `/api/projects/${encodeURIComponent(projectKey)}/exec-env`;
  let timer = null; let stopped = false;
  const call = (method, url, body) => jsonFetch(method, url, body, { fetch: fetchFn });

  let specForm = null; let specHash;
  const render = (view) => {
    host.replaceChildren();
    if (!view || !Array.isArray(view.backends)) return;
    const backends = view.backends.filter((b) => b.fields.length || b.canBuild);
    if (backends.some((b) => b.canBuild)) {
      const hash = view.spec?.hash ?? null;
      if (!specForm || hash !== specHash) specForm = renderSpecEditor(doc, { spec: view.spec, projectKey, onSave: saveSpec, onClear: clearSpec });
      specHash = hash;
      host.append(specForm);
    }
    for (const b of backends) {
      const box = el(doc, 'div', 'exec-env-backend'); box.dataset.backend = b.name;
      box.append(el(doc, 'h4', null, b.label));
      for (const f of b.fields) {
        const row = el(doc, 'label', 'field exec-env-field-row'); row.append(el(doc, 'span', null, f.label));
        let input;
        if (Array.isArray(f.options)) {
          input = el(doc, 'select', 'select exec-env-field');
          for (const o of f.options) { const opt = el(doc, 'option', null, o.label); opt.value = o.value; input.append(opt); }
          input.value = f.value ?? f.placeholder ?? f.options[0]?.value ?? '';
        } else {
          input = el(doc, 'input', 'input exec-env-field'); input.value = f.value ?? '';
          input.placeholder = b.effective && b.effective.source !== 'project' ? `${b.effective.name} (${b.effective.from})` : '';
        }
        input.dataset.field = f.key;
        row.append(input); box.append(row);
        if (f.help) box.append(el(doc, 'p', 'hint exec-env-field-help', f.help));
      }
      if (b.fields.length) {
        const save = el(doc, 'button', 'btn btn-sm exec-env-save', 'Save'); save.type = 'button';
        save.addEventListener('click', () => void saveFields(b, box));
        box.append(save);
      }
      if (b.effective) box.append(el(doc, 'p', 'hint exec-env-effective', `In use: ${b.effective.name} (${b.effective.from})`));
      if (b.canBuild) {
        const spec = view.spec;
        const status = el(doc, 'p', 'hint exec-env-build-status', buildText(b)); box.append(status);
        const btn = el(doc, 'button', 'btn btn-sm exec-env-build', b.build ? 'Rebuild environment' : 'Build environment'); btn.type = 'button';
        btn.disabled = !spec || b.job?.state === 'running';
        btn.addEventListener('click', () => void build(b, box));
        box.append(btn);
        if (b.job?.tail?.length) box.append(el(doc, 'pre', 'exec-env-log', b.job.tail.join('\n')));
      }
      host.append(box);
    }
    if (!stopped && host.isConnected && backends.some((b) => b.job?.state === 'running')) { cancel(timer); timer = schedule(() => void reload(), pollMs); }
  };
  const buildText = (b) => {
    if (b.job?.state === 'running') return `Building ${b.buildName}…`;
    const parts = [];
    if (b.job?.state === 'error') parts.push(`Last build failed: ${b.job.error}. The previous ${b.environmentNoun} stays in use.`);
    if (b.build && b.elsewhere) {
      parts.push(`Built ${b.build.name} on another ${b.title || b.label} server (${b.elsewhere.builtOn}) — Rebuild for this server (${b.elsewhere.here}). Runs use ${b.effective?.name} until then.`);
      return parts.join(' ');
    }
    if (b.build) parts.push(`Built ${b.build.name} on ${when(b.build.builtAt)}${b.build.buildId ? ` (build ${b.build.buildId})` : ''}.`);
    else parts.push(`Not built yet: runs use ${b.effective?.name}.`);
    if (b.stale?.stale) parts.push(`Out of date: ${b.stale.reasons.join('; ')}.`);
    return parts.join(' ');
  };
  const saveFields = async (b, box) => {
    cardAlert(box, null);
    const values = Object.fromEntries([...box.querySelectorAll('.exec-env-field')].map((i) => [i.dataset.field, i.value.trim() || null]));
    try { render(await call('PATCH', `${base}/config`, { backend: b.name, values })); notify({ tone: 'ok', title: 'Saved', detail: 'New runs of this project use it.' }, { doc }); }
    catch (err) { cardAlert(box, { title: failedTitle(err), detail: err.message }); }
  };
  const saveSpec = async (spec) => {
    const v = await call('PUT', `${base}/spec`, spec);
    specForm = null;
    render(v);
    notify({ tone: 'ok', title: 'Spec saved', detail: 'Build the environment to use it.' }, { doc });
  };
  const clearSpec = async () => {
    if (confirm && !(await confirm({ title: 'Clear the environment spec?', message: 'New builds start from the default environment. The last build stays in use until then.', confirmLabel: 'Clear' }))) return;
    const v = await call('DELETE', `${base}/spec`);
    specForm = null;
    render(v);
    notify({ tone: 'ok', title: 'Spec cleared' }, { doc });
  };
  const build = async (b, box) => {
    cardAlert(box, null);
    try { await call('POST', `${base}/build`, { backend: b.name }); await reload(); }
    catch (err) { cardAlert(box, { title: failedTitle(err, 'Build not started', 'The build may not have started'), detail: err.message }); }
  };
  const reload = async () => { if (stopped) return; try { render(await call('GET', base)); } catch { host.replaceChildren(); } };
  void reload();
  return { reload, stop: () => { stopped = true; cancel(timer); timer = null; } };
}
