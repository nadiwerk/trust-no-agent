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
 *     still applies in execute.after when the vendored adapter is present.
 *   - the receipt gate cannot read live session messages through the plugin
 *     API; the evidence precondition below remains the owner of irreversible
 *     actions (fail-closed), exactly as on harnesses without a session API.
 *
 * Thin adapter by design: discipline logic lives in the sibling modules
 * (tna-gate.mjs et al); this file only maps the stable event shapes onto
 * them. Fail-closed is irreversible-only; recording/observation never throw.
 */
import { decideBeforeWith, logVeto, logVetoWith, observeAfterWith } from './tna-gate.mjs';
import { recordApproval, readApprovals } from './action-approval.mjs';
import { doneGateVerdict } from './done-gate.mjs';
import { stackSkillsForPrompt, mergeStackSkills } from './stack-select.mjs';
import { buildFloorFromRouter, buildResumeBriefFromDir, resolveRouterDir } from './reinjection.mjs';
import { delegateVerdict } from './delegation-gate.mjs';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { decoratePrompt, promptGateVerdict } from './prompt-gate.mjs';
import { recommendSkillsForPrompt } from './skill-recommendation.mjs';
import { matchesAnyCommand } from './action-gate.mjs';
import { restorePlan } from './restore-guard.mjs';
import { sizeVerdict } from './agents-size.mjs';
import { compressToolResult } from './output-trim-hook.mjs';
import { makeStore } from './tna-store.mjs';
import { roastFirstVerdict, gitEnvWithoutHookState } from './roast-first.mjs';

const require_ = createRequire(import.meta.url);
let outputTrim = null;
let outputTrimCfg = null;
try {
  outputTrim = require_('./output-trim/output-trim-compress.js'); // vendored adapter (openCode compressForOpencode)
  outputTrimCfg = require_('./output-trim/output-trim-config.js'); // flag/mode/state-dir semantics
} catch {
  outputTrim = null; // compressor absent -> no compression, never break the pipeline
}

const SHELL_TOOLS = new Set(['bash', 'shell', 'exec', 'powershell']);
const GIT_COMMIT_RE = /\bgit\s+(?:-[a-zA-Z]\S*\s+)*commit\b/;
const ROAST_FIRST_STATE_MAX = 64;

function readJsonFile(path, fallback) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; }
}

/**
 * Evaluate roast-first for one shell command. Returns null for every inert or
 * fail-open case; a non-null return means the first attempt at this staged
 * fileset must be denied. State is persisted before the caller throws so the
 * identical retry reaches the ordinary evidence gate.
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

    try {
      state.fingerprints = [verdict.fingerprint, ...seenFingerprints].slice(0, ROAST_FIRST_STATE_MAX);
      mkdirSync(join(directory, '.trust'), { recursive: true });
      writeFileSync(statePath, JSON.stringify(state, null, 2));
    } catch {
      return null; // fail-open: unpersisted state would make the retry wedge
    }
    return verdict;
  } catch {
    return null;
  }
}

const RESTORE_PAIRS = [
  ['AGENTS.md', 'AGENTS.md'],
  ['ship-log.SKILL.md', '.claude/skills/ship-log/SKILL.md'],
  ['jev-guardrail.md', 'docs/agents/jev-guardrail.md'],
  ['codegraph-cli.md', 'docs/agents/codegraph-cli.md'],
];

/**
 * Prompt-seam approval capture (commit-signoff ticket 04, spec §6.2): only
 * when the ENTIRE trimmed prompt is exactly `TNA-APPROVE <24 lowercase hex>`.
 * On the stable line hooks run in-process — the FS artifact write persists —
 * and the store mirror is a best-effort redundancy.
 */
function captureApprovalFromPrompt(text, directory, store) {
  const m = /^TNA-APPROVE ([0-9a-f]{24})$/.exec(String(text ?? '').trim());
  if (!m) return null;
  const r = recordApproval(m[1], { root: directory, via: 'prompt' });
  try {
    const data = readApprovals(directory);
    Promise.resolve(store?.writeApprovals?.(data)).catch(() => {});
  } catch {
    /* the mirror is redundancy — the FS record stands on its own */
  }
  return r.ok
    ? `[tna] approval recorded: ${m[1]} — one-shot; fresh test evidence is still required`
    : `[tna] approval NOT recorded: ${r.reason}`;
}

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
        // commit must stop for review even when evidence/sign-off are also
        // missing. Everything in the check is fail-open; only a returned
        // first-attempt verdict blocks, and its fingerprint is already
        // persisted so the identical retry passes this layer.
        const rf = SHELL_TOOLS.has(tool) ? roastFirstCheck(directory, String(args.command ?? '')) : null;
        if (rf) {
          await logVetoWith(store, {
            harness: 'opencode-stable-roast-first',
            tool,
            command: String(args.command ?? ''),
          });
          const matched = rf.matched.slice(0, 3).join(', ') + (rf.matched.length > 3 ? ` +${rf.matched.length - 3} more` : '');
          throw new Error(`[tna-gate] roast-first: this commit touches measured churn sources (${matched}) — run roast-my-code BEFORE committing, not after. An identical retry is allowed; whether you reviewed is your accountability.`);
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
          if (outputTrim?.compressForOpencode && output && typeof output.output === 'string') {
            let mode = outputTrimCfg?.getDefaultMode?.() ?? 'on';
            try {
              const flagPath = process.env.OUTPUT_TRIM_FLAG_PATH ?? join(outputTrimCfg.getOpencodeDir(), '.output-trim-active');
              const flag = outputTrimCfg?.readFlag?.(flagPath);
              if (flag === 'on' || flag === 'off') mode = flag;
            } catch { /* no flag file -> default mode */ }
            const stateDir = outputTrimCfg?.getOpencodeStateDir?.() ?? undefined;
            const outputTrimOpts = { sessionId: input?.sessionID, callId: input?.callID, mode, stateDir };
            const holder = { output: output.output };
            compressToolResult(holder, tool, (text) => {
              try {
                const updated = outputTrim.compressForOpencode(tool, text, outputTrimOpts);
                if (typeof updated === 'string' && updated.length < text.length) {
                  outputTrim.recordSavings?.(text.length - updated.length, stateDir);
                }
                return updated;
              } catch { return null; }
            });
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

      // ---- prompt seam: approval capture + MANDATORY routing -------------
      async 'chat.message'(input, output) {
        try {
          mutateFirstTextPart(output?.parts, (originalText) => {
            let text = originalText;
            // Approval capture runs before decoration so the token is read raw.
            const approvalNote = captureApprovalFromPrompt(originalText, directory, store);
            if (approvalNote && !text.includes('[tna] approval')) {
              text = `${text}\n\n${approvalNote}`;
            }
            const gateDomain = promptGateVerdict(originalText).domain;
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
                  exclude: [...extras, gateDomain].filter(Boolean),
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
          if (sessionID && sessionsFloored.has(sessionID)) return;
          const floor = buildFloorFromRouter(routerDir);
          if (!floor) return;
          if (output.system.some((entry) => typeof entry === 'string' && entry.includes('Iron Laws'))) {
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
          if (!output.context.some((entry) => typeof entry === 'string' && entry.includes('Iron Laws'))) {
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
            }
            if (sessionID) sessionMessages.delete(sessionID);
          }

          // Restore/audit guards at session creation (Claude SessionStart
          // parity): log-only — no auto-write from a plugin, because losing
          // WIP is irreversible and a real revert is one git away.
          if (type === 'session.created') {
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
