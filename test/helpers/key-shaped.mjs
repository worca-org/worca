export function keyShaped({ lines = 20 } = {}) {
  const edge = (word) => ['-----', word, ' PRIVATE', ' KEY-----'].join('');
  return [edge('BEGIN'), ...Array.from({ length: lines }, (_, i) => `${String(i).padStart(4, '0')}${'Ab1/'.repeat(15)}`), edge('END')];
}
