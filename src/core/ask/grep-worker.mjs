import { parentPort, workerData } from 'node:worker_threads';
import { createAskFileReader } from './file-reader.mjs';

const { roots, pinned, home, rules, limits, outsideText, input } = workerData;
try {
  parentPort.postMessage(createAskFileReader({ roots, pinned, home, rules, limits, outsideText }).grepRaw(input));
} catch (err) {
  parentPort.postMessage({ error: { name: err?.name || 'Error', message: err?.message || String(err) } });
}
