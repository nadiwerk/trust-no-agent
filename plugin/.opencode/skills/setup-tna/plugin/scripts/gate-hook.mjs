#!/usr/bin/env node
/**
 * trust-no-agent — Claude Code hook: the router's mechanical boundary.
 *
 * Two jobs, both driven by the event Claude Code puts on stdin:
 *
 *   SessionStart → inject the discipline floor (Iron Laws +
 *     the MANDATORY section, derived from the live AGENTS.md so the injected
 *     block cannot drift from the rules it re-injects — the same invariant as
 *     scripts/reinject.mjs in the framework repo). This single event covers
 *     startup, resume, and compaction: both harnesses re-fire SessionStart with
 *     `source: "compact"` after a compaction, and PostCompact cannot carry the
 *     context (see the handler for the measurements).
 *
 *   UserPromptSubmit → classify the prompt against the three MANDATORY domains
 *     with the framework's own classifier (mandatory-gate.mjs) and inject a
 *     LOAD directive when a domain is touched.
 *
 * Contract notes (deliberate, each one load-bearing):
 *
 *   - FAIL-OPEN, ALWAYS. Any error — missing router, missing classifier,
 *     unparsable stdin — exits 0 with no output. A discipline layer that can
 *     break the user's session is worse than no discipline layer, and a hook
 *     that fails loudly on a correct install teaches the user to ignore it.
 *
 *   - A KEYWORD SIGNAL IS NOT PROOF. The classifier is a binary matcher; its
 *     findings are "check whether this rule applies", never "you violated it".
 *     The injected text says so, and nothing here blocks a tool call — an
 *     uncalibrated keyword gate that hard-fails on the word "done" would fire
 *     on "I'm done explaining" (spec §Constraints, and the v0.1.15 lesson).
 *
 *   - THE FLOOR TEXT IS LOADED FROM THE ROUTER, NOT COPIED. If AGENTS.md is
 *     missing, the hook says nothing rather than injecting a stale copy.
 *
 *   - PRETOOL DENY IS THE ONE LOUD ANSWER. PreToolUse on a classified
 *     irreversible action without sign-off + fresh evidence returns a deny
 *     decision on stdout (exit 0) — see denyPreTool for the shape and the live probes
 *     behind it. Everything else about this hook stays fail-open: unparseable
 *     input, unknown shapes, and allowed calls all exit 0 silent. A veto that
 *     fires on hook confusion would teach the user to uninstall it.
 *
 * Usage (this is a hook, not a CLI):
 *   echo '{"hook_event_name":"UserPromptSubmit","prompt":"fix the crash"}' \
 *     | node gate-hook.mjs
 */

/**
 * Imports are DYNAMIC so a broken install is loud instead of silent.
 *
 * Origin 2026-11-03 (audit P0). These were static imports. A missing or broken
 * sibling module — a partial payload, a deleted file, a syntax error next door
 * — made Node exit 1 BEFORE main() ran and printed nothing on stdout, and
 * main()'s own try/catch cannot catch a module-load throw (measured: a copy of
 * this file without its siblings exited 1 with ERR_MODULE_NOT_FOUND). On Claude
 * Code, "exit 1 without valid JSON" is a NON-BLOCKING hook error, so the floor
 * and the veto vanished for the whole session while the session looked normal;
 * `--self-check` lives in this same module and could not report it either.
 * Codex's handling of exit 1 is unverified, which is reason enough not to rely
 * on it. A load failure is now the documented warn-but-allow answer: exit 0
 * with a user-visible `systemMessage` that names the gate as inactive.
 */
let readFileSync, existsSync, writeSync, writeFileSync, mkdirSync;
let dirname, join;
let fileURLToPath;
let buildSessionStartContext, selfCheck, buildPromptContext, writeEnforcementBeacon, stampDoneObligation, mandatoryDomains, buildPreToolVerdict, targetDirFor, capturePromptApproval, denyPreTool, readConsent, receiptVerdict, mayGatePreTool, toolInputOf, cwdFor, decideBefore, logVeto, observeAfter, recordedTestRun, TEST_RUN, codexTranscriptExit, reconcileTranscriptEvidence, consumeApproval, wouldDenyCommand;
let LOAD_ERROR = null;
try {
  ({ readFileSync, existsSync, writeSync, writeFileSync, mkdirSync } = await import('node:fs'));
  ({ dirname, join } = await import('node:path'));
  ({ fileURLToPath } = await import('node:url'));
  // The EAGER set is exactly what the exported SYNC functions need —
  // scanSessionOverlays/canonicalSessionFloor are called synchronously by
  // the doctor, so their dependencies cannot wait for a lazy load. The
  // verdict half (tna-gate, action-gate, receipt-enforcement, onboarding)
  // loads on demand via loadGate(): measured 2026-11-24, module import tax
  // was ~36 ms of every ~98 ms hook call, paid by tool events that could
  // never reach the gate.
  ({ buildSessionStartContext, selfCheck } = await import('./gate-floor.mjs'));
  // The fastpath pre-filter loads EAGERLY, unlike every other lane: its whole
  // purpose is proving a payload cannot gate BEFORE the verdict machinery's
  // load tax is paid — the tax was the heavy modules, never this dependency-free
  // sliver (measured 2026-11-24, ~36 ms of every ~98 ms hook call).
  ({ mayGatePreTool, toolInputOf, cwdFor } = await import('./gate-fastpath.mjs'));
} catch (err) {
  LOAD_ERROR = err;
}

/**
 * The warning a load failure emits. `systemMessage` is the documented
 * user-visible field on BOTH harnesses (Claude renders it without turning it
 * into a decision; Codex carries it as a common output field), and exit 0
 * blocks nothing. `--self-check` gets the same text as plain lines so the
 * doctor can tell "installed and quiet" from "installed and broken".
 */
function loadFailureMessage() {
  const detail = String(LOAD_ERROR?.message ?? LOAD_ERROR ?? 'unknown load error').split('\n')[0];
  return `[trust-no-agent] the gate hook could not load its modules (${detail}). ` +
    "This session's discipline floor and irreversible-action veto are INACTIVE. " +
    'Reinstall the plugin or run node plugin/scripts/doctor.mjs, then restart the session.';
}

/**
 * True when this file is the process entry point. A load failure may only
 * exit the process when the HOOK is what the harness ran: imported as a
 * library (the doctor's overlay scan), the module must fail the import so the
 * caller can catch it. Measured 2026-11-03: without this guard the load-failure
 * handler called process.exit(0) inside the doctor and truncated its report
 * halfway — the shell-configured `systemMessage` even landed in the doctor's
 * own stdout.
 */
const IS_ENTRY = typeof process.argv[1] === 'string' && process.argv[1].endsWith('gate-hook.mjs');

/** The warn-but-allow answer for a load failure — entry point only. */
function emitLoadFailure() {
  try {
    const selfCheck = process.argv.includes('--self-check');
    process.stdout.write((selfCheck ? loadFailureMessage() : JSON.stringify({ systemMessage: loadFailureMessage() })) + '\n');
  } catch {
    /* nothing left to report through */
  }
  process.exit(0);
}

if (LOAD_ERROR) {
  if (!IS_ENTRY) throw LOAD_ERROR;  // let the importer decide (doctor reports it)
  emitLoadFailure();
}

/**
 * The verdict half, loaded on demand. A `false` from mayGatePreTool means
 * neither buildPreToolVerdict nor receiptVerdict could return a verdict, so
 * these modules are never imported on the fast path — and a load failure
 * found only here reports through the same warn-but-allow contract as an
 * eager one. The classifier keeps its designed-inert semantics: absent, the
 * prompt half is quiet, never a LOAD_ERROR.
 */
let GATE_READY = false;
async function loadGate() {
  if (GATE_READY) return;
  GATE_READY = true;
  try {
    ({ decideBefore, logVeto, observeAfter, recordedTestRun } = await import('./tna-gate.mjs'));
    ({ TEST_RUN } = await import('./test-runners.mjs'));
    ({ codexTranscriptExit, reconcileTranscriptEvidence } = await import('./transcript-evidence.mjs'));
    // consumeApproval/wouldDenyCommand stay entrypoint-level: consumption is the
    // composition layer's act — exactly one spender, after every layer agreed to
    // open — not a verdict concern.
    ({ consumeApproval, wouldDenyCommand } = await import('./action-approval.mjs'));
    ({ buildPreToolVerdict, targetDirFor, capturePromptApproval, denyPreTool, readConsent, receiptVerdict } = await import('./gate-veto.mjs'));
  } catch (err) {
    LOAD_ERROR = err;
  }
  if (process.env.TNA_DEBUG_HOOK) {
    try { writeSync(2, '[gate-hook] verdict modules: tna-gate.mjs action-gate.mjs receipt-enforcement.mjs onboarding-stamp.mjs\n'); } catch { /* debug only */ }
  }
  ({ buildPromptContext, writeEnforcementBeacon, stampDoneObligation, mandatoryDomains } = await import('./gate-prompt.mjs'));
}

function readStdin() {
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function emit(eventName, context) {
  if (!context) return;
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: eventName,
        additionalContext: context,
      },
    })
  );
}

/**
 * PreToolUse verdict: the same irreversible-action boundary as the opencode
 * veto (ticket 02's decideBefore over the project's recorded evidence),
 * answered in the hook runner's exit code. The tool name and input are read
 * from the harness payload (`tool_name`/`tool_input`, with `tool`/`args`
 * aliases); the evidence is read from the payload's `cwd`, so a session
 * running in a project dir shares that project's test-run record. A payload
 * too shapeless to judge returns null — deny needs a classified action, and
 * confusion is always fail-open (the contract pinned by the B-suite).
 */
async function main() {  // Opt-in reporting path: the harness never passes --self-check, so this
  // cannot affect a live session. The self-check still loads the verdict
  // half first — with lazy loading an exit 0 would otherwise prove nothing.
  if (process.argv.includes('--self-check')) {
    await loadGate();
    if (LOAD_ERROR) emitLoadFailure();
    return selfCheck();
  }
  let payload = {};
  try {
    const raw = readStdin();
    payload = raw ? JSON.parse(raw) : {};
  } catch {
    payload = {};
  }

  // Onboarding consent (onboarding ticket 07): the stamp from the project
  // cwd gates this hook. Declined hooks -> nothing runs; declined floor ->
  // the floor is not emitted; declined evidence gate -> the veto does not
  // fire. No stamp keeps the fail-closed default (the pre-onboarding
  // behavior). Consent is real by construction — the menu is not decoration.
  // The stamp is read only by paths that can do work: a skipped fast-path
  // event exits silently either way, so the read is observably identical.
  const consentChecked = () => {
    const c = readConsent(cwdFor(payload));
    return { consent: c, hooksOff: !!(c && !c.components.hooks) };
  };

  const event = String(payload.hook_event_name || '');
  try {
    if (event === 'UserPromptSubmit') {
      await loadGate();
      if (LOAD_ERROR) emitLoadFailure();
      const { consent, hooksOff } = consentChecked();
      if (hooksOff) process.exit(0);
      const promptText = String(payload.prompt || '');
      const approvalNote = capturePromptApproval(promptText, cwdFor(payload));
      const promptHits = [];
      const promptCtx = buildPromptContext(promptText, cwdFor(payload), promptHits);
      // The stamp rides the evidenceGate consent: the obligation is the
      // opening half of evidence enforcement, so declining the gate declines
      // the obligation with it (xwf-04 ruling logic, extended at opening).
      if ((!consent || consent.components.evidenceGate !== false) && Array.isArray(mandatoryDomains)) {
        const mandatory = promptHits.filter((h) => mandatoryDomains.includes(h));
        if (mandatory.length) stampDoneObligation(cwdFor(payload), mandatory);
      }
      emit(event, [approvalNote, promptCtx].filter(Boolean).join('\n\n'));
    } else if (event === 'SessionStart') {
      await loadGate();
      if (LOAD_ERROR) emitLoadFailure();
      const { consent, hooksOff } = consentChecked();
      if (hooksOff) process.exit(0);
      // SessionStart is the ONLY delivery path for the floor, by measurement,
      // not by preference (2026-11-03). Both harnesses fire it with
      // `source: "compact"` after a compaction, and it accepts
      // `hookSpecificOutput.additionalContext`; neither manifest wires
      // PostCompact any more, because Claude discards `systemMessage`/`continue`
      // on that event and documents additionalContext only for SessionStart,
      // SubagentStart and PostModelSwitch, while Codex's PostCompact accepts the
      // common output fields only. The old `|| event === 'PostCompact'` branch
      // emitted JSON that both harnesses dropped — a hook that ran and did
      // nothing, which reads exactly like a hook that worked.
      writeEnforcementBeacon(cwdFor(payload), event, payload);
      if (!consent || consent.components.floor !== false) emit(event, buildSessionStartContext());
    } else if (event === 'PreToolUse') {
      // Fast path: mayGatePreTool is a strict superset of the gated-action
      // space, so false proves both verdicts below would be null — skipping
      // the load is the same silent allow, not a shortcut around the gate.
      if (mayGatePreTool(payload)) {
        await loadGate();
        if (LOAD_ERROR) emitLoadFailure();
        const { consent, hooksOff } = consentChecked();
        if (hooksOff) process.exit(0);
        let verdict = null;
        let rv = null;
        if (!consent || consent.components.evidenceGate !== false) {
          // Codex reconciliation (F2): the rollout journal entry for a test
          // run exists by the time the NEXT gated action arrives — record it
          // before the verdict reads evidence state. No-op on every other
          // harness (no transcript_path in the payload).
          try { reconcileTranscriptEvidence(typeof payload.cwd === 'string' ? payload.cwd : process.cwd(), payload.transcript_path, observeAfter); } catch { /* never blocks the verdict */ }
          try {
            verdict = buildPreToolVerdict(payload);
          } catch {
            verdict = null; // unjudgeable → fail-open, same as every other error here
          }
          // The receipt rule (receipt-enforcement ticket 05): a commit's newest
          // ledger entry must carry a valid receipt (and a gateable claim).
          // Consent binding 2026-12-04 (xwf-04 ruling): it rides the evidenceGate
          // component — receipts ARE the evidence-of-claims layer, and a user
          // declining commit-time evidence enforcement declines both. Before the
          // strict doctrine this ran unconditionally but vacuously for no-ledger,
          // so the binding was never observable.
          rv = receiptVerdict(payload);
        }
        // Compose rather than first-hit-wins: when both the receipt layer and
        // the evidence layer refuse, the denial names BOTH — a worker fixing
        // one hole and hitting the other reads it as a moving goalpost.
        const denied = [verdict, rv].filter((v) => v && !v.allow);
        if (denied.length) {
          logVeto(payload.cwd, { harness: 'gate-hook', tool: String(payload.tool_name ?? payload.tool ?? ''), command: String(payload.tool_input?.command ?? payload.args?.command ?? '') });
          denyPreTool(denied.map((v) => v.reason).join(' — and — '));
        }
        // Composition-time consumption (2026-12-13): the verdict validated
        // WITHOUT spending the approval, so the independent receipt denial
        // above can never burn it — the spec's "consumed at the moment it
        // opens the gate" is this moment, after every layer agreed to open.
        // A lost concurrent race fails closed: exactly one spender wins.
        if (verdict && verdict.allow && verdict.consumeFingerprint) {
          const consumed = consumeApproval({ fingerprint: verdict.consumeFingerprint, root: verdict.consumeTarget });
          if (!consumed.ok) {
            logVeto(payload.cwd, { harness: 'gate-hook', tool: String(payload.tool_name ?? payload.tool ?? ''), command: String(payload.tool_input?.command ?? payload.args?.command ?? '') });
            const cmd = String(payload.tool_input?.command ?? payload.args?.command ?? '');
            denyPreTool(`irreversible action — approval consumption failed at the final allow (${consumed.reason}) — a concurrent spender won or the artifact drifted; re-prepare with: ${wouldDenyCommand(`--prepare-approval ${JSON.stringify(cmd)}`)}`);
          }
        }
        // Positive allow evidence (roast r1 F6): silent exit-0 cannot tell an
        // evaluated allow from a crashed fail-open, so stderr carries the
        // outcome — the harness's verbose channel; stdout stays the JSON
        // decision contract. 'unjudgeable' means the verdict path did not
        // evaluate (declined evidence gate, unjudgeable input, thrown error).
        process.stderr.write(`[tna] evaluated: ${verdict && verdict.allow ? 'allow' : 'unjudgeable'}\n`);
      }
    } else if (event === 'PostToolUse') {
      // Evidence recording (the opencode execute.after mirror): a finished
      // tool call whose command was a real test-run invocation records
      // testPassFresh itself — evidence from the session's own runs, not an
      // out-of-band write. observeAfter's contract keeps the boundaries:
      // only a matched runner invocation records, an unknown outcome records
      // nothing, and recording never throws (wrapped like every event here).
      try {
        const toolName = String(payload.tool_name ?? payload.tool ?? '');
        const input = toolInputOf(payload);
        if (toolName && input && typeof input.command === 'string') {
          await loadGate();
          if (LOAD_ERROR) emitLoadFailure();
          const { hooksOff } = consentChecked();
          if (hooksOff) process.exit(0);
          const cwd = cwdFor(payload);
          // Pass the WHOLE response through, not just an error flag.
          //
          // Origin 2026-10-25 (audit-run-blockers #2, measured): this built
          // `{ metadata: { error: resp.error ?? null } }` and dropped everything
          // else — including `exitCode` and `stdout`. `observeAfter` then inferred
          // "pass" from the ABSENCE of an error, so a red suite that reported no
          // error object was recorded green. The exit signal now survives the hop.
          //
          // Origin 2026-10-27 (ads-tracker live, gate denied forever): Claude Code
          // names the finished tool's result `toolUseResult` —
          // `{ stdout, stderr, interrupted, isImage, noOutputExpected }` — and
          // sends NO `tool_response` field at all. Reading only tool_response made
          // this recorder blind on that harness: a green vitest run recorded
          // nothing, the state stayed stale, and every commit/push was refused
          // while the PreToolUse veto kept firing. Read BOTH names, tool_response
          // preferred (Codex canonical shape) so the two cannot drift apart.
          // Droid's Execute tool_response is a STRING, not an object (measured
          // live on the owner machine 2026-12-15, first droid dogfood): the
          // terminal output verbatim with the exit signal embedded as
          // "[Process exited with code N]". Normalize it into the object shape
          // before the shared read — stdout is the output with the marker
          // stripped, exitCode comes from the marker alone. Absent the marker
          // the shape stays unknown: no exitCode key, no completion attestation,
          // and observeAfter records nothing — F8 doctrine unchanged.
          const droidString = typeof payload.tool_response === 'string' ? payload.tool_response : null;
          const droidExit = droidString !== null ? /\[Process exited with code (\d+)\]/.exec(droidString) : null;
          // Codex carries stdout in the string tool_response with NO exit
          // signal at all (measured live 2026-12-15, codex-cli 0.177.4 — a
          // green run is bare output, a nonzero run can be empty). The same
          // payload names transcript_path + tool_use_id, and the rollout
          // records function_call_output entries keyed by call_id whose
          // output embeds "Process exited with code N" (no brackets). The
          // fallback reads exactly that entry — an absent entry keeps the
          // shape unknown and records nothing, F8 doctrine unchanged.
          let codexExit = null;
          if (droidString !== null && !droidExit && typeof payload.transcript_path === 'string' && typeof payload.tool_use_id === 'string') {
            try { codexExit = codexTranscriptExit(payload.transcript_path, payload.tool_use_id); } catch { /* an unreadable transcript is not evidence */ }
          }
          const droidNormalized = droidString !== null
            ? {
                stdout: droidString.replace(/\[Process exited with code \d+\]/, '').trim(),
                ...(droidExit ? { exitCode: Number(droidExit[1]) } : {}),
                ...(codexExit !== null ? { exitCode: codexExit } : {}),
              }
            : null;
          const resp =
            (payload.tool_response && typeof payload.tool_response === 'object' ? payload.tool_response : null) ??
            (payload.toolUseResult && typeof payload.toolUseResult === 'object' ? payload.toolUseResult : null) ??
            droidNormalized ??
            {};
          const output = {
            metadata: { error: resp.error ?? null, ...(resp.exitCode !== undefined ? { exitCode: resp.exitCode } : {}) },
            ...(typeof resp.stdout === 'string' ? { stdout: resp.stdout } : {}),
            ...(resp.exitCode !== undefined ? { exitCode: resp.exitCode } : {}),
          };
          // Claude Code attestation (2026-12-05, xwf closeout, measured live):
          // the fingerprint keys (interrupted / isImage / noOutputExpected)
          // mark the Claude result shape, and Claude's PostToolUse fires ONLY
          // after a successful tool completion — documented in the official
          // hooks reference, measured on print mode 2.1.334 (a nonzero-exit
          // Bash run produced NO PostToolUse payload at all). The event's own
          // firing is therefore the harness's positive exit-0 signal, attested
          // to passFromOutput as completionSuccess — where it ranks BELOW every
          // explicit exit/failure signal, so red cannot launder through it.
          // interrupted:true is never a completion. Unattested shapes (Codex
          // tool_response without these keys) keep the F8 doctrine unchanged.
          const claudeFingerprint = 'interrupted' in resp || 'isImage' in resp || 'noOutputExpected' in resp;
          if (claudeFingerprint && resp.interrupted !== true) {
            output.metadata.completionSuccess = true;
          }
          observeAfter(cwd, { tool: toolName, args: { command: input.command } }, output);
          // Purity feedback (F20, measured live in the dsh audit 2026-12-15):
          // agents naturally decorate the run (`node y.test.mjs; echo $?`) and
          // the positional doctrine correctly refuses to record — but nothing
          // told the session WHY the gate stayed closed. When a command invokes
          // a runner anywhere yet fails the positional rule, answer with the
          // pure form. Non-test commands stay silent — the advisory never becomes noise.
          try {
            const cmdText = String(input.command ?? '');
            const segments = cmdText.split(/;|&&|\|\||\|/).map((s) => s.trim()).filter(Boolean);
            const invokesRunner = typeof TEST_RUN?.test === 'function' && segments.some((seg) => TEST_RUN.test(seg));
            if (invokesRunner && typeof recordedTestRun === 'function' && !recordedTestRun(cmdText)) {
              emit('PostToolUse', [
                '[trust-no-agent] this test run was NOT recorded as evidence: the shell reports the LAST',
                "command's exit status, and a trailing decoration (`; echo …`, `&& …`) makes it unattributable.",
                'Run the test PURE — the runner invocation as the final segment, nothing after it — and the',
                'recorder will pick it up (e.g. `npm test` alone, or `cd <dir> && npm test`).',
              ].join('\n'));
            }
          } catch { /* advisory never breaks recording */ }
        }
      } catch {
        /* recording never breaks the session — fail-open */
      }
    }
    // Any other event: nothing to say.
  } catch {
    /* fail-open */
  }
  process.exit(0);
}

/** The onboarding consent stamp from the project cwd, or null (no consent). */
// Self-execute only when run directly (the repo-wide guard pattern: every
// other script in scripts/ carries it — importing this module must not run
// the hook, so the doctor can reuse canonicalSessionFloor).
if (process.argv[1] && process.argv[1].endsWith('gate-hook.mjs')) await main();
