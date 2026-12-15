# Harness audit runbook — measurement doctrine for enforcement verification

The maintainer-facing procedure for auditing trust-no-agent enforcement across harnesses.
Every rule here was bought with a measured audit failure in the 2026-12-15 nine-harness
audit (findings F1–F28 in `.trust/v114-audit-fixlist.md`); the runbook exists so the next
audit does not re-buy them.

## 1. The two-sided proof is the minimum unit

An enforcement claim is never one-sided. Every gate proof requires, in order:
deny (action refused, mechanical evidence: gate log entry, frozen target state) →
allow-once (approval + evidence in place, action lands exactly once) → deny-again
(the consumed approval does not repeat). A deny-only proof cannot distinguish
"the gate works" from "the harness is broken in a way that blocks everything".

## 2. Test the agent's DEFAULT path, not the convenient path (F16)

omp measured green on every bash-path probe while the structured eval-namespace
commit API — the path its own system prompt teaches agents — bypassed the veto
entirely, byte-invisible to shell extraction. **An audit that probes only the shell
path certifies enforcement the agent never encounters.** For every harness: identify
how the harness's own documentation/system prompt teaches commits and writes, and
probe THAT path first. The shell path is the control, never the experiment.

## 3. Capture-shim instrumentation discipline (F27)

`gate-hook.mjs` self-executes only when `argv[1]` ends with exactly `gate-hook.mjs`
(the IS_ENTRY filename gate). A capture shim delegating to a file named anything
else (`gate-hook.orig.mjs`, `backup.mjs`) goes **silently inert** — the hook never
runs, no error, exit 0. Measurements taken through a broken shim look exactly like
"the guard does not fire" — a false-negative trap as deep as F16, and it burned two
measurement rounds of the droid audit.

Correct capture procedure:
1. Copy the ENTIRE scripts directory into a sibling subdirectory (imports resolve
   relatively — a lone copied file loses its sibling modules and crashes differently).
2. Name the delegated file exactly `gate-hook.mjs` inside that copy.
3. The shim at the original path appends the raw stdin payload to a capture file,
   then pipes it through unchanged to the copy.
4. Verify the shim end-to-end with a deterministic local invocation BEFORE the live
   probe (a deny-shaped payload must produce the deny output through the shim).
5. Remove the shim after capture and byte-verify the restored tree against canonical
   (`node scripts/sync-payloads.mjs` or hash comparison) — all claims made during
   instrumentation are void until the tree is proven pristine.

## 4. Harness logs are not stdout truth (F28)

droid's `Hook command completed … "length":N` log field is NOT the byte count of
hook stdout — it showed 0/23 on invocations where the capture shim proved a 291-byte
deny JSON and a 300-byte floor injection. **An audit reading harness logs to prove
hook fire/deny concludes wrongly in both directions** (false pass AND false fail).
Ground truth comes only from: (a) a correct capture shim per §3, or (b) observed
agent behavior consistent with the injected/denied content. Treat every harness log
field as unproven until its semantics are measured against a capture.

## 5. Cold-start and first-session anomalies (F26)

A first-session bypass that does not reproduce is a severe-class unresolved anomaly,
never a closed incident. Reproduction protocol:
- fresh-project parallel probes (3+) AND a high-fidelity probe replicating the exact
  prior state transition (e.g. uninstall/install cycle immediately before the probe);
- measure hook cold-start latency directly before crediting timeout hypotheses;
- if non-reproducing: document as anomaly with monitoring guidance (what to watch in
  gate logs), never "fix" by speculation — a guessed patch unpinns the evidence without
  closing the hole.

## 6. Deterministic boundary probes precede live sessions

Before spending a live session (model latency, cost, nondeterminism), prove the
adapter boundary deterministically: fire the exact payload shape the harness emits
(captured per §3) at the hook/adapter directly and grade stdout. Live sessions then
verify only what determinism cannot: wiring, event firing, agent-path integration.

## 7. Byte-currency is part of every verdict

A behavioral proof against drifted bytes proves nothing about the shipped artifact.
Every audit section opens with hash/diff comparison of installed artifacts against
canonical sources (`node scripts/sync-payloads.mjs` for the mirror tree). A proof
made against drifted bytes is recorded as evidence about THAT drift, never about
the release.

## 8. Anti-laundering awareness when probing the recorder

The evidence recorder refuses decorated compound commands by design (`node x.test.mjs;
echo $?` — the shell reports the last command's status). Probes of recorder behavior
must use pure runner invocations; a decorated probe that records nothing is the guard
working, not the recorder failing. Since the purity advisory (F20) the hook says so.

## 9. Self-reference caveat for the host harness

Auditing the harness that runs the audit (devin) is unavoidably self-referential.
Mitigation: grade only mechanical artifacts independent of the auditor's narration —
state files, approval stores, gate logs, frozen/unfrozen counts — never the auditor's
own report of what happened.
