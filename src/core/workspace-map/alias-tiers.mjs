export const ALIAS_TIERS = Object.freeze({
  identity: 0,
  compose: 1, k8s: 1, 'k8s-ingress': 1, helm: 1, serverless: 1, spring: 1,
  'package.json': 2, pyproject: 2, maven: 2, gradle: 2, cargo: 2, 'go.mod': 2, 'git-remote': 2,
  survey: 3, 'npm-scope-tail': 3, 'deploy-self': 3,
});

export const GUESS_SOURCES = Object.freeze(['deploy-self', 'npm-scope-tail', 'survey']);

export const aliasTier = (source) => (typeof source === 'string' && Object.hasOwn(ALIAS_TIERS, source) ? ALIAS_TIERS[source] : 2);
