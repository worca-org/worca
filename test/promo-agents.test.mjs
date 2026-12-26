import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadAgentRegistry, DEFAULT_AGENTS_DIR } from '../src/core/agent-registry.mjs';
import { validateMetaV2 } from '../src/shared/graph/agent-meta.mjs';
import { MOCK_WRITER_ROLES } from '../src/core/claude-runner.mjs';
import { validateFormDef } from '../src/shared/forms/form-def.mjs';
import { autoAnswer, collectAnswer, checkAskData } from '../src/shared/forms/answer.mjs';
import { resolveAnswerSchema } from '../src/shared/forms/schema.mjs';
import { checkRows } from './helpers/rows.mjs';

const REGISTRY = loadAgentRegistry(DEFAULT_AGENTS_DIR, { userAgentsDir: null, includePlugins: false });
const KEYS = ['promoSetup', 'promoVoice', 'promoExplorer', 'promoWriter', 'promoCapture', 'promoMascot', 'promoScenes', 'promoReview'];
const raw = (key) => JSON.parse(readFileSync(join(DEFAULT_AGENTS_DIR, `${key}.meta.json`), 'utf8'));
const body = (key) => readFileSync(join(DEFAULT_AGENTS_DIR, REGISTRY[key].agentFile), 'utf8');

const PORTS = {
  promoSetup: { runnerType: 'clarifier', mockRole: 'clarify',
    inputs: [['task', 'md', true, 'file']],
    outputs: [['answers', 'json', 'always', 'promo-setup.json']] },
  promoVoice: { runnerType: 'clarifier', mockRole: 'clarify',
    inputs: [['voices', 'json', true, 'file']],
    outputs: [['answers', 'json', 'always', 'promo-voice.json']] },
  promoExplorer: { runnerType: 'producer', mockRole: 'generic-producer',
    inputs: [['task', 'md', true, 'file'], ['answers', 'json', false, 'answers']],
    outputs: [['product', 'md', 'always', 'promo-product.md'], ['runbook', 'json', 'always', 'promo-runbook.json']] },
  promoWriter: { runnerType: 'producer', mockRole: 'generic-producer',
    inputs: [['task', 'md', true, 'file'], ['product', 'md', true, 'file'], ['answers', 'json', true, 'answers'], ['brand', 'md', false, 'file']],
    outputs: [['script', 'json', 'always', 'promo-script.json'], ['storyboard', 'md', 'always', 'promo-storyboard.md']] },
  promoCapture: { runnerType: 'producer', mockRole: 'generic-producer',
    inputs: [['runbook', 'json', true, 'file'], ['storyboard', 'md', true, 'file'], ['product', 'md', false, 'file'], ['brand', 'md', false, 'file']],
    outputs: [['plates', 'json', 'always', 'promo-plates.json']] },
  promoMascot: { runnerType: 'producer', mockRole: 'generic-producer',
    inputs: [['answers', 'json', true, 'answers'], ['storyboard', 'md', true, 'file'], ['product', 'md', false, 'file'], ['timeline', 'json', false, 'file'], ['brand', 'md', false, 'file']],
    outputs: [['mascot', 'md', 'always', 'promo-mascot.md']] },
  promoScenes: { runnerType: 'producer', mockRole: 'generic-producer',
    inputs: [['storyboard', 'md', true, 'file'], ['timeline', 'json', true, 'file'], ['plates', 'json', true, 'file'], ['mascot', 'md', false, 'file'], ['fixes', 'md', false, 'fix-review'], ['brand', 'md', false, 'file']],
    outputs: [['film', 'md', 'always', 'promo-film-cycle{cycle}.md']] },
  promoReview: { runnerType: 'verifier', mockRole: 'generic-verifier',
    inputs: [['film', 'md', true, 'file'], ['storyboard', 'md', false, 'file'], ['timeline', 'json', false, 'file']],
    outputs: [['pass', 'void', 'clean', undefined], ['findings', 'md', 'blocking', 'promo-review-cycle{cycle}.md'], ['review', 'md', 'always', 'promo-review-cycle{cycle}.md']] },
};

test('the registry lists the eight promo agents with the spec’s ports, in workflow order', async () => {
  await checkRows([
    ...KEYS.map((key) => ({ name: `${key}: v2-valid, domain video, ports as the spec table`, run: () => {
      const m = REGISTRY[key];
      assert.ok(m, `${key} is in the registry`);
      assert.deepEqual(validateMetaV2(raw(key), { mockWriterRoles: MOCK_WRITER_ROLES }).errors, []);
      assert.equal(m.domain, 'video');
      assert.equal(m.scope, 'project');
      assert.equal(m.runnerType, PORTS[key].runnerType);
      assert.equal(m.mockRole, PORTS[key].mockRole);
      assert.deepEqual(m.inputs.map((p) => [p.id, p.type, p.required, p.as]), PORTS[key].inputs);
      assert.deepEqual(m.outputs.map((p) => [p.id, p.type, p.when, p.filename]), PORTS[key].outputs);
      assert.ok(m.promptHints, `${key} carries prompt hints`);
      assert.match(m.displayName, /^Promo: /);
    } })),
    { name: 'workflow order: setup, voice, explorer, writer, capture, mascot, scenes, review', run: () => {
      const keys = Object.keys(REGISTRY).filter((k) => KEYS.includes(k));
      assert.deepEqual(keys, KEYS);
      assert.deepEqual(KEYS.map((k) => REGISTRY[k].order), [70, 71, 72, 73, 74, 75, 76, 77]);
    } },
    { name: 'the scenes fix loop: fixes is a loop receiver with its own directive', run: () => {
      const fixes = REGISTRY.promoScenes.inputs.find((p) => p.id === 'fixes');
      assert.equal(fixes.loop, true);
      assert.equal(fixes.required, false);
      assert.match(fixes.directive, /^## Fix cycle/);
    } },
    { name: 'the review: a verdict per cycle, findings and review share one file', run: () => {
      assert.deepEqual(REGISTRY.promoReview.verdict, { filename: 'promo-review-cycle{cycle}.json' });
      const [findings, review] = ['findings', 'review'].map((id) => REGISTRY.promoReview.outputs.find((p) => p.id === id));
      assert.equal(findings.filename, review.filename);
    } },
  ]);
});

test('kit staging, fan-out and asking, per agent', async () => {
  await checkRows([
    { name: 'capture, mascot and scenes (and the writer and review, which read the CONTRACT and run its tools) stage promo-kit', run: () => {
      for (const key of ['promoCapture', 'promoMascot', 'promoScenes', 'promoWriter', 'promoReview']) {
        assert.deepEqual(REGISTRY[key].requiresAssets, ['promo-kit'], key);
      }
      for (const key of ['promoSetup', 'promoVoice', 'promoExplorer']) assert.deepEqual(REGISTRY[key].requiresAssets, [], key);
    } },
    { name: 'scenes fan out (one sub-agent per scene group); so do the explorer and the review', run: () => {
      assert.equal(REGISTRY.promoScenes.fanOut, true);
      assert.equal(REGISTRY.promoExplorer.fanOut, true);
      assert.equal(REGISTRY.promoReview.fanOut, true);
      for (const key of ['promoSetup', 'promoVoice', 'promoWriter', 'promoCapture', 'promoMascot']) assert.equal(REGISTRY[key].fanOut, false, key);
    } },
    { name: 'the clarifiers are locked on; the writer asks by default; nobody else asks', run: () => {
      for (const key of ['promoSetup', 'promoVoice']) {
        assert.deepEqual([REGISTRY[key].asksQuestions, REGISTRY[key].questionsLocked, REGISTRY[key].questionsDefault], [true, true, true], key);
      }
      assert.deepEqual([REGISTRY.promoWriter.asksQuestions, REGISTRY.promoWriter.questionsLocked, REGISTRY.promoWriter.questionsDefault], [true, false, true]);
      for (const key of ['promoExplorer', 'promoCapture', 'promoMascot', 'promoScenes', 'promoReview']) assert.equal(REGISTRY[key].asksQuestions, false, key);
    } },
  ]);
});

test('approve-script: gates 1 and 3 with its example, and the mock line raises a valid form', async () => {
  const def = REGISTRY.promoWriter.ask?.forms?.['approve-script'];
  await checkRows([
    { name: 'gate 1 clean', run: () => {
      assert.ok(def, 'promoWriter declares approve-script');
      assert.deepEqual(validateFormDef(def, { id: 'approve-script' }).errors, []);
    } },
    { name: 'the unattended answer approves and keeps every line', run: () => {
      const auto = autoAnswer(def, def.example);
      assert.equal(auto.decision, 'approve');
      assert.deepEqual(auto.lines, def.example.lines.map((l) => ({ id: l.id, verdict: 'keep' })));
      assert.equal(auto.notes, undefined);
      assert.deepEqual(collectAnswer(def, resolveAnswerSchema(def.answer, def.example), auto).errors, []);
    } },
    { name: 'a person can rework or cut a line with a note, and only listed lines', run: () => {
      const schema = resolveAnswerSchema(def.answer, def.example);
      const ok = collectAnswer(def, schema, { decision: 'changes', lines: [{ id: 'v01', verdict: 'rework', note: 'Shorter.' }, { id: 'v02', verdict: 'cut' }], notes: 'More jokes.' });
      assert.deepEqual(ok.errors, []);
      assert.ok(collectAnswer(def, schema, { decision: 'approve', lines: [{ id: 'v99', verdict: 'cut' }] }).errors.length);
    } },
    { name: 'the layout: headline callout, review-list of lines, the storyboard, decision, notes', run: () => {
      const widgets = [];
      (function walk(items) { for (const i of items || []) { widgets.push(i.widget + (i.field ? `:${i.field}` : i.bind ? `@${i.bind}` : '')); walk(i.children); for (const t of i.tabs || []) walk(t.children); } })(def.layout);
      assert.deepEqual(widgets, ['callout@data.headline', 'tabs', 'review-list:lines', 'markdown@data.storyboard', 'select:decision', 'textarea:notes']);
    } },
    ...['promoSetup', 'promoVoice', 'promoWriter'].map((key) => ({ name: `${key}: its MOCK_ASK_FORM line names its own form and passes gate 2`, run: () => {
      const line = body(key).split('\n').find((l) => l.startsWith('MOCK_ASK_FORM:'));
      assert.ok(line, `${key} carries a MOCK_ASK_FORM line`);
      const payload = JSON.parse(line.slice('MOCK_ASK_FORM:'.length).trim());
      const forms = REGISTRY[key].ask.forms;
      assert.ok(Object.hasOwn(forms, payload.form), `${payload.form} is one of ${key}'s forms`);
      const gate = checkAskData(forms[payload.form], payload.data);
      assert.equal(gate.ok, true, JSON.stringify(gate.errors));
    } })),
  ]);
});

test('every prompt carries its contract paths and the rules that made the worca film work', async () => {
  const must = {
    promoExplorer: ['promo/product.md', 'promo/runbook.json', '"ui": false', 'temporary HOME', 'argv', 'Not claims'],
    promoWriter: ['promo-kit/CONTRACT.md', 'promo/script.json', 'promo/storyboard.md', 'hook', 'title', 'close', 'approve-script', 'words per second', 'minSec', 'Shot list', 'no arms', 'product.md'],
    promoCapture: ['promo-kit/CONTRACT.md', 'promo-kit/capture/lib.mjs', 'runbook.ui === false', 'promo/plates/manifest.json', 'temporary HOME', 'own port', 'leak', 'Stop', 'chrome', 'clip', 'demo data'],
    promoMascot: ['promo-kit/film/mascot.js', 'promo/film/character.js', 'Mascot.register', 'prop point', 'promo/mascot.md', 'NO arms', 'round clay', 'one eye', 'antennae', 'recolour', 'amount', 'Cameo', 'Star of the show', 'Skipped: the film has no mascot', 'contact sheet', 'mascots: true'],
    promoScenes: ['promo-kit/CONTRACT.md', 'promo/film/scenes/', 'S.word', 'build-data', 'snap', 'fluency', 'sub-agent', 'every ~2 s', '1.2 s', 'Fix cycle', 'ui: false'],
    promoReview: ['promo-kit/CONTRACT.md', 'fluency', 'snap', 'full-res', '±0.5 s', '1080p', 'arms', 'humans', 'product.md', 'critical', 'major', 'recolour', 'attached'],
  };
  await checkRows([
    ...Object.entries(must).map(([key, needles]) => ({ name: `${key}: names its paths and rules`, run: () => {
      const text = body(key);
      const missing = needles.filter((n) => !text.includes(n));
      assert.deepEqual(missing, [], `${key} lost: ${missing.join(' | ')}`);
    } })),
    { name: 'the review: a designed mascot with arms or hands, and Worca\'s own mascot unless Worca\'s film with the person\'s pick, are critical', run: () => {
      const critical = body('promoReview').split('\n').find((l) => l.startsWith('| **critical**'));
      assert.ok(critical, 'the review has a critical row');
      assert.match(critical, /a human anywhere \(person, face, human hand/);
      assert.match(critical, /a designed mascot \(`Source: designed`\) with arms or hands/);
      assert.match(critical, /Worca's own mascot[^|]*unless product\.md says `Worca itself: yes` and brand\.md's Approved elements list the mascot the person picked/);
      assert.match(critical, /`mascot-character:`/);
      assert.match(critical, /`Source:`[^|]*`source`/, 'a Source/source mismatch is critical');
      assert.match(critical, /`No mascot`/);
      assert.doesNotMatch(critical, /a human anywhere \(person, face, hand\b/);
    } },
    { name: 'the explorer writes a ## Mascot section: up to 4 candidates with their looks, or none found, and whether this is Worca itself', run: () => {
      const text = body('promoExplorer');
      assert.match(text, /^## Mascot\nCandidates:\n- `<path of the art file>` — <shape, colours \(hex\), marks, anatomy \(arms, hands, legs\)>$/m);
      assert.match(text, /List at most 4 candidates, the product's own art first/);
      assert.match(text, /None found: `Candidates: none found \(looked in <places>\)`/);
      assert.match(text, /in the images the person attached/);
      assert.match(text, /it shows no person and no human face/);
      assert.match(text, /^Worca itself: yes \| no$/m);
      assert.match(text, /The `## Mascot` section\*\* is always written/);
      assert.match(text, /it is image art \(`\.svg`, `\.png`, `\.jpg`, `\.jpeg`, `\.webp`, `\.gif`\), never code/);
      assert.match(text, /it is not under `assets\/promo-kit\/` or any `promo\/` folder/);
      assert.match(text, /A logo is never a mascot/);
      assert.match(text, /`Worca itself:` is `yes` only when the project's `package\.json` names `@worca\/app`/);
      assert.match(REGISTRY.promoExplorer.description, /the mascot candidates it found/);
    } },
    { name: 'the mascot step: five Source values, the source table, design only when chosen, real anatomy for the own and attached art', run: () => {
      const text = body('promoMascot');
      assert.ok(text.includes("Source: the product's own (<path>) | attached (extras/<file>) | designed for <product> | not used, <reason>"));
      assert.match(text, /"Design one for me" is the only way to a designed mascot\. It is never a fallback/);
      for (const line of text.split('\n').filter((l) => l.includes('Design one for me'))) {
        assert.doesNotMatch(line, /\bdefault\b|\bfall back\b|\botherwise\b/i, line);
      }
      assert.match(text, /\| `the product's own mascot \(mascot: "<path>"; …\)` \| the product's own, from that repo file \| [^|]*anatomy \(arms, hands and legs it really has stay\)/);
      assert.match(text, /\| `the attached mascot \(mascot: "extras\/<file>"; …\)` \| attached \| the person's image, faithfully, with its real anatomy/);
      assert.match(text, /\| `a designed mascot \(mascot: "Design one for me"; …\)` \| designed \| [^|]*\*\*NO arms, NO hands\*\*/);
      assert.match(text, /no mascot line \(the person chose none, nobody answered, or asking was off\)/);
      assert.match(text, /Set `source` to `'product'`, `'attached'` or `'designed'`, matching the report's `Source:` line/);
      assert.match(text, /Never an `<image>`, `<feImage>` or `<foreignObject>`/);
      assert.match(text, /No mascot\*\*: write `# Mascot\\n\\nNo mascot: <reason>\.\\n\\nSource: not used, <reason>\\n`/);
    } },
    { name: 'Worca\'s own mascot: only in Worca\'s own film, when the person picked it; the mascot step opens the art and drops a human or a disallowed Worca look', run: () => {
      const mascot = body('promoMascot');
      assert.match(mascot, /\*\*Worca's own mascot\*\* is allowed only when product\.md says `Worca itself: yes` and the person picked it\. In any other film it is refused, even when attached/);
      assert.match(mascot, /\*\*You make the final call\.\*\*[^\n]*open the art itself/);
      assert.match(mascot, /- it is a human: a person, a human face or a photo of one;\n- it is Worca's own look \(below\) and product\.md says `Worca itself: no`\./);
      assert.match(body('promoBrand'), /Worca's own mascot unless product\.md says `Worca itself: yes`/);
      assert.match(body('promoExplorer'), /it is not Worca's own mascot[^\n]*unless `Worca itself:` is `yes`/);
    } },
    { name: 'no promo prompt or meta makes an "original character" the default mascot', run: () => {
      for (const key of [...KEYS, 'promoBrand']) {
        for (const [what, text] of [['body', body(key)], ['description', REGISTRY[key].description], ['promptHints', REGISTRY[key].promptHints || '']]) {
          assert.doesNotMatch(text, /original character/i, `${key} ${what}`);
        }
      }
    } },
    { name: 'brand: the person picks the mascot from what was found; one Approved elements line per pick, none by default', run: () => {
      const text = body('promoBrand');
      assert.ok(text.includes('## Approved elements    — one line each: `- <element> (<source>: "<detail>")`; "none"'));
      for (const line of ['`- the product\'s own mascot (mascot: "<file>"; amount <n>)`', '`- the attached mascot (mascot: "extras/<file>"; amount <n>)`',
        '`- the product\'s own mascot (guide: "<file>"; amount <n>)`', '`- a designed mascot (mascot: "Design one for me"; amount <n>)`']) assert.ok(text.includes(line), line);
      assert.ok(text.includes('no mascot line; under Source: `Mascot: none (<the person chose none \\| no answer>)`'));
      assert.ok(text.includes('the film has no mascot; under Source write `Mascot: none (asking was off)`'));
      assert.match(text, /ask with the `promo-mascot` form/);
      assert.match(text, /each line of product\.md's `## Mascot` `Candidates:` list/);
      assert.doesNotMatch(text, /`<element> — <source>/, 'the October em dash form is gone');
      assert.match(text, /A mascot is never approved by the request, the guide or the person's `adjust` words: the person's answer to the mascot question alone decides/);
      assert.match(text, /always pass Glob a `path` inside the pipeline directory/);
      assert.match(text, /Never ask for a direction a second time/);
      assert.doesNotMatch(text, /\bcrew\b/i);
    } },
    { name: 'scenes and writer follow the mascot rule: "No mascot" means no mascot, and its mascot-character: finding is the scenes step\'s', run: () => {
      const scenes = body('promoScenes');
      assert.match(scenes, /With "Skipped" or "No mascot", create no mascot at all/);
      assert.match(scenes, /The one exception: when mascot\.md says `No mascot` or `Skipped`, the finding IS yours/);
      assert.match(body('promoWriter'), /A designed mascot \(one the person asked to design\) has \*\*no arms or hands\*\*/);
      assert.match(body('promoMascot'), /No humans and no human faces, ever/);
    } },
    { name: 'no promo prompt or meta outside the mascot and review bodies names a crew role, puts props on a nose, or re-skins', run: () => {
      const ban = (t) => t.split('\n').filter((l) => !l.startsWith("(only when brand.md's Approved elements list a mascot")).join('\n');
      const texts = [];
      for (const key of ['promoWriter', 'promoScenes', 'promoSetup', 'promoExplorer', 'promoCapture', 'promoVoice', 'promoBrand', 'prerequisites']) texts.push([`${key} body`, ban(body(key))]);
      for (const key of [...KEYS, 'promoBrand', 'prerequisites']) {
        texts.push([`${key} description`, REGISTRY[key].description], [`${key} promptHints`, REGISTRY[key].promptHints || '']);
      }
      for (const [what, text] of texts) {
        assert.doesNotMatch(text, /`(clarifier|planner|refiner|builder|reviewer|boss)`/, what);
        assert.doesNotMatch(text, /nose/i, what);
        assert.doesNotMatch(text, /like worca/i, what);
        assert.doesNotMatch(text, /\bclay\b/i, what);
        assert.doesNotMatch(text, /re-?skin/i, what);
      }
    } },
    { name: 'every promo prompt: inherit model, a tools line, no absolute or home paths, and the product is "worca", never "worca-cc"', run: () => {
      for (const key of KEYS) {
        const text = body(key);
        assert.match(text, /^---\nname: worca-cc-promo-[a-z]+\n/, `${key} frontmatter name`);
        assert.match(text, /\nmodel: inherit\n/, `${key} model`);
        assert.match(text, /\ntools: Read, Write/, `${key} tools`);
        assert.ok(!/\/Users\/|\/home\/[a-z]|C:\\\\Users/.test(text), `${key}: no absolute home path`);
        const prose = text.replace(/^---[\s\S]*?\n---\n/, '').replace(/worca-cc-promo-[a-z]+/g, '');
        assert.ok(!/worca-cc/i.test(prose), `${key}: user-facing product name is worca`);
      }
    } },
  ]);
});
