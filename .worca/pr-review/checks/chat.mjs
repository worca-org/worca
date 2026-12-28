import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { api, openBrowser, readEnv, results, waitFor, writeThenClean } from './lib.mjs';

const env = readEnv();
const r = results(env.out);
const dir = mkdtempSync(join(tmpdir(), 'pr-review-chat-'));
const MESSAGE = 'hello from the check';
let browser = null;

try {
  const made = await api(env.base, 'POST', '/api/ask/threads', {});
  const id = made.json?.thread?.id;
  const sent = id ? await api(env.base, 'POST', `/api/ask/threads/${id}/messages`, { text: MESSAGE, model: 'claude-sonnet-5-5', effort: 'medium' }) : null;
  if (!sent || sent.status < 200 || sent.status > 299) r.fail('send', 'A chat message is sent', `the thread or the message was refused (status ${sent?.status ?? made.status})`);
  else {
    r.pass('send', 'A chat message is sent');
    const reply = await waitFor(async () => {
      const m = (await api(env.base, 'GET', `/api/ask/threads/${id}`)).json?.messages ?? [];
      return m.find((x) => x.role === 'assistant' && x.status === 'done');
    }, 30000);
    if (!reply) r.fail('reply', 'The mock reply arrives');
    else {
      r.pass('reply', 'The mock reply arrives');
      browser = await openBrowser(env.chrome, dir);
      await browser.goto(new URL(`/#chat/${id}`, env.base).toString());
      const roleText = (role) => browser.evaluate(`[...document.querySelectorAll('.ask-msg-${role}')].map((e) => e.innerText).join('|')`);
      const both = async () => Boolean(await waitFor(async () => {
        const user = String((await roleText('user')) ?? '');
        const assistant = String((await roleText('assistant')) ?? '');
        return user.includes(MESSAGE) && assistant.includes(reply.text);
      }, 15000));
      const first = await both();
      await browser.reload();
      const second = await both();
      if (first && second) r.pass('reload', 'The thread survives a reload');
      else r.fail('reload', 'The thread survives a reload', first ? 'the thread is empty after a reload' : 'the thread page does not show both messages');
    }
  }
} catch (e) {
  r.fail('error', 'The chat check ran', e.message);
} finally {
  writeThenClean(r, () => browser?.close(), () => rmSync(dir, { recursive: true, force: true }));
}
