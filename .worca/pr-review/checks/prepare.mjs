import { api } from './lib.mjs';

const base = process.env.PR_REVIEW_BASE_URL;
const seen = async (path, body) => (await api(base, 'POST', path, body)).status;

const welcome = await seen('/api/onboarding', { welcomeSeen: true });
// Why: each flag goes alone, because a version that does not know one refuses the whole request.
await seen('/api/onboarding', { roleDefaultsNoticeSeen: true });
await seen('/api/worca-level/ack', { what: 'welcome' });
if (welcome !== 200) {
  console.error(`the first-run windows could not be marked as seen (status ${welcome})`);
  process.exitCode = 1;
}
