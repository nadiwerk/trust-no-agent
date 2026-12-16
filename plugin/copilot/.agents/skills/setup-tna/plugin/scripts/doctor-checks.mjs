#!/usr/bin/env node
/**
 * Doctor decision logic, extracted so the fail-first test can import it
 * without running doctor's CLI side effects (same pattern as
 * corrective-tier.mjs, which holds C5/C6).
 *
 * Contract: these are the checks that decide whether an ADOPTER's installation
 * is healthy. Two of them were wrong in a way that only a real adopter could
 * reveal (2026-09-19 stress test against a 6-day, 71-commit project):
 *
 *  - C2 assumed the adopter sets `core.hooksPath` to the framework's own hooks
 *    dir. The documented install copies skills, not scripts — so the check
 *    FAILED on a correctly-installed project and taught the adopter to ignore
 *    doctor.
 *  - C7 hardcoded `.trust/progress.txt`; the adopter convention is
 *    `progress.txt` at the project root, so the audit never ran on the ledger
 *    it exists to check.
 *  - M4 (`mandatoryMentions`) was computed by auditLedger and consumed by
 *    nobody: the component built to expose the blind spot was itself dead.
 */

/**
 * C2 — are git hooks wired for this project's mode?
 *
 * repo mode: the project IS a trust-no-agent checkout, so the strict contract
 *   holds (hooksPath set, dir complete, matching the tracked copies).
 * adopter mode: the project copied skills only. The contract is weaker and
 *   honest about it — SOME hook must exist (any custom guard counts), and
 *   nothing here is an installation defect, so the level never reaches `fail`.
 *
 * @returns {{level: 'pass'|'warn'|'fail', message: string}}
 */
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

import { resolve as resolvePath } from 'node:path';

// The router filenames a project may carry, canonical order. One declaration
// for every checker that scans for a router file (roast r2 standards #3);
// the devin hook adapter keeps its own copy because a copied adapter must be
// self-contained — sync it here: veto-hooks/devin/hook.mjs `routers` literal.
export const ROUTER_CANDIDATES = ['AGENTS.md', 'WORKFLOW.md', 'CLAUDE.md', 'GEMINI.md'];

export const resolveHooksDir = (cwd, hooksPath) => resolvePath(cwd, hooksPath);

/**
 * C2 shim detection (ticket 9 v1.1.0, G2) — zeron-managed machines install
 * dispatcher shims (1182B uniform, written by commit_credit.rs) that delegate
 * to the repository's own hook and add co-author credit. They are never
 * byte-copies BY DESIGN, so byte-comparing them against the tracked copy is a
 * false positive whose suggested repair would break the delegation. The
 * correct audit: recognize the dispatcher signature, then grade the
 * delegation TARGET against the tracked copy instead.
 *
 * Returns null when nothing is wrong (byte-identical non-shim), matching the
 * caller's continue-on-null shape; otherwise a level/message verdict.
 */
export const SHIM_SIGNATURE = /commit_credit\.rs|Zeron: run this repository's own hook/;

export function shimHookVerdict({ installedText, trackedText, targetText, targetExists }) {
  if (!SHIM_SIGNATURE.test(installedText)) {
    if (installedText === trackedText) return null;
    return { level: 'warn', message: "differs from the repo's tracked copy" };
  }
  if (!targetExists) {
    return { level: 'warn', message: 'is a dispatcher shim whose delegation target is missing — enforcement silently absent. Reinstall the tracked hook into the shim target' };
  }
  if (targetText !== trackedText) {
    return { level: 'warn', message: "is a dispatcher shim whose delegation target differs from the repo's tracked copy" };
  }
  return { level: 'pass', message: 'is a dispatcher shim delegating to the current tracked copy' };
}

/**
 * Repository git-hook coverage as recorded by onboarding. This is deliberately
 * separate from harness adapter health: an adopter can have active harness
 * enforcement while the repository hook layer is explicitly absent.
 */
export function repositoryHookCoverageVerdict({ coverage = null, repositoryHooksActive = false } = {}) {
  if (!coverage || typeof coverage.state !== 'string' || coverage.state === '') {
    return {
      level: repositoryHooksActive ? 'pass' : 'warn',
      message: `repository git-hook enforcement: ${repositoryHooksActive ? 'active' : 'unverified'} — no onboarding coverage record`,
    };
  }
  const suffix = coverage.reason ? ` — ${coverage.reason}` : '';
  if (coverage.state === 'active') {
    if (repositoryHooksActive) return { level: 'pass', message: `repository git-hook enforcement: active${suffix}` };
    return { level: 'warn', message: `repository git-hook enforcement: active recorded, but no complete hook currently resolves — stamp and filesystem disagree${suffix}` };
  }
  if (coverage.state === 'absent' || coverage.state === 'declined') {
    return { level: 'pass', message: `repository git-hook enforcement: ${coverage.state}${suffix}` };
  }
  if (coverage.state === 'unsupported') {
    return { level: 'warn', message: `repository git-hook enforcement: unsupported${suffix}` };
  }
  return { level: 'warn', message: `repository git-hook enforcement: unknown state ${JSON.stringify(coverage.state)}${suffix}` };
}

export function hookVerdict({ mode, hooksPath, hasPre, hasMsg, preRunnable = hasPre, msgRunnable = hasMsg, customHookExists }) {
  if (mode === 'repo') {
    if (!hooksPath)
      return { level: 'fail', message: 'core.hooksPath not set — enforcement inactive. Run: git config core.hooksPath scripts/hooks' };
    if (!hasPre || !hasMsg)
      return { level: 'fail', message: `hooks dir "${hooksPath}" lacks ${hasPre ? '' : 'pre-commit '}${hasMsg ? '' : 'commit-msg'}` };
    if (!preRunnable || !msgRunnable)
      return { level: 'fail', message: `hooks dir "${hooksPath}" has non-executable ${preRunnable ? '' : 'pre-commit '}${msgRunnable ? '' : 'commit-msg'}`.trim() };
    return { level: 'pass', message: `git hooks active (core.hooksPath=${hooksPath})` };
  }
  // adopter mode. A SET hooksPath is still a claim about enforcement, so it is
  // held to the same completeness bar — reporting PASS for a path pointing at an
  // empty dir is the false green this whole review pass exists to remove
  // (roast finding 2026-09-19).
  if (hooksPath) {
    if (preRunnable || msgRunnable) return { level: 'pass', message: `git hooks active (core.hooksPath=${hooksPath})` };
    if (hasPre || hasMsg) return {
      level: 'warn',
      message: `core.hooksPath is set to "${hooksPath}" but its pre-commit/commit-msg hook files are not executable — the path claims enforcement it does not provide`,
    };
    return {
      level: 'warn',
      message: `core.hooksPath is set to "${hooksPath}" but that dir holds no pre-commit/commit-msg hook — the path claims enforcement it does not provide`,
    };
  }
  if (customHookExists) return { level: 'pass', message: 'project carries its own git hook(s)' };
  return {
    level: 'warn',
    message: 'no git hook found — nothing runs before a commit in this project; add one if you want the repo rules enforced mechanically (see docs/installation.md)',
  };
}

/**
 * C4 — which ledger does this project actually keep?
 * Upstream convention is `.trust/progress.txt` (private, gitignored); the
 * adopter router's convention is `progress.txt` at the root (tracked). Both are
 * legitimate writers; the audit must read whichever exists.
 *
 * When BOTH exist the choice is not neutral: a reader that silently prefers one
 * lets a second, emptier file shadow the real ledger and report "clean" — the
 * audited party selecting what the audit reads. `shadowed` is returned so the
 * caller can say so out loud (roast finding 2026-09-19).
 *
 * @returns {{path: string|null, shadowed: string|null}}
 */
/**
 * Enforcement-liveness beacon surfacing (F26 detector, 2026-12-16). The beacon
 * (.trust/tna-enforcement-alive.json) is written by gate-hook on SessionStart —
 * a project whose ledger shows activity but carries no beacon either ran all
 * its sessions before the beacon existed (1.1.4) or ran them with enforcement
 * silently inert, which is the un reproducible droid cold-start anomaly made
 * visible. The verdict cannot distinguish the two — the message says both.
 * Direction care: ledger activity AFTER a beacon is the healthy order (beacon
 * at session start, ledger at close), so only total absence is a signal.
 */
export function enforcementBeaconVerdict({ beaconExists = false, beaconTs = null, ledgerExists = false } = {}) {
  if (!beaconExists && !ledgerExists) return null;
  if (!beaconExists) {
    return {
      level: 'warn',
      message: 'no enforcement-liveness beacon in .trust — sessions here either predate 1.1.4 (the beacon did not exist) or ran with enforcement silently inert, the F26 cold-start window; a fresh session on the current install writes one at SessionStart — its continued absence is the anomaly made visible',
    };
  }
  const age = beaconTs ? `last signal ${beaconTs}` : 'timestamp unreadable';
  return { level: 'pass', message: `enforcement-liveness beacon present (${age})` };
}

export function pickLedgerPath({ hasTrustLedger, hasRootLedger }) {
  if (hasTrustLedger && hasRootLedger) return { path: '.trust/progress.txt', shadowed: 'progress.txt' };
  if (hasTrustLedger) return { path: '.trust/progress.txt', shadowed: null };
  if (hasRootLedger) return { path: 'progress.txt', shadowed: null };
  return { path: null, shadowed: null };
}

/**
 * C7b — M4 blind spot: a MANDATORY skill with ZERO `Loaded:` mentions while
 * entries in its domain were audited. This is the 47-receipts-vs-0 signal the
 * audit computes; surfacing it is what makes the audit's own finding real to a
 * reader instead of a number in a JSON blob nobody opens.
 *
 * `mandatoryMentions` carries domain hits ledger-wide, so this reports the
 * skills that are never named — it cannot claim a specific skill's domain went
 * untouched (the marker scan is shared across the three). The message says what
 * is actually known (roast finding 2026-09-19).
 *
 * @param {{mandatoryMentions?: Array<{skill: string, count: number, domainTouched: boolean}>}} input
 * @returns {string[]} one message per blind-spotted skill
 */
export function blindSpotWarning({ mandatoryMentions = [] } = {}) {
  return mandatoryMentions
    .filter((m) => m.count === 0 && m.domainTouched)
    .map(
      (m) =>
        `${m.skill} is never named in a "Loaded:" line in this ledger, while entries here do touch the MANDATORY-skill domains — either it never loads in this project, or the trail is unwritten; both are worth a look (AGENTS.md §2)`,
    );
}

/**
 * C8 — mandatory-gate: is the mechanical pre-gate classifier installed and
 * passing? (docs/specs/mandatory-gate.md, ticket 03.) The gate is the
 * mechanical boundary of MANDATORY skill routing (AGENTS.md §2); a broken or
 * missing gate means the boundary is prose-only again.
 *
 * Two strictness levels, the C2 lesson applied: repo mode (this IS a
 * trust-no-agent checkout) gets the strict contract — a missing or failing
 * gate is a FAIL-level installation defect. Adopter mode (skills copied,
 * scripts not) gets WARN — the gate is not part of the documented adopter
 * install, so its absence is not a defect, only a lost capability.
 *
 * Absence of the self-TEST is its own fact, not a shade of redness (origin
 * 2026-11-01, measured on a real install): the distributed payload ships
 * `mandatory-gate.mjs` and never `mandatory-gate.test.mjs` (`sync-payloads.mjs`
 * mirrors same-name `.mjs` only), so folding "no test file" into "self-test
 * failed" accused a green classifier of drift in every payload-based install.
 * A tracked test missing from a checkout is a defect; a test the distribution
 * never carries is a lost capability — the C2 lesson applies unchanged.
 *
 * @returns {{level: 'pass'|'warn'|'fail', message: string}}
 */
export function gateVerdict({ gateExists, gateTestExists = true, gateSelfTestPasses, mode }) {
  if (!gateExists) {
    if (mode === 'repo')
      return { level: 'fail', message: 'mandatory-gate script missing — MANDATORY routing has no mechanical boundary. Restore scripts/mandatory-gate.mjs (spec: docs/specs/mandatory-gate.md)' };
    return { level: 'warn', message: 'mandatory-gate script not installed (adopter mode) — MANDATORY routing runs on the router prose and the ledger Loaded: trail alone' };
  }
  if (!gateTestExists) {
    if (mode === 'repo')
      return { level: 'fail', message: 'mandatory-gate self-test file missing — scripts/mandatory-gate.test.mjs is tracked and run by CI, so its absence means this checkout cannot prove the classifier. Restore it from the repo' };
    return { level: 'warn', message: 'mandatory-gate self-test not shipped with this install — payloads carry the gate, not its test file, so the classifier runs here but cannot prove itself; run node scripts/mandatory-gate.test.mjs from a source checkout' };
  }
  if (!gateSelfTestPasses)
    return { level: 'fail', message: 'mandatory-gate self-test fails — the classifier drifts from its keyword tables; run node scripts/mandatory-gate.test.mjs and reconcile before trusting the audit gate findings' };
  return { level: 'pass', message: 'mandatory-gate active — mechanical boundary check for MANDATORY skill routing (keyword signal, not proof)' };
}

/**
 * C9 — does the plugin manifest's version agree with the install stamp?
 *
 * The stamp (.trust/tna-version) records what an install path wrote; the plugin
 * manifest records what the Claude Code plugin advertises. They are two writers
 * of one fact, so a disagreement means one of them is lying — and until this
 * check existed, only the stamp was ever read. Observed 2026-09-27: the stamp
 * said 0.1.20 while the installed plugin.json said 0.1.16, and doctor reported
 * the install healthy.
 *
 * Warn-level, never fail: a stale manifest breaks no gate, it misreports a
 * version. And the repair is a user decision (Iron Law 4 territory — it is a
 * write to an installed artifact), so the message points at the documented
 * update path rather than prescribing an edit.
 *
 * Degrades to `pass` when either side is absent: a non-plugin install legitimately
 * has no manifest, and C6 already owns the unstamped case.
 *
 * @returns {{level: 'pass'|'warn', message: string}}
 */
export function manifestVerdict({ stampVersion = '', manifestVersion = '', manifestPath = 'plugin.json' } = {}) {
  if (!stampVersion || !manifestVersion) return { level: 'pass', message: '' };
  if (stampVersion === manifestVersion) return { level: 'pass', message: '' };
  return {
    level: 'warn',
    message:
      `plugin manifest version disagrees with the install stamp: ${manifestPath} says v${manifestVersion}, ` +
      `.trust/tna-version says v${stampVersion} — two writers of one fact, so one is stale. Compare the ` +
      `manifest against the upstream release and update it through the documented path (docs/installation.md ` +
      `"Updating"); the update is a user decision, and this is a write to an installed artifact.`,
  };
}

/**
 * C8b — adopter-mode gate OVERLAP note (audit 2026-09-29, corrected the same day).
 *
 * First design: suppress the gate findings when they duplicate M1. Measurement
 * killed it. On the real adopter ledger the gate flagged 33 trail-less entries,
 * of which only 11 also tripped a literal marker — 22 findings the literal audit
 * cannot see at all, which is the gate doing exactly its job. A filter that
 * removed 'duplicates' would have deleted two thirds of the real signal. The
 * design was wrong, the check that would have shipped it was wrong in the same
 * direction, and the numbers are what caught it.
 *
 * So the verdict annotates instead of filtering: the reader sees how many of the
 * gate findings overlap the literal audit and how many are unique to the gate.
 * Nothing is hidden, and the duplication that DOES exist (one entry, two lines)
 * is legible as a number rather than as a repeated paragraph.
 *
 * @param {{gateFindings?: number, literalFindings?: number}} input
 * @returns {{reported: number, overlapping: number, unique: number, message: string}}
 */
/**
 * Ledger-audit display rollup (A, Master 2026-10-14): a developer's dense
 * ledger turns the doctor into a wall of numbered warnings that reads like a
 * broken install — "47 findings" on a healthy install (exit 0, all warnings).
 * One line: the total, the per-kind counts, and the warn-only fact, so the
 * reader sees at a glance that nothing is broken. Returns null when there is
 * nothing to summarize.
 */
export function rollupLedgerFindings({ findings = [], total = null } = {}) {
  if (!findings.length) return null;
  const byKind = new Map();
  for (const f of findings) byKind.set(f.kind, (byKind.get(f.kind) || 0) + 1);
  const parts = [...byKind.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} (${n})`);
  const t = total ?? findings.length;
  return `${t} finding(s) — ${parts.join(', ')} — all warnings, the install is healthy (exit 0)`;
}

/**
 * C10 — per-harness ADAPTER check (2026-10-25).
 *
 * The doctor verified the router, git hooks, skills and ledger, but never the
 * file that actually enforces the veto on omp/pi/dsh. Measured the same day:
 * the installed pi and omp discipline adapters both DIFFERED from the shipped
 * copies while `doctor.mjs` printed "installation healthy". A self-check that
 * cannot see the enforcement layer is checking the wrong half of the install.
 *
 * Levels: an absent adapter is WARN (the layer is simply missing — the operator
 * may have installed only skills); a drifted one is WARN naming both hashes
 * (an older adapter is still a working gate); a dsh plugin present without its
 * `cordis.patch.yml` row is WARN as `unregistered`, because a file in a plugins
 * dir that no patch row loads is not an installed layer. Never FAIL: the repair
 * is a write to an installed artifact, which is the operator's decision
 * (Iron Law 4), and a stale adapter breaks no gate by itself.
 *
 * @param {{harness?: string, adapters?: Array<{path: string, state: 'current'|'missing'|'drift'|'unregistered'|'source-missing', installed?: string, shipped?: string}>}} input
 * @returns {{level: 'pass'|'warn', message: string}}
 */
export function adapterVerdict({ harness = 'unknown', adapters = [] } = {}) {
  if (!adapters.length) {
    return {
      level: 'pass',
      message: 'copied-adapter check not applicable — no omp/pi/dsh harness detected here (opencode/Claude Code/Codex install their hooks through the plugin payload instead)',
    };
  }
  const defects = adapters.filter((a) => a.state !== 'current');
  if (!defects.length) {
    return { level: 'pass', message: `harness-level enforcement active — ${adapters.length} adapter(s) current for ${harness} (bytes match the shipped copy)` };
  }
  const lines = defects.map((a) => {
    if (a.state === 'missing') return `${a.path} is missing (run node scripts/onboarding.mjs --refresh)`;
    if (a.state === 'source-missing') return `${a.path} shipped source not found — drift cannot be verified (the detector cannot locate the reference tree; check the repo layout)`;
    if (a.state === 'unregistered') {
      if (Array.isArray(a.missingRegistrations) && a.missingRegistrations.length)
        return `${a.path} is missing required registration(s): ${a.missingRegistrations.join(', ')} (re-run onboarding --refresh)`;
      if (harness === 'dsh') return `${a.path} exists but no cordis.patch.yml row loads it — the profile boots without this plugin (re-run onboarding --refresh)`;
      return `${a.path} exists but its required harness registration is missing (re-run onboarding --refresh)`;
    }
    return `${a.path} DIFFERS from the shipped copy (installed ${String(a.installed ?? '?').slice(0, 12)}, shipped ${String(a.shipped ?? '?').slice(0, 12)}) — re-run node scripts/onboarding.mjs --refresh`;
  });
  return {
    level: 'warn',
    message: `harness-level enforcement defect — ${defects.length} adapter defect(s) for ${harness} (of ${adapters.length} checked): ${lines.join('; ')}`,
  };
}

/**
 * C11 — is the INSTALLED skill payload current? (omp fix-list #3, 2026-10-25.)
 *
 * The payload under `~/.agents/skills/setup-tna/` (and `~/.omp/agent/skills/`)
 * is what a fresh install actually copies from. Measured: it held a 3382-byte
 * `tna-veto.ts` from before 2026-10-25 (only `toolName === "bash"`, no recorder)
 * and an `onboarding.mjs` with no `--refresh`, while doctor PASSed on the live
 * adapters and said nothing about the payload the NEXT install would use. An
 * adopter following the skill's own instruction therefore got a veto that could
 * never open — a wall, not a gate.
 *
 * WARN, never fail: the live install may be perfectly current; what is stale is
 * the distribution copy. The repair is a sync, which writes to a shared dir and
 * is the operator's decision.
 *
 * @param {{pairs?: Array<{installed: string, state: 'current'|'drift'|'missing', installedHash?: string, shippedHash?: string}>}} input
 * @returns {{level: 'pass'|'warn', message: string}}
 */
/** The install root of a payload file — the path through its `setup-tna` dir. */
function payloadRootOf(installed) {
  const m = /^(.*?setup-tna)[\\/]/.exec(String(installed).replace(/\\/g, '/'));
  return m ? m[1] : String(installed);
}

/**
 * Byte currency across the WHOLE payload (ticket 9 v1.1.0, G3) — the
 * pre-ticket-9 check compared four fixed enforcement files, so skill prose
 * could sit a release behind while doctor reported the version label as
 * current (measured 2026-12-08: root-cause 6463B installed vs 6619B
 * canonical, doctor green). Currency is a byte property, not a version
 * property: walk the shipped tree, and for every file that exists in both,
 * grade current/drift by hash. Files present only in shipped are NOT drift
 * — a partial install is a different finding than a stale one; files
 * present only in the install are local additions, equally not drift.
 *
 * Cost bound: the shipped tree is ~115 files / 1.3MB — hashing it per
 * installed root is noise next to the rest of the doctor suite.
 */
export function collectPayloadPairs({ shippedRoot, installedRoot }) {
  const pairs = [];
  const sha = (p) => {
    try { return createHash('sha256').update(readFileSync(p)).digest('hex'); } catch { return ''; }
  };
  const walk = (dir, rel) => {
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) { walk(join(dir, e.name), r); continue; }
      if (!e.isFile()) continue;
      const installed = join(installedRoot, ...r.split('/'));
      if (!existsSync(installed)) continue;
      const a = sha(installed);
      const b = sha(join(dir, e.name));
      pairs.push({ installed, state: a === b ? 'current' : 'drift', installedHash: a.slice(0, 12), shippedHash: b.slice(0, 12) });
    }
  };
  walk(shippedRoot, '');
  return pairs;
}

export function payloadDriftVerdict({ pairs = [] } = {}) {
  if (!pairs.length) {
    return { level: 'pass', message: 'installed skill payload: not present on this machine (nothing to compare)' };
  }
  const bad = pairs.filter((p) => p.state !== 'current');
  if (!bad.length) {
    return { level: 'pass', message: `installed skill payload: ${pairs.length} file(s) current` };
  }
  // Sync-offer (T6, 2026-11-29): group drift by install root so the repair
  // names each stale location — a single generic line sent the operator
  // hunting across every skills dir on the machine.
  const byRoot = new Map();
  for (const p of bad) {
    const root = payloadRootOf(p.installed);
    if (!byRoot.has(root)) byRoot.set(root, []);
    byRoot.get(root).push(p.installed);
  }
  const names = bad.slice(0, 3).map((p) => p.installed).join(', ');
  const repairs = [...byRoot.entries()].map(([root, files]) =>
    `Repair: re-copy skills/meta/setup-tna/ over ${root} from a trust-no-agent checkout (${files.length} file(s) stale)`);
  return {
    level: 'warn',
    message: `installed skill payload is STALE at ${byRoot.size} location(s) (${bad.length} of ${pairs.length} file(s)): ${names}${bad.length > 3 ? ', …' : ''} — an install from this payload would copy an old adapter. ${repairs.join('; ')}, then re-run node scripts/onboarding.mjs --refresh.`,
  };
}

/**
 * C12 — the REAL installed Claude Code plugin, compared to the repo version.
 * (audit-run-blockers #9, measured 2026-10-25.)
 *
 * C9 looked for `~/.claude/plugins/<name>/.claude-plugin/plugin.json`, a path
 * Claude Code never creates; installs live at
 * `~/.claude/plugins/cache/<marketplace>/<plugin>/<version>/` and the source of
 * truth is `~/.claude/plugins/installed_plugins.json`. Because the first path
 * was always absent, the version check never ran: a 0.1.50 install sat beside a
 * 0.1.52 repo while doctor printed "skills version current" (that stamp is the
 * PROJECT's version, not the plugin's). The stale plugin still had the
 * pre-0.1.52 classifier, so `git -C . commit` and `git --no-pager push` were
 * ALLOWED in the harness that was actually running.
 *
 * @param {{repoVersion?: string, installed?: Array<{name: string, version: string, installPath?: string}>}} input
 * @returns {{level: 'pass'|'warn', message: string}}
 */
export function installedPluginVerdict({ repoVersion = '', installed = [] } = {}) {
  if (!installed.length) {
    return { level: 'pass', message: 'Claude Code plugin not installed on this machine (nothing to compare)' };
  }
  const older = installed.filter((p) => repoVersion && p.version !== repoVersion);
  if (!older.length) {
    return { level: 'pass', message: `Claude Code plugin current (v${repoVersion})` };
  }
  const detail = older.map((p) => `${p.name} v${p.version}${p.installPath ? ` at ${p.installPath}` : ''}`).join('; ');
  return {
    level: 'warn',
    message: `Claude Code plugin is STALE: ${detail} while this repo is v${repoVersion} — the installed copy carries an older classifier, so gate holes fixed upstream are still open in the harness you are running. Update it through the plugin manager: claude plugin marketplace update trust-no-agent (or remove + re-add per docs/installation.md "Updating") — doctor never writes the shared plugin cache itself; that decision is the operator's.`,
  };
}

/**
 * Grandfather verdict (onboarding ticket 08; spec AC12). A working install
 * with no consent stamp gets a WARN naming the onboarding CLI — never a
 * fail, so the update never reddens a machine that already works. A fresh
 * tree (no stamp, no working signal) is silent.
 */
export function grandfatherVerdict({ hooksWired = false, skillsFound = false } = {}) {
  if (hooksWired || skillsFound)
    return { level: 'warn', message: 'type /setup-tna in your chat session to onboard (terminal fallback: node scripts/onboarding.mjs) — a working install has no consent stamp yet' };
  return { level: 'pass', message: 'no onboarding stamp and no working-install signal (fresh tree)' };
}

export function gateFindingVerdict({ gateFindings = 0, literalFindings = 0 } = {}) {
  // The module emits gate findings only for trail-less entries, so the overlap is
  // bounded by the smaller population; the subtraction is an upper bound on
  // same-entry duplication, which is the honest number to print (never a claim
  // of exact entry identity — the findings carry dates, not entry ids).
  const overlapping = Math.min(gateFindings, literalFindings);
  const unique = gateFindings - overlapping;
  const message =
    unique > 0
      ? `${gateFindings} gate finding(s) — ${unique} unique to the gate (the literal audit could not see these phrasings), ${overlapping} alongside an entry the literal audit already flags`
      : `${gateFindings} gate finding(s), all on entries the literal audit already flags`;
  return { reported: gateFindings, overlapping, unique, message };
}

/**
 * Overlay registry verdict (decision-composition ticket 04; spec AC9/AC10/AC16).
 * Pure: takes the registry scan result plus the budget-omission count computed
 * against the same canonical floor the session receives. Defects are FAIL (the
 * adopter must fix them); budget omission is WARN carrying a number (never
 * silent); an absent tier is optional (pass).
 */
export function overlayVerdict({ errors = [], entryCount = 0, omittedCount = 0, tierPresent = false }) {
  if (!tierPresent) return { level: 'pass', lines: ['overlay tier not present (optional — .trust/skills-overlay/)'] };
  const lines = [];
  let level = 'pass';
  for (const e of errors) { lines.push(`overlay defect: ${e}`); level = 'fail'; }
  if (omittedCount > 0) {
    lines.push(`overlay budget: ${omittedCount} overlay(s) omitted by the session floor budget (canonical-first — the core floor is unaffected)`);
    if (level !== 'fail') level = 'warn';
  }
  if (!errors.length) lines.push(`${entryCount} overlay(s) validated (add-only; user:-marked in the floor)`);
  return { level, lines };
}

/**
 * Hook-target liveness (C13). A hook config pointing at a file that does not
 * exist is a dead gate wearing a green face — measured adopter incident
 * (2026-11-16): .claude/settings.local.json invoked a delegation-brief script
 * for days while the script existed only on another branch; every delegation
 * ran ungated and every hook call failed silently.
 *
 * extractHookTargets walks a parsed hook-config object and collects every
 * project-relative file a command string names:
 *   - `${CLAUDE_PROJECT_DIR}/x`, `${DEVIN_PROJECT_DIR}/x`, `$CLAUDE_PROJECT_DIR/x`
 *   - `node scripts/x`, `node .devin/scripts/x`, `node .trust/x`, `node .claude/x`
 *   - `sh scripts/x`, `bash .trust/x`, `sh .claude/x`
 * A target behind a `[ ! -f <path> ]`/`[ -f <path> ]` guard is OPTIONAL by the
 * config's own declaration (conditional hook) and never counts as missing.
 * Pure: returns {target, optional} pairs; existence is checked by the caller.
 */
export function extractHookTargets(config) {
  const out = [];
  const strings = [];
  const walk = (v) => {
    if (typeof v === 'string') strings.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(config);

  for (const cmd of strings) {
    const guarded = new Set();
    for (const m of cmd.matchAll(/\[\s*!?\s*-f\s+([^\s\]]+)\s*\]/g)) guarded.add(m[1]);
    const push = (rel) => {
      if (!rel) return;
      const target = rel.replace(/^\.?\//, '').replace(/^["']|["']$/g, '');
      if (!target || target.startsWith('/') || /^[A-Za-z]:/.test(target)) return;
      out.push({ target, optional: guarded.has(rel) || guarded.has(`./${target}`) || guarded.has(target) });
    };
    for (const m of cmd.matchAll(/\$\{?[A-Z_]*PROJECT_DIR\}?([^\s"'`]+)/g)) push(m[1]);
    for (const m of cmd.matchAll(/(?:^|[\s;|&])(?:node|sh|bash)\s+((?:\.\w+\/)?(?:scripts|\.devin\/scripts|\.trust|\.claude)\/[^\s"'`]+)/g)) push(m[1]);
  }
  const seen = new Set();
  return out.filter((t) => (seen.has(t.target) ? false : (seen.add(t.target), true)));
}

/**
 * hookTargetVerdict: missing = FAIL (dead gate), none configured = PASS
 * (C2 owns "is any gate wired"), all present = PASS with the count.
 */
export function hookTargetVerdict({ missing = [], checked = 0, files = [] } = {}) {
  if (missing.length)
    return { level: 'fail', message: `hook target(s) missing — dead gate(s): ${missing.join(', ')} (a hook that names a file that does not exist fails silently)` };
  if (!files.length) return { level: 'pass', message: 'no harness hook config found — nothing to liveness-check' };
  if (!checked) return { level: 'pass', message: `hook config(s) present (${files.join(', ')}) but name no project-relative targets` };
  return { level: 'pass', message: `${checked} hook target(s) exist on disk (${files.join(', ')})` };
}

/**
 * C14 — resolveFloor: which halves of the discipline floor does this router
 * text actually carry?
 *
 * The extraction is DELEGATED to reinject.mjs (the same seam the session's
 * floor injection uses), so doctor's verdict can never drift from what the
 * injection would emit: a section reinject cannot find is reported here as
 * missing. The import is dynamic because reinject.mjs's absence is itself a
 * reported defect (the G section fails the gate-hook load for exactly that
 * reason) — a static chain would make the report die on the throw it exists
 * to describe (the K12 lesson, 2026-11-03).
 *
 * @returns {Promise<{lawsFound: boolean, mandatoryFound: boolean}>}
 */
export async function resolveFloor(routerText) {
  const { buildReinject, LAWS_NOT_FOUND, MANDATORY_NOT_FOUND } = await import('./reinject.mjs');
  const block = buildReinject(routerText);
  if (!block) return { lawsFound: false, mandatoryFound: false };
  return {
    lawsFound: !block.includes(LAWS_NOT_FOUND),
    mandatoryFound: !block.includes(MANDATORY_NOT_FOUND),
  };
}

/**
 * C14 — floorVerdict: is a resolvable floor required here, and is it present?
 *
 * The truth table is consent-shaped because the check's job is catching a
 * merge that silently dropped a gate section — and "the floor is absent" is
 * only a defect when someone said it should be there:
 *
 *   repo mode          → the framework checkout IS the floor source; an
 *                        unresolvable half is a defect regardless of stamps.
 *   floorConsented     → the stamp says the floor was adopted; a dropped half
 *                        is the silent merge hole this check exists for → FAIL.
 *   floor declined     → a visible decision (the ON verdict names it) → quiet.
 *   no stamp           → cannot tell adoption from never-installed → WARN.
 *   no router files    → nothing to resolve; C1 already owns that report
 *                        (unless the floor was consented — then FAIL).
 *
 * @returns {{level: 'pass'|'warn'|'fail', message: string}}
 */
export function floorVerdict({ mode, floorConsented, filesScanned = [], lawsFound, mandatoryFound } = {}) {
  const where = filesScanned.join(', ');
  const missing = [
    !lawsFound && 'Iron Laws',
    !mandatoryFound && 'MANDATORY section',
  ].filter(Boolean).join(' + ');

  if (mode === 'repo') {
    if (!filesScanned.length)
      return { level: 'fail', message: 'no router files found — the framework checkout must carry its own floor' };
    if (missing)
      return { level: 'fail', message: `discipline floor incomplete in the framework's own router — ${missing} not resolvable from ${where}` };
    return { level: 'pass', message: `discipline floor resolves from ${where}` };
  }

  if (floorConsented === false)
    return { level: 'pass', message: 'discipline floor declined at onboarding — nothing to resolve' };
  if (!filesScanned.length) {
    if (floorConsented === true)
      return { level: 'fail', message: 'floor consented at onboarding but no router file exists to carry it — nothing at the project root holds the Iron Laws or the MANDATORY section' };
    return { level: 'pass', message: 'no router files at the project root — nothing to resolve (see the C1 verdict)' };
  }
  if (!missing)
    return { level: 'pass', message: `discipline floor resolves from ${where} (Iron Laws + MANDATORY section)` };
  if (floorConsented === true)
    return { level: 'fail', message: `floor consented at onboarding but ${missing} not resolvable from ${where} — the merge dropped a gate section; the floor injection will emit a NOT FOUND half` };
  return { level: 'warn', message: `${missing} not resolvable from ${where} — no onboarding stamp records whether the floor was adopted here; if it was, a merge dropped a section` };
}
