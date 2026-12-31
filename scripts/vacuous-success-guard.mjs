#!/usr/bin/env node
/**
 * Shared vacuous-success boundary for validators and evals. A discovery path
 * that finds zero subjects has run no meaningful checks, so success is a lie.
 */
export function zeroCheckError(count, label) {
  if (Number.isSafeInteger(count) && count > 0) return null;
  return `${label} discovered zero measurable subjects — vacuous success is failure; check the discovery path`;
}
