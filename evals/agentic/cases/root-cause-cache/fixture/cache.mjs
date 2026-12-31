const pending = new Map();

export async function cachedPrice(sku, region) {
  if (pending.has(sku)) return pending.get(sku);
  const promise = Promise.resolve(region === 'eu' ? 120 : 100);
  pending.set(sku, promise);
  return promise;
}
