export function noAnswerUntilAborted(signal) {
  return new Promise((_, reject) => {
    const keepsNodeRunning = setTimeout(() => reject(new Error('never aborted')), 3_000);
    const stop = () => { clearTimeout(keepsNodeRunning); reject(signal.reason); };
    if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop);
  });
}
