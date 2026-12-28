import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { listArtifacts, listRunArtifacts } from '../src/core/artifacts.mjs';

useTempHome(after);

test('wf_presentation runs offline end to end and leaves the golden run-folder shape', { timeout: 120000 }, async () => {
  const orch = createOrchestrator({
    projectDir: gitDir('deck'), workflowId: 'wf_presentation', prompt: 'a five-minute deck on why worca',
    claude: { mock: true }, auto: true,
  });
  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);
  const st = orch.getState();
  assert.equal(st.endReached, true);
  assert.deepEqual(st.warnings, []);

  const dir = orch.pipeline.dir;
  const ordinals = Object.fromEntries(st.steps.filter((s) => s.nodeId).map((s) => [s.nodeId, Math.max(s.ordinal, 0)]));
  for (const f of ['deck-clarify.json', 'spine.md', 'visual-system.md', 'deck-manifest.md', 'deck/deck.html', 'deck/proof.html',
    'deck-audit-cycle1.json', 'deck-audit-cycle1.md', 'deck-audit-cycle2.json', 'deck-review-cycle1.json', 'shots/s01.png']) {
    await access(join(dir, f));
  }

  for (const f of ['deck/deck.pdf', 'deck/deck.standalone.html']) await access(join(dir, f));
  assert.ok((await readFile(join(dir, 'deck/deck.pdf'))).subarray(0, 5).equals(Buffer.from('%PDF-')), 'deck.pdf is not a PDF');
  const standalone = await readFile(join(dir, 'deck/deck.standalone.html'), 'utf8');
  assert.ok(!/<script src="[^"]+\.js"><\/script>/.test(standalone), 'deck.standalone.html still references a companion script — it is not standalone');
  const kinds = (await listArtifacts(orch.pipeline.id)).map((a) => `${a.kind}:${a.relPath}`);
  assert.ok(kinds.includes('deck:deck/deck.html'), kinds.join('\n'));
  assert.ok(kinds.includes('deck-shot:shots/s01.png'));
  assert.ok(kinds.includes('deck-manifest:deck-manifest.md'));
  assert.ok(kinds.includes('deck-clarify:deck-clarify.json'), kinds.join('\n'));
  assert.ok(kinds.includes('deck:deck/deck.pdf'), kinds.join('\n'));
  assert.ok(kinds.includes('deck:deck/deck.standalone.html'), kinds.join('\n'));

  await access(join(dir, 'deck-bundle-cycle1.md'));
  assert.equal(ordinals.n_bundle, 1, 'the bundle step runs once, after a clean review');
  const bundleKinds = kinds.filter((k) => k.startsWith('deck-bundle:'));
  assert.deepEqual(bundleKinds, ['deck-bundle:deck-bundle-cycle1.md'], kinds.join('\n'));

  for (const f of ['deck-stage.js', 'deck-enhance.js', 'deck-export.js', 'deck-audit.js']) {
    assert.ok(kinds.includes(`deck-asset:deck/${f}`), kinds.join('\n'));
    assert.ok(!kinds.includes(`deck:deck/${f}`), `${f} is still indexed as a deliverable`);
  }
  assert.ok(kinds.includes('deck-asset:deck/proof.html'), kinds.join('\n'));
  assert.ok(!kinds.includes('deck:deck/proof.html'), 'the instrumented proof copy is not a deliverable');

  const attributed = await listRunArtifacts(orch.pipeline.id, {});
  const nodeOf = (rel) => (attributed.find((a) => a.relPath === rel) || {}).nodeId;
  assert.equal(nodeOf('deck/deck.html'), 'n_build', 'deck.html belongs to the builder that wrote it');
  for (const f of ['deck-stage.js', 'deck-enhance.js', 'deck-export.js', 'deck-audit.js']) {
    assert.equal(nodeOf(`deck/${f}`), 'n_build', `${f} was staged by the builder, not the exporter`);
  }
  assert.equal(nodeOf('deck/deck.pdf'), 'n_export');
  assert.equal(nodeOf('deck/deck.standalone.html'), 'n_export');

  const indexed = await listArtifacts(orch.pipeline.id);
  const missing = [];
  for (const a of indexed) {
    const candidates = [join(dir, a.relPath), join(dir, '..', '..', a.relPath)];
    if (!(await Promise.all(candidates.map((f) => access(f).then(() => true, () => false)))).some(Boolean)) {
      missing.push(`${a.kind}:${a.relPath}`);
    }
  }
  assert.deepEqual(missing, [], 'indexed artifacts with no file behind them');

  const logLines = (await readFile(join(dir, 'live-log.ndjson'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
  const artifactLines = logLines.filter((r) => r.level === 'artifact');
  assert.ok(artifactLines.length > 0, 'the run log records the artifacts it produced');
  for (const r of artifactLines) {
    assert.ok(r.path, `an artifact log record with no path: ${JSON.stringify(r)}`);
    assert.ok(r.kind, `an artifact log record with no kind: ${JSON.stringify(r)}`);
  }
  assert.ok(artifactLines.some((r) => r.kind === 'deck' && /deck\.html$/.test(r.path)), 'including the deck itself');
  assert.deepEqual(artifactLines.filter((r) => ['pipeline', 'questions', 'live-log'].includes(r.kind)), []);

  await access(join(dir, 'deck-kit', 'build-standalone.mjs'));
  await access(join(dir, 'deck-kit', 'CONTRACT.md'));
  assert.equal(ordinals.n_review, 2);
  assert.equal(ordinals.n_build, 3);
  assert.equal(ordinals.n_audit, 3);
  assert.equal(ordinals.n_export, 1);
});

test('_writtenDuring: a file that vanished after the listing is not recorded as written', async () => {
  const { createOrchestrator } = await import('../src/core/orchestrator.mjs');
  const orch = createOrchestrator({ projectDir: gitDir('deck'), prompt: 'x', claude: { mock: true } });
  const gone = join(gitDir('deck'), 'definitely-not-here-' + Math.random().toString(36).slice(2));

  assert.equal(await orch._writtenDuring(gone, { startedMs: Date.now() }), false,
    'a vanished file must not be indexed');
  assert.equal(await orch._writtenDuring(gone, {}), true, 'no startedMs: behave as before');
});
