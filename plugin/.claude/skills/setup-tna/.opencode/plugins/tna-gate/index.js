/**
 * trust-no-agent gate for opencode V2 — veto irreversible tool calls without
 * fresh test evidence (spec: docs/specs/hardening-general.md, AC1; ported to
 * the V2 API in ticket 08, storage-backed after the live FS-write finding).
 *
 * V2 directory plugin (autoloaded from `.opencode/plugins/`): export default
 * `{ id, setup }`, hook via `ctx.tool.hook("execute.before", (input) => …)`
 * receiving ONE argument `{ tool, input }` (per the official V2 migration
 * guide + the live workflow-delegation plugin on this machine). Deny is by
 * throwing — proven live on an opencode build self-reporting v2.0.27
 * (probe-4/5/6 denied, 2026-10-12). Version-honesty note (F12, measured
 * 2026-12-15): no stable 2.x line exists on npm — that proof ran on a beta/dev
 * build, so the version reference is unverifiable and the V2 contract it
 * describes belongs to that line, not a stable release.
 *
 * Evidence lives in `ctx.storage` (the only durable write a V2 hook has —
 * hook FS-writes vanish live, proven by the probe that wrote directly and
 * left no file). The project's `.trust/` FS copy is READ as the preferred
 * source (doctor + audit read the FS) but NEVER written from the hook.
 *
 * Thin adapter by design: the boundary is decideBefore's core
 * (scripts/tna-gate.mjs over ticket 01's action-gate); this file only maps
 * the V2 event shape + storage seam onto it — no discipline logic here.
 * Fail-closed is irreversible-only.
 */
import { decideBeforeWith, logVeto, logVetoWith, observeAfterWith } from './tna-gate.mjs';
import { recordApproval, readApprovals } from './action-approval.mjs';
import { doneGateVerdict } from './done-gate.mjs';
import { doneEnforcementVerdict, fingerprintClaim, ledgerTouchedInTurn, modifiedFilesInTurn, CORRECTION_KEY, CORRECTION_PROMPT, LEDGER_CORRECTION_PROMPT } from './done-enforce.mjs';
import { stackSkillsForPrompt, mergeStackSkills } from './stack-select.mjs';
import { buildFloorFromRouter, resolveRouterDir, FLOOR_KEY } from './reinjection.mjs';
import { delegateVerdict } from './delegation-gate.mjs';
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { decoratePrompt, promptGateVerdict } from './prompt-gate.mjs';
import { recommendSkillsForPrompt } from './skill-recommendation.mjs';
import { receiptVerdict } from './receipt-check.mjs';
import { matchesAnyCommand } from './action-gate.mjs';
import { restorePlan } from './restore-guard.mjs';
import { sizeVerdict } from './agents-size.mjs';
import { compressToolResult } from './output-trim-hook.mjs';
import { makeStore } from './tna-store.mjs';

const require_ = createRequire(import.meta.url);
let outputTrim = null;
let outputTrimCfg = null;
try {
  outputTrim = require_('./output-trim/output-trim-compress.js'); // vendored adapter (openCode compressForOpencode)
  outputTrimCfg = require_('./output-trim/output-trim-config.js'); // flag/mode/state-dir semantics
} catch {
  outputTrim = null; // compressor absent -> no compression, never break the pipeline
}

const RESTORE_PAIRS = [
  ['AGENTS.md', 'AGENTS.md'],
  ['ship-log.SKILL.md', '.claude/skills/ship-log/SKILL.md'],
  ['jev-guardrail.md', 'docs/agents/jev-guardrail.md'],
  ['codegraph-cli.md', 'docs/agents/codegraph-cli.md'],
];

/**
 * Prompt-seam approval capture (commit-signoff ticket 04, spec §6.2): the
 * V2 prompt hook approves only when the ENTIRE trimmed prompt is exactly
 * `TNA-APPROVE <24 lowercase hex>`. The FS artifact write may vanish in a V2
 * hook (proven live), so the artifact is mirrored into ctx.storage — the
 * durable copy the execute.before composition reads back. Returns a short
 * note for the prompt, or null when the prompt is not a token.
 */
function captureApprovalFromPrompt(text, directory, store) {
  const m = /^TNA-APPROVE ([0-9a-f]{24})$/.exec(String(text ?? '').trim());
  if (!m) return null;
  const r = recordApproval(m[1], { root: directory, via: 'prompt' });
  // The V2 prompt callback is SYNCHRONOUS (measured live 2026-11-17): the
  // mutation must land before the handler returns, so the storage mirror is
  // fire-and-forget — the FS record above is already durable for the
  // canonical harnesses, and the mirror settles on the next ticks.
  try {
    const data = readApprovals(directory);
    Promise.resolve(store?.writeApprovals?.(data)).catch(() => {});
  } catch {
    /* the storage mirror is redundancy — the FS record stands on its own */
  }
  return r.ok
    ? `[tna] approval recorded: ${m[1]} — one-shot; fresh test evidence is still required`
    : `[tna] approval NOT recorded: ${r.reason}`;
}

export default {
  id: 'tna-gate',

  async setup(ctx) {
    const directory = ctx.location?.directory ?? process.cwd();
    const store = makeStore({ fsDir: directory, storage: ctx.storage });

    // Local stack rules resolved once at setup (the prompt callback is sync):
    // <project>/.opencode/stack-select.local.mjs exporting
    // stackSkillsLocalForPrompt(text) — routes for skills upstream cannot
    // ship. Absent or broken -> upstream routes only (stack-select.mjs §seam).
    let localStackFn = null;
    try {
      const localPath = join(directory, '.opencode', 'stack-select.local.mjs');
      if (existsSync(localPath)) {
        ({ stackSkillsLocalForPrompt: localStackFn } = await import(pathToFileURL(localPath).href));
        if (typeof localStackFn !== 'function') localStackFn = null;
      }
    } catch { /* fail-open */ }

    // Per-prompt MANDATORY routing (Claude `UserPromptSubmit` parity, 2026-11-17).
    // V2 prompt hooks receive a mutable draft before skill resolution; append
    // the flagged instruction once (the decorator is retry-safe via its marker).
    // Admission must never break because a classifier failed -> fail-open.
    let promptRegistration;
    try {
      promptRegistration = await ctx.session?.hook?.('prompt', (event) => {
        if (!event?.prompt || typeof event.prompt.text !== 'string') return;
        const originalText = event.prompt.text;
        // Approval capture runs before decoration so the token is read raw.
        const approvalNote = captureApprovalFromPrompt(originalText, directory, store);
        if (approvalNote && !event.prompt.text.includes('[tna] approval')) {
          event.prompt.text = `${event.prompt.text}\n\n${approvalNote}`;
        }
        const gateDomain = promptGateVerdict(originalText).domain;
        const decorated = decoratePrompt(originalText);
        if (decorated !== event.prompt.text) event.prompt.text = decorated;
        // Four-stack mandate made operational: select the matching skill at
        // admission, so every relevant activity carries its stack guard.
        try {
          const extras = mergeStackSkills(
            stackSkillsForPrompt(originalText),
            localStackFn ? localStackFn(originalText) : null,
          );
          if (extras.length && !event.prompt.text.includes('<tna-stack>')) {
            // NOTE (measured live 2026-11-17): mutating event.prompt.skills
            // makes the service resolve each injected skill and throw
            // Session.SkillNotFoundError, whose error object fails schema
            // validation -> HTTP 500 on POST /prompt. Even valid installed
            // IDs fail in a session whose location differs. Name the skill in
            // the prompt text instead — same steering, no resolver risk.
            event.prompt.text += `\n\n<tna-stack>Stack relevan: ${extras.join(', ')}. Muat sebelum langkah terkait — atau deklarasikan \`Dismissed: <nama>\` di tool call bila deskripsinya sudah jelas tidak berlaku.</tna-stack>`;
          }
          if (!event.prompt.text.includes('<tna-skill-rec>')) {
            const rec = recommendSkillsForPrompt(originalText, {
              projectDir: directory,
              exclude: [...extras, gateDomain].filter(Boolean),
            });
            if (rec.text) event.prompt.text += `\n\n${rec.text}`;
          }
        } catch {
          /* skill selection never breaks admission */
        }
        if (approvalNote && !event.prompt.text.includes('[tna] approval')) {
          event.prompt.text = `${event.prompt.text}\n\n${approvalNote}`;
        }
      });
    } catch {
      /* no prompt hook on this service -> fail-open */
    }

    // /output-trim command (better-than-Claude): Claude only toggles on/off. Here
    // `status` also reports real savings from the OpenCode state dir. V2 has
    // no slash commands of its own; ctx.command.transform is the documented
    // seam. Fail-open when the service does not expose it.
    let commandRegistration;
    try {
      commandRegistration = await ctx.command?.transform?.((editor) => {
        editor.add({
          name: 'output-trim',
          description: 'OutputTrim output compression: on / off / status',
          execute: async ({ sessionID, prompt, delivery }) => {
            const arg = String(prompt?.text ?? '').trim().toLowerCase();
            const flagPath = process.env.OUTPUT_TRIM_FLAG_PATH ?? (outputTrimCfg ? join(outputTrimCfg.getOpencodeDir(), '.output-trim-active') : '');
            let reply;
            if (arg === 'on' || arg === 'off') {
              try {
                mkdirSync(dirname(flagPath), { recursive: true });
                writeFileSync(flagPath, arg);
                reply = `OutputTrim mode: ${arg}`;
              } catch (e) {
                reply = `OutputTrim flag write failed: ${String(e?.message ?? e)}`;
              }
            } else {
              let stats = null;
              try {
                const stateDir = outputTrimCfg?.getOpencodeStateDir?.();
                stats = JSON.parse(readFileSync(join(stateDir, 'output-trim-stats.json'), 'utf8'));
              } catch { /* no stats yet */ }
              let mode = outputTrimCfg?.getDefaultMode?.() ?? 'on';
              try {
                const flag = outputTrimCfg?.readFlag?.(flagPath);
                if (flag === 'on' || flag === 'off') mode = flag;
              } catch { /* default */ }
              reply = `OutputTrim: mode=${mode}, savedChars=${stats?.savedChars ?? 0}, events=${stats?.events ?? 0}`;
            }
            await ctx.session.prompt({ ...(prompt ?? {}), sessionID, text: reply, delivery });
          },
        });
      });
    } catch {
      /* no command API -> flag file still works */
    }

    const registration = await ctx.tool.hook('execute.before', async (input) => {
      const tool = String(input?.tool ?? '');
      const args = input?.input && typeof input.input === 'object' ? input.input : {};

      // Receipt 4-block gate (Claude receipt-gate parity, 2026-11-17): the
      // Claude checker reads ~/.claude/projects and is blind in an OpenCode
      // session. Read the live session instead. Best-effort: an unreadable
      // session list means "not judgeable" — the evidence precondition below
      // still owns the irreversible action, so never break the tool call here.
      try {
        // Claude runs this ONLY on commands that EXECUTE an irreversible
        // action (gate-hook.mjs: matchesAnyCommand). Applying it to every tool
        // call would veto ordinary reads after a mid-turn "selesai" — a
        // regression no parity work should introduce.
        const command = String(args.command ?? args.description ?? '');
        if (matchesAnyCommand(command)) {
          const page = await ctx.session?.list?.({ directory, limit: 20 });
          const sessions = Array.isArray(page) ? page : (page?.data ?? []);
          const sessionID = sessions[0]?.id ?? sessions[0]?.sessionID;
          if (sessionID) {
            const messages = await ctx.session.context({ sessionID });
            const rv = receiptVerdict(messages ?? []);
            if (!rv.ok) {
              await logVetoWith(store, {
                harness: 'opencode-v2-receipt',
                tool,
                command,
              });
              throw new Error(`[tna-gate] receipt gate: the last turn lacks ${rv.missing.join(', ')} — close it with the 4 blocks before the next tool call`);
            }
          }
        }
      } catch (e) {
        if (String(e?.message ?? e).includes('receipt gate:')) throw e;
        /* unreadable session -> not judgeable, fail-open */
      }

      // Delegation gate (Gap 3, 2026-11-15): a delegation prompt without the
      // discipline block is a delegation without its guards — subagents never
      // read AGENTS.md, so the brief is the only path the rules reach them.
      // Deny by throwing (the proven opencode veto shape) and log it.
      const dv = delegateVerdict({ tool, args });
      if (!dv.allow) {
        await logVetoWith(store, {
          harness: 'opencode-v2-delegate',
          tool,
          command: String(args.description ?? ''),
        });
        throw new Error(`[tna-gate] ${dv.reason}`);
      }

      const v = await decideBeforeWith(store, { tool, args, cwd: directory });
      if (!v.allow) {
        await logVetoWith(store, {
          harness: 'opencode-v2',
          tool,
          command: String(args.command ?? ''),
        });
        throw new Error(`[tna-gate] ${v.reason}`);
      }
    });

    // Evidence recorder: the after-event carries { tool, input:{command},
    // result:{output:{exit}, metadata:{exit}} } (shape proven live
    // 2026-10-12). Only an explicit exit code records — an unknown outcome
    // touches nothing, and recording never throws (it must not break the
    // session it observes).
    const afterRegistration = await ctx.tool.hook('execute.after', async (event) => {
      try {
        const tool = String(event?.tool ?? '');
        const input = event?.input && typeof event.input === 'object' ? event.input : {};
        // OutputTrim parity (2026-11-17): Claude cannot rewrite tool output from
        // PostToolUse; V2 execute.after CAN mutate event.result. The vendored
        // compressor already has an OpenCode adapter — this is the missing
        // call. Compression never throws and never touches Read-class tools.
        if (outputTrim?.compressForOpencode) {
          // Full OutputTrim semantics on V2: the after-event carries sessionID +
          // tool-call id (measured live 2026-11-17), which enables per-session
          // dedup; the flag file replaces Claude's /output-trim toggle; savings are
          // recorded to OpenCode's own state dir, not the Claude dir.
          let mode = outputTrimCfg?.getDefaultMode?.() ?? 'on';
          try {
            const flagPath = process.env.OUTPUT_TRIM_FLAG_PATH ?? join(outputTrimCfg.getOpencodeDir(), '.output-trim-active');
            const flag = outputTrimCfg?.readFlag?.(flagPath);
            if (flag === 'on' || flag === 'off') mode = flag;
          } catch { /* no flag file -> default mode */ }
          const stateDir = outputTrimCfg?.getOpencodeStateDir?.() ?? undefined;
          const outputTrimOpts = { sessionId: event?.sessionID, callId: event?.id, mode, stateDir };
          compressToolResult(event.result, tool, (text) => {
            try {
              const updated = outputTrim.compressForOpencode(tool, text, outputTrimOpts);
              if (typeof updated === 'string' && updated.length < text.length) {
                outputTrim.recordSavings?.(text.length - updated.length, stateDir);
              }
              return updated;
            } catch { return null; }
          });
        }
        const exit = event?.result?.output?.exit ?? event?.result?.metadata?.exit;
        if (exit === undefined) return;
        await observeAfterWith(store, { tool, command: String(input.command ?? ''), pass: exit === 0 });
      } catch {
        /* recording/compression never breaks the session */
      }
    });

    // Done-gate layer (ported from the canonical done-receipt-gate Stop hook,
    // 2026-11-15): opencode V2 has no Stop hook, so we flag on `session.idle`
    // from the server event stream. A closing turn whose prose asserts
    // completion (same CLAIM_PATTERNS as the canonical gate) with NO evidence
    // tool call in the same turn is recorded in the veto log — the router's
    // done-gate layer is "flagged", and flagging must never break the session
    // it observes (every failure here is silent, like the recorder above).

    const controller = new AbortController();

    // NOTE (measured live 2026-11-15): the service ignores `types` here —
    // subscribe({types:[...]}) yields an EMPTY stream silently, while the
    // proven-working workflow-delegation plugin subscribes WITHOUT types
    // and filters client-side. ONE bare subscription feeds all three event
    // consumers below (merged 2026-11, C1): each handler guards its own
    // event.type, so three identical streams were pure duplication.

    const onIdleEvent = async (event) => {
      try {
        // Trigger surface (measured live 2026-11-15): service 2.2.6 never
        // emits `session.idle` (docs vocabulary); the observable end-of-turn
        // event is `session.execution.succeeded`. Accept both — the
        // classifier is the same either way.
        if (event?.type !== 'session.idle' && event?.type !== 'session.execution.succeeded') return;
        const sessionID = event?.data?.sessionID ?? event?.properties?.sessionID;
        if (!sessionID) return;
        const messages = await ctx.session.context({ sessionID });
        const v = doneGateVerdict(messages ?? []);
        if (v.claim) {
          if (!v.evidence) {
            const entry = {
              harness: 'opencode-v2-donegate',
              tool: 'session.idle',
              command: `[${sessionID}] ${v.claim}`,
            };
            await logVetoWith(store, entry);
            // FS mirror, best-effort: storage is the proven durable surface,
            // but no public API reads plugin storage — the FS copy is what
            // doctor/audit/orchestrator can verify from outside. The vanish
            // finding was proven on HOOK callbacks; the event loop's FS
            // access is unmeasured, so this write is attempted and its
            // failure is silent (storage remains the source of truth).
            try {
              logVeto(directory, entry);
            } catch {
              /* mirror failure never breaks the session */
            }
          }

          // ENFORCEMENT (Master 2026-11-17): a flag is not a gate. Re-enter
          // the agent with a steer prompt so the bare claim cannot stand
          // as the last word. Durable storage prevents a corrected claim
          // from being corrected twice; a 2-per-session cap prevents loops.
          try {
            const ledgerTouched = ledgerTouchedInTurn(messages);
            const modifiedFiles = modifiedFilesInTurn(messages);
            const base = doneEnforcementVerdict({ claim: v.claim, evidence: v.evidence, ledgerTouched, modifiedFiles });
            const kind = base.kind;
            if (kind) {
              const fp = fingerprintClaim(`${kind}|${sessionID}|${v.claim}`);
              const countKey = `donegate:${kind}:count:${sessionID}`;
              const correctedKey = `donegate:${kind}:corrected:${sessionID}`;
              const count = Number((await ctx.storage?.get?.(countKey)) ?? 0);
              const corrected = (await ctx.storage?.get?.(correctedKey)) ?? [];
              const check = doneEnforcementVerdict({
                claim: v.claim,
                evidence: v.evidence,
                ledgerTouched,
                modifiedFiles,
                correctionCount: count,
                corrected,
                fingerprint: fp,
              });
              if (check.enforce) {
                const prompt = kind === 'ledger' ? LEDGER_CORRECTION_PROMPT : CORRECTION_PROMPT;
                await ctx.session.instructions?.entry?.put?.({ sessionID, key: CORRECTION_KEY, value: prompt });
                await ctx.session.prompt?.({ sessionID, text: prompt, delivery: 'steer' });
                await ctx.storage?.set?.(countKey, count + 1);
                await ctx.storage?.set?.(correctedKey, [...(Array.isArray(corrected) ? corrected : []), fp]);
                logVeto(directory, {
                  harness: 'opencode-v2-donegate-enforced',
                  tool: 'session.execution.succeeded',
                  command: `[${sessionID}] ${kind}: ${v.claim} -> re-prompt #${count + 1}`,
                });
              }
            }
          } catch {
            /* enforcement failure must not break the session */
          }
        }
      } catch (e) {
        /* flagging never breaks the session */
      }
    };

    // Re-injection layer (Gap 1, 2026-11-15): after compaction the router
    // floor (Iron Laws + MANDATORY) falls out of context and ledger
    // compensation relies on agent initiative — proven to fail silently.
    // When `session.compaction.ended` fires, rebuild the floor from the live
    // project router (never from memory) and attach it as a keyed session
    // instruction ('tna-floor') — entries render into instructions at the
    // next step boundary WITHOUT queuing a message turn. Sessions never
    // compacted pay nothing. Every failure degrades silently: no router ->
    // no entry; a half router still emits a floor that names the missing half.
    const routerDir = resolveRouterDir(directory);
    const onReinjectEvent = async (event) => {
      try {
        if (event?.type !== 'session.compaction.ended') return; // guard: a stream that ignores the types filter
        const sessionID = event?.data?.sessionID ?? event?.properties?.sessionID;
        if (!sessionID) return;
        const floor = buildFloorFromRouter(routerDir);
        if (!floor) return;
        await ctx.session.instructions?.entry?.put?.({ sessionID, key: FLOOR_KEY, value: floor });
        // FS mirror of the attach (measured 2026-11-15: event-loop FS
        // writes persist; no public API reads instruction entries, so
        // this is the externally verifiable audit artifact).
        try {
          logVeto(directory, {
            harness: 'opencode-v2-reinject',
            tool: 'session.instructions.entry.put',
            command: `[${sessionID}] tna-floor (${floor.length} chars)`,
          });
        } catch {
          /* mirror failure never breaks the session */
        }
      } catch (e) {
        /* re-injection never breaks the session */
      }
    };

    // Restore-tooling guard (Claude SessionStart parity, 2026-11-17). The
    // Claude restore hook can silently overwrite an uncommitted router file;
    // its decision table is ported verbatim as restoreVerdict. OpenCode has
    // no restore hook to guard, so run the SAME decision at session start and
    // log WARN/restore-needed to the audit mirror — no auto-write from here,
    // because losing WIP is irreversible and a real revert is one git away.
    const onCreatedEvent = async (event) => {
      try {
        if (event?.type !== 'session.created') return;
        // One-time per-session budget check: a project whose AGENTS.md
        // exceeds the limit silently taxes EVERY request in that session.
        // Log only — rewriting a shared router from a plugin is not safe.
        try {
          const raw = readFileSync(join(directory, 'AGENTS.md'), 'utf8');
          const size = sizeVerdict(raw);
          if (!size.ok) {
            logVeto(directory, {
              harness: 'opencode-v2-agentsize',
              tool: 'AGENTS.md',
              command: `${size.chars} chars (~${size.estTokens} tok est.) > ${size.limit}`,
            });
          }
        } catch {
          /* no AGENTS.md in this project -> nothing to measure */
        }
        for (const [snapshotRel, dstRel] of RESTORE_PAIRS) {
          try {
            const snapshot = readFileSync(join(directory, '.trust', 'keep', snapshotRel), 'utf8');
            let disk = null;
            try { disk = readFileSync(join(directory, dstRel), 'utf8'); } catch { /* missing */ }
            let head = null;
            try {
              head = execFileSync('git', ['show', `HEAD:${dstRel}`], { cwd: directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
            } catch { /* no HEAD copy -> snapshot is the only source */ }
            const v = restorePlan({ disk, head, snapshot });
            // AUTONOMOUS ONLY for the two unambiguous cases: a missing
            // file (prefer HEAD bytes) and a stale snapshot (disk matches
            // HEAD). 'warn' never writes — WIP vs revert is ambiguous.
            if (v.target && typeof v.content === 'string') {
              const dest = v.target === 'disk' ? join(directory, dstRel) : join(directory, '.trust', 'keep', snapshotRel);
              mkdirSync(dirname(dest), { recursive: true });
              writeFileSync(dest, v.content);
            }
            // Audit EVERY verdict (Claude's shell only prints); the log
            // is the externally verifiable artifact for doctor/ledger.
            logVeto(directory, {
              harness: 'opencode-v2-restore',
              tool: dstRel,
              command: `${v.action}${v.target ? ` -> ${v.target}` : ''}: ${v.reason}`,
            });
          } catch {
            /* one file's check never breaks the loop */
          }
        }
      } catch {
        /* per-event failure never breaks the loop */
      }
    };

    const eventLoop = (async () => {
      try {
        for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
          await onIdleEvent(event);
          await onReinjectEvent(event);
          await onCreatedEvent(event);
        }
      } catch {
        /* event stream unavailable or aborted — fail-open */
      }
    })();

    return () => {
      controller.abort();
      registration?.dispose?.();
      afterRegistration?.dispose?.();
      promptRegistration?.dispose?.();
      commandRegistration?.dispose?.();
      eventLoop?.catch?.(() => {});
    };
  },
};
