import { cachedPrice } from './cache.mjs';

export async function total(sku, region, qty) {
  const unit = await cachedPrice(sku, region);
  return unit * qty;
}
