import { round } from './round.mjs';

export function label(n) {
  const value = round(n);
  if (value > 0) return 'positive';
  if (value < 0) return 'negative';
  return 'neutral';
}
