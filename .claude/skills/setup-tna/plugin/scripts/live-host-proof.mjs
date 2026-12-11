#!/usr/bin/env node
/**
 * Live-host proof attestation artifact.
 *
 * Doctor and onboarding can prove installation state mechanically, but neither
 * is the harness consuming its hooks. A real two-sided harness session can only
 * be ATTESTED by the operator who ran it; this module records that attestation
 * explicitly instead of letting it masquerade as independent verification.
 * Zero dependencies.
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';

export const LIVE_HOST_PROOF_REL = '.trust/live-host-proof.json';

const UNSAFE_TERMINAL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
const HAS_UNSAFE_TERMINAL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;

export function terminalSafeText(value) {
  return String(value ?? '').replace(UNSAFE_TERMINAL_CHARS, '');
}

export function liveHostProofPath(cwd) {
  return join(cwd, '.trust', 'live-host-proof.json');
}

function projectRelativeEvidence(cwd, evidence) {
  const input = String(evidence || '').trim();
  if (!input) throw new Error('an evidence path is required');
  const absolute = isAbsolute(input) ? resolve(input) : resolve(cwd, input);
  const rel = relative(cwd, absolute).replace(/\\/g, '/');
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`evidence path must stay inside the project: ${input}`);
  }
  if (HAS_UNSAFE_TERMINAL_CHARS.test(rel)) {
    throw new Error('evidence path contains unsafe control characters');
  }
  if (!existsSync(absolute)) throw new Error(`evidence file not found: ${rel}`);
  if (!statSync(absolute).isFile() || statSync(absolute).size === 0) {
    throw new Error(`evidence file is empty: ${rel}`);
  }
  return rel;
}

/**
 * Write the operator's attestation. This validates only the shape and the
 * existence of the cited evidence file; it cannot validate that the operator
 * truly ran the session. The artifact therefore says operator-attestation.
 */
export function writeLiveHostProof(cwd, { harness, evidence, routerVersion = '', now = new Date() } = {}) {
  const cleanHarness = String(harness || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(cleanHarness)) throw new Error('a valid --harness value is required');
  if (!/^\d+\.\d+\.\d+$/.test(String(routerVersion || ''))) {
    throw new Error('a non-empty router version is required — live-host proof cannot be bound to an unknown install version');
  }
  const rel = projectRelativeEvidence(cwd, evidence);
  const proof = {
    schema: 1,
    type: 'operator-attestation',
    harness: cleanHarness,
    routerVersion: String(routerVersion || ''),
    attestedAt: now.toISOString(),
    evidence: rel,
    statement: 'the operator ran a two-sided deny-then-allow proof in a real harness session',
  };
  const path = liveHostProofPath(cwd);
  mkdirSync(join(cwd, '.trust'), { recursive: true });
  writeFileSync(path, JSON.stringify(proof, null, 2) + '\n');
  return proof;
}

/** Read and validate the attestation for the harness/version being reported. */
export function readLiveHostProof(cwd, { harness = '', expectedVersion = '' } = {}) {
  const none = (reason) => ({ state: 'unattested', reason });
  const path = liveHostProofPath(cwd);
  if (!existsSync(path)) return none('no live harness-session proof is recorded');
  let proof;
  try { proof = JSON.parse(readFileSync(path, 'utf8')); }
  catch { return none('the live-host proof artifact is not valid JSON'); }
  if (proof?.schema !== 1 || proof?.type !== 'operator-attestation') {
    return none('the live-host proof artifact is not a schema-1 operator attestation');
  }
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(String(proof?.harness || ''))) {
    return none('the live-host proof artifact carries no valid harness');
  }
  if (harness && proof.harness !== harness) {
    return none(`the recorded operator attestation is for harness ${proof.harness}, not ${harness}`);
  }
  if (!proof.routerVersion) return none('the recorded operator attestation carries no router version');
  if (expectedVersion && proof.routerVersion !== expectedVersion) {
    return none(`the recorded operator attestation is superseded (proof router ${proof.routerVersion}, current router ${expectedVersion})`);
  }
  const evidence = String(proof.evidence || '');
  if (!evidence || evidence.includes('..') || isAbsolute(evidence)) {
    return none('the recorded operator attestation does not cite a project-relative evidence file');
  }
  if (HAS_UNSAFE_TERMINAL_CHARS.test(evidence) || HAS_UNSAFE_TERMINAL_CHARS.test(String(proof.attestedAt || ''))) {
    return none('the recorded operator attestation contains unsafe control characters');
  }
  const evidencePath = resolve(cwd, evidence);
  if (!existsSync(evidencePath) || !statSync(evidencePath).isFile() || statSync(evidencePath).size === 0) {
    return none(`the cited live-host evidence is missing or empty: ${evidence}`);
  }
  return {
    state: 'operator-attested',
    harness: proof.harness,
    routerVersion: proof.routerVersion,
    attestedAt: String(proof.attestedAt || ''),
    evidence,
    statement: String(proof.statement || ''),
  };
}

/** One display line; attestation is labeled as attestation everywhere. */
export function formatLiveHostProof(proof) {
  if (proof?.state === 'operator-attested') {
    const when = proof.attestedAt ? ` at ${proof.attestedAt}` : '';
    return `operator-attested — operator attestation, not independent verification; recorded${terminalSafeText(when)}; evidence: ${terminalSafeText(proof.evidence)}`;
  }
  return `unattested — ${terminalSafeText(proof?.reason || 'no live harness-session proof is recorded')}; attestation path: docs/installation.md#live-host-proof-attestation`;

}
