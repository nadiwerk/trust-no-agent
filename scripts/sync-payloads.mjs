#!/usr/bin/env node
/**
 * sync-payloads.mjs — the payload generator (zero-drift contract).
 *
 * Origin: install-path audit 2026-10-19. Three of nine setup-tna payload
 * roots carried pre-0.1.39 veto adapters (a real user-reported bug) and
 * plugin/scripts/ shipped two pre-hardening modules — while every byte-sync
 * pin stayed green, because the pins enumerated a REMEMBERED list of mirrors
 * and the drifted roots were not on it. This generator replaces the lists:
 *
 *   DISCOVERY  every directory named `setup-tna` holding a SKILL.md, found by
 *              walking the working directory (never .trust/ — that is user
 *              state, not distribution). A new payload location is covered by
 *              construction; no list to forget.
 *   CANONICAL  resolved from THIS script's own location (repo root):
 *              skills/meta/setup-tna/* for payload files, scripts/ for the
 *              shared .mjs modules — mirrors never become canonical.
 *   CHECK      default mode: every mirror file must exist and be byte-identical
 *              to canonical. Any drift = exit 1 with the paths named.
 *   --write    repair mode: copy canonical over drifted/missing mirror files.
 *   --list     print the discovered roots.
 *
 * Also enforced here (same zero-drift contract, same discovery rule — a file
 * that exists in both places must be the same file):
 *   plugin/scripts/*.mjs  <-> scripts/*.mjs (same-name comparison)
 *   .opencode/plugins/tna-gate/*.mjs <-> scripts/*.mjs
 *
 * Distribution-shape rationale (why mirrors exist at all): payloads are
 * self-contained installs per harness; deduplicating them is a distribution
 * format change, out of scope. What this script removes is the MANUAL TOIL
 * and the silent drift — run `--write` after editing any shared file.
 */
import { existsSync, readdirSync, readFileSync, mkdirSync, copyFileSync, lstatSync } from 'node:fs';
import { join, dirname, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { moduleClosureNames } from './payload-closure.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const CANON_SKILL = join(ROOT, 'skills', 'meta', 'setup-tna');
const SKIP_DIRS = new Set(['.git', 'node_modules', '.trust', '.omx']);
/** The canonical skill categories. Structure, mirroring skills/<cat>/<skill>/… . */
const SKILL_CATEGORIES = ['discipline', 'engineering', 'meta'];

/** Relative paths of every file under `dir` (no symlink following). */
function walkFiles(dir, prefix = '') {
  const out = [];
  let names;
  try { names = readdirSync(dir); } catch { return out; }
  for (const name of names) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    let st;
    try { st = lstatSync(p); } catch { continue; }
    if (st.isSymbolicLink()) continue;
    const rel = prefix ? `${prefix}/${name}` : name;
    if (st.isDirectory()) out.push(...walkFiles(p, rel));
    else out.push(rel);
  }
  return out;
}

// Relative path inside a setup-tna root -> canonical file (resolved from ROOT
// or CANON_SKILL). These are the DISTRIBUTION CONTRACT, not a mirror list:
// the paths a payload must carry; the ROOTS are discovered.
const PAYLOAD_MAP = [
  ['SKILL.md', join(CANON_SKILL, 'SKILL.md')],
  ['VERSION', join(CANON_SKILL, 'VERSION')],
  ['agents/openai.yaml', join(CANON_SKILL, 'agents', 'openai.yaml')],
  ['references/AGENTS.md', join(ROOT, 'AGENTS.md')],
  ['references/WORKFLOW.md', join(ROOT, 'WORKFLOW.md')],
  ['scripts/onboarding.mjs', join(ROOT, 'scripts', 'onboarding.mjs')],
  ['scripts/file-budget.mjs', join(ROOT, 'scripts', 'file-budget.mjs')],
  ['scripts/pr-wait.mjs', join(ROOT, 'scripts', 'pr-wait.mjs')],
  ['scripts/ledger-lint.mjs', join(ROOT, 'scripts', 'ledger-lint.mjs')],
  ['scripts/roast-first.mjs', join(ROOT, 'scripts', 'roast-first.mjs')],
  ['scripts/output-trim.mjs', join(ROOT, 'scripts', 'output-trim.mjs')],
  ['scripts/output-trim-core.mjs', join(ROOT, 'scripts', 'output-trim-core.mjs')],
  ['scripts/output-trim-runtime.mjs', join(ROOT, 'scripts', 'output-trim-runtime.mjs')],
  ['scripts/goals.mjs', join(ROOT, 'scripts', 'goals.mjs')],
  ['scripts/autonomy-ladder.mjs', join(ROOT, 'scripts', 'autonomy-ladder.mjs')],
  ['scripts/automation-lint.mjs', join(ROOT, 'scripts', 'automation-lint.mjs')],
  ['scripts/orchestrator-brief.mjs', join(ROOT, 'scripts', 'orchestrator-brief.mjs')],
  // The orchestrator-brief lane split (whale paydown, the F29 pattern): the
  // entrypoint's extraction products travel with it at BOTH surfaces — the
  // nested installer surface here and plugin/scripts below — because the
  // byte-identical entrypoint copy imports them by sibling name. A lane
  // missing from either surface is the closure-hole class measured
  // 2026-12-04 all over again.
  ['scripts/orchestrator-brief-core.mjs', join(ROOT, 'scripts', 'orchestrator-brief-core.mjs')],
  ['scripts/orchestrator-brief-plan.mjs', join(ROOT, 'scripts', 'orchestrator-brief-plan.mjs')],
  ['scripts/orchestrator-brief-verdict.mjs', join(ROOT, 'scripts', 'orchestrator-brief-verdict.mjs')],
  // The action-gate lane split ships its extraction products at the nested
  // installer surface too — the same distribution-closure convention as
  // orchestrator-brief above. The lanes are one extraction unit: no payload
  // surface carries a partial split that a copied entrypoint could fail to
  // resolve by sibling name.
  ['scripts/action-gate-taxonomy.mjs', join(ROOT, 'scripts', 'action-gate-taxonomy.mjs')],
  ['scripts/action-gate-shell.mjs', join(ROOT, 'scripts', 'action-gate-shell.mjs')],
  ['scripts/action-gate-write.mjs', join(ROOT, 'scripts', 'action-gate-write.mjs')],
  ['scripts/action-gate-match.mjs', join(ROOT, 'scripts', 'action-gate-match.mjs')],
  // The doctor lane split ships its extraction products at the nested
  // installer surface too — the same distribution-closure convention as
  // action-gate above. The lanes are one extraction unit: no payload surface
  // carries a partial split that a copied doctor entrypoint could fail to
  // resolve by sibling name.
  ['scripts/doctor-report.mjs', join(ROOT, 'scripts', 'doctor-report.mjs')],
  ['scripts/doctor-structure-checks.mjs', join(ROOT, 'scripts', 'doctor-structure-checks.mjs')],
  ['scripts/doctor-skill-checks.mjs', join(ROOT, 'scripts', 'doctor-skill-checks.mjs')],
  ['scripts/doctor-ledger-checks.mjs', join(ROOT, 'scripts', 'doctor-ledger-checks.mjs')],
  ['scripts/doctor-runtime-checks.mjs', join(ROOT, 'scripts', 'doctor-runtime-checks.mjs')],
  ['scripts/doctor-readiness.mjs', join(ROOT, 'scripts', 'doctor-readiness.mjs')],
  ['scripts/mandatory-gate.mjs', join(ROOT, 'scripts', 'mandatory-gate.mjs')],
  ['scripts/skill-matcher.mjs', join(ROOT, 'scripts', 'skill-matcher.mjs')],
  ['scripts/skill-registry.mjs', join(ROOT, 'scripts', 'skill-registry.mjs')],
  ['scripts/skill-recommendation.mjs', join(ROOT, 'scripts', 'skill-recommendation.mjs')],
  ['scripts/evidence-binding.mjs', join(ROOT, 'scripts', 'evidence-binding.mjs')],
  ['scripts/receipt-contract.mjs', join(ROOT, 'scripts', 'receipt-contract.mjs')],
  ['.opencode/plugins/tna-gate/evidence-binding.mjs', join(ROOT, 'scripts', 'evidence-binding.mjs')],
  ['.opencode/plugins/tna-gate/receipt-contract.mjs', join(ROOT, 'scripts', 'receipt-contract.mjs')],
  ['.opencode/plugins/tna-gate/gate-fastpath.mjs', join(ROOT, 'scripts', 'gate-fastpath.mjs')],
  ['veto-hooks/omp/tna-veto.ts', join(ROOT, 'veto-hooks', 'omp', 'tna-veto.ts')],
  ['veto-hooks/omp/tna-discipline.ts', join(ROOT, 'veto-hooks', 'omp', 'tna-discipline.ts')],
  ['veto-hooks/omp/tna-receipts-gate.ts', join(ROOT, 'veto-hooks', 'omp', 'tna-receipts-gate.ts')],
  ['veto-hooks/pi/tna-veto.ts', join(ROOT, 'veto-hooks', 'pi', 'tna-veto.ts')],
  ['veto-hooks/pi/tna-discipline.ts', join(ROOT, 'veto-hooks', 'pi', 'tna-discipline.ts')],
  ['veto-hooks/dsh/tna-veto.mjs', join(ROOT, 'veto-hooks', 'dsh', 'tna-veto.mjs')],
  ['veto-hooks/dsh/tna-discipline.mjs', join(ROOT, 'veto-hooks', 'dsh', 'tna-discipline.mjs')],
  // The Devin adapter joined the contract late (2026-11-24): every setup-tna
  // payload shipped without it — the silent-omission class this file kills.
  ['veto-hooks/devin/hook.mjs', join(ROOT, 'veto-hooks', 'devin', 'hook.mjs')],
  ['veto-hooks/antigravity/hook.mjs', join(ROOT, 'veto-hooks', 'antigravity', 'hook.mjs')],
  ['veto-hooks/gemini/hook.mjs', join(ROOT, 'veto-hooks', 'gemini', 'hook.mjs')],
  // The gate runtime the three user-level adapters spawn (they resolve
  // ../../plugin/scripts/ relative to themselves). Without the closure a
  // payload-run install produces adapters that fail-open silently — an
  // installed veto that never fires (2026-11-24 audit). scripts/reinject.mjs
  // is devin's floor target.
  ['plugin/scripts/gate-hook.mjs', join(ROOT, 'scripts', 'gate-hook.mjs')],
  // output-trim is spawned by path from manifests and the devin adapter, so
  // the import closure cannot see it; without these the distributed
  // payload install fails preflight on the mandatory output-trim layer.
  ['plugin/scripts/output-trim.mjs', join(ROOT, 'scripts', 'output-trim.mjs')],
  ['plugin/scripts/output-trim-core.mjs', join(ROOT, 'scripts', 'output-trim-core.mjs')],
  ['plugin/scripts/output-trim-runtime.mjs', join(ROOT, 'scripts', 'output-trim-runtime.mjs')],
  ['plugin/scripts/orchestrator-brief.mjs', join(ROOT, 'scripts', 'orchestrator-brief.mjs')],
  // The F29 lane split: the entrypoint's extraction products travel with it —
  // a lane missing from the payload is the same failure as a missing verdict
  // module (the closure hole class measured 2026-12-04).
  ['plugin/scripts/gate-floor.mjs', join(ROOT, 'scripts', 'gate-floor.mjs')],
  ['plugin/scripts/gate-prompt.mjs', join(ROOT, 'scripts', 'gate-prompt.mjs')],
  ['plugin/scripts/gate-fastpath.mjs', join(ROOT, 'scripts', 'gate-fastpath.mjs')],
  ['plugin/scripts/gate-veto.mjs', join(ROOT, 'scripts', 'gate-veto.mjs')],
  // The orchestrator-brief lane split — same closure argument as the F29
  // lanes above: the byte-identical entrypoint imports its lanes by sibling
  // name, so a payload missing one ships a delegation gate that crashes at
  // module load and fails open silently.
  ['plugin/scripts/orchestrator-brief-core.mjs', join(ROOT, 'scripts', 'orchestrator-brief-core.mjs')],
  ['plugin/scripts/orchestrator-brief-plan.mjs', join(ROOT, 'scripts', 'orchestrator-brief-plan.mjs')],
  ['plugin/scripts/orchestrator-brief-verdict.mjs', join(ROOT, 'scripts', 'orchestrator-brief-verdict.mjs')],
  ['plugin/scripts/done-gate-devin.mjs', join(ROOT, 'scripts', 'done-gate-devin.mjs')],
  ['plugin/scripts/overlay-registry.mjs', join(ROOT, 'scripts', 'overlay-registry.mjs')],
  ['plugin/scripts/floor-composer.mjs', join(ROOT, 'scripts', 'floor-composer.mjs')],
  ['plugin/scripts/tna-gate.mjs', join(ROOT, 'scripts', 'tna-gate.mjs')],
  // test-runners.mjs is tna-gate's sibling import — missing here means every
  // payload gate crashes on load while byte-drift stays green (the closure
  // hole measured live 2026-12-04 during xwf-02).
['plugin/scripts/roast-first.mjs', join(ROOT, 'scripts', 'roast-first.mjs')],
    ['plugin/scripts/test-runners.mjs', join(ROOT, 'scripts', 'test-runners.mjs')],
  // record-receipt + record-test-evidence are the doors the commit-veto
  // denials TEACH — missing here means installs carry a refusal whose named
  // recovery command does not exist (record-test-evidence hole pre-dates
  // xwf-04, measured 2026-12-04).
  ['plugin/scripts/record-receipt.mjs', join(ROOT, 'scripts', 'record-receipt.mjs')],
  ['plugin/scripts/record-test-evidence.mjs', join(ROOT, 'scripts', 'record-test-evidence.mjs')],
  // automation-auth is tna-gate's sibling import since xwf-07 — missing here
  // means every payload gate crashes on load (the closure-hole class again).
  ['plugin/scripts/automation-auth.mjs', join(ROOT, 'scripts', 'automation-auth.mjs')],
  ['plugin/scripts/done-gate-claude.mjs', join(ROOT, 'scripts', 'done-gate-claude.mjs')],
  // The agy Stop adapter spawns this child by path, so it must ship beside it.
  ['plugin/scripts/done-gate-antigravity.mjs', join(ROOT, 'scripts', 'done-gate-antigravity.mjs')],
  ['plugin/scripts/done-gate.mjs', join(ROOT, 'scripts', 'done-gate.mjs')],
  ['plugin/scripts/settlement.mjs', join(ROOT, 'scripts', 'settlement.mjs')],
  ['plugin/scripts/settlement-cli.mjs', join(ROOT, 'scripts', 'settlement-cli.mjs')],
  // onboarding.mjs imports t4-matrix for the attestation precondition.
  ['plugin/scripts/t4-matrix.mjs', join(ROOT, 'scripts', 't4-matrix.mjs')],
  ['plugin/scripts/work-board.mjs', join(ROOT, 'scripts', 'work-board.mjs')],
  ['plugin/scripts/ledger-append.mjs', join(ROOT, 'scripts', 'ledger-append.mjs')],
  ['plugin/scripts/denial-template.mjs', join(ROOT, 'scripts', 'denial-template.mjs')],
  ['plugin/scripts/automation-lint.mjs', join(ROOT, 'scripts', 'automation-lint.mjs')],
  ['plugin/scripts/autonomy-ladder.mjs', join(ROOT, 'scripts', 'autonomy-ladder.mjs')],
  ['plugin/scripts/goals.mjs', join(ROOT, 'scripts', 'goals.mjs')],
  ['plugin/scripts/onboarding.mjs', join(ROOT, 'scripts', 'onboarding.mjs')],
  ['plugin/scripts/receipt-enforcement.mjs', join(ROOT, 'scripts', 'receipt-enforcement.mjs')],
  ['plugin/scripts/receipt-contract.mjs', join(ROOT, 'scripts', 'receipt-contract.mjs')],
  ['plugin/scripts/evidence-binding.mjs', join(ROOT, 'scripts', 'evidence-binding.mjs')],
  ['plugin/scripts/action-gate.mjs', join(ROOT, 'scripts', 'action-gate.mjs')],
  // The action-gate lane split — same closure argument as the F29 and
  // orchestrator-brief lanes above: the byte-identical entrypoint imports
  // its lanes by sibling name, so a payload missing one ships an action
  // gate that crashes at module load and fails open silently.
  ['plugin/scripts/action-gate-taxonomy.mjs', join(ROOT, 'scripts', 'action-gate-taxonomy.mjs')],
  ['plugin/scripts/action-gate-shell.mjs', join(ROOT, 'scripts', 'action-gate-shell.mjs')],
  ['plugin/scripts/action-gate-write.mjs', join(ROOT, 'scripts', 'action-gate-write.mjs')],
  ['plugin/scripts/action-gate-match.mjs', join(ROOT, 'scripts', 'action-gate-match.mjs')],
  ['plugin/scripts/action-gate-indirect.mjs', join(ROOT, 'scripts', 'action-gate-indirect.mjs')],
  // doctor + its transitive closure: the install receipt's own verification
  // door (`node scripts/doctor.mjs`). A self-contained payload whose named
  // verification command does not exist cannot be verified in place — the
  // same closure-hole class as the doors above, measured live 2026-12-12 when
  // the user-level runtime carried the advice but not the module. The closure
  // members (doctor-checks, harness-readiness-matrix, known-failures,
  // corrective-tier, ledger-audit) are doctor's sibling imports/references —
  // pinned together by the onboarding-layers AC6o scan.
  ['plugin/scripts/doctor.mjs', join(ROOT, 'scripts', 'doctor.mjs')],
  // The doctor lane split — same closure argument as the action-gate lanes:
  // the byte-identical entrypoint imports its lanes by sibling name, so a
  // payload missing one ships an install inspector that crashes at module
  // load exactly when its diagnosis matters.
  ['plugin/scripts/doctor-report.mjs', join(ROOT, 'scripts', 'doctor-report.mjs')],
  ['plugin/scripts/doctor-structure-checks.mjs', join(ROOT, 'scripts', 'doctor-structure-checks.mjs')],
  ['plugin/scripts/doctor-skill-checks.mjs', join(ROOT, 'scripts', 'doctor-skill-checks.mjs')],
  ['plugin/scripts/doctor-ledger-checks.mjs', join(ROOT, 'scripts', 'doctor-ledger-checks.mjs')],
  ['plugin/scripts/doctor-runtime-checks.mjs', join(ROOT, 'scripts', 'doctor-runtime-checks.mjs')],
  ['plugin/scripts/doctor-readiness.mjs', join(ROOT, 'scripts', 'doctor-readiness.mjs')],
  ['plugin/scripts/doctor-checks.mjs', join(ROOT, 'scripts', 'doctor-checks.mjs')],
  ['plugin/scripts/harness-readiness-matrix.mjs', join(ROOT, 'scripts', 'harness-readiness-matrix.mjs')],
  ['plugin/scripts/known-failures.mjs', join(ROOT, 'scripts', 'known-failures.mjs')],
  ['plugin/scripts/corrective-tier.mjs', join(ROOT, 'scripts', 'corrective-tier.mjs')],
  ['plugin/scripts/ledger-audit.mjs', join(ROOT, 'scripts', 'ledger-audit.mjs')],
  ['plugin/scripts/mandatory-gate.mjs', join(ROOT, 'scripts', 'mandatory-gate.mjs')],
  ['plugin/scripts/skill-matcher.mjs', join(ROOT, 'scripts', 'skill-matcher.mjs')],
  ['plugin/scripts/skill-registry.mjs', join(ROOT, 'scripts', 'skill-registry.mjs')],
  ['plugin/scripts/skill-recommendation.mjs', join(ROOT, 'scripts', 'skill-recommendation.mjs')],
];

// Modules shared by plugin/scripts and scripts/ are paired — one forgotten
// half is the import-closure hole this generator prevents.
for (const file of ['reinject.mjs', 'resume-brief.mjs', 'onboarding-harness.mjs', 'onboarding-stamp.mjs', 'ownership-registry.mjs', 'byte-verification.mjs', 'hook-composition.mjs', 'live-host-proof.mjs', 'plugin-readiness.mjs', 'codex-readiness.mjs', 'codex-hook-trust.mjs', 'opencode-wiring.mjs', 'upgrade-migration.mjs']) {
  for (const prefix of ['plugin/scripts', 'scripts']) {
    PAYLOAD_MAP.push([`${prefix}/${file}`, join(ROOT, 'scripts', file)]);
  }
}
// Generated adapters cite their generator by path; the plugin ships the
// generator and its host templates so the citation resolves and the installed
// adapter can be regenerated from the bundled engine.
PAYLOAD_MAP.push(['plugin/scripts/build-adapters.mjs', join(ROOT, 'scripts', 'build-adapters.mjs')]);
for (const rel of walkFiles(join(ROOT, 'scripts', 'adapter-hosts'))) {
  PAYLOAD_MAP.push([
    `plugin/scripts/adapter-hosts/${rel}`,
    join(ROOT, 'scripts', 'adapter-hosts', ...rel.split('/')),
  ]);
}

// The nested installer surface (`scripts/` inside the payload) is the union
// of the paired skill-interface modules above and the DERIVED import closure
// of the installer entry — the closure half is computed, never hand-written.
// v1.1.3 T04 measured the hole: live-host-proof.mjs (paired) gained a static
// dependency not paired, nothing propagated it, and every packaged install
// crashed at module load while byte-drift stayed green — the remembered list
// cannot see a dependency edge. overlay-registry (lazy import on the mapping
// path) was the same latent class pre-v1.1.2.
{
  const { names, missing } = moduleClosureNames(join(ROOT, 'scripts', 'onboarding.mjs'));
  if (missing.length) {
    console.error(`sync-payloads: installer closure has unresolvable imports: ${missing.slice(0, 4).join('; ')}`);
    process.exit(1);
  }
  // Non-vacuity floor: a closure this small means the extraction regexes in
  // payload-closure broke — the walk would silently ship a shrinking payload
  // map (the vacuous-pin class, eval.mjs readmeRows). The installer entry
  // transitively reaches the readiness/opencode/migration modules; fewer
  // than 8 is never a true closure of onboarding.mjs.
  if (names.length < 8) {
    console.error(`sync-payloads: installer closure is vacuously small (${names.length} modules) — the extraction regexes are suspect`);
    process.exit(1);
  }
  const nestedCovered = new Set(
    PAYLOAD_MAP.filter(([dest]) => dest.startsWith('scripts/')).map(([dest]) => dest.slice('scripts/'.length)),
  );
  for (const file of names) {
    if (file === 'onboarding.mjs') continue; // already shipped at both surfaces
    if (!nestedCovered.has(file)) {
      PAYLOAD_MAP.push([`scripts/${file}`, join(ROOT, 'scripts', file)]);
    }
  }
}

// OpenCode's install surface is the project plugin directory itself. It must
// ride in the payload as a tree, not as a remembered index.js: index.js has
// static sibling imports (output-trim-hook → runtime → core), so a partial
// copy is not the self-contained plugin the manual install path documents.
for (const rel of walkFiles(join(ROOT, '.opencode', 'plugins', 'tna-gate'))) {
  PAYLOAD_MAP.push([
    `.opencode/plugins/tna-gate/${rel}`,
    join(ROOT, '.opencode', 'plugins', 'tna-gate', ...rel.split('/')),
  ]);
}
// The discovery shim is a sibling FILE, not a tree member (F9, 2026-12-15):
// opencode 1.19.6 autodiscovers only direct .js/.ts files one level inside
// .opencode/plugins/ — without this file in the payload, a copied install
// carries enforcement logic nothing ever loads.
PAYLOAD_MAP.push([
  '.opencode/plugins/tna-gate.js',
  join(ROOT, '.opencode', 'plugins', 'tna-gate.js'),
]);

// The payload must be a self-sufficient installer: when onboarding runs from
// a copied setup-tna directory, ROOT is that payload and `installSkills` looks
// for `<payload>/skills`. Ship every canonical skill except setup-tna itself
// (the installer is already present by definition). Dynamic enumeration keeps
// a future skill in the distribution contract without a remembered-list edit.
for (const category of SKILL_CATEGORIES) {
  const categoryDir = join(ROOT, 'skills', category);
  let skillNames = [];
  try { skillNames = readdirSync(categoryDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { continue; }
  for (const skill of skillNames) {
    if (category === 'meta' && skill === 'setup-tna') continue;
    const skillRoot = join(categoryDir, skill);
    if (!existsSync(join(skillRoot, 'SKILL.md'))) continue;
    for (const rel of walkFiles(skillRoot)) {
      PAYLOAD_MAP.push([`skills/${category}/${skill}/${rel}`, join(skillRoot, ...rel.split('/'))]);
    }
  }
}

const walk = (dir, acc = []) => {
  let names;
  try { names = readdirSync(dir); } catch { return acc; }
  for (const name of names) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    let st;
    try { st = lstatSync(p); } catch { continue; }
    // Junctions/symlinks are LOCAL INSTALL STATE (e.g. .claude/skills/setup-tna
    // on this machine, from an onboarding run) — never distribution mirrors,
    // and following them risks cycles and broken Dirents. Skipped by structure.
    if (st.isSymbolicLink()) continue;
    if (!st.isDirectory()) continue;
    if (name === 'setup-tna' && existsSync(join(p, 'SKILL.md'))) acc.push(p);
    else walk(p, acc);
  }
  return acc;
};

const discoverRoots = () => {
  const cwd = process.cwd();
  // The canonical payload root IS a mirror of scripts/ and veto-hooks/ — it is
  // the copy a `cp -r` install ships from, so a stale file there is the most
  // damaging drift of all. Origin 2026-10-25: it was filtered out ("not a
  // mirror"), which is why `skills/meta/setup-tna/veto-hooks/pi/tna-veto.ts`
  // sat 4 KB behind the adapter it was supposed to ship while every other pin
  // stayed green.
  return walk(cwd);
};

// Mirror discovery (router + script mirrors) walks the REPO the script belongs
// to, not the caller's cwd — a --write run inside a sandbox fixture tree must
// stay hermetic and never touch repo files as a side effect. That promise was
// prose only until 2026-11-03: MIRRORS_AVAILABLE ignored the cwd, so the W-series
// `--write` in payload-sync.test.mjs — run from a temp fixture — repaired the
// real repo's plugin/scripts and .opencode mirrors, silently rewriting three
// tracked files and turning the drift check green on the NEXT run. The repo
// mirror set now applies only when the script runs from inside the repo it
// belongs to (direct invocation from the repo, or scripts/hooks calling it).
const INSIDE_REPO = (() => {
  const rel = relative(ROOT, process.cwd());
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
})();
const MIRRORS_AVAILABLE = INSIDE_REPO && existsSync(join(CANON_SKILL, 'SKILL.md')) && existsSync(join(ROOT, 'AGENTS.md'));

/**
 * Router mirrors: every AGENTS.md / WORKFLOW.md outside the repo root IS a
 * mirror of the root file — by constitution, not by list. The router is one
 * document, distributed; a new reference/ or plugin/ copy is covered the
 * moment it exists.
 */
const discoverRouterMirrors = () => {
  const out = [];
  const walkAll = (dir) => {
    let names;
    try { names = readdirSync(dir); } catch { return; }
    for (const name of names) {
      if (SKIP_DIRS.has(name)) continue;
      const p = join(dir, name);
      let st;
      try { st = lstatSync(p); } catch { continue; }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) { walkAll(p); continue; }
      if (name === 'AGENTS.md' || name === 'WORKFLOW.md') {
        const canonical = join(ROOT, name);
        if (p !== canonical) out.push({ mirror: p, canonical });
      }
    }
  };
  walkAll(ROOT);
  return out;
};

/**
 * ORDINARY skill mirrors: every `<install>/skills/<category>/<skill>/…` file
 * outside `skills/` itself is a mirror of the canonical skill tree.
 *
 * Origin 2026-11-03 (audit): discovery walked only directories named
 * `setup-tna`, so eleven of the twelve skills had NO mirror guard. Measured
 * drift: `expect-fail`, `fork-it` and `make-it-so` were content-different in
 * `.agents/skills`, `.claude/skills` and `plugin/copilot/.agents/skills` while
 * every setup-tna payload was clean — three copies of the skills an adopter
 * actually loads, silently older than canonical. Structure, not a list: any
 * `<cat>/<skill>/<file>` that exists canonically is checked, so a new skill or a
 * new payload root is covered the moment it exists.
 */
const discoverSkillMirrors = () => {
  const out = [];
  // Canonical skills are `<cat>/<skill>/…` in the repo; an INSTALLED mirror is
  // flat `<skill>/…` (onboarding copies each skill into the harness skills dir).
  // Both shapes resolve to the same file set, so the map is keyed by skill NAME
  // plus the file's own relative path — the category is a repo-only detail.
  const canonicalSkills = new Map();   // `<skill>/<rel>` -> absolute path
  const skillNames = new Set();
  for (const cat of SKILL_CATEGORIES) {
    let names;
    try { names = readdirSync(join(ROOT, 'skills', cat)); } catch { continue; }
    for (const skill of names) {
      const root = join(ROOT, 'skills', cat, skill);
      if (!existsSync(join(root, 'SKILL.md'))) continue;
      skillNames.add(skill);
      for (const relFile of walkFiles(root)) canonicalSkills.set(`${skill}/${relFile}`, join(root, relFile));
    }
  }
  if (canonicalSkills.size === 0) return out;
  const CANON = join(ROOT, 'skills');
  const visit = (dir) => {
    let names;
    try { names = readdirSync(dir); } catch { return; }
    for (const name of names) {
      if (SKIP_DIRS.has(name)) continue;
      const p = join(dir, name);
      let st;
      try { st = lstatSync(p); } catch { continue; }
      // Junctions are local install state, never distribution mirrors (the same
      // structural skip the payload walk uses).
      if (st.isSymbolicLink()) continue;
      if (!st.isDirectory()) continue;
      if (p === CANON) continue;               // canonical itself
      if (name === 'skills') {
        // Flat install (`skills/<skill>/…`) AND categorized repo payloads
        // (`skills/<cat>/<skill>/…`) are both valid mirror shapes.
        for (const child of readdirSync(p)) {
          if (SKIP_DIRS.has(child)) continue;
          const childPath = join(p, child);
          let childIsDir = false;
          try { childIsDir = lstatSync(childPath).isDirectory(); } catch { continue; }
          if (!childIsDir) continue;
          const candidates = skillNames.has(child) ? [childPath] : SKILL_CATEGORIES.map((c) => join(childPath, c)).filter((c) => existsSync(c)).flatMap((catPath) => {
            try { return readdirSync(catPath).map((s) => join(catPath, s)).filter((s) => existsSync(join(s, 'SKILL.md'))); } catch { return []; }
          });
          for (const mirrorRoot of candidates) {
            const skill = mirrorRoot.replace(/^.*[\\/]/, '');
            if (!skillNames.has(skill)) continue;
            // Iterate CANONICAL files, not the mirror's — a missing mirror
            // file must pair so --check flags and --write creates it.
            for (const [key, canonical] of canonicalSkills) {
              if (!key.startsWith(`${skill}/`)) continue;
              out.push({ mirror: join(mirrorRoot, key.slice(skill.length + 1)), canonical });
            }
          }
        }
        continue;   // do not descend a skills dir again generically
      }
      visit(p);
    }
  };
  visit(ROOT);
  return out;
};

/**
 * Same-name .mjs mirrors: { mirrorPath, canonicalPath } for plugin/scripts and
 * the mirrored OpenCode plugin modules. Existence-driven discovery alone can never add a
 * NEW module — a file absent from the mirror has nothing to compare, so the
 * omission is invisible (measured live 2026-12-15: byte-verification.mjs joined
 * the runtime surface and propagated to every payload root while plugin/scripts
 * silently stayed behind, crashing every packaged install at preflight). The
 * spec-driven half closes that class: every plugin/scripts destination in
 * PAYLOAD_MAP must exist in the repo plugin tree too — membership comes from
 * the spec, never from what happens to be present.
 */
const discoverScriptMirrors = () => {
  const out = [];
  for (const dir of [join(ROOT, 'plugin', 'scripts'), join(ROOT, '.opencode', 'plugins', 'tna-gate')]) {
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.mjs')) continue;
      const canonical = join(ROOT, 'scripts', f);
      if (existsSync(canonical)) out.push({ mirror: join(dir, f), canonical });
    }
  }
  const seen = new Set(out.map((m) => m.mirror));
  for (const [rel, canonical] of PAYLOAD_MAP) {
    if (!rel.startsWith('plugin/scripts/') && !rel.startsWith('.opencode/plugins/tna-gate/')) continue;
    const mirror = join(ROOT, ...rel.split('/'));
    if (!seen.has(mirror)) { out.push({ mirror, canonical }); seen.add(mirror); }
  }
  return out;
};

/**
 * Same-name adapter mirrors OUTSIDE a setup-tna payload: `plugin/<harness>/veto-hooks/`
 * copies. They are not referenced by any manifest (Copilot has no hook surface),
 * which is exactly why they rotted: measured 2026-10-25, both sat at the
 * pre-0.1.39 2319-byte shape while nine other copies were current, and the
 * zero-drift check never looked. A tracked copy of a security adapter must be
 * the current adapter or not exist — a stale one is a trap for the next reader.
 */
const discoverAdapterMirrors = () => {
  const out = [];
  const roots = [join(ROOT, 'plugin')];
  const walkAdapters = (dir) => {
    let names;
    try { names = readdirSync(dir); } catch { return; }
    for (const name of names) {
      if (SKIP_DIRS.has(name)) continue;
      const p = join(dir, name);
      let st;
      try { st = lstatSync(p); } catch { continue; }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) { walkAdapters(p); continue; }
      if (!/^tna-veto\.(ts|mjs)$/.test(name)) continue;
      // Only the plugin/<harness>/veto-hooks/<harness>/ shape: the setup-tna
      // payloads are covered by PAYLOAD_MAP above.
      const norm = p.replace(/\\/g, '/');
      if (norm.includes('/skills/setup-tna/')) continue;
      const harness = norm.includes('/omp/') ? 'omp' : norm.includes('/pi/') ? 'pi' : null;
      if (!harness) continue;
      const canonical = join(ROOT, 'veto-hooks', harness, name);
      if (existsSync(canonical)) out.push({ mirror: p, canonical });
    }
  };
  for (const r of roots) walkAdapters(r);
  return out;
};

/** Ordinary skill mirrors (2026-11-03): see discoverSkillMirrors for the origin. */
const discoverSkillMirrorSet = () => (MIRRORS_AVAILABLE ? discoverSkillMirrors() : []);

const same = (a, b) => existsSync(a) && existsSync(b) && readFileSync(a).equals(readFileSync(b));

const args = process.argv.slice(2);
const write = args.includes('--write');
const list = args.includes('--list');

const roots = discoverRoots();
if (list) {
  for (const r of roots) console.log(`payload root: ${relative(process.cwd(), r) || r}`);
  if (MIRRORS_AVAILABLE) {
    for (const m of discoverRouterMirrors()) console.log(`router mirror: ${relative(process.cwd(), m.mirror)}`);
    for (const m of discoverScriptMirrors()) console.log(`script mirror: ${relative(process.cwd(), m.mirror)}`);
    for (const m of discoverSkillMirrorSet()) console.log(`skill mirror: ${relative(process.cwd(), m.mirror)}`);
  }
  process.exit(0);
}

// One copy pass. MIRRORS FIRST, payloads second — the ordering is load-bearing:
// repo-level mirror targets can themselves be canonical SOURCES for payload
// copies (`.opencode/plugins/tna-gate/<name>.mjs` mirrors `scripts/<name>.mjs`
// AND is the source every payload root copies from). Payload-first ordering
// was the measured two-pass bug (2026-12-16): pass one copied pre-repair bytes
// into every payload root, then fixed the source they came from.
const runCopyPass = (writeMode) => {
  let passDrift = 0;
  const passRepairs = [];
  if (MIRRORS_AVAILABLE) {
    for (const { mirror, canonical } of [...discoverRouterMirrors(), ...discoverScriptMirrors(), ...discoverAdapterMirrors(), ...discoverSkillMirrorSet()]) {
      if (same(mirror, canonical)) continue;
      passDrift++;
      if (writeMode) {
        // mkdir here is load-bearing, not decoration: a mirror whose directory
        // never existed (fresh partial install, pruned plugin tree) is still
        // drift to repair — crashing the pass leaves every later file stale.
        mkdirSync(dirname(mirror), { recursive: true });
        copyFileSync(canonical, mirror);
        passRepairs.push(relative(process.cwd(), mirror) || mirror);
      }
      else console.error(`DRIFT: ${relative(process.cwd(), mirror) || mirror} (canonical: ${relative(process.cwd(), canonical)})`);
    }
  }
  for (const root of roots) {
    for (const [rel, canonical] of PAYLOAD_MAP) {
      const mirror = join(root, ...rel.split('/'));
      if (!existsSync(canonical)) { console.error(`SYNC-BROKEN: canonical missing: ${canonical}`); passDrift++; continue; }
      if (same(mirror, canonical)) continue;
      passDrift++;
      if (writeMode) {
        mkdirSync(dirname(mirror), { recursive: true });
        copyFileSync(canonical, mirror);
        passRepairs.push(`${relative(process.cwd(), mirror) || mirror}`);
      } else {
        console.error(`DRIFT: ${relative(process.cwd(), mirror) || mirror} (canonical: ${relative(process.cwd(), canonical)})`);
      }
    }
  }
  return { passDrift, passRepairs };
};

let drift = 0;
const repairs = [];
if (write) {
  // Convergence loop: mirror-first ordering makes one pass sufficient for the
  // known chain, but copies are byte-exact rewrites of a fixed canonical set,
  // so repeating is cheap insurance for any future chain depth — each pass
  // strictly reduces drift and a clean verification pass terminates the loop.
  for (let pass = 1; pass <= 4; pass++) {
    const { passDrift, passRepairs } = runCopyPass(true);
    drift += passDrift;
    repairs.push(...passRepairs);
    if (passDrift === 0) break;
    if (pass === 4) {
      console.error('sync: failed to converge after 4 write passes — a copy chain deeper than mirror-of-mirror exists');
      process.exit(1);
    }
  }
  if (repairs.length === 0) console.log('sync: zero drift found; nothing to write.');
  else console.log(`sync: repaired ${repairs.length} file(s):\n  ${repairs.join('\n  ')}`);
  process.exit(0);
} else {
  const { passDrift } = runCopyPass(false);
  drift = passDrift;
}
if (drift > 0) console.error(`sync: ${drift} drifted/missing file(s) — run: node scripts/sync-payloads.mjs --write`);
process.exit(drift === 0 ? 0 : 1);
