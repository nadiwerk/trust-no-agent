#!/usr/bin/env node
/**
 * automation-auth — scoped pre-authorization for unattended runs (xwf-07,
 * the wiring half of docs/specs/unattended-runs.md).
 *
 * THE TRUST MODEL
 * ---------------
 * An unattended run is a session with no user in it: nobody can sign off an
 * irreversible action mid-run, so the run either deadlocks or the gate gets
 * configured permissive — the spec calls both the same failure. The contract
 * answer is pre-authorization: the user approves the SCOPE once, in
 * `.trust/automation.json`, and the veto path honors exactly that scope.
 *
 * Why the env-var proof is binding: hook processes are spawned by the
 * harness, so process.env is inherited from the LAUNCHING environment — an
 * agent's shell exports never reach it retroactively. A command that sets
 * TNA_AUTOMATION_RUN inline is trying to mint its own proof and is never
 * authorized (the caller checks the command text; see decideBefore).
 *
 * What pre-authorization does NOT relax: invalid configs grant nothing
 * (fail-closed through the same lint the spec defines), escalate always wins,
 * and irreversibles with no verb mapping (rm -rf) are never in scope. The
 * evidence requirements for COMMITS (fresh test pass + valid receipt) are a
 * separate honesty layer this module never touches — automation covers the
 * authorization dimension of irreversibles, never the truth dimension.
 *
 * Pure seam: no writes, env/root/now injectable. Zero dependencies beyond
 * automation-lint.
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { lintAutomation } from './automation-lint.mjs';

export const AUTOMATION_ENV = 'TNA_AUTOMATION_RUN';

/**
 * Map an irreversible-pattern hit to its spec action verb — or null when the
 * action has no verb and is therefore never pre-authorizable. `rm -rf`
 * unmapped by design: bulk deletion is the one irreversible no run should
 * perform silently, whatever its rung.
 */
const VERB_MAP = [
  ['yarn npm publish', 'publish'],
  ['npm publish', 'publish'],
  ['pnpm publish', 'publish'],
  ['yarn publish', 'publish'],
  ['gh release create', 'publish'],
  ['gh pr merge', 'pr'],
  ['git push', 'push'],
  ['git commit', 'commit'],
];

export function actionVerb(hit) {
  if (!hit) return null;
  const h = String(hit).toLowerCase();
  for (const [pattern, verb] of VERB_MAP) if (h.includes(pattern)) return verb;
  return null;
}

/**
 * Resolve the pre-authorization for this session, or null when any link in
 * the proof chain is missing. Fail-closed at every step: no env proof, no
 * file, unparseable file, lint findings, unknown run id — each is null.
 *
 * @returns {null | {runId: string, allowed: Set<string>, escalate: Set<string>}}
 */
export function automationAuthorization({ env = process.env, root = process.cwd(), now = new Date() } = {}) {
  const runId = env?.[AUTOMATION_ENV];
  if (!runId || typeof runId !== 'string') return null;
  const file = join(root, '.trust', 'automation.json');
  if (!existsSync(file)) return null;
  let text;
  try { text = readFileSync(file, 'utf8'); } catch { return null; }
  const lint = lintAutomation(text, { now });
  if (!lint.ok) return null; // a config with findings grants nothing — fail-closed
  const run = lint.runs.find((r) => r && r.id === runId);
  if (!run) return null;
  return {
    runId,
    allowed: new Set(Array.isArray(run.allowedActions) ? run.allowedActions : []),
    escalate: new Set(Array.isArray(run.escalate) ? run.escalate : []),
  };
}

/**
 * True when the command text mints its own proof — an inline assignment of
 * the env var. Such a command is never authorized regardless of config.
 */
export function selfAssignsProof(command) {
  if (typeof command !== 'string') return false;
  return new RegExp(`(^|[\\s;&|])${AUTOMATION_ENV}=`).test(command);
}
