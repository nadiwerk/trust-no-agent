import { money } from './format.mjs';
import { total } from './report.mjs';

export async function quote(sku, region, qty) {
  return `${region}:${await total(sku, region, qty)}`;
}

export function describe(sku, region, qty) {
  return money(qty * 100, region === 'eu' ? 'EUR' : 'USD');
}
