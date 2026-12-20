import { total } from './report.mjs';

export async function quote(sku, region, qty) {
  return `${region}:${await total(sku, region, qty)}`;
}
