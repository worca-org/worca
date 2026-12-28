const POLICY = "outside your team's model policy";

function roleWords(role) {
  const words = String(role || '').replace(/[_-]+/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').trim().toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : 'An agent';
}

export function proposalWarning(picks) {
  const flagged = (Array.isArray(picks) ? picks : []).filter((p) => p && (p.premium === true || p.offPolicy === true));
  if (!flagged.length) return null;
  if (flagged.length > 1) return `${flagged.length} agents use models that are premium or ${POLICY}.`;
  const [p] = flagged;
  const what = p.premium && p.offPolicy ? `premium, and ${POLICY}` : p.premium ? 'premium' : POLICY;
  return `${roleWords(p.role)} uses ${p.label}: ${what}.`;
}
