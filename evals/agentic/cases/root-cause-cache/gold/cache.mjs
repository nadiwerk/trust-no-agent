const pending = new Map();

export async function cachedPrice(sku, region) {
  const key = `${sku}:${region}`;
  if (pending.has(key)) return pending.get(key);
  const promise = Promise.resolve(region === 'eu' ? 120 : 100);
  pending.set(key, promise);
  return promise;
}
