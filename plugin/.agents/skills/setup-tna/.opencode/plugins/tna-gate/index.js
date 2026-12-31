/**
 * trust-no-agent gate for opencode — veto irreversible tool calls without
 * fresh test evidence (spec: docs/specs/hardening-general.md, AC1).
 *
 * PORTED 2026-12-15 to the real stable API (F9): opencode 1.19.6 — the only
 * line that exists on npm — exposes plugins as
 * `export default { id, server: (input: PluginInput) => Hooks }`, discovered
 * as DIRECT .js/.ts files one level inside `.opencode/plugins/` (source-
 * verified: plugin/shared.ts Glob.scan("{plugin,plugins}/*.{ts,js}") — a
 * package directory is NEVER autodiscovered on this line; it loads only when
 * explicitly declared in the config `plugin` array). The previous shape
 * targeted a beta/dev build self-reporting v2.0.27 whose API (`ctx.tool.hook`,
 * `ctx.storage`, `ctx.session.instructions`) does not exist on the stable
 * line — enforcement measured INERT (F9: commits landed free).
 *
 * Stable-API surface mapping (source-verified in sst/opencode v1.19.6):
 *   - veto:        "tool.execute.before" fires for EVERY tool call — deny by
 *                  throwing; the error propagates as the tool-call failure.
 *   - recorder:    "tool.execute.after" — the shell result carries its exit
 *                  code at output.metadata.exit (tool/shell.ts).
 *   - prompt seam: "chat.message" — output.parts is the mutable resolved
 *                  parts list; text parts carry the user text.
 *   - floor:       "experimental.chat.system.transform" — output.system[].
 *   - compaction:  "experimental.session.compacting" — output.context[].
 *   - lifecycle:   "event" — every event; session idle flags the done-gate.
 *
 * Documented degradations vs the beta shape (no stable seam exists):
 *   - done-gate is FLAG-ONLY (veto-log entry): there is no steer-prompt or
 *     instructions-entry mechanism in the stable plugin Hooks. The claim side
 *     IS live: assistant prose is snapshotted through
 *     experimental.chat.messages.transform and evaluated at session.idle.
 *   - no /output-trim slash command (no command seam); compression itself
 *     still applies in execute.after via output-trim-hook.mjs.
 *   - the receipt gate cannot read live session messages through the plugin
 *     API; the evidence precondition below remains the owner of irreversible
 *     actions (fail-closed), exactly as on harnesses without a session API.
 *
 * Thin adapter by design: discipline logic lives in the sibling modules
 * (tna-gate.mjs et al); this file only maps the stable event shapes onto
 * them. Fail-closed is irreversible-only; recording/observation never throw.
 */
import { decideBeforeWith, logVeto, logVetoWith, observeAfterWith } from './tna-gate.mjs';
import { doneGateVerdict } from './done-gate.mjs';
import { evaluateSettlement } from './settlement.mjs';
import { stackSkillsForPrompt, mergeStackSkills } from './stack-select.mjs';
import { buildFloorFromRouter, buildResumeBriefFromDir, resolveRouterDir } from './reinjection.mjs';
import { delegateVerdict } from './delegation-gate.mjs';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { decoratePrompt, promptGateVerdict } from './prompt-gate.mjs';
import { recommendSkillsForPrompt } from './skill-recommendation.mjs';
import { matchesAnyCommand } from './action-gate.mjs';
import { restorePlan } from './restore-guard.mjs';

// The floor is recognised by its own header, never by the words "Iron Laws":
// opencode injects the project's AGENTS.md as a system entry, and a router that
// merely names the Iron Laws made the guard believe the floor was already there
// (measured 2026-12-25 — the law text never reached a session). The header is
// present even when the extractor could not find the four laws, so it is also
// the idempotence marker that keeps a second prompt from duplicating the block.
const FLOOR_MARKER = 'RE-INJECTED ROUTER CORE';
import { sizeVerdict } from './agents-size.mjs';
import { compressToolResult, trimTextForOpencode } from './output-trim-hook.mjs';
import { makeStore } from './tna-store.mjs';
import { roastFirstVerdict, gitEnvWithoutHookState } from './roast-first.mjs';

const SHELL_TOOLS = new Set(['bash', 'shell', 'exec', 'powershell']);
const GIT_COMMIT_RE = /\bgit\s+(?:-[a-zA-Z]\S*\s+)*commit\b/;
const ROAST_FIRST_STATE_MAX = 64;

function readJsonFile(path, fallback) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; }
}

/**
 * Evaluate roast-first for one shell command. Returns null for inert or
 * lookup/input fail-open cases; non-null means deny (stateError when the
 * state file could not be written, so the gate stays closed).
 */
function roastFirstCheck(directory, command) {
  try {
    if (!GIT_COMMIT_RE.test(command)) return null;
    const config = readJsonFile(join(directory, '.trust', 'roast-first.json'), null);
    const churnSources = Array.isArray(config?.churnSources) ? config.churnSources : [];
    if (!churnSources.length) return null;

    const staged = spawnSync('git', ['-C', directory, 'diff', '--cached', '--name-only'], {
      encoding: 'utf8', env: gitEnvWithoutHookState(),
    });
    if (staged.status !== 0) return null;
    const stagedFiles = String(staged.stdout ?? '').split('\n').map((line) => line.trim()).filter(Boolean);
    if (!stagedFiles.length) return null;

    const statePath = join(directory, '.trust', 'roast-first-state.json');
    const state = readJsonFile(statePath, { fingerprints: [] });
    const seenFingerprints = Array.isArray(state.fingerprints) ? state.fingerprints : [];
    const verdict = roastFirstVerdict({ stagedFiles, churnSources, seenFingerprints });
    if (!verdict.block) return null;

    let stateError = '';
    try {
      state.fingerprints = [verdict.fingerprint, ...seenFingerprints].slice(0, ROAST_FIRST_STATE_MAX);
      mkdirSync(join(directory, '.trust'), { recursive: true });
      writeFileSync(statePath, JSON.stringify(state, null, 2));
    } catch (error) {
      stateError = String(error?.code || error?.message || 'unknown');
    }
    return { ...verdict, stateError };
  } catch {
    return null;
  }
}

const RESTORE_PAIRS = [
  ['AGENTS.md', 'AGENTS.md'],
];

/** The user text lives in text parts; mutate the first one, keep the rest. */
function mutateFirstTextPart(parts, fn) {
  if (!Array.isArray(parts)) return;
  for (const part of parts) {
    if (part && part.type === 'text' && typeof part.text === 'string') {
      part.text = fn(part.text);
      return;
    }
  }
}

export default {
  id: 'tna-gate',

  async server(input) {
    const directory = input?.directory ?? input?.worktree ?? process.cwd();
    const store = makeStore({ fsDir: directory, storage: null });
    const routerDir = resolveRouterDir(directory);

    // Local stack rules resolved once at startup (the prompt path is hot):
    // <project>/.opencode/stack-select.local.mjs exporting
    // stackSkillsLocalForPrompt(text). Absent or broken -> upstream routes only.
    let localStackFn = null;
    try {
      const localPath = join(directory, '.opencode', 'stack-select.local.mjs');
      if (existsSync(localPath)) {
        ({ stackSkillsLocalForPrompt: localStackFn } = await import(pathToFileURL(localPath).href));
        if (typeof localStackFn !== 'function') localStackFn = null;
      }
    } catch { /* fail-open */ }

    const sessionsFloored = new Set();
    // Done-gate state (stable-line mechanism, F9 port): no hook can read a
    // session back on demand, but experimental.chat.messages.transform carries
    // the FULL message list before every model call — snapshot the assistant
    // prose per session there, and evaluate claims at session.idle against the
    // evidence the recorder wrote. Bounded: idle/delete drops the snapshot.
    const sessionMessages = new Map();
    // F26 beacon: OpenCode has no SessionStart hook in the plugin API;
    // session.created is the session admission point (P1-2, 2026-12-22).
    const writeEnforcementBeacon = () => {
      try {
        mkdirSync(join(directory, '.trust'), { recursive: true });
        writeFileSync(join(directory, '.trust', 'tna-enforcement-alive.json'), JSON.stringify({ ts: new Date().toISOString(), event: 'SessionStart', source: 'startup' }) + '\n');
      } catch { /* observability never breaks the session */ }
    };

    return {
      // ---- veto: the enforcement core ------------------------------------
      async 'tool.execute.before'(input, output) {
        const tool = String(input?.tool ?? '');
        const args = output?.args && typeof output.args === 'object' ? output.args : {};

        // Delegation gate (Gap 3): a delegation prompt without the discipline
        // block is a delegation without its guards — subagents never read
        // AGENTS.md, so the brief is the only path the rules reach them.
        const dv = delegateVerdict({ tool, args });
        if (!dv.allow) {
          await logVetoWith(store, {
            harness: 'opencode-stable-delegate',
            tool,
            command: String(args.description ?? ''),
          });
          throw new Error(`[tna-gate] ${dv.reason}`);
        }

        // Roast-first runs before the evidence veto: a measured churn-source
        // commit must stop for review even when evidence is also missing.
        // Lookup/input errors fail open; state-write failure after a match denies.
        const rf = SHELL_TOOLS.has(tool) ? roastFirstCheck(directory, String(args.command ?? '')) : null;
        if (rf) {
          await logVetoWith(store, {
            harness: 'opencode-stable-roast-first',
            tool,
            command: String(args.command ?? ''),
          });
          const matched = rf.matched.slice(0, 3).join(', ') + (rf.matched.length > 3 ? ` +${rf.matched.length - 3} more` : '');
          const stateError = rf.stateError ? ` State persistence failed (${rf.stateError}) — fix .trust/roast-first-state.json and retry.` : '';
          throw new Error(`[tna-gate] roast-first: this commit touches measured churn sources (${matched}) — run roast-my-code BEFORE committing, not after. An identical retry is allowed; whether you reviewed is your accountability.${stateError}`);
        }

        const v = await decideBeforeWith(store, { tool, args, cwd: directory });
        if (!v.allow) {
          await logVetoWith(store, {
            harness: 'opencode-stable',
            tool,
            command: String(args.command ?? ''),
          });
          throw new Error(`[tna-gate] ${v.reason}`);
        }
      },

      // ---- evidence recorder + output compression ------------------------
      async 'tool.execute.after'(input, output) {
        try {
          const tool = String(input?.tool ?? '');
          // OutputTrim parity: execute.after CAN rewrite the tool result on
          // the stable line — output.output is the mutable result text.
          if (output && typeof output.output === 'string') {
            const holder = { output: output.output };
            compressToolResult(holder, tool, (text) => trimTextForOpencode(tool, text, {
              cwd: directory,
              sessionId: input?.sessionID,
              callId: input?.callID,
            }));
            if (typeof holder.output === 'string') output.output = holder.output;
          }
          const exit = output?.metadata?.exit ?? output?.output?.exit;
          if (exit === undefined || exit === null) return;
          const args = input?.args && typeof input.args === 'object' ? input.args : {};
          await observeAfterWith(store, { tool, command: String(args.command ?? ''), pass: exit === 0 });
        } catch {
          /* recording/compression never breaks the session */
        }
      },

      // ---- message snapshot for the done-gate (assistant prose capture) ----
      async 'experimental.chat.messages.transform'(input, output) {
        try {
          const msgs = Array.isArray(output?.messages) ? output.messages : [];
          // Shape-normalize to what doneGateVerdict consumes: {type, content:[{type,text}]}
          const normalized = msgs.map((m) => ({
            type: m?.info?.role ?? m?.info?.type ?? '',
            content: (Array.isArray(m?.parts) ? m.parts : []).map((pt) => ({ ...pt })),
          }));
          // The transform input carries no sessionID on some builds — key by
          // the session of the first message that has one, else a shared bucket.
          const sid = msgs.find((m) => m?.info?.sessionID)?.info?.sessionID
            ?? msgs.find((m) => m?.sessionID)?.sessionID
            ?? '_shared';
          sessionMessages.set(sid, normalized);
          // Bound the map — a long-lived server process must not grow forever.
          if (sessionMessages.size > 50) {
            const first = sessionMessages.keys().next().value;
            sessionMessages.delete(first);
          }
        } catch {
          /* snapshotting never breaks the pipeline */
        }
      },

      // ---- prompt seam: MANDATORY routing --------------------------------
      async 'chat.message'(input, output) {
        try {
          mutateFirstTextPart(output?.parts, (originalText) => {
            let text = originalText;
            const gateDomains = promptGateVerdict(originalText).domains;
            const decorated = decoratePrompt(text);
            if (decorated !== text) text = decorated;
            // Four-stack mandate made operational: select the matching skill
            // at admission so every relevant activity carries its stack guard.
            try {
              const extras = mergeStackSkills(
                stackSkillsForPrompt(originalText),
                localStackFn ? localStackFn(originalText) : null,
              );
              if (extras.length && !text.includes('<tna-stack>')) {
                // Name the skill in the prompt text — the beta-era note stands:
                // resolver-level injection can fail the whole admission.
                text += `\n\n<tna-stack>Stack relevan: ${extras.join(', ')}. Muat sebelum langkah terkait — atau deklarasikan \`Dismissed: <nama>\` di tool call bila deskripsinya sudah jelas tidak berlaku.</tna-stack>`;
              }
              if (!text.includes('<tna-skill-rec>')) {
                const rec = recommendSkillsForPrompt(originalText, {
                  projectDir: directory,
                  exclude: [...extras, ...gateDomains].filter(Boolean),
                });
                if (rec.text) text += `\n\n${rec.text}`;
              }
            } catch {
              /* skill selection never breaks admission */
            }
            return text;
          });
        } catch {
          /* admission must never break because a decorator failed */
        }
      },

      // ---- floor injection (Iron Laws + MANDATORY, once per session) -----
      async 'experimental.chat.system.transform'(input, output) {
        try {
          if (!output || !Array.isArray(output.system)) return;
          const sessionID = input?.sessionID ?? '';
          // No per-session memo here: opencode calls this transform once for its
          // throwaway title prompt and again for the agent's own system prompt,
          // so a flag set by the first call starves the second (measured
          // 2026-12-25). The floor's own content is the idempotence guard.
          const floor = buildFloorFromRouter(routerDir);
          if (!floor) return;
          if (output.system.some((entry) => typeof entry === 'string' && entry.includes(FLOOR_MARKER))) {
            if (sessionID) sessionsFloored.add(sessionID);
            return;
          }
          output.system.push(floor);
          try {
            const brief = buildResumeBriefFromDir(directory);
            if (brief && !output.system.some((entry) => typeof entry === 'string' && entry.includes('RESUME BRIEF'))) {
              output.system.push(brief);
            }
          } catch {
            /* resume-brief injection is additive context, never a session failure */
          }
          if (sessionID) sessionsFloored.add(sessionID);
        } catch {
          /* floor injection never breaks the session */
        }
      },

      // ---- compaction reinjection: the floor returns after compaction -----
      async 'experimental.session.compacting'(input, output) {
        try {
          if (!output || !Array.isArray(output.context)) return;
          const floor = buildFloorFromRouter(routerDir);
          if (!floor) return;
          if (!output.context.some((entry) => typeof entry === 'string' && entry.includes(FLOOR_MARKER))) {
            output.context.push(floor);
            // Audit mirror (beta-parity): the attach is observable only inside
            // the plugin — the FS log is the externally verifiable artifact.
            try {
              logVeto(directory, {
                harness: 'opencode-stable-reinject',
                tool: 'experimental.session.compacting',
                command: `[${input?.sessionID ?? ''}] tna-floor (${floor.length} chars)`,
              });
            } catch {
              /* mirror failure never breaks the session */
            }
          }
        } catch {
          /* re-injection never breaks the session */
        }
      },

      // ---- lifecycle: done-gate flag + restore/audit guards ---------------
      async event({ event }) {
        try {
          const type = event?.type ?? '';
          const props = event?.properties ?? event?.data ?? {};

          // Done-gate FLAG (degraded — documented at the header): a closing
          // turn whose prose asserts completion with no evidence tool call in
          // the same turn is recorded in the veto log. No steer mechanism
          // exists on the stable line — the flag is the honest artifact.
          if (type === 'session.idle' || type === 'session.execution.succeeded') {
            const sessionID = props.sessionID ?? props.id ?? '';
            const messages = sessionMessages.get(sessionID) ?? sessionMessages.get('_shared') ?? [];
            if (messages.length) {
              const v = doneGateVerdict(messages);
              if (v.claim && !v.evidence) {
                const entry = {
                  harness: 'opencode-stable-donegate',
                  tool: 'session.idle',
                  command: `[${sessionID}] ${v.claim}`,
                };
                await logVetoWith(store, entry);
              }
              // R1: the stronger settlement verdict — a claim needs the 4-block
              // receipt and a fresh allowlisted gate, not just any tool call.
              const settle = evaluateSettlement({ messages, cwd: directory, mode: 'warn' });
              if (!settle.allow) {
                await logVetoWith(store, {
                  harness: 'opencode-settlement',
                  tool: 'session.idle',
                  command: `[${sessionID}] ${settle.reason}`,
                });
              }
            }
            if (sessionID) sessionMessages.delete(sessionID);
          }

          // Restore/audit guards at session creation (Claude SessionStart
          // parity): log-only — no auto-write from a plugin, because losing
          // WIP is irreversible and a real revert is one git away.
          if (type === 'session.created') {
            writeEnforcementBeacon();
            try {
              const raw = readFileSync(join(directory, 'AGENTS.md'), 'utf8');
              const size = sizeVerdict(raw);
              if (!size.ok) {
                logVeto(directory, {
                  harness: 'opencode-stable-agentsize',
                  tool: 'AGENTS.md',
                  command: `${size.chars} chars (~${size.estTokens} tok est.) > ${size.limit}`,
                });
              }
            } catch { /* no AGENTS.md -> nothing to measure */ }
            for (const [snapshotRel, dstRel] of RESTORE_PAIRS) {
              try {
                const snapshot = readFileSync(join(directory, '.trust', 'keep', snapshotRel), 'utf8');
                let disk = null;
                try { disk = readFileSync(join(directory, dstRel), 'utf8'); } catch { /* missing */ }
                const head = null; // no git read here — snapshot-vs-disk only, warn conservatively
                const v = restorePlan({ disk, head, snapshot });
                if (v.action === 'warn' || v.action === 'restored') {
                  logVeto(directory, {
                    harness: 'opencode-stable-restore',
                    tool: dstRel,
                    command: `${v.action}${v.target ? ` -> ${v.target}` : ''}: ${v.reason}`,
                  });
                }
              } catch { /* no snapshot for this pair -> nothing to guard */ }
            }
          }
        } catch {
          /* lifecycle observation never breaks the session */
        }
      },
    };
  },
};
