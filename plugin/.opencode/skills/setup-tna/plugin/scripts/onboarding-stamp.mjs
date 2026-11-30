/**
 * onboarding-stamp.mjs — the .trust/onboarding.json consent record, standalone.
 *
 * Extracted from onboarding.mjs (2026-11, ticket C1): gate-hook.mjs needed
 * parseStamp on the session hot path and paid for the whole 126 KB onboarding
 * module — consent flow, installer, overlay planner — to get one pure parser.
 * This file is the stamp contract and nothing else; onboarding.mjs re-exports
 * it, so importers of either module see the same functions.
 */

const COMPONENTS = ['floor', 'hooks', 'overlays', 'evidenceGate'];
export { COMPONENTS };

/** Serialize the consent stamp. Stable key order; 2-space JSON. */
export function serializeStamp({ components = {}, harness = '', routerVersion = '', did = {}, consentedAt, workflowChoice }) {
  return JSON.stringify({
    schema: 1,
    consentedAt: consentedAt || new Date().toISOString(),
    routerVersion,
    harness,
    workflowChoice: workflowChoice || undefined,
    components: Object.fromEntries(COMPONENTS.map((c) => [c, components[c] === true])),
    did,
  }, null, 1);
}

/**
 * Parse the consent stamp. Fail-closed: malformed input or a stamp with no
 * components object parses as null (no consent), never partial consent.
 */
export function parseStamp(text) {
  let obj;
  try { obj = JSON.parse(String(text || '')); } catch { return null; }
  if (!obj || typeof obj !== 'object' || !obj.components || typeof obj.components !== 'object') return null;
  // Fail-closed: every known component must be present as a boolean. A
  // serializer-produced stamp always carries all four; anything else is
  // malformed — no consent, never partial.
  if (!COMPONENTS.every((c) => typeof obj.components[c] === 'boolean')) return null;
  return {
    schema: obj.schema ?? 1,
    workflowChoice: typeof obj.workflowChoice === 'string' ? obj.workflowChoice : undefined,
    consentedAt: obj.consentedAt ?? null,
    routerVersion: obj.routerVersion ?? '',
    harness: obj.harness ?? '',
    components: Object.fromEntries(COMPONENTS.map((c) => [c, obj.components[c] === true])),
    did: obj.did && typeof obj.did === 'object' ? obj.did : {},
  };
}
