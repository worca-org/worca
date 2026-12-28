export const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

export const isMaskedEcho = (v) => typeof v === 'string' && v.startsWith('••');
