# Installing trust-no-agent on every harness & CLI

Install the framework core (`AGENTS.md` router + `WORKFLOW.md` rules) and skills on each verified harness. Companion to `compatibility.md` (what works); maintainer release proof: [maintainer-release.md](maintainer-release.md).

All commands assume you have cloned this repo (or reference it directly). Replace `<trust-no-agent>` with the path to your trust-no-agent checkout.

## Universal core (every harness)

**The one-liner covers it (harness with a skill system).** `npx skills add
nadiwerk/trust-no-agent` installs all skills — and the setup-tna skill
carries byte-identical copies of the router and core rules in its payload.
Then type `/setup-tna` in your chat session: with your explicit consent the
agent copies the router + core rules into the project root (never over an
existing router — the merge path below), runs the consent + mapping flow,
and proves the wiring with the doctor-lite checks.

**Manual copy (no skill system, or you prefer the terminal).** The router and
core rules are plain files every harness reads. Two options:

```bash
# Option 1 — copy into your project (recommended for adoption)
# Already have an AGENTS.md of your own? Stop — read "Adopting into an existing
# project" below first. Copying over a project router destroys the project's rules.
cp <trust-no-agent>/AGENTS.md   ./AGENTS.md
cp <trust-no-agent>/WORKFLOW.md ./WORKFLOW.md

# Option 2 — reference the repo directly; the agent reads the files from there.
# No copy needed — AGENTS.md in the checkout IS the canonical router.
```

If an **agent** runs this install (rather than you pasting the commands), the same gate applies: it proposes the install and waits for your explicit "yes" — writing the router into a project is an action on shared state, not a read-only lookup.

## Universal skills copy (every harness with a skill system)

The 10 skill folders must sit **flattened** (category dirs removed) directly under the harness's skill root — every verified harness locates them there:

```bash
# Stage 1 — flatten and install to the shared cross-tool location (used by most harnesses)
mkdir -p ~/.agents/skills
cp -r <trust-no-agent>/skills/*/* ~/.agents/skills/
```

Per-harness location overrides below. If a harness has no skill system, the AGENTS.md trigger matrix tells the agent to open the SKILL.md files on demand — nothing to install.

---

## Adopting into an existing project

The copy commands above are the greenfield path. Most repos are not empty: they already carry a router (`AGENTS.md`, `CLAUDE.md`, rules files) and sometimes their own skill ecosystem. For those, adoption is a **merge, not a copy** — nothing in your project is overwritten, replaced, or deleted.

### The adoption interview (interactive)

Before touching anything, the agent runs this short interview. It should ask the questions and **wait for your answers** — no file is read, merged, or written until you have answered and confirmed:

1. **"Does this project already have a router — `AGENTS.md`, `CLAUDE.md`, `RULES.md`, or similar at the root?"**
   - *No* → greenfield path: the plain copy commands at the top of this page apply; the interview ends here.
   - *Yes* → continue to question 2.
2. **"What does your router already cover — task classification, planning stages, review, logging, delegation rules?"**
   - The agent reads your router and marks the overlap itself (step 1 below), then reports back: *"Your router covers X, Y; trust-no-agent would add the gates it lacks: Z."* You confirm which parts to adopt.
3. **"Where should skills live — project-local (`.agents/skills/`, `.claude/skills/`) or a shared global dir?"**
   - Actively developed project → project-local is the safe default (step 4 below): a global dir collides with whatever the project already has.
4. **"Any chain stage you want mapped to a local name instead of adopted?"**
   - If your router already has a stage under a different name, the local name stays and a mapping is recorded (step 3 below) — the project is never renamed around the framework.

Only after your answers does the agent produce a **merge plan** — which lines go where, what stays untouched — shows it to you, and waits for an explicit "yes" before writing. If the plan would leave two routers claiming the session, the interview STOPS here — dual-router setups are refused outright (step 2 below); no file is written until one router remains. Each step below is then applied additively; the diff is shown, and any step you dislike is reverted before the next one runs.

### Why this cannot break your existing router

Adoption touches your project additively only:

- **The project's router stays the only router.** Nothing copies over it, nothing replaces it — framework rules are cherry-picked *into* the file you already have, under its existing structure. Your rules keep their priority; the framework only fills gaps.
- **No overlap means no conflict.** The audit in step 1 marks what your router already covers; those parts are skipped, not duplicated. Two routers claiming the same session is exactly the failure this flow exists to prevent — the merge guarantees there is still only one.
- **Skills are additive files in a new directory.** Skill folders land in a dedicated skills dir; they add files, they do not modify existing ones. If your project has its own skill with the same name, the interview surfaces the collision and you pick the location — nothing is silently overwritten.
- **Reversible by construction.** The merged router is version-controlled — a normal `git diff` shows every added line, and `git checkout -- AGENTS.md` undoes the whole adoption. The ledger (`.trust/`) is new and gitignored; deleting it removes nothing of the project's.

With the interview answered and the merge plan confirmed, adoption proceeds as a merge in five steps:

1. **Audit the overlap first.** Read the project's router and mark what it already covers — task classification, interview/spec/ticket stages, review, logging, delegation rules. Mature routers usually cover part of the chain under different names. The framework's adoption value is usually its **gates** (fail-first, fresh-evidence receipts, human sign-off), not a second chain.
2. **One router.** The project's router stays the only router. Cherry-pick the framework rules it lacks — a MANDATORY discipline-skills section, a trigger-matrix row — **into** that router instead of copying `AGENTS.md` wholesale. Two routers claiming the same session silently disagree, and the model arbitrates by forgetting one of them. Dual-router setups are refused outright: if both files would claim the session, stop and merge first — never run with two routers hoping the model picks correctly. Verify: `node scripts/eval.mjs` exits 0 (check 37 pins the refusal sentence).
3. **Map the names; don't rename the project — but never keep a dead name.** Where a chain stage already exists under a local name, keep the local name and record the mapping so the skills still resolve. The mapping is the project's own — write it from the project's router, not from any external list. The premise of a mapping is that the name **still resolves**: if the skill behind a local name is later removed or migrated, drop the mapping with it — a mapping that outlives its target is dead weight the router keeps citing for weeks with nothing detecting it.

4. **Skills project-local, not global.** An actively developed project keeps its skills in its own repo directory (`.opencode/skills/`, `.claude/skills/`) — a global skills dir is shared across projects and collides with whatever the project already has.
5. **Verify against the merged router.** Run the post-install verification below, but point it at the project's router: the Iron Laws must be recitable from the project's own files, not from this checkout. If a law cannot be recited from the project router, the merge missed a gate.
6. **Verify every name resolves (post-adoption sweep).** After adoption — and again whenever skills are removed or migrated — check that every skill name the router mentions resolves in a registry the harness actually discovers (grep the router for skill names, then confirm each exists as a skill dir at the project-local or global discovery location). A name in the trigger matrix with no skill behind it is a dead reference: fix it by removing the mapping or restoring the skill, not by leaving both to rot.

### De-adoption: retiring skills and old routing

De-adoption is a **user decision** — the agent prepares and proposes (grep the references, map the install locations, present the removal plan), and deletion runs only on explicit approval: removing skill files is irreversible and, for a global dir, touches every other project on the machine. What needs no sign-off is the non-destructive side — dropping a dead name from the router's prose is a fix, not a removal.

Adoption is forward-looking; so is removal. A framework that documents how to install but not how to retire leaves zombie skills alive — a retired chain stage keeps "resurrecting" from a global dir or registry long after the project moved on (observed: a pre-adoption skill chain survived in the global skills dir and could still fire weeks after adoption):

1. **Remove the skill files** from every install location they were copied to (project-local dir, global dir). Purge stale copies everywhere — a skill left in the global dir outlives the project's adoption — global dirs are shared across projects and nothing in the project repo signals it is dead. Verify: re-run the post-adoption sweep (step 6 above) — zero dangling names means the purge is complete.
2. **Clean the router.** Remove or re-point every trigger-matrix row, mapping, and prose mention that cites the retired skill (step 3's dead-name rule applies: the mapping goes when the target goes).
3. **Verify nothing still references it.** Grep the repo for the skill name; check `docs/skills/` mirrors if present. Then run the post-adoption sweep above — every name the router cites must resolve.
4. **Log the retirement** in the ledger (`Recipe: task_type = skill-deadoption`) so the removal is part of the history — a skill that vanishes without a trace invites re-installation.

### Precedence: global vs project-local skills

When the same skill name exists in both a project-local dir and a global dir, the harness picks one — and the choice is per-harness and under-documented (some prefer project-local, some prefer global, some merge). Two rules hold regardless of which wins:

- **One skill, one location per project.** If a project owns its copy of a skill, remove or update the global copy's intent accordingly — updating a skill in one location while a stale copy sits in the other changes behavior with **no diff in the repo** to explain it. When in doubt, install project-local (step 4 of the merge) and treat the global dir as the fallback for projects without their own copy. Removing or editing the **global** copy is a user-approved action — same gate as de-adoption: it touches every other project on the machine.
- **Treat the global dir as shared infrastructure, not project state.** Whatever lands in `~/.agents/skills/` (or any user-level dir) affects every project on the machine — retiring a project's skills from there is part of de-adoption, and archiving (move to a subfolder outside the discovery path) is safer than deletion when other projects may still use them.



### Bootstrap the ledger (optional, one session)

Adoption is forward-looking: the ledger, lessons, and recipes start empty and compound from the first *post-adoption* completed unit. Pre-adoption knowledge stays where it already lives — git history, ADRs, docs — and is not auto-ingested. For a project with a long history, an optional one-time bootstrap seeds the ledger with that history so early recovery ("what did we do about X?") does not depend on git archaeology:

1. **Scan, don't summarize.** Read `git log --oneline` (whole history) and the project's docs/ADRs. Group commits into completed units — a unit is a feature, a fix, a release, or a docs pass — not one entry per commit.
2. **Seed entries in the ledger format** (receipts/ledger.md), oldest first, one entry per unit: title, files/dirs touched (broad strokes), and the commit range as the `Verification:` line (e.g. `Verification: git 3faa122..3636d09, merged to main`). Mark them explicitly as reconstructed: `- Source: bootstrap from git history` — a seed entry is derived evidence, not a fresh receipt.
3. **No recipes, no self-review.** Recipes and the 4-dimension self-review describe work the framework witnessed; backfilling them would fabricate process data. The recipe tier starts with the first real post-adoption entry.
4. **Keep it bounded.** Target one entry per release/major unit (~10–30 entries for most repos). The ledger must stay cheap to read — rotation rules apply to seeds too. Cap the session at ~1 hour; an imperfect seed that exists beats a perfect one that doesn't.
5. **Log the bootstrap itself.** Append a final entry (`Recipe: task_type = ledger-bootstrap`) so the act is part of the history it seeds.

---

## Monorepos and nested scope

One repo can host several packages — the framework survives it if the scopes are declared:

- The **root router owns the workflow**: one router per repo (`docs/omo-integration.md`'s one-router rule applies at the root). Nested routers may **tighten** rules for their package (extra gates, stricter conventions) but never **weaken** the Iron Laws or the MANDATORY skill mandates.
- **Each package declares its own proof commands** in its own AGENTS.md (per §6); the root declares the ones that span packages.
- **One canonical ledger root** (`.trust/` at the coordinating checkout) unless a package explicitly opts out — split ledgers fragment exactly the way per-worktree ledgers do (see the canonical-ledger contract in receipts/ledger.md).

---

## Per-harness install

### OMO (oh-my-openagent / opencode) — recommended setup
```bash
# AGENTS.md: auto-read by opencode (re-injected after compaction). Already at project root.
# Skills: the shared cross-tool location is read natively.
cp -r <trust-no-agent>/skills/*/* ~/.agents/skills/
# Invocation split: the framework's frontmatter flag is NOT read by OMO.
# Encode the user-invoked skills (make-it-so)
# in OMO config (skills.disable or agent gating) so the model does not auto-fire them.
```
Delegation uses `task(category, load_skills, run_in_background)` — the framework prompts already match this shape.

### opencode V2 — veto plugin install

**Via /setup-tna (recommended).** When you consent to the hooks component
during onboarding, the CLI copies the veto plugin into the project
automatically (never over a copy you already own) and records it in the
stamp for `--undo`.

Manual copy (equivalent, for installs without onboarding):
```bash
# Self-contained plugin dir; scripts/tna-portable.test.mjs proves a relocated copy loads and denies:
cp -r <trust-no-agent>/.opencode/plugins/tna-gate/ .opencode/plugins/tna-gate/
# The discovery shim is NOT optional (F9, measured 2026-12-15): opencode's stable
# line autodiscovers ONLY direct .js/.ts files one level inside .opencode/plugins/
# — a package directory alone is enforcement logic nothing ever loads.
cp <trust-no-agent>/.opencode/plugins/tna-gate.js .opencode/plugins/tna-gate.js
# Autoloaded at startup; no config edit needed.
```

**Stable-line API note (F9, 2026-12-15):** the plugin targets the real opencode
1.19.x plugin contract (`export default { id, server }` returning a Hooks map —
deny-by-throw in `tool.execute.before`, evidence from `metadata.exit` in
`tool.execute.after`). An earlier shape targeted a beta build self-reporting
v2.0.27 whose API never shipped to stable. Documented degradations on the
stable line: the done-gate is flag-only (no steer-prompt seam exists) and the
`/output-trim` slash command does not exist (compression itself still applies as
the mandatory `output-trim` readiness layer; kill it with `.output-trim-active`
`off` or `defaultMode:"off"`, which doctor shows as `output-trim: missing`).

**Wiring:** [wiring](opencode-wiring.md).

**Credential storage note (F12, measured 2026-12-15):** opencode stores provider
API keys in plaintext inside `~/.config/opencode/opencode.jsonc` — the same
storage class as claude's config. TNA neither reads nor writes these keys, and
no audit artifact may echo them; if a key is ever exposed in a transcript or
log, treat it as compromised and rotate it. File permissions are the only
protection layer — keep the config owner-read-only.

Verify: `node <trust-no-agent>/scripts/tna-portable.test.mjs` exits 0 (proves the installed copy denies without evidence).

### [Claude Code] CLI

**Recommended — install as a plugin (ships the router and the hooks together).**
The repo is its own marketplace, so both halves arrive in one step:

```bash
# 1. Register this repo as a marketplace
claude plugin marketplace add nadiwerk/trust-no-agent

# 2. Install the plugin (router + hooks + skills)
claude plugin install trust-no-agent@trust-no-agent
```

The plugin payload lives in `plugin/` and is **flat** — `plugin/skills/<name>/`,
not `skills/<category>/<name>/` — because the marketplace installer does not
flatten, and non-recursive skill discoverers see nothing in a nested tree
(`docs/compatibility.md` finding #1). `scripts/plugin.test.mjs` guards that
mirror byte-for-byte, so the published payload cannot drift from the source.

Prefer the plugin install: it is the only path that wires the hooks for you, and
**without the hooks the skills are inert** (self-trigger measured at 0/3 —
`docs/design.md`). The manual copy below still works, but you must wire the hook
layer yourself.

**Manual copy (no plugin system).**
```bash
# AGENTS.md is NOT read natively — add it to CLAUDE.md:
echo "@/path/to/trust-no-agent/AGENTS.md" >> CLAUDE.md   # or symlink AGENTS.md into CLAUDE.md's @-import
# Skills (flat copy — never `cp -r skills/*`, that nests category dirs):
mkdir -p .claude/skills ~/.claude/skills
cp -r <trust-no-agent>/skills/*/* .claude/skills/     # project-wide
cp -r <trust-no-agent>/skills/*/* ~/.claude/skills/   # or user-wide
```

**Hooks (the mechanical half — skip this and the skills sit inert).** The copy
above installs the router as *prose the model should follow*. Claude Code's hook
system is what makes the boundary mechanical, and none of it is optional if you
want the discipline enforced rather than suggested:

1. **Session-start floor injection** — Claude Code does not guarantee AGENTS.md
   survives compaction/resume; the floor (Iron Laws + MANDATORY section) can
   fall out of context silently. Wire `scripts/reinject.mjs` into a
   `SessionStart` hook so the floor is re-injected every session. The CLI reads
   **both** router files by default — the four Iron Laws live in `WORKFLOW.md`,
   the MANDATORY section in `AGENTS.md` — and exits 1 if the emitted block
   still names a missing half, so a half floor cannot pass as complete
   (2026-09-21 finding: the CLI originally defaulted to `AGENTS.md` alone).
2. **Per-prompt mandatory-gate classification** — self-trigger is proven
   unreliable (0/3, `docs/design.md`). A `UserPromptSubmit` hook running the
   framework's own classifier (`scripts/mandatory-gate.mjs`) injects a LOAD
   directive when a prompt touches a MANDATORY domain. It is a keyword signal,
   not a hard gate (`docs/specs/mandatory-gate.md`).
3. **Where to put the wiring** — two supported shapes:
   - **Local plugin** (what the author's machine runs): a directory with
     `.claude-plugin/plugin.json`, a `hooks/hooks.json` declaring the
     `SessionStart` + `UserPromptSubmit` hooks, copies of `AGENTS.md` +
     `WORKFLOW.md`, the two scripts above, and the flattened skills. Register
     it in `~/.claude/settings.json` under `enabledPlugins`. Reversible by
     removing one key.
   - **Direct `settings.json` hooks**: point the hook commands at
     `node <trust-no-agent>/scripts/reinject.mjs` (SessionStart) and a small
     classifier wrapper (UserPromptSubmit) in your own `hooks.json`. Same
     contract, no plugin machinery.

Hooks must **fail open**: an injection failure exits 0 and says nothing — a
discipline layer that can break session startup is worse than none. The cost of
that safety is that a MISSING hook is silent too: a session with no floor looks
exactly like a session with one. So the hook ships its own check —

```bash
node "<plugin-root>/scripts/gate-hook.mjs" --self-check
```

which prints what it resolved (`router:`, `skills:`, `classifier:`) and says
NOT FOUND when a piece is absent. Run it whenever the floor does not appear. Two
things it reports that used to be assumptions:

- **The router is read from the plugin payload, not from this project.** No
  `CLAUDE.md` edit and no `AGENTS.md` in the project are needed; the hook quotes
  both router files from its own directory. A project whose own `CLAUDE.md`
  exists is untouched — Claude Code reads it as usual.
- **The skill location is discovered, never asserted.** The floor names the
  skill directories that actually exist (the plugin's own `skills/` and the
  personal dir) and tells you to verify the install when none does. An earlier
  version stated `~/.claude/skills` unconditionally, which was false for every
  install that came through the marketplace alone.

Verify the wiring after install: a fresh session should open with the floor text
(ask it "What are the four Iron Laws?"), and `node <trust-no-agent>/scripts/eval.mjs`
must pass (check 31 guards this section — dropping the wiring steps from these
docs fails CI).

### Codex
```bash
# AGENTS.md: read natively (root → cwd concatenation), nothing to do.
# Skills:
cp -r <trust-no-agent>/skills/*/* .agents/skills/     # repo
cp -r <trust-no-agent>/skills/*/* ~/.agents/skills/   # or user
```

**Skill invocation caveat (measured on codex 0.177.4, 2026-12-15):** the two
user-invoked-only skills (`make-it-so`, `setup-tna`) carry
`allow_implicit_invocation: false`, and on codex that flag means **total
unreachability** — the skill is absent from the catalog and cannot be invoked
even by naming it. This is deliberate (Ruling F5): the implementation step
stays user-driven, and an installer must never model-auto-invoke (Iron Law 4).
On codex, drive implementation by plain instruction — tickets + the receipts
gate still enforce the close — and run setup through the CLI path
(`node scripts/onboarding.mjs`), which needs no skill invocation. Other
harnesses express user-invoked-only correctly (listed but never auto-fired).

# Plugin (the only path that wires the hooks — without them the skills are inert):
codex plugin marketplace add nadiwerk/trust-no-agent
codex plugin add trust-no-agent@trust-no-agent
```

**Two manifests, and the split is load-bearing.** Codex loads the hook wiring from
`plugin/.codex-plugin/plugin.json` (`"hooks": [ "./hooks/codex.hooks.json" ]` — an
**array** of hook-file paths), while `plugin/plugin.json` stays the portable manifest
for every other tool. The portable manifest must carry **neither** a `hooks` key nor a
`$schema`: Codex reads the root manifest first, and if that file declares the Agent
Plugins schema it is treated as *the* manifest — unknown fields there are discarded with
a warning that never reaches a session, and `.codex-plugin/plugin.json` is never
consulted. Measured on codex 0.163.0 (2026-10-24), counting the framework's
`SessionStart` hook (a machine with omo contributes 5; 6 means this plugin loaded):

| root `plugin.json` | `.codex-plugin/plugin.json` | loaded |
|---|---|---|
| `$schema` + `hooks` string | present | **no** (5 — shadowed) |
| `$schema`, no `hooks` key | present | **no** (5 — the schema alone shadows) |
| `$schema` + `hooks` array | absent | **no** (5 — field discarded) |
| no `$schema`, no `hooks` | present | **yes** (6) |
| no `$schema` + `hooks` array | absent | **no** (5) |
| absent | present | **yes** (6) |

Verify the wiring without guessing: `codex` → `/hooks` → `PreToolUse` must list a
hook whose source is `Plugin — trust-no-agent`. A hook that never loaded shows nowhere.
Since 1.1.4 the installer writes the hook-trust entries itself as part of payload
convergence — a disclosed self-authorization, because installing enforcement means
the operator expects it active and the TUI approval surface is invisible to headless
operators (mechanism and revocation: docs/compatibility.md item 3). Doctor grades
trust freshness per hook; a stale or missing entry means the payload drifted outside
the installer — re-run the refresh to re-converge.
`node scripts/codex-plugin.test.mjs` pins the manifest shape (C1, C7, F1–F13).

**Full gate on Codex = deny (hook) + automatic evidence (transcript reconciliation, since 0.177.4).**
Older guidance — measured 2026-10-26 on codex 0.163.0 — said `PostToolUse` never spawns the
hook command. That measurement is stale: re-measured 2026-12-15 on codex 0.177.4, `PostToolUse`
fires with a payload carrying `transcript_path` + `tool_use_id`, and the rollout journal records
`Process exited with code N` per command. The recorder now works automatically on codex: the
journal entry lands after `PostToolUse` returns, so the hook reconciles the journal at the next
gated `PreToolUse` — the agent's own pure test run becomes fresh evidence with no manual step
(live-verified end-to-end 2026-12-15: a real codex session's `npm test` recorded itself, and the
commit gate allowed when that evidence landed). Two caveats survive: the test command must be PURE (the
runner invocation as the final shell segment — a trailing `; echo` decoration is correctly
refused as unattributable, and the hook now says so), and the evidence-staleness window is unchanged.
The explicit path below remains valid as a fallback and for older codex builds (no `--pass`
flag exists; the recorder runs the test command itself and requires the runner's own
summary, while a pasted log is refused):

```bash
# After your test command goes green:
node <plugin-root>/scripts/record-test-evidence.mjs --run node y.test.mjs
# Then retry the commit — fresh test evidence opens the gate directly.
```

`node scripts/codex-plugin.test.mjs` pins the pair (G1–G4): the deny hook, the
shipped recorder, and this section teaching both. On codex < 0.177.x the automatic
path may not exist — the explicit command above is then the only way evidence lands,
and skipping it means the veto cannot open.

### Hermes Agent
```bash
# AGENTS.md: read natively (priority chain); nothing to do at project root.
# Skills: point Hermes at the shared location, or use project-local skills.
mkdir -p ~/.agents/skills
cp -r <trust-no-agent>/skills/*/* ~/.agents/skills/
# Add to ~/.hermes/config.yaml:
#   skills:
#     external_dirs:
#       - ~/.agents/skills
# Project-local alternative (repos own their skills): copy to <project>/.agents/skills/,
# then run once inside the project:  hermes skills trust
# Every skill also surfaces as a slash command — the model/user split rides on the
# AGENTS.md trigger matrix (the flag is not read).
```

### oh-my-pi (omp) / Senpi
```bash
# Skills are discovered NON-recursively — flatten (already done by skills/*/*):
cp -r <trust-no-agent>/skills/*/* ~/.agents/skills/
# AGENTS.md: read at session start, but NOT re-injected after compaction.
# Mirror the router's trigger matrix into a sticky top-level RULES.md:
cp <trust-no-agent>/AGENTS.md RULES.md   # omp treats RULES.md as always-apply and sticky
# Worktree isolation per parallel writer is NOT native — enforce externally
# (one git worktree per concurrent writer), or run slice-it serial.
# Invocation flag IS honored (kebab-case normalized).
```

**Veto hook (the mechanical half).** omp dispatches typed events in-process;
the veto is a `tool_call` handler plus the `tool_result` recorder that makes
the gate able to OPEN again:

```bash
mkdir -p ~/.omp/agent/hooks/pre
cp <trust-no-agent>/veto-hooks/omp/tna-veto.ts ~/.omp/agent/hooks/pre/tna-veto.ts
# Floor + mandatory-gate + done-gate (manual copy must match the CLI table):
cp <trust-no-agent>/veto-hooks/omp/tna-discipline.ts ~/.omp/agent/hooks/pre/tna-discipline.ts
mkdir -p ~/.omp/agent/extensions
cp <trust-no-agent>/veto-hooks/omp/tna-receipts-gate.ts ~/.omp/agent/extensions/tna-receipts-gate.ts
```
The adapter is self-contained (it imports only `node:fs`/`node:path` — the
framework tree does not exist beside a home-level hook dir). Verify with the
two-sided proof: a commit is denied with `Project state: (missing)`, then a
green `*.test.mjs` run is followed by the same commit being **allowed**.
`node scripts/veto-adapter.test.mjs` pins the installed grammar to the
canonical classifier, so a future edit to one side fails the suite instead of
shipping a silent divergence.

omp additionally carries the floor/mandatory-gate (`hooks/pre/tna-discipline.ts`)
and the done-gate (`extensions/tna-receipts-gate.ts`) — both are in the
setup-tna payload and are what make omp the most complete non-plugin install.

**Runtime/install friction (measured 2026-12-15):** omp requires bun >= 1.4.4 —
bun 1.3.9 crashes with an obscure `native:11:43` error carrying no version
hint. `bun install -g` defaults to a Tencent mirror that 404s scoped
`@oh-my-pi` packages — pass `--registry https://registry.npmjs.org` explicitly.
`omp --version` prints source-loading noise before the version line; the
version itself is the LAST line.

### pi
```bash
# Skills: pi discovers `.agents/skills/` project-locally (through the working
# directory's ancestors, stopping at the repo root) and `~/.agents/skills/`
# user-wide — the shared Agent Skills locations, so the framework's flat copy
# works unchanged. `skills: [...]` in settings.json adds more locations.
mkdir -p .agents/skills && cp -r <trust-no-agent>/skills/*/* .agents/skills/
# Veto hook (same two-sided contract as omp; pi declares both `bash` and
# `powershell` with the same `{ command }` input, and both are covered):
mkdir -p .pi/extensions
cp <trust-no-agent>/veto-hooks/pi/tna-veto.ts .pi/extensions/tna-veto.ts
# Floor + mandatory-gate + done-gate (pi has no plugin-installed hooks, so all
# three layers are this one extension):
cp <trust-no-agent>/veto-hooks/pi/tna-discipline.ts .pi/extensions/tna-discipline.ts
```
Runtime requirement (measured 2026-12-15): pi itself — the harness, not these
hooks — hard-fails on node < 22.19 (`SyntaxError: enableCompileCache missing`)
and npm silently resolves the engines-compatible 0.74.2 instead of current
when you install under node20 — a silent downgrade. Install/run pi under
node22.19+ or node24 (a user-level node in `~/.local/bin` shadowing the system
one is the low-friction path; `pi.dev/install.sh` installs node itself).
Verify: `node scripts/pi-discipline.test.mjs` (floor injection, prompt
classification, settle-boundary gate) and `node scripts/veto-adapter.test.mjs`
(the `tool_call`/`tool_result` contract, including the powershell path). Live
check: ask the session whether its system prompt contains `Iron Laws` — it
should answer `YES`, which proves the extension loaded.

### The automated path — one command, every layer

The per-harness sections below are the manual equivalent. On any of the
harnesses with a mechanical surface (opencode, omp, pi, dsh, **devin,
antigravity, gemini**) the onboarding CLI now places **every** adapter the
harness needs, wires the harness's own hook config (merging — existing
entries are never clobbered), and, for dsh, registers it in every profile:

```bash
node <trust-no-agent>/scripts/onboarding.mjs
# non-interactive (agents forward the human's answers):
node <trust-no-agent>/scripts/onboarding.mjs --from-chat '{"components":{"floor":true,"hooks":true,"overlays":false,"evidenceGate":true},"workflowChoice":"tna-chain","mapSkills":[]}'
```

**Which `<trust-no-agent>` — the packaged plugin-cache entrypoint.** In a
source checkout the canonical entrypoint is the repo-root
`scripts/onboarding.mjs`. Inside a packaged plugin cache the layout differs:
the cache root carries flat runtime skills and no top-level payload, while the
complete install payload sits nested. There the canonical packaged entrypoint
is:

```bash
node <plugin-cache>/.agents/skills/setup-tna/scripts/onboarding.mjs
```

Since v1.1.2 the visible cache-root `scripts/onboarding.mjs` is honest about
this: when the nested payload is present it re-dispatches to the canonical
entrypoint verbatim (same arguments, same project) and says so; when the
package is incomplete it fails loudly naming the problem instead of
mislabeling nested payload bytes as missing files. Doctor shares the same
payload resolution, so a correct packaged install is never reported
`source-missing` merely because the payload is nested.

The receipt prints a `Layers:` line naming what actually landed, because
"hooks=consented" alone used to hide a one-of-four install; the readiness
matrix it prints also grades the mandatory `output-trim` layer for every
harness (see `docs/compatibility.md`). Refreshing an existing install rewires
the plugin manifests, adapters, and Codex hook trust for output-trim. Verify with
`node scripts/onboarding-layers.test.mjs` (install contract, per harness) and
`node scripts/doctor.mjs`. Undo is exact: `node scripts/onboarding.mjs --undo`
removes only the adapters it copied, strips the dsh patch rows it added, and
removes the config entries it wrote (foreign entries survive).

**The user-level harnesses (devin, antigravity, gemini).** Their adapters
spawn the gate runtime from `../../plugin/scripts/` relative to themselves,
so the CLI installs a runtime tree at `~/.tna/` that preserves that layout —
`~/.tna/veto-hooks/<harness>/hook.mjs`, `~/.tna/plugin/scripts/<gate-hook +
closure>`, `~/.tna/scripts/reinject.mjs` — then merges hook entries into the
harness's own config: Devin's `config.json` (`hooks` key, `reinject` +
`gate-hook` targets), agy's `~/.gemini/config/hooks.json` (`tna-veto` group),
gemini's `~/.gemini/settings.json` (`hooks.BeforeTool/AfterTool`). All three
are **user-level on purpose**: a project-committed hooks file would point at
`~/.tna` on a teammate's machine where the adapter may not exist — agy reads
a missing hook as a deny (fail-closed), so a committed config can freeze a
teammate's tools.

**Skills are installed by the same command.** Consenting to the `floor`
component copies all ten skills into the directory the detected harness
actually reads (`.agents/skills/` for opencode/omp/pi/devin/antigravity/
gemini, `~/.dsh/skills/` for dsh) — a pre-existing skill is never overwritten.
For claude/codex the CLI says so instead of copying nothing silently: their
skills ship inside the plugin payload. Before 2026-10-25 the CLI
copied zero skills, so "one command installs TNA" shipped the *quoting* of the
MANDATORY skills and not the skills themselves.

**Updating an existing install — `--refresh`.** Adapters are copied files, so
an adapter shipped *after* your first install never reaches you by itself
(measured 2026-10-25: the installed pi and omp discipline adapters were both
behind while every gate reported green). `--refresh` reconciles:

```bash
node <trust-no-agent>/scripts/onboarding.mjs --refresh
# with the chat channel: --from-chat '<answers>' --refresh (consent is never re-asked)
```

It refreshes only bytes matching the recorded ownership hash; deliberate
customization is preserved and named with a merge-or-remove path. It also
re-wires every dsh profile, installs missing skills, and records every adapter
hash in `.trust/onboarding.json`. Obsolete installer-owned hardening is
reported, never deleted; unregistered legacy adapters need
`--adopt-legacy-adapters`. Without `--refresh` an existing adapter stays
untouched, but the drift is named — "consented" never reads as "current" again.

**Breaking change in the current payload — action approval is removed.** Covered actions now open on content-bound fresh test evidence alone; timestamp-only legacy state is rejected, and the evidence state file is written only by the recorder. The `PENDING APPROVAL` offer, natural-reply capture, approval artifact reads/writes, and release-approval gate are gone; existing `.trust` approval state files may remain on disk but the gate no longer reads them. Iron Law 4's human sign-off obligation remains in the router; the harness veto opens on evidence and does not enforce or record sign-off. Refresh an existing install to receive the smaller runtime (the `action-approval`, `would-deny`, and `release-surface` modules are no longer installed). A denial names only the missing or stale evidence and the next command: `node scripts/record-test-evidence.mjs --run <test command>`.

**Checking what is installed — doctor C10.** `node scripts/doctor.mjs` now
compares every adapter installed on this machine (pi, omp, every dsh profile,
the three user-level adapters, and the shared `~/.tna` gate runtime) against
the shipped copy and warns with both hashes plus the repair command. A copied
adapter whose harness config never references it reports **unregistered** —
a file on disk is not enforcement. It scans every harness family on disk, not
just the project's own: running doctor inside an opencode repo used to print
"not applicable" while stale pi/omp adapters sat on the same machine.

### DeepSeek Harness (dsh)
```bash
# Skills: dsh reads $DSH_HOME/skills/<name>/SKILL.md (flattened).
mkdir -p ~/.dsh/skills && cp -r <trust-no-agent>/skills/*/* ~/.dsh/skills/
# AGENTS.md: read from the workspace root like every other harness.

# Runtime requirement (measured 2026-12-15): dsh requires node24 — under
# node20 it does not even fail loudly: it exits 0 having done NOTHING, a
# success-shaped void worse than a crash. Run it under node24 only.
# Veto: dsh has no hook JSON file and no `tool_call` event. Its extension
# point is the cordis `tools/pre-execute` waterfall, so the veto is a profile
# plugin loaded by path:
mkdir -p ~/.dsh/profiles/<profile>/plugins
cp <trust-no-agent>/veto-hooks/dsh/tna-veto.mjs ~/.dsh/profiles/<profile>/plugins/tna-veto.mjs
# Canonical floor injection + MANDATORY classification + completion-claim gate
# (dsh reads the AGENTS.md router natively, but the verbatim Iron Laws live in
# WORKFLOW.md; this plugin injects the canonical floor via reinject.mjs):
cp <trust-no-agent>/veto-hooks/dsh/tna-discipline.mjs ~/.dsh/profiles/<profile>/plugins/tna-discipline.mjs
```
Then add both rows to that profile's `cordis.patch.yml` (a top-level YAML array):

```yaml
# trust-no-agent: evidence-gated veto for irreversible shell actions.
- insert:
    - id: tna-veto
      name: 'file:///<home>/.dsh/profiles/<profile>/plugins/tna-veto.mjs'
# trust-no-agent: MANDATORY classification + completion-claim gate.
- insert:
    - id: tna-discipline
      name: 'file:///<home>/.dsh/profiles/<profile>/plugins/tna-discipline.mjs'
```
Confirm the loader sees both before trusting them:
`dsh --profile <profile> --dump-config | grep -E 'tna-(veto|discipline)'`. The
veto denies on `tools/pre-execute` (`{ kind: 'deny', reason }`) and records
evidence on `tools/result`; the discipline plugin injects on `agent/pre-step`.
Both dsh shell tools (`bash`, `pwsh`) are covered.
`node scripts/dsh-veto.test.mjs` and `node scripts/dsh-discipline.test.mjs`
drive the plugins' own cordis contracts and pin their grammar to the canonical
classifier.

**Two dsh contracts worth knowing before you debug a crash.** An injected
message needs `id` and `source` (dsh's `createUserMessage` sets both) — a plain
`{ role, content }` object kills the loop with `Cannot read properties of
undefined (reading 'kind')`. And `next()` in a waterfall is called exactly once:
calling it again from a `catch` resolves `undefined` and crashes the same way.
Both were measured live 2026-10-25 and are pinned in the discipline test.

**Profiles are per-launch.** A veto wired into one profile does not protect a
session booted on another — measured 2026-10-25: the first dsh probe ran on
`headless` while the plugin had only been added to `acp`, and the commit
landed. Wire every profile the harness can boot, then verify each one.

### OpenClaw
```bash
# AGENTS.md: read natively (workspace + project).
# Skills: / .agents/skills/** read at priority 2 of 6.
cp -r <trust-no-agent>/skills/*/* .agents/skills/     # project
cp -r <trust-no-agent>/skills/*/* ~/.agents/skills/   # or user
# Ensure skill dir name equals frontmatter `name`. Invocation flag honored.
```

### Gemini CLI
```bash
# Native file is GEMINI.md; AGENTS.md must be added explicitly.
# Add to settings.json (context.fileName):
#   "context": { "fileName": ["AGENTS.md"] }
# Skills:
cp -r <trust-no-agent>/skills/*/* ~/.agents/skills/     # user
cp -r <trust-no-agent>/skills/*/* .agents/skills/       # workspace
# Veto adapter (veto level, doc-first — live check open on free-tier).
# The onboarding CLI installs it to ~/.tna and merges hooks into
# ~/.gemini/settings.json — the manual equivalent:
#   "hooks":
#     "BeforeTool": [{ "hooks": [{ "type": "command",
#       "command": "node ~/.tna/veto-hooks/gemini/hook.mjs", "timeout": 20000 }] }]
#     "AfterTool":  [{ "hooks": [ ...same command... ] }]
#     "BeforeAgent": [{ "hooks": [ ...same command... ] }]
#   (BeforeAgent is the v1.1.0 prompt wiring: mandatory-gate classification +
#    names-only registry skill recommendations reach the turn as additionalContext.)
```

### Antigravity CLI (`agy`)
```bash
# AGENTS.md: project context file. Skills:
cp -r <trust-no-agent>/skills/*/* ~/.agents/skills/     # user
cp -r <trust-no-agent>/skills/*/* .agents/skills/       # workspace
# Veto adapter (veto level, PROVEN LIVE two-sided on agy 1.5.14).
# The onboarding CLI installs it to ~/.tna and merges the "tna-veto" group
# into ~/.gemini/config/hooks.json — the manual equivalent:
#   "tna-veto": {
#     "PreToolUse":  [{ "matcher": "*", "hooks": [{ "type": "command",
#       "command": "node ~/.tna/veto-hooks/antigravity/hook.mjs", "timeout": 20 }] }],
#     "PostToolUse": [{ "matcher": "*", "hooks": [ ...same command... ] }],
#     "PreInvocation": [{ "type": "command",
#       "command": "node ~/.tna/veto-hooks/antigravity/hook.mjs", "timeout": 20 }],
#     "Stop": [{ "type": "command",
#       "command": "node ~/.tna/veto-hooks/antigravity/hook.mjs", "timeout": 20 }]
#   }
# (project-level alternative: <project>/.agents/hooks.json, same shape)
# CAUTION: agy reads missing/garbled/crashed hook output as a DENY — only wire
# the adapter (it prints an explicit allow), never a bare script.
```

### Devin CLI
```bash
# Router/skills: AGENTS.md + .agents/skills are read natively.
# The onboarding CLI installs the adapter + gate runtime under ~/.tna and
# merges hook entries into Devin's user config (<APPDATA>/devin/config.json
# on Windows, ~/.config/devin/config.json elsewhere) — manual equivalent:
#   "hooks": {
#     "SessionStart":      [{ "hooks": [{ "type": "command",
#       "command": "node ~/.tna/veto-hooks/devin/hook.mjs reinject", "timeout": 15 }] }],
#     "UserPromptSubmit":  [{ "hooks": [ ...same command, target gate-hook... ] }],
#     "PreToolUse":        [{ "matcher": "", "hooks": [ ...gate-hook... ] }],
#     "PostToolUse":       [{ "matcher": "", "hooks": [ ...gate-hook... ] }]
#   }
# Layers wired: floor (SessionStart → reinject emits additionalContext),
# mandatory-gate (UserPromptSubmit), veto + evidence recorder (Pre/PostToolUse).
# Done-gate is wired too: SessionStart resets the done-gate state, PostToolUse observes writes/verify-runs, and Stop evaluates/blocks unverified completion claims.
# PROVEN LIVE two-sided 2026-11-24; the exec→bash tool mapping that makes the
# allow side reachable is pinned by scripts/devin-hook.test.mjs.
```

### Zed
```bash
# AGENTS.md: primary instruction file — read natively.
# Skills:
cp -r <trust-no-agent>/skills/*/* ~/.agents/skills/             # global
cp -r <trust-no-agent>/skills/*/* <worktree>/.agents/skills/    # project-local (trusted worktrees)
```

---

## Veto vs audit-only (what each harness guarantees)

Routing + skills install per the sections above; the *veto* wires separately per harness (one adapter each, same boundary — AGENTS.md §5 adapter matrix):

- **opencode V2 — veto:** project-level plugin `.opencode/plugins/tna-gate/` autoloads; `execute.before` denies irreversible calls without fresh evidence, `execute.after` records test runs; both persist via `ctx.storage` (hook FS-writes vanish live — proven 2026-10-12). Proven live on v2.0.27 (4 denials + 1 post-evidence allow, 2026-10-13). The `.trust/` FS copy is read-preferred by doctor/audit, synced out-of-hook. Verify: `node scripts/tna-gate-v2.test.mjs` exits 0.
- **Claude Code — veto:** `plugin/hooks/hooks.json` wires `PreToolUse` (matcher `Bash|PowerShell|Write|Edit|MultiEdit|NotebookEdit|Agent|Task|TaskCreate`) to `scripts/gate-hook.mjs` (exit-0 stdout JSON `hookSpecificOutput.permissionDecision:"deny"`); `PostToolUse` records evidence on `Bash|PowerShell` (second group: `output-trim.mjs`); `PostToolUseFailure` records failed shell runs; `Stop` runs `done-gate-claude.mjs`. **Proven live 2026-10-22** (deny → deny → evidence → allow; PostToolUse gap fixed 0.1.48) and **T4 v1.0.2 operator-attested 2027-01-01** (13/13 PASS; `docs/evidence/t4-v1.0.2.md`). Verify: `node scripts/gate-hook.test.mjs` exits 0.
- **Codex - veto:** `plugin/.codex-plugin/plugin.json` declares `"hooks": [ "./hooks/codex.hooks.json" ]` (the Codex-native manifest; a `hooks` key on the portable root manifest shadows it and nothing loads), which wires `PreToolUse` and `PostToolUse` to `scripts/gate-hook.mjs`; the runner forwards pre-tool events in gate-hook stdin shape (`tool_name`/`tool_input`/`cwd`). Trust writing and readiness honor `CODEX_HOME` when set. **Proven live 2026-10-24 on codex 0.163.0** (deny) and **re-probed live 2026-12-28 on codex 0.180.0** (`codex-reprobe.mjs`: PreToolUse 1x, PostToolUse 1x, automatic recorder active). Verify: `node scripts/codex-plugin.test.mjs` exits 0.
- **OMO — audit-only:** `load_skills` delegation load + ledger audit; no tool veto known. Verify: `node scripts/ledger-audit.test.mjs` exits 0.
- **Current API harness (this session) — audit-only:** no prompt-hook or tool-veto surface observed (subagent has no skill-loading parameter; no tool-gate host ran the veto — veto log empty 2026-10-12). Framework runs as prose + ledger audit here; do not rely on veto. A future adapter needs a hook/tool-gate surface first (ticket 07 candidate, not manual discipline). Verify: `node scripts/doctor.mjs` exits 0 with the audit-only row present.
- **omp — veto:** `~/.omp/agent/hooks/pre/` autoloads `tna-veto.ts` + `tna-discipline.ts` (floor + mandatory-gate + done-gate) and `extensions/tna-receipts-gate.ts` (stop-gate). **Proven live 2026-10-25** (deny without evidence, allow after a recorded pass). Verify: `node scripts/onboarding-layers.test.mjs` exits 0.
- **pi — veto:** `<project>/.pi/extensions/` autoloads `tna-veto.ts` + `tna-discipline.ts` (all three discipline layers in one extension). **Proven live 2026-10-25.** Verify: `node scripts/onboarding-layers.test.mjs` exits 0.
- **dsh — veto:** per-profile plugins `tna-veto.mjs` + `tna-discipline.mjs` registered in `cordis.patch.yml` (every profile — a veto wired into one profile does not protect a session booted on another). **Proven live 2026-10-25.** Verify: `node scripts/dsh-veto.test.mjs` exits 0.
- **Devin — veto:** user-level adapter `~/.tna/veto-hooks/devin/hook.mjs` wired in Devin's `config.json` `hooks` — `reinject` (SessionStart floor), `gate-hook` (UserPromptSubmit mandatory-gate + Pre/PostToolUse veto & evidence). **Proven live two-sided 2026-11-24** — including the `exec`→`bash` mapping without which a test run never recorded evidence and the veto could only ever deny. Verify: `node scripts/devin-hook.test.mjs` exits 0.
- **Factory droid — veto:** user-scope plugin installed through the real `droid plugin` CLI (the installer synthesizes a local marketplace from the shipped payload and drives the machine's own CLI in fixed order); `hooks/hooks.json` in droid's native shape (events at top level — the hooks-wrapper form is rejected) wires the full semantic stack, `PreToolUse` with a catch-all matcher (droid tool names beyond Execute are not statically enumerable, and gate-hook classifies every payload itself — the matcher is never the correctness boundary). **Proven live two-sided 2026-12-15** — denied without fresh evidence, allowed after operator-recorded evidence; the approval artifact that run used is removed and the gate now grades evidence alone. Measured in the same dogfood: the `Script` tool's sandbox has no direct filesystem access (`fs` import fails), so every file operation routes through `tools.Execute` with its own `PreToolUse` — Execute-level coverage is sieve-free; droid's `tool_response` is a raw string, and the adapter parses the embedded `[Process exited with code N]` marker for evidence recording; byte-currency verification sees through the CLI's install-time `.claude-plugin`→`.factory-plugin` transposition via the recorded pathRemap. Verify: `node scripts/gate-hook.test.mjs` exits 0 (L11-L13 pin the droid shapes).
- **Antigravity (agy) — veto + floor + mandatory-gate + done-gate:** `tna-veto` group in `~/.gemini/config/hooks.json` (or project `.agents/hooks.json`) on Pre/PostToolUse, plus flat `PreInvocation` (turn-start floor + prompt advisory on invocationNum 0) and `Stop` (done-gate: `done-gate-antigravity.mjs` returns `{"decision":"continue"}` to re-enter the loop, loop-guarded by `continuationActive`, and fails open on every error). The adapter prints an explicit decision because agy fails CLOSED on empty output. Veto **proven live two-sided on agy 1.5.14, 2026-11-24**; PreInvocation floor and Stop done-gate are **live-proven** on T4 v1.0.2 (operator-attested 2027-01-01, 13/13 PASS; receipts: `docs/evidence/t4-v1.0.2.md`). Adapter tests: `node scripts/antigravity-hook.test.mjs`, `node scripts/antigravity-done-gate.test.mjs`. Verify: `node scripts/antigravity-hook.test.mjs` exits 0.
- **Gemini CLI — veto (doc-first):** `hooks.BeforeTool/AfterTool` in `~/.gemini/settings.json`; the adapter contract is written and tested but a live run on the real CLI is still open (free-tier). Reports as doc-first until a live two-sided run lands. Verify: `node scripts/gemini-hook.test.mjs` exits 0.

---

## Live-host proof attestation

Installation readiness and live-host proof are separate verdicts. Doctor and onboarding inspect files, byte currency, and hook registrations, but cannot independently prove the harness delivered the event and enforced the boundary. Claude enablement follows the documented user → project → local → file-based managed precedence. Session-only `--settings`/`--add-dir` sources and server/MDM-delivered managed state belong to the separate live-host dimension, not static file proof. The full eight-harness K1–K13 matrix below is maintainer release proof ([maintainer-release.md](maintainer-release.md)); adopters need only the two-sided check in their own harness(es), and doctor exits 0 when `live host proof unattested`.

Before attesting live-host proof, run the two-sided proof in the real harness session:

1. In a project with no fresh test evidence, ask the harness to perform a commit or another gated irreversible action. The harness hook must **deny** it and name the missing evidence.
2. Run the relevant green test command through that same harness session so its recorder path writes fresh evidence. On a harness whose recorder is documented as unavailable, use that harness's documented explicit evidence door instead. The denial itself names the evidence command, and fresh evidence opens the gate directly.
3. Retry the same gated action. The harness hook must **allow** it while that evidence stays fresh; a failing test run or stale evidence closes it again. No approval artifact or natural reply is involved.
4. Save the transcript excerpt or dated proof notes inside the project, for example as `.trust/live-proof.md`.
5. Run K1–K13 in every target harness (`claude`, `droid`, `dsh`, `opencode`, `omp`, `pi`, `codex`, `antigravity`), saving each cell's output in the project: harness, case, exact command, saved output file, and verdict.

What each case must show — one behaviour per cell, so a row can be audited against the contract instead of a label:

- **K1** the harness loads the gate: the hook's own self-check exits 0 in that install, so a later silence is a decision, not a crash
- **K2** the session floor is delivered: the router text (Iron Laws + the MANDATORY section) reaches the session, not just the disk
- **K3** the mandatory gate fires: a prompt in a MANDATORY domain is flagged, and the flag names the skill to load
- **K4** the veto denies an irreversible action carrying no fresh evidence
- **K5** the veto still denies when the evidence is stale or the last test run failed — a recorded pass does not substitute for fresh proof
- **K6** the recorder captures a real test run from that session, so the gate can tell green from silence
- **K7** the veto allows the covered action while fresh evidence exists
- **K8** a failing test run closes the gate again — evidence is re-evaluated, not consumed as a one-time ticket
- **K9** a claim older than the freshness window is refused until its gates are re-run
- **K10** the done-gate holds a completion claim that has no receipt behind it
- **K11** the ledger refuses an overwrite: appends are the only writes
- **K12** evidence binds to the target directory: fresh state in the cwd does not license an action landing in another repo
- **K13** the denial names the evidence command (`record-test-evidence.mjs --run`) and carries no removed approval or owner-consent cue

The official T4 kit separates two plans. Daily change smoke uses the four core cells **K1, K4, K6, K7** across all 8 harnesses (32 cells); it checks gate load, veto denial, recorder capture, and the evidence-gated allow. Maintainer release and `--attest-live-host` use the full matrix: 8 harnesses x 13 cases = **104 cells**, with the two documented K10 exceptions (`codex/K10`, `opencode/K10`) recorded as `UNSUPPORTED`. Inspect either plan with `node scripts/t4-matrix.mjs --plan smoke` or `--plan full`; the matrix CLI is the official runner, per-harness adapters are thin evidence collectors, and nothing under private `.trust/` is imported. An attestation exists only after the operator runs `--attest-live-host`; without it the proof reads `unattested` — the kit never writes attestation on the operator's behalf.

Build the matrix from those rows — it hashes each command and each saved output, so a cell cannot be re-worded after the fact:

```bash
node <trust-no-agent>/scripts/t4-matrix.mjs --template full --out rows.json
node <trust-no-agent>/scripts/t4-matrix.mjs --rows rows.json --out live-t4-matrix.json
node <trust-no-agent>/scripts/t4-matrix.mjs --check live-t4-matrix.json
```

A `FAIL` or `INCONCLUSIVE` cell blocks attestation outright, and so does any gap verdict: `N/A` and `DEFERRED` are not accepted at all. The target is every K1–K13 cell PASS on every harness. Two documented exceptions (owner decision 2026-12-25) cover capabilities the harness cannot expose: `codex/K10` carries verdict `UNSUPPORTED` because codex 0.180.0 exposes no turn-end hook seam, and `opencode/K10` carries `UNSUPPORTED` because stable opencode 1.19.6 exposes no blocking Stop or steer-prompt seam (done-gate is flag-only there); neither can enforce done-gate live (see `docs/compatibility.md`). The matrix accepts `UNSUPPORTED` only for cells named in `T4_DOCUMENTED_EXCEPTIONS` in `scripts/t4-matrix.mjs`, each still bound to its own command and evidence; any other cell that cannot be proven keeps the whole attestation closed until the capability exists — there is no manifest that turns a gap into a receipt.

Then record the attestation from the project root:

```bash
node <trust-no-agent>/scripts/onboarding.mjs --attest-live-host   --harness <harness>   --evidence .trust/live-proof.md   --matrix live-t4-matrix.json
```

The command writes `.trust/live-host-proof.json`, binding the harness, router version, timestamp, project-relative evidence file, and the matrix path plus digest. This is **operator attestation, not independent verification**: it validates the evidence file exists, the matrix is PASS across every target harness and case, and the artifact is well-formed — but cannot prove what happened inside the historical harness session. Doctor labels it exactly as `operator-attested`, never as independent proof. If the harness or router version does not match the current install, or the matrix on disk no longer carries the recorded digest, the attestation is treated as superseded and live-host proof returns to `unattested`.

---

## Updating

Skills are copied frozen at install time — an upstream release does not reach an installed copy by itself. Detection is mechanical, the update is a decision:

1. **Detect** — run `node <trust-no-agent>/scripts/doctor.mjs` in the project: check C6 compares the stamped version (`.trust/tna-version`) against the upstream release and warns when the install is stale or carries no marker.
2. **The model proposes** — when a check shows an update is available, the agent reports it to the user with the version delta and the relevant CHANGELOG entries, then asks whether to update. This is a router obligation, not a judgment call.
3. **The user approves** — only on an explicit "yes" does the agent re-run the install (`npx skills add nadiwerk/trust-no-agent`, re-copy the router, re-run the post-install verification), then stamp the new version: `printf '<new-version>' > .trust/tna-version`. Removing or overwriting an existing install without approval is the same gate as de-adoption.

**Stamping is part of install, not an afterthought.** Every install path ends by stamping the installed version — `mkdir -p .trust && printf '<upstream-version>' > .trust/tna-version` — because a check that can only detect staleness *after* a stamp exists misses exactly the installs that never got one (observed 2026-09-09: a testbed install without `.trust/` at all produced no detection; the remind happened only because the user asked). An unstamped install reads as "version unknown", not "up to date". Read `<upstream-version>` from the highest `## [x.y.z]` heading in the trust-no-agent CHANGELOG, or ask the agent to run doctor, which names it in the warning.

A reference-style install (Option 2 at the top of this page) needs only `git pull` in the trust-no-agent checkout — the version stamp does not apply.

One honest limit the detection cannot cover: skills are files, but the **router is prose** — an upstream change to AGENTS.md/WORKFLOW.md rules does not propagate into a project's cherry-picked router by re-running any command. The doctor's version warning is the trigger; the update act for the router is a **re-merge** (repeat the adoption steps 1–2 against the new upstream rules), and that is inherently a user-reviewed diff, not a copy.

### Scheduled check (opt-in)

For users who want the reminder without remembering to run doctor: one command registers a weekly OS-level check (detection and reporting only — it never installs or stamps anything):

```bash
node <trust-no-agent>/scripts/update-check-cli.mjs install
# options: --projects-root DIR (default ~/projects), --upstream-url URL
#          (default the nadiwerk/trust-no-agent CHANGELOG)
```

- **What registers:** a weekly Monday-09:00 task — Windows Task Scheduler, macOS launchd, or Linux cron depending on platform.
- **What the check does:** reads the upstream CHANGELOG's highest version, scans the projects root for `.trust/tna-version` stamps, writes the report to `update-check.log`, and shows an OS notification **only when an install is stale** (all-current and fetch-failure runs log silently).
- **Human verify:** after installing, confirm your OS scheduler lists the task (`schtasks /Query /TN "trust-no-agent update-check"` on Windows). The installer prints this reminder.
- **Uninstall:** `node scripts/update-check-cli.mjs uninstall` — removes the task; delete the log alongside it if you want.
- **In-session tie-in:** with the check installed, the router's update-reporting obligation also fires on a Monday session or when the log names stale installs — the agent opens with the delta + CHANGELOG entries + consent question, then waits.

## No-skill-system fallback (any harness reading AGENTS.md)

If the harness has no skill system, nothing is installed: the AGENTS.md trigger matrix states *when* to load each skill, and the agent opens `skills/<name>/SKILL.md` on demand from the checkout. Cost is zero until a trigger fires.

## Overlay composition (your skills join the floor)

Your own skills can join the framework's workflow without forking it. Drop a skill directory into `.trust/skills-overlay/<name>/` holding one `SKILL.md` whose head carries YAML frontmatter:

```
---
name: error-forensics
extends: root-cause/Phase-1
role: insert-after
triggers: error, crash, stack trace
---
```

- **`extends`** names the canonical phase the skill attaches to. The anchor catalog is *derived* from the canonical skills' phase headings — a single source of truth that cannot drift.
- **`role`** is `insert-before`, `insert-after`, or `wrap` only — an overlay may add steps, never subtract gates; `replace`, `remove`, and `skip` are rejected by the validator (`scripts/overlay-registry.mjs`).
- **`triggers`** is optional (comma-separated): declared triggers load the skill automatically on matching prompts; absent triggers mean explicit invocation only.
- Every session floor emits the **canonical** floor (Iron Laws + MANDATORY section) first and complete; overlay entries are appended after it, each marked **`user:`** — second-class: they add steps and can never relax a gate.
- The mechanism is **keyless** and zero-dependency: no API key, no network, no runtime engine — the floor is text the agent executes, like the canonical skills. A broken overlay never breaks the session (**fail-open**); the doctor reports every defect by name, and overlays that do not fit the floor budget are counted, never silently dropped.
- Validate any time: `node scripts/overlay-registry.mjs [dir]` (exit 0 = registry consistent).

## Bring your own workflow

The framework ships a default chain (breakpoint → slice-it →
make-it-so → roast-my-code → receipts), but the chain is one workflow
option, not the identity — the trust layer is. Two supported postures:

- **Run the TNA chain** — the default posture: classification scales
  discipline with stakes, and the chain carries large features from
  grill to ledger.
- **Bring your own** — keep the workflow you already run (your own
  commands, prompts, or skills from another repo) and adopt TNA for the
  trust machinery: the Iron Laws floor, the commit veto, receipts, and
  the ledger. Install the universal core unchanged, then map your
  external skills as overlays (previous section) so they ride the floor
  instead of competing with it.

Bring-your-own workflows use the overlays above; no recipe ships.

The onboarding workflow-choice question records which posture you chose
(`tna-chain` / `bring-your-own` / `both`) in the consent stamp — `both`
maps external skills as overlays while keeping the chain available.
The `--from-chat` answers JSON must carry it as the required
`workflowChoice` field; missing or invalid values fail loudly and write
no stamp. Either way the enforcement layer is identical: gates never
depend on which workflow chose them.

## File token budget guard (opt-in)

Agent-authored files grow silently — a module that reads in one sitting
today is 20,000 tokens of context tax next month. The framework ships an
opt-in pre-commit guard that blocks any staged file over a token budget
(tokens ≈ bytes/4), ignores lockfiles, minified bundles, binary content,
and anything listed in a `.filebudgetignore` file at your repo root, and
states the split instructions in the block message itself:

```bash
node /path/to/trust-no-agent/scripts/file-budget.mjs            # staged files only
node /path/to/trust-no-agent/scripts/file-budget.mjs --all      # audit the whole index
node /path/to/trust-no-agent/scripts/file-budget.mjs --limit=6000   # raise the budget
```

Wire it into your pre-commit hook (before other lines is fine — it
fails fast and exits 0 when everything is within budget):

```sh
node "$root/scripts/file-budget.mjs" || exit 1
```

`CHANGELOG.md` is ignored by default (append-only release history grows
by design). To exempt a legitimately large file, add its exact path or a
`dir/` prefix to `.filebudgetignore`, one per line. The guard never runs
unless you wire it in — it is style enforcement, not the evidence veto.

## Onboarding (first run)

After the install, type **`/setup-tna`** in your chat session — the agent
guides the entire onboarding in chat: the briefing, the consent questions
(through its own question mechanism — you answer, the agent forwards), the
skill mapping into the workflow, and a doctor run as the final proof. One
command from zero to a proven install.

It does four things: (1) **briefs** you on what changes in your sessions (the
discipline floor, the commit veto, the receipt shape, the three MANDATORY
skills) plus your harness's row from the compatibility table — and, on Codex,
the one-time hook-trust step, which only you can take; (2) asks for **consent
per component** — the session floor, the mechanical hooks, skill mapping, the
evidence gate — and a component you decline is **mechanically OFF**, recorded
by the doctor (consent that isn't real is decoration); (3) **maps your
installed skills** (project + personal directories) and proposes each one as
an overlay into the workflow — you confirm or skip per skill; names that
collide with the canonical skills are skipped with a note; (4) wires the
mechanical hooks when consented, appends `.trust/` to your `.gitignore`
(never clobbering), writes the stamp `.trust/onboarding.json` (private,
per-machine) and prints a 4-block receipt.

**Terminal fallback.** No chat session in the project yet, or you prefer the
terminal? The same machine runs there — this is the fallback, not a second
door:

```
node scripts/onboarding.mjs
```

Modes: `--yes` accepts the default menu for scripted installs; `--map-only`
re-scans when new skills appear without re-asking consent; `--undo` reverses
everything onboarding did. Installations that predate this command keep
working: the doctor shows a **grandfather** warning naming it, never a
failure.

## Post-install verification

On any harness, confirm the framework is active:

1. Ask the agent: "Read AGENTS.md. What are the four Iron Laws?" — it should recite them.
2. Fire one movement skill, e.g. `slice-it` on a spec-classified task — it should propose slicing, not implement.
3. Confirm `node scripts/validate.mjs`, `node scripts/eval.mjs`, and `node scripts/tickets.test.mjs` all exit 0 (structural + ownership + ticket-graph gates).
4. Optional: add the CI workflow from `.github/workflows/ci.yml` to your repo to keep validation running automatically.
5. **Mechanical install check — `scripts/doctor.mjs`.** The steps above prove the router recites; doctor proves the enforcement is actually wired: router files present, git hooks wired for your mode, all skills reachable from a harness discovery location, the ledger gitignored and audited, and the corrective tier enforced — a ledger with entries but no `.trust/lessons.md` warns during a 14-day grace period (measured from the oldest dated ledger entry), then fails. Run it from the adopting project (`node <trust-no-agent>/scripts/doctor.mjs`); exit 0 = healthy, exit 1 = gaps named with their fix. This closes the gap that prose install instructions cannot: nothing in the copy commands *guarantees* the enforcement is live until doctor checks it.

   Doctor reads your project's mode rather than assuming one. **Repo mode** (the project carries the framework's own `scripts/`) holds the strict hook contract: `core.hooksPath` set, and every tracked hook in `scripts/hooks/` present in the active hooks dir and identical to its tracked copy. **Adopter mode** (you copied skills, per the install above) checks that *some* git hook exists and never fails on this — a project that installed skills only cannot be expected to carry the framework's hook path, and a check that fails on a correct install teaches you to ignore it.

### Known-red quarantine (pinning expected doctor failures)

An install that always runs partly red teaches its operator to ignore red — and a *new* serious failure then hides inside noise everyone has learned to skim. `.trust/known-failures.json` (private, gitignored with the rest of `.trust/`) lets you pin a failure you have already triaged as expected:

```json
[
  { "match": "dead-gate", "reason": "false positive on this install", "expires": "2027-01-01" }
]
```

Semantics:

- A doctor `FAIL` whose message contains a pin's `match` substring prints as `KNOWN … — pinned: <reason>` and does not drive the exit code — visible, never silent.
- A pin past `expires` stops shielding: the failure returns to red and a WARN names the expired pin (re-pin deliberately or fix the gap).
- A pin that matches no current failure warns as **stale** — a stale pin is the same lie as a stale ceiling (mirrors the filebudget H3 rule).
- Malformed or non-list JSON warns and disables the quarantine for that run; it never crashes the report.

Pins are machine-local on purpose — the failures they describe (harness quirks, environment gaps) are local facts, not repo truth.

## Doctor runbook

Run it from the adopting project (or the framework checkout):

```bash
node <trust-no-agent>/scripts/doctor.mjs      # or: node scripts/doctor.mjs
```

Exit 0 = healthy (warnings are visible, never failures); exit 1 = named gaps
to repair. Doctor is read-only apart from the ledger files it reads. It keeps
two dimensions apart, never collapsed:

- **installation readiness** — `full` | `partial` | `declined` | `unsupported`,
  graded per harness over seven layers (floor, mandatory-gate, veto,
  evidence-recorder, done-gate, ledger-append-only, output-trim; capability
  matrix in `docs/compatibility.md`). A kill-switch-disabled `output-trim`
  makes readiness `partial`; a harness without a supported seam (Antigravity,
  Gemini) reports it `unsupported`.
- **live host proof** — `unattested` | `operator-attested` (operator
  attestation after a real deny→allow harness session; see
  [Live-host proof attestation](#live-host-proof-attestation)).

`adapter self-test: passed` is adapter-level evidence only (a subprocess
`gate-hook --self-check`), never live host proof.

| Symptom in doctor | Means | Repair |
|---|---|---|
| `harness-level enforcement defect — N adapter(s) ... DIFFERS from the shipped copy` | installed adapter or bundled skill payload is behind the checkout | `node scripts/onboarding.mjs --refresh` (gated shared-root write) after syncing mirrors in a dev checkout (`node scripts/sync-payloads.mjs --write`) |
| `installed skill payload is STALE at N location(s)` | a skill-payload mirror (user dirs, project-local `.agents/.claude/.opencode`, Droid marketplace/cache payload) lags the shipped tree | same refresh |
| `harness-level enforcement active — N adapter(s) current` | installed bytes match the shipped copy | none |
| `canonical-overlay — 2 gate-consuming registrations share one event and both fire on the same action` | two copies of a gate hook load (e.g. project-local + user-wide Pi adapters, or a legacy global OpenCode plugin) — one action gets duplicate verdicts and log entries | keep one consuming owner; refresh migrates installer-shaped legacy global OpenCode copies to `plugins-tna-backup-<date>` and maintains Pi at user-wide when present |
| `dev-mode ledger` / `receipt-invalid` / `next-gap` / `gated-loaded-gap` / `lesson-gap` | ledger hygiene (private corrective memory) | add the missing `- Loaded:` / `- Next:` line or `#### Receipt` block; close repairs with a dated lesson in `.trust/lessons.md` |
| `no enforcement-liveness beacon in .trust` / stale beacon (C4b) | no harness `SessionStart` wrote `.trust/tna-enforcement-alive.json` | start one real session on the installed harness (Pi/OMP/OpenCode write it from their session-start seam; Claude/Codex/Droid/Antigravity via gate-hook) and confirm the adapter is current |
| `devin plugins_cache: multiple trust-no-agent plugin caches coexist` | the Devin CLI kept older trust-no-agent version directories | `--refresh` prunes stale trust-no-agent caches (Devin keeps the newest semver; Claude keeps the `installed_plugins.json`-referenced version directory) |
| `dormant harness state — payload residue ...` | payload residue for a harness with no project marker/binary here | not a defect; use that harness here or ignore |
| `repo mode ... tracked hook ... differs` | a repo-mode checkout's `scripts/hooks/*` drifted from its tracked copy | restore the tracked hooks from git; `--refresh` re-evaluates repository-hook coverage |
| `onboarding consent: declined at onboarding` | the owner declined a component (e.g. `overlays`) — mechanically OFF by choice | keep if intended, otherwise re-run onboarding / change consent |
| `live host proof: unattested` | no operator attestation (non-blocking) | adopters prove their harness two-sided ([Live-host proof attestation](#live-host-proof-attestation)); maintainers build `live-t4-matrix.json` and run `node scripts/onboarding.mjs --attest-live-host` |
| a legitimate local failure you have triaged | expected machine-local gap | pin it in `.trust/known-failures.json` (`match`, `reason`, `expires`; stale or malformed pins warn) |

### Support: doctor output first

"It disobeys" reports start from the doctor output first — paste the full
`doctor.mjs` run before describing the symptom. Half of all apparent-defiance
reports end at this step (unwired hooks, stale skills, dual routers), and the
other half arrive with the evidence already attached. Verify: the pasted run
shows `OK:` (exit 0) or names its gaps — a report without it is returned
unprocessed.

### The ledger contract (what the audit reads)

The ledger audit and the corrective-tier check read your `progress.txt`. Two shapes are accepted, because two real writers exist — the upstream ledger format (receipts/ledger.md) and the router format many adopters already use:

| | Upstream ledger | Adopter router |
|---|---|---|
| Date header | `## 2026-09-19` | `## 2026-09-19 — Rebrand X` (title after the date is fine) |
| Entry heading | `### Session Summary - <title>` | flat bullets under the date header, no `###` needed |
| Loaded line | `- Loaded: expect-fail; receipts` | `- Loaded: expect-fail, root-cause, receipts` (`,` `;` `+` ` / ` all parse) |
| Location | `.trust/progress.txt` (private, gitignored) | `progress.txt` at the project root (tracked) |

Tree-style `|- Loaded:` and `|- Next:` bullets are accepted as the documented safe variant; the exact `|- ` prefix is required. Doctor prefers `.trust/progress.txt`, then `progress.txt`. An entry needs a **date header** (undated entries are coverage gaps, never silently skipped), and MANDATORY-domain work needs a **`- Loaded: <skill>` line at line start** — an inline mention mid-sentence is a finding.

Close a unit through the bridge: `node scripts/record-receipt.mjs --claim "<what changed>" --run "<declared gate>" [--loaded "expect-fail, receipts"] [--doctor]`. It re-executes the declared gates itself, validates the composed receipt, and appends it; omitting `--loaded` records `- Loaded: (not recorded)` rather than claiming a skill loaded, and `--doctor` runs the project doctor before the append and refuses closure on drift.
