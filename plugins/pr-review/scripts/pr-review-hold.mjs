import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { linkIssues } from '../gate/scan-checkout.mjs';

const NO_EVIDENCE = '# Browser evidence\n\nNo browser evidence was given to this review.\n';

export default async function ({ inputs, outputs }) {
  let scan = null;
  try { scan = JSON.parse(readFileSync(inputs.scan.path, 'utf8')); } catch {}
  if (!scan || scan.version !== 1) throw new Error("prReviewHold: the gate's scan is missing or not version 1");
  copyFileSync(inputs.diff.path, outputs.diff.path);
  copyFileSync(inputs.scan.path, outputs.scan.path);
  if (inputs.evidence?.path) copyFileSync(inputs.evidence.path, outputs.evidence.path);
  else writeFileSync(outputs.evidence.path, NO_EVIDENCE, 'utf8');
  const issues = linkIssues(scan.linksOut);
  if (!issues.length) {
    writeFileSync(outputs.held.path, '# Review held\n\nNot held.\n', 'utf8');
    const summary = 'No link out of the checkout from this pull request.';
    return { summary, verdict: { summary, issues: [] } };
  }
  const summary = `Held: ${issues.length} link${issues.length === 1 ? '' : 's'} out of the checkout; no reviewer was started.`;
  writeFileSync(outputs.held.path, ['# Review held', '', summary, '', ...issues.map((i) => `- ${i.detail}`), ''].join('\n'), 'utf8');
  return { summary, verdict: { summary, issues: issues.map(({ severity, title, detail, location }) => ({ severity, title, detail, location })) } };
}
