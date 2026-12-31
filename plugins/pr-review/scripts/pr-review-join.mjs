import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';

const NO_EVIDENCE = '# Browser checks\n\nNo browser checks were given to this review.\n';
const LENSES = ['security', 'core', 'tests', 'design'];

export default async function ({ inputs, outputs, params }) {
  const lens = params?.lens;
  if (!LENSES.includes(lens)) throw new Error(`prReviewJoin: "lens" must be one of ${LENSES.join(', ')} (got ${JSON.stringify(lens ?? '')})`);
  let scan = null;
  try { scan = JSON.parse(readFileSync(inputs.scan.path, 'utf8')); } catch {}
  if (!scan || scan.version !== 1) throw new Error('prReviewJoin: the scan is missing or not version 1');
  copyFileSync(inputs.diff.path, outputs.diff.path);
  copyFileSync(inputs.scan.path, outputs.scan.path);
  if (inputs.evidence?.path) copyFileSync(inputs.evidence.path, outputs.evidence.path);
  else writeFileSync(outputs.evidence.path, NO_EVIDENCE, 'utf8');
  const name = lens[0].toUpperCase() + lens.slice(1);
  const need = scan.reviewers?.[lens];
  const entry = scan.recheck?.join?.lenses?.[lens] ?? (need && { joins: need.needed !== false, why: need.why });
  const why = typeof entry?.why === 'string' && entry.why ? entry.why : 'no decision was made';
  if (entry?.joins !== false) {
    writeFileSync(outputs.notNeeded.path, `# ${name} review\n\nJoined: ${why}\n`, 'utf8');
    const summary = `${name} joins: ${why}`;
    return { summary, verdict: { summary, issues: [] } };
  }
  const summary = `Not needed: ${why}`;
  writeFileSync(outputs.notNeeded.path, `# ${name} review\n\nNot needed: ${why}\n\nNo issues in this lens.\n`, 'utf8');
  return { summary, verdict: { summary, issues: [{ severity: 'major', title: 'Not needed', detail: summary, location: '' }] } };
}
