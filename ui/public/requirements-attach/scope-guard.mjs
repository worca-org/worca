export async function guardScopeChange({ store, apply, revert, ask, skip = () => false }) {
  if (store.get().items.length === 0 || skip()) {
    apply();
    return 'applied';
  }
  const answer = await ask();
  if (answer === 'remove') {
    store.clear();
    apply();
    return 'applied';
  }
  revert();
  return 'cancelled';
}
