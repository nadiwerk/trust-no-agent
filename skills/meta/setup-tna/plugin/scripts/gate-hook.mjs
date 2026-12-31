#!/usr/bin/env node
/**
 * Hook dispatcher: SessionStart router floor, UserPromptSubmit reminders,
 * PreToolUse deny verdicts, PostToolUse evidence recording. Dynamic imports
 * let --self-check report an incomplete install instead of crashing silently.
 */
let readFileSync, existsSync, writeSync, writeFileSync, mkdirSync;
let dirname, join;
let fileURLToPath;
let buildSessionStartContext, selfCheck, buildPromptContext, writeEnforcementBeacon, stampDoneObligation, mandatoryDomains, buildPreToolVerdict, targetDirFor, denyPreTool, readConsent, receiptVerdict, mayGatePreTool, mayGateDelegation, toolInputOf, cwdFor, decideBefore, logVeto, observeAfter, recordedTestRun, commandInvokesTestRunner, unwrapOutputTrimCommand, codexTranscriptExit, reconcileTranscriptEvidence, recordPendingTranscriptRun;
let LOAD_ERROR = null;
try {
  ({ readFileSync, existsSync, writeSync, writeFileSync, mkdirSync } = await import('node:fs'));
  ({ dirname, join } = await import('node:path'));
  ({ fileURLToPath } = await import('node:url'));
  // Eager set is what exported sync helpers and the gate pre-filter need;
  // the verdict modules load lazily in loadGate().
  ({ buildSessionStartContext, selfCheck } = await import('./gate-floor.mjs'));
  ({ mayGatePreTool, mayGateDelegation, toolInputOf, cwdFor } = await import('./gate-fastpath.mjs'));
  ({ commandInvokesTestRunner, unwrapOutputTrimCommand } = await import('./test-runners.mjs'));
} catch (err) {
  LOAD_ERROR = err;
}

/** Warn without blocking: systemMessage on hooks, plain lines for --self-check. */
function loadFailureMessage() {
  const detail = String(LOAD_ERROR?.message ?? LOAD_ERROR ?? 'unknown load error').split('\n')[0];
  return `[trust-no-agent] the gate hook could not load its modules (${detail}). ` +
    "This session's discipline floor and irreversible-action veto are INACTIVE. " +
    'Reinstall the plugin or run node plugin/scripts/doctor.mjs, then restart the session.';
}

/** A load failure exits only when the hook itself is the entry point; importers throw. */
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

/** Verdict half, loaded on demand; a failure warns without blocking the hook. */
let GATE_READY = false;
async function loadGate() {
  if (GATE_READY) return;
  GATE_READY = true;
  try {
    ({ decideBefore, logVeto, observeAfter, recordedTestRun } = await import('./tna-gate.mjs'));
    ({ codexTranscriptExit, reconcileTranscriptEvidence, recordPendingTranscriptRun } = await import('./transcript-evidence.mjs'));
    ({ buildPreToolVerdict, targetDirFor, denyPreTool, readConsent, receiptVerdict } = await import('./gate-veto.mjs'));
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

function emitPreToolDeny(reason) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason,
    },
  }) + '\n');
}

/** Hook entry point; shapeless payloads fail open, classified denials emit JSON at exit 0. */
async function main() {
  // Opt-in doctor path; loads the verdict half so exit 0 proves it can load.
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

  // Onboarding consent stamp; absent consent keeps the fail-closed default.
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
      const promptHits = [];
      const promptCtx = buildPromptContext(promptText, cwdFor(payload), promptHits);
      // The stamp rides the evidenceGate consent: the obligation is the
      // opening half of evidence enforcement, so declining the gate declines
      // the obligation with it (xwf-04 ruling logic, extended at opening).
      if ((!consent || consent.components.evidenceGate !== false) && Array.isArray(mandatoryDomains)) {
        const mandatory = promptHits.filter((h) => mandatoryDomains.includes(h));
        if (mandatory.length) stampDoneObligation(cwdFor(payload), mandatory);
      }
      emit(event, promptCtx);
    } else if (event === 'SessionStart') {
      await loadGate();
      if (LOAD_ERROR) emitLoadFailure();
      const { consent, hooksOff } = consentChecked();
      if (hooksOff) process.exit(0);
      // SessionStart (including compact) is the floor delivery path; PostCompact drops it.
      writeEnforcementBeacon(cwdFor(payload), event, payload);
      if (!consent || consent.components.floor !== false) emit(event, buildSessionStartContext(cwdFor(payload)));
    } else if (event === 'PreToolUse') {
      // Single dispatcher: a review denial must not spend approval, and a
      // broken optional helper must not skip the main gate.
      const commandText = String(payload.tool_input?.command ?? payload.args?.command ?? '');
      if (/\bgit\s+(?:-[a-zA-Z]\S*\s+)*commit\b/.test(commandText)) {
        try {
          const { runRoastFirst } = await import('./roast-first.mjs');
          if (runRoastFirst(payload)) return;
        } catch (error) {
          process.stderr.write(`[tna] roast-first unavailable: ${error.message}\n`);
        }
      }
      // Delegation payloads are decided by the brief gate alone — the full
      // veto machinery is never loaded for a subagent spawn.
      if (mayGateDelegation(payload)) {
        try {
          const { delegatePreToolVerdict } = await import('./orchestrator-brief.mjs');
          const reason = delegatePreToolVerdict(payload);
          if (reason) emitPreToolDeny(reason);
        } catch { /* fail-open: a broken brief gate never wedges a session */ }
        return;
      }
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
          // Commit receipt rule rides the evidenceGate consent component.
          rv = receiptVerdict(payload);
        }
        // Name every refusing layer, not just the first.
        const denied = [verdict, rv].filter((v) => v && !v.allow);
        if (denied.length) {
          logVeto(payload.cwd, { harness: 'gate-hook', tool: String(payload.tool_name ?? payload.tool ?? ''), command: String(payload.tool_input?.command ?? payload.args?.command ?? ''), reason: denied.map((v) => v.reason).join(' — and — ') });
          denyPreTool(denied.map((v) => v.reason).join(' — and — '));
        }
        // Positive allow evidence (roast r1 F6): silent exit-0 cannot tell an
        // evaluated allow from a crashed fail-open, so stderr carries the
        // outcome — the harness's verbose channel; stdout stays the JSON
        // decision contract. 'unjudgeable' means the verdict path did not
        // evaluate (declined evidence gate, unjudgeable input, thrown error).
        process.stderr.write(`[tna] evaluated: ${verdict && verdict.allow ? 'allow' : 'unjudgeable'}\n`);
      }
    } else if (event === 'PostToolUse' || event === 'PostToolUseFailure') {
      const failed = event === 'PostToolUseFailure';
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
          const commandText = unwrapOutputTrimCommand(String(input.command));
          const invokesRunner = commandInvokesTestRunner(commandText);
          const pretoolCandidate = mayGatePreTool({
            hook_event_name: 'PreToolUse', tool_name: toolName, tool_input: input, cwd: payload.cwd,
          });
          if (!pretoolCandidate && !invokesRunner) return;
          await loadGate();
          if (LOAD_ERROR) emitLoadFailure();
          const { hooksOff } = consentChecked();
          if (hooksOff) process.exit(0);
          const cwd = cwdFor(payload);
          if (invokesRunner && payload.transcript_path && payload.tool_use_id) {
            try { recordPendingTranscriptRun(cwd, { transcriptPath: payload.transcript_path, toolUseId: payload.tool_use_id, command: commandText }); } catch {}
          }
          // Pass the WHOLE response through, not just an error flag.
          //
          // Origin 2026-10-25 (audit-run-blockers #2, measured): this built
          // `{ metadata: { error: resp.error ?? null } }` and dropped everything
          // else — including `exitCode` and `stdout`. `observeAfter` then inferred
          // "pass" from the ABSENCE of an error, so a red suite that reported no
          // error object was recorded green. The exit signal now survives the hop.
          //
          // Origin 2026-10-27 (adopter live, gate denied forever): Claude Code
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
          if (failed) { output.isError = true; output.metadata.error = payload.error ?? 'tool failed'; }
          observeAfter(cwd, { tool: toolName, args: { command: commandText } }, output);
          // Purity feedback (F20, measured live in the dsh audit 2026-12-15):
          // agents naturally decorate the run (`node y.test.mjs; echo $?`) and
          // the exit-attribution contract refuses to record — but nothing told
          // the session WHY the gate stayed closed. When a command invokes a
          // runner anywhere yet fails attribution, answer with an attributable
          // form. Light `&&`/redirection/env decoration is accepted and stays
          // silent. Non-test commands stay silent — the advisory never becomes noise.
          try {
            if (invokesRunner && typeof recordedTestRun === 'function' && !recordedTestRun(commandText)) {
              emit('PostToolUse', [
                '[trust-no-agent] this test run was NOT recorded as evidence: the shell reports the LAST',
                "command's exit status, and a trailing `;` decoration, pipe, `||`, or background `&` makes it unattributable.",
                'Run the test PURE or chain it with `&&` (e.g. `npm test`, `cd <dir> && npm test`,',
                '`npm test && echo done`) and the recorder will pick it up.',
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
