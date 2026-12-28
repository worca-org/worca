import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { createFeature, getFeature, listTurns, updateFeature, createStart, insertAttachment, listAttachments, updateAttachment } from '../src/core/requirements/store.mjs';
import { setSection, addCriterion, setAssumption, setArchived, revertToStart, updateHeader } from '../src/core/requirements/edits.mjs';
import { emptySpec } from '../src/core/requirements/spec.mjs';

useTempHome(after);
const make = () => {
  const f = createFeature({ scopeType: 'project', scopeKey: 'k', title: 't', description: 'd' });
  return updateFeature(f.seq, { status: 'your_turn', criteriaSeq: 3, assumptionSeq: 1, spec: { ...emptySpec(),
    criteria: [{ id: 'R-po-3', text: 'c3' }], assumptions: [{ id: 'A-1', text: 'a1', status: 'open' }] } });
};

test('revertToStart: the frozen spec and the files sent with it come back, a started feature stays in its project, counters stay, one edit turn; an unknown version and an archived feature are refused', () => {
  const f = make();
  const frozen = getFeature(f.seq).spec;
  const files = ['aaaaaaaaaaaa', 'bbbbbbbbbbbb'].map((x) => insertAttachment({ id: `ratt_${x}`, ownerType: 'feature', ownerId: f.seq, name: `${x}.md`, kind: 'text', mime: 'text/markdown', bytes: 1, sha256: x, status: 'done' }).id);
  const sent = () => listAttachments('feature', f.seq).map((r) => r.sendWithRun);
  createStart({ featureSeq: f.seq, version: 1, runId: `rev-${f.seq}`, spec: frozen, title: 't', ready: true, files: [{ from: 'feature', id: files[0] }] });
  updateAttachment(files[0], { sendWithRun: false });
  updateAttachment(files[1], { sendWithRun: true });
  assert.throws(() => updateHeader(f.seq, { scopeType: 'project', scopeKey: 'other' }), { code: 'CONFLICT' });
  assert.equal(getFeature(f.seq).scopeKey, 'k');
  addCriterion(f.seq, 'c4');
  setAssumption(f.seq, 'A-1', 'confirmed');
  setSection(f.seq, 'rules', 'r1');
  const g = revertToStart(f.seq, 1, { by: 'po' });
  assert.deepEqual(g.spec, frozen);
  assert.deepEqual(sent(), [true, false]);
  assert.equal(g.criteriaSeq, 4);
  const t = listTurns(f.seq).at(-1);
  assert.deepEqual([t.kind, t.payload, t.by], ['edit', { reverted: 1 }, 'po']);
  assert.equal(addCriterion(f.seq, 'c5').spec.criteria.at(-1).id, 'R-po-5');
  const n = listTurns(f.seq).length;
  assert.throws(() => revertToStart(f.seq, 2), (e) => e.code === 'NOT_FOUND');
  assert.equal(listTurns(f.seq).length, n);
  setArchived(f.seq, true);
  assert.throws(() => revertToStart(f.seq, 1), (e) => e.code === 'CONFLICT');
});

