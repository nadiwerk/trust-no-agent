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
export const WORKFLOW_CHOICES = Object.freeze(['tna-chain', 'bring-your-own', 'both']);

const REPOSITORY_HOOK_STATES = new Set(['active', 'absent', 'unsupported', 'declined']);
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

/**
 * Normalize the machine-readable repository-hook coverage record at the stamp
 * boundary. The stamp is local input: free text must never carry terminal
 * control characters into doctor output, and states outside the closed schema
 * degrade to explicit unknown rather than round-tripping as trusted facts.
 */
export function normalizeRepositoryHookCoverage(value) {
  const input = value && typeof value === 'object' ? value : {};
  const state = REPOSITORY_HOOK_STATES.has(input.state) ? input.state : 'unknown';
  const reason = typeof input.reason === 'string'
    ? input.reason.replace(CONTROL_CHARS, '').slice(0, 160)
    : '';
  return {
    state,
    reason: reason || (state === 'unknown' ? 'malformed repository-hook coverage record' : 'no reason recorded'),
    hooksPathSet: input.hooksPathSet === true,
  };
}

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
  const did = obj.did && typeof obj.did === 'object' ? { ...obj.did } : {};
  if (Object.prototype.hasOwnProperty.call(did, 'repositoryHooks')) {
    did.repositoryHooks = normalizeRepositoryHookCoverage(did.repositoryHooks);
  }
  return {
    schema: obj.schema ?? 1,
    workflowChoice: typeof obj.workflowChoice === 'string' ? obj.workflowChoice : undefined,
    consentedAt: obj.consentedAt ?? null,
    routerVersion: obj.routerVersion ?? '',
    harness: obj.harness ?? '',
    components: Object.fromEntries(COMPONENTS.map((c) => [c, obj.components[c] === true])),
    did,
  };
}
