import { appendFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

const log = process.env.WORCA_TEST_IMPORT_LOG;
if (log) {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const result = nextResolve(specifier, context);
      appendFileSync(log, `${result.url}\n`);
      return result;
    },
  });
}
