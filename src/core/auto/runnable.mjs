export function autoModelsFor(models, { auth, routed }) {
  const ready = (Array.isArray(models) ? models : []).filter((m) => m && !m.needsSignIn);
  if (auth !== 'signed-out') return { models: ready, requireModel: false, note: null };
  const usable = ready.filter((m) => routed(m.id));
  if (!usable.length) {
    return {
      models: ready, requireModel: false,
      note: "Claude Code isn't signed in and no endpoint or provider model is set up; the run's first-party models will fail; sign in, or add an endpoint or provider model on the Models page.",
    };
  }
  return {
    models: usable, requireModel: true,
    note: `Claude Code isn't signed in; Auto designs with the ${usable.length} model${usable.length === 1 ? '' : 's'} routed through an endpoint or provider, and names one on every stage.`,
  };
}
