/** A record: an object that is no array and not null. */
export const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** A key the page was shown masked (model-env.mjs maskModelEnvValue), sent back as it was: it means "keep the stored one". */
export const isMaskedEcho = (v) => typeof v === 'string' && v.startsWith('••');
