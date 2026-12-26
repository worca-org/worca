export const SURFACE_MODES = Object.freeze(['composer']);

export function isSurfaceMode(mode) {
  return typeof mode === 'string' && SURFACE_MODES.includes(mode);
}

export function turnHelperFlags({ synthetic = false, titleWasAuto = false } = {}) {
  return {
    firstTurn: !synthetic && !!titleWasAuto,
    suggest: !synthetic,
  };
}
