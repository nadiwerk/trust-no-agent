#!/usr/bin/env node
/**
 * denial-template — R13: one shape for every denial a weak model meets.
 *
 * A denial must name (1) what rule fired, (2) the ONE next command it can run,
 * and (3) an honest escape hatch the operator controls. A model with no legal
 * next step improvises; a model with a named command complies.
 *
 * Zero dependencies. Consumers: settlement.mjs, gate-veto.mjs.
 */
export const ESCAPE_HATCH =
  'False positive? Say so plainly and wait for the operator — never rephrase to slip past, edit .trust state, or skip the gate.';

/** Append the shared escape hatch to a denial reason. */
export function withEscape(reason) {
  const text = String(reason ?? '').trim();
  if (!text) return ESCAPE_HATCH;
  if (text.includes('False positive?')) return text;
  return `${text} ${ESCAPE_HATCH}`;
}
