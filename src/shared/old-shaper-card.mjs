export const closedProposal = (card) => !!card && !card.type && (card.shape != null || card.nudge != null);

export const featureChanges = (card) => !!card && (card.featureId != null
  || (!!card.landing && (card.landing.kind === 'next-plan' || card.landing.kind === 'extra-run')));

export function oldShaperCard(block) {
  const card = (block && block.card) || null;
  if (!card) return false;
  return card.type === 'changes' ? featureChanges(card) : closedProposal(card);
}
