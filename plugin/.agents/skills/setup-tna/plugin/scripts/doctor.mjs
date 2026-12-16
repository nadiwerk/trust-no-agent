#!/usr/bin/env node
/**
 * trust-no-agent doctor — installation self-check for adopters.
 * Pure Node, zero dependencies. Run: node scripts/doctor.mjs
 *   (from inside the project whose installation you want to check; the script
 *   may live in a trust-no-agent clone — canonical skill names are read from
 *   its own ../skills when present, so a clone can doctor any project.)
 * Exit 0 = installation healthy. Exit 1 = an enforcement gap found.
 *
 * Checks an adopter's installation against the documented install contract:
 *  C1. Router present — repo mode requires AGENTS.md + WORKFLOW.md; adopter
 *      mode accepts any router file the project's harness reads (merge path).
 *  C2. Git hooks active: core.hooksPath set to a dir holding pre-commit +
 *      commit-msg (and, in repo mode, every tracked hook present and identical
 *      to its tracked copy).
 *  C3. Every canonical skill exists in at least one harness discovery path:
 *      ./skills (repo / clone-on-demand), project .agents/.opencode/.claude/
 *      skills dirs, or ~/.agents/skills (agentskills.io standard).
 *  C4. Ledger ready: .trust/ either absent-but-creatable on first ship-log
 *      (warn) or present and confirmed gitignored.
 *  C5. Corrective tier enforced: a ledger with entries but no .trust/lessons.md
 *  C7. Ledger audit (M1–M8) — the M8 half is fed the tier text so a repair
 *      entry with no lesson dated with it is a configurable lead, not silence.
 *      warns during a 14-day grace period (measured from the oldest dated
 *      ledger entry, ship-log `## YYYY-MM-DD` headers), then FAILS — after
 *      grace, lesson capture is mandatory, not optional. Test override:
 *      TNA_DOCTOR_GRACE_DAYS. Decision logic lives in corrective-tier.mjs.
 *  C14. Discipline floor resolvable from the project's own router files —
 *      the mechanical form of installation.md §Verify step 5 ("the Iron Laws
 *      must be recitable from the project's own files"). A merged adoption
 *      that dropped a gate section fails here even while every file C1
 *      checks still exists.
 *
 * Lane split (whale paydown, the F29 pattern of gate-hook.mjs -> gate-floor/
 * gate-prompt/gate-fastpath/gate-veto): output rendering lives in
 * doctor-report.mjs, structural checks in doctor-structure-checks.mjs, skill
 * discovery/currency in doctor-skill-checks.mjs, ledger audits in
 * doctor-ledger-checks.mjs, runtime/floor probes in doctor-runtime-checks.mjs,
 * and harness readiness/install currency in doctor-readiness.mjs. This
 * entrypoint keeps only canonical skill discovery plus the original ordering
 * of those checks — the CLI surface, exit codes, and output bytes are the
 * compatibility contract pinned by the doctor tests.
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDoctorReport, printDoctorSummary } from './doctor-report.mjs';
import { runStructureChecks } from './doctor-structure-checks.mjs';
import { runSkillChecks } from './doctor-skill-checks.mjs';
import { runLedgerChecks } from './doctor-ledger-checks.mjs';
import { runRuntimeChecks } from './doctor-runtime-checks.mjs';
import { runHarnessReadiness, checkPayloadFreshness, checkInstalledPluginFreshness } from './doctor-readiness.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_SKILLS = join(ROOT, 'skills');
// Used only when doctor runs outside a trust-no-agent clone (no ../skills to
// read). Kept in sync with the repo layout; a clone run reads the filesystem.
const FALLBACK_SKILLS = [
  'breakpoint', 'make-it-so',
  'expect-fail', 'root-cause', 'roast-my-code', 'receipts', 'no-thanks',
  'pr-flow', 'setup-tna', 'slice-it',
];

const cwd = process.cwd();
const report = createDoctorReport(cwd);
const { problems, notes, knownPinned, knownPins, pass, warn, fail } = report;

// ---- canonical skill names: filesystem truth in repo mode, fallback list otherwise ----
let skillNames = FALLBACK_SKILLS;
if (existsSync(REPO_SKILLS)) {
  const names = [];
  for (const cat of readdirSync(REPO_SKILLS)) {
    const catDir = join(REPO_SKILLS, cat);
    if (!statSync(catDir).isDirectory()) continue;
    for (const skill of readdirSync(catDir)) {
      if (statSync(join(catDir, skill)).isDirectory() && existsSync(join(catDir, skill, 'SKILL.md')))
        names.push(skill);
    }
  }
  if (names.length) skillNames = names.sort();
}

console.log(`trust-no-agent doctor — checking ${cwd}`);
console.log(`expects ${skillNames.length} skills (${skillNames.join(', ')})`);

const { repoMode, hooksWired } = runStructureChecks({ cwd, ROOT, pass, warn, fail });
const { skillsFound } = runSkillChecks({ cwd, ROOT, skillNames, pass, warn, fail });
await runLedgerChecks({ cwd, ROOT, repoMode, pass, warn, fail });
const { gateHookAdapterSelfTest } = await runRuntimeChecks({ cwd, ROOT, repoMode, hooksWired, skillsFound, pass, warn, fail });
const readiness = runHarnessReadiness({ cwd, pass, warn, gateHookAdapterSelfTest });
checkPayloadFreshness({ cwd, ROOT, pass, warn });
checkInstalledPluginFreshness({ ROOT, pass, warn });
printDoctorSummary({ problems, notes, knownPinned, knownPins, warn, ...readiness });
