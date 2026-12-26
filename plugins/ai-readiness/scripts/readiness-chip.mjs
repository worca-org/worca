import { writeFileSync } from 'node:fs';

export default async function ({ outputs, readiness, log }) {
  if (!readiness) throw new Error('this worca has no readiness view; update worca');
  writeFileSync(outputs.view.path, JSON.stringify(readiness, null, 2));
  const n = readiness.members ? Object.keys(readiness.members).length : 1;
  log('info', `readiness view for ${n} project(s)`);
  return { summary: `Readiness view for ${n} project(s).` };
}
