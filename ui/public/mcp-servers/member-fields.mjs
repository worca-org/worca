import { h } from '../dom.mjs';
import { addVaultNote } from '../settings/secret-vault-note.mjs';

export function fieldInputs(doc, fields) {
  const root = h(doc, 'div', 'mcp-fields');
  for (const f of fields) {
    const row = h(doc, 'div', 'field');
    row.appendChild(h(doc, 'label', '', f.label + (f.required ? '' : ' (optional)')));
    const inp = h(doc, 'input', 'input mono');
    inp.type = f.secret ? 'password' : 'text';
    inp.dataset.input = f.key;
    inp.dataset.secret = f.secret ? '1' : '';
    // Why: A prefilled default is saved with the set, so a later change of the default never reaches it.
    inp.value = '';
    inp.placeholder = f.secret ? '' : (f.default || '');
    inp.autocomplete = 'off';
    if (f.secret) addVaultNote(inp);
    inp.setAttribute('aria-label', f.label);
    row.appendChild(inp);
    if (f.secret) {
      const env = h(doc, 'input', 'input mono');
      Object.assign(env, { type: 'text', placeholder: 'or read it from an MCP_… variable', autocomplete: 'off' });
      env.dataset.env = f.key;
      env.setAttribute('aria-label', `${f.label} variable`);
      row.appendChild(env);
    }
    root.appendChild(row);
  }
  return root;
}
export function collectFieldInputs(root) {
  const values = {};
  const secrets = {};
  for (const i of root.querySelectorAll('[data-input]')) {
    const env = root.querySelector(`[data-env="${i.dataset.input}"]`);
    if (!i.dataset.secret) values[i.dataset.input] = i.value.trim();
    else if (env && env.value.trim()) secrets[i.dataset.input] = { $env: env.value.trim() };
    else if (i.value) secrets[i.dataset.input] = i.value;
  }
  return { values, secrets };
}
