import { slugify } from '../../../src/shared/slug.mjs';
import { defaultGuardrailSetId, deleteGuardrailSet, isBuiltinGuardrailSetId, isPolicyGuardrailSetId, listBuiltinGuardrailSets, listGuardrailSets, listPolicyGuardrailSets, readGuardrailSet, writeGuardrailSet } from '../../../src/core/guardrail-store.mjs';
import { validateGuardrails } from '../../../src/core/guardrails.mjs';
import { badRequest } from '../http.mjs';

export function register(app, ctx) {
app.get('/api/guardrails', async (_req, res) => {
  const sets = await listGuardrailSets();
  res.json({ guardrails: [...listBuiltinGuardrailSets(), ...listPolicyGuardrailSets(), ...sets], default: defaultGuardrailSetId() });
});

app.get('/api/guardrails/:id', async (req, res) => {
  const set = await readGuardrailSet(req.params.id);
  if (!set) return res.status(404).json({ error: 'guardrail set not found' });
  res.json(set);
});

app.post('/api/guardrails', async (req, res) => {
  const body = req.body || {};
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) return badRequest(res, 'name is required');
  if (name.length > 200) return badRequest(res, 'name too long (max 200 characters)');
  const v = validateGuardrails(body.settings ?? {});
  if (!v.ok) return res.status(400).json({ error: 'invalid guardrails', errors: v.errors });
  const mintedId = `gr_${slugify(name)}`;
  if (await readGuardrailSet(mintedId)) {
    return res.status(409).json({ error: 'a guardrail set with this name already exists' });
  }
  const set = await writeGuardrailSet({ name, settings: body.settings || {} });
  if (!set) return badRequest(res, 'invalid guardrail set id');
  res.status(201).json({ guardrails: set });
});

app.put('/api/guardrails/:id', async (req, res) => {
  const id = req.params.id;
  if (isBuiltinGuardrailSetId(id)) return badRequest(res, 'built-in guardrail sets cannot be edited');
  const body = req.body || {};
  const existing = await readGuardrailSet(id);
  if (!existing) return res.status(404).json({ error: 'guardrail set not found' });
  const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : existing.name;
  if (name.length > 200) return badRequest(res, 'name too long (max 200 characters)');
  const settings = body.settings == null ? existing.settings : body.settings;
  const v = validateGuardrails(settings);
  if (!v.ok) return res.status(400).json({ error: 'invalid guardrails', errors: v.errors });
  const set = await writeGuardrailSet({ id, name, settings, createdAt: existing.createdAt });
  if (!set) return badRequest(res, 'invalid guardrail set id');
  res.json({ guardrails: set });
});

app.delete('/api/guardrails/:id', async (req, res) => {
  const id = req.params.id;
  if (isBuiltinGuardrailSetId(id)) return badRequest(res, 'built-in guardrail sets cannot be deleted');
  if (isPolicyGuardrailSetId(id)) return badRequest(res, 'team policy guardrail sets are edited on the Team policy page, not deleted here');
  const removed = await deleteGuardrailSet(id);
  if (!removed) return res.status(404).json({ error: 'guardrail set not found' });
  res.json({ ok: true });
});
}
