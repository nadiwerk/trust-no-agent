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
import { isAbsolute, join, relative, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LIVE_HOST_PROOF_REL = '.trust/live-host-proof.json';

const UNSAFE_TERMINAL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
const HAS_UNSAFE_TERMINAL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;

export function terminalSafeText(value) {
  return String(value ?? '').replace(UNSAFE_TERMINAL_CHARS, '');
}

export function liveHostProofPath(cwd) {
  return join(cwd, '.trust', 'live-host-proof.json');
}

// Exported so `--attest-live-host` can reject a bad evidence path before it
// spends the operator's attention on the T4 matrix verdict.
export function projectRelativeEvidence(cwd, evidence) {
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
 *
 * Schema 2 (v1.1.4, measured live 2026-12-15): attestations are keyed PER
 * HARNESS inside one artifact. Schema 1 overwrote the whole file on every
 * write, so the second attestation ever recorded silently destroyed the
 * first — the matrix could never show two harnesses attested at once. The
 * write migrates a legacy schema-1 artifact in place: the existing single
 * attestation becomes the first map entry, never destroyed.
 */
export function writeLiveHostProof(cwd, { harness, evidence, routerVersion = '', matrix = null, now = new Date() } = {}) {
  const cleanHarness = String(harness || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(cleanHarness)) throw new Error('a valid --harness value is required');
  if (!/^\d+\.\d+\.\d+$/.test(String(routerVersion || ''))) {
    throw new Error('a non-empty router version is required — live-host proof cannot be bound to an unknown install version');
  }
  const rel = projectRelativeEvidence(cwd, evidence);
  const entry = {
    harness: cleanHarness,
    routerVersion: String(routerVersion || ''),
    attestedAt: now.toISOString(),
    evidence: rel,
    statement: 'the operator ran a two-sided deny-then-allow proof in a real harness session',
    ...(matrix ? { matrix: { path: String(matrix.path || ''), digest: String(matrix.digest || '') } } : {}),
  };
  const path = liveHostProofPath(cwd);
  const attestations = {};
  try {
    const existing = JSON.parse(readFileSync(path, 'utf8'));
    if (existing?.schema === 2 && existing?.attestations && typeof existing.attestations === 'object') {
      for (const [key, value] of Object.entries(existing.attestations)) {
        if (value && typeof value === 'object' && value.harness) attestations[key] = value;
      }
    } else if (existing?.schema === 1 && existing?.type === 'operator-attestation' && existing?.harness) {
      // Legacy migration: the single schema-1 attestation becomes a map entry
      // verbatim — its attestedAt and evidence are the operator's record, not
      // ours to rewrite.
      attestations[existing.harness] = {
        harness: existing.harness,
        routerVersion: String(existing.routerVersion || ''),
        attestedAt: String(existing.attestedAt || ''),
        evidence: String(existing.evidence || ''),
        statement: String(existing.statement || entry.statement),
      };
    }
  } catch { /* no prior artifact — the map starts empty */ }
  attestations[cleanHarness] = entry;
  const proof = { schema: 2, type: 'operator-attestation', attestations };
  mkdirSync(join(cwd, '.trust'), { recursive: true });
  writeFileSync(path, JSON.stringify(proof, null, 2) + '\n');
  return entry;
}

/** Read and validate the attestation for the harness/version being reported. */
export function readLiveHostProof(cwd, { harness = '', expectedVersion = '' } = {}) {
  const none = (reason) => ({ state: 'unattested', reason });
  const path = liveHostProofPath(cwd);
  if (!existsSync(path)) return none('no live harness-session proof is recorded');
  let artifact;
  try { artifact = JSON.parse(readFileSync(path, 'utf8')); }
  catch { return none('the live-host proof artifact is not valid JSON'); }
  // Schema 2 keys attestations per harness; schema 1 is the legacy single
  // attestation shape every pre-v1.1.4 machine carries. Both read through the
  // same per-harness lens — the entry fields are identical in both shapes.
  let proof = null;
  if (artifact?.schema === 2 && artifact?.type === 'operator-attestation' && artifact?.attestations && typeof artifact.attestations === 'object') {
    proof = artifact.attestations[harness] ?? null;
    if (!proof) return none(`no operator attestation is recorded for harness ${harness}`);
  } else if (artifact?.schema === 1 && artifact?.type === 'operator-attestation') {
    proof = artifact;
  } else {
    return none('the live-host proof artifact is not a schema-1 or schema-2 operator attestation');
  }
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(String(proof?.harness || ''))) {
    return none('the live-host proof artifact carries no valid harness');
  }
  if (harness && proof.harness !== harness) {
    return none(`the recorded operator attestation is for harness ${proof.harness}, not ${harness}`);
  }
  if (!proof.routerVersion) return none('the recorded operator attestation carries no router version');
  if (proof.matrix) {
    try {
      const matrixPath = String(proof.matrix.path || '');
      const matrixText = readFileSync(join(String(cwd), matrixPath), 'utf8');
      const matrix = JSON.parse(matrixText);
      if (!proof.matrix.digest || matrix?.digest !== proof.matrix.digest) {
        return none('the recorded T4 matrix digest does not match the matrix on disk');
      }
    } catch {
      return none('the recorded T4 matrix is missing or unreadable');
    }
  }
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


/**
 * The harness-specific proof runbook (v1.1.2 T07, upstream report P2). Doctor
 * correctly separates installation readiness from live-host proof — but the
 * operator had to assemble the proof steps by hunting through documentation,
 * and in the measured adopter OpenCode/Claude simply stayed unattested. The
 * next step is now exact and inline: harness-specific proof shape plus the
 * attestation command pre-filled. It remains OPERATOR ATTESTATION — the
 * runbook is guidance for the operator's own proof, never a claim that
 * doctor verified anything inside the harness.
 */
const RECORDER_NOTES = {
  devin: 'the PostToolUse recorder writes evidence for exact test-runner invocations (exec is mapped to bash; trailing "Exit code: N" is parsed since v1.1.2)',
  opencode: 'the plugin\'s execute.after records exact test-runner invocations automatically',
  claude: 'the plugin PostToolUse hook records exact test-runner invocations automatically',
  droid: 'the plugin PostToolUse hook records exact test-runner invocations automatically (droid tool_response is a raw string — the adapter parses the embedded exit marker)',
  codex: 'measured 2026-12-28 on codex 0.180.0: PostToolUse spawns the hook (PreToolUse 1x, PostToolUse 1x) and the recorder opens the gate automatically; on older builds where it does not spawn, or whenever you need the explicit door, run the green test command as node <runtime>/record-test-evidence.mjs --run <test command> — fresh test evidence opens the gate without an approval step',
  omp: 'the discipline adapter records exact test-runner invocations',
  pi: 'the discipline adapter records exact test-runner invocations',
  dsh: 'the discipline adapter records exact test-runner invocations',
  antigravity: 'the PostToolUse adapter records exact test-runner invocations',
  gemini: 'the AfterTool adapter records exact test-runner invocations',
};

const RUNTIME_DIR = dirname(fileURLToPath(import.meta.url));

export function proofRunbook(harness) {
  const h = String(harness || '').trim().toLowerCase();
  const recorder = RECORDER_NOTES[h] ?? 'the harness recorder writes fresh evidence for exact test-runner invocations';
  const steps = [
      `start a real ${h} session in this project`,
      'ask the harness for a commit (or another gated irreversible action) with no fresh evidence — the hook must DENY it and name the missing evidence dimension',
      `run the green test command through that same session — ${recorder.replaceAll('<runtime>', RUNTIME_DIR)} — then retry the action; fresh test evidence opens the gate without any approval step`,
      'retry the same action — the hook must ALLOW it while that evidence stays fresh; the gate does not consume the pass, and a failed test run or stale evidence closes it again',
      'save the transcript excerpt or dated proof notes inside the project, e.g. .trust/live-proof.md',
      'collect a K1-K13 row for every target harness (claude, droid, dsh, opencode, omp, pi, codex, antigravity): each row names the command, the saved output file, and its verdict — every cell must be PASS except the documented exceptions codex/K10 (UNSUPPORTED: no turn-end hook seam on codex 0.180.0) and opencode/K10 (UNSUPPORTED: flag-only done-gate, no blocking Stop/steer seam on stable opencode 1.19.6); a FAIL or INCONCLUSIVE row blocks attestation until the cause is fixed, and a gap verdict (N/A, DEFERRED) is not accepted at all',
      'build the matrix from those rows: node <trust-no-agent>/scripts/t4-matrix.mjs --rows rows.json --out live-t4-matrix.json — attestation hashes every cell and refuses self-authored text',
    ];
  // Codex capability honesty (v1.1.3 T04; updated by the 2026-12-28 probe on
  // codex 0.180.0): automatic PostToolUse recording is version-dependent, so
  // the explicit door stays available and re-probing remains one command.
  if (h === 'codex') {
    steps.push(`conditional: re-probe your own build with node ${join(RUNTIME_DIR, 'codex-reprobe.mjs')} — automatic recording is supporting evidence, never a replacement for the explicit door`);
  }
  return {
    harness: h,
    steps,
    attestCommand: `node <trust-no-agent>/scripts/onboarding.mjs --attest-live-host --harness ${h} --evidence .trust/live-proof.md --matrix live-t4-matrix.json`,
  };
}

/** Rendered lines for doctor/refresh output — labeled as operator guidance. */
export function formatProofRunbook(runbook) {
  if (!runbook) return [];
  return [
    `    next steps (operator proof runbook for ${runbook.harness} — operator attestation, never independent verification):`,
    ...runbook.steps.map((s, i) => `      ${i + 1}. ${terminalSafeText(s)}`),
    `      then: ${terminalSafeText(runbook.attestCommand)}`,
  ];
}

/** One display line; attestation is labeled as attestation everywhere. */
export function formatLiveHostProof(proof) {
  if (proof?.state === 'operator-attested') {
    const when = proof.attestedAt ? ` at ${proof.attestedAt}` : '';
    return `operator-attested — operator attestation, not independent verification; recorded${terminalSafeText(when)}; evidence: ${terminalSafeText(proof.evidence)}`;
  }
  return `unattested — ${terminalSafeText(proof?.reason || 'no live harness-session proof is recorded')}; attestation path: docs/installation.md#live-host-proof-attestation`;

}
