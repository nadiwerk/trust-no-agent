#!/usr/bin/env node
/**
 * tna-gate — the veto core behind the opencode plugin.
 * Spec: docs/specs/hardening-general.md (ticket 02-veto-opencode-state, AC1).
 *
 * Two halves with one seam between them:
 *
 *   observeAfter(dir, input, output) — records session evidence: a shell-tool test
 *     command (`.test.mjs`) that exits clean sets testPassFresh true; one
 *     that errors sets it false, explicitly (a stale true after a red run is
 *     the hole this exists to close). Anything else returns null and touches
 *     nothing. State lives in <project>/.trust/ (gitignored, private) —
 *     never in model memory.
 *
 *   decideBefore({ dir, tool, args }) — classifies via action-gate.mjs
 *     (ticket 01) against the recorded evidence. Returns { allow, reason };
 *     the plugin thin layer throws on allow:false (the opencode veto
 *     contract: deny by throwing). Absent/corrupt state reads as
 *     testPassFresh:false — no evidence means deny for irreversible actions
 *     (spec self-review decision), never silent allow.
 *
 * Zero dependencies (node builtins only). The opencode plugin itself is
 * .opencode/plugins/tna-gate.js — a thin adapter over these functions, so
 * the veto is fixture-testable here without a live opencode runtime.
 *
 * Attribution: original implementation. No external code or assets used.
 */
import { readFileSync, writeFileSync, mkdirSync, appendFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { classifyAction, SHELL_TOOLS, matchesAnyCommand, approvalKeyFor } from './action-gate.mjs';
import { validateApproval, consumeApproval, validateIn, consumeIn, wouldDenyCommand } from './action-approval.mjs';
import { automationAuthorization, actionVerb, selfAssignsProof } from './automation-auth.mjs';
import { TEST_RUN, TEST_SKIP_LAUNDER } from './test-runners.mjs';

const STATE_FILE = 'tna-gate-state.json';
const LOG_FILE = 'tna-gate-log.jsonl';

/**
 * How long a green test run counts as evidence — ONE definition for every path
 * (canonical hook + all three adapters).
 *
 * Origin 2026-10-25 (audit-run-blockers #3, measured): `updatedAt` was written by
 * four recorders and read by NONE, so this repo's own 2026-10-23 state still
 * opened the gate on 2026-10-25. Trust decays with time, not only with failure.
 */
export const EVIDENCE_MAX_AGE_MS = 30 * 60 * 1000; // 30 minutes

/**
 * @returns {{testPassFresh: boolean, command?: string, updatedAt?: string, stale?: boolean}}
 */
export function readState(dir) {
  try {
    const raw = readFileSync(join(String(dir), '.trust', STATE_FILE), 'utf8');
    const s = JSON.parse(raw);
    if (s && typeof s === 'object' && typeof s.testPassFresh === 'boolean') {
      // A stale or undated claim is NOT evidence (fail-closed to "no evidence").
      if (s.testPassFresh === true) {
        const age = Date.now() - Date.parse(s.updatedAt ?? '');
        if (!Number.isFinite(age) || age < 0 || age > EVIDENCE_MAX_AGE_MS) {
          return { ...s, testPassFresh: false, stale: true };
        }
      }
      return s;
    }
  } catch {
    /* absent or corrupt state is not evidence — fall through to deny */
  }
  return { testPassFresh: false };
}

function writeState(dir, state) {
  mkdirSync(join(String(dir), '.trust'), { recursive: true });
  writeFileSync(join(String(dir), '.trust', STATE_FILE), JSON.stringify(state, null, 2) + '\n');
  return state;
}

/**
 * Append one denial to the veto-fire log (the meter's first source). Returns
 * true when the line landed, false otherwise — logging must NEVER break the
 * veto it records, so every failure is silent by contract.
 *
 * Origin 2026-10-25 (audit-run-blockers #14, measured): `join(String(dir), …)`
 * turned a non-string `cwd` from a hook payload into the literal directory
 * `[object Object]`, CREATED it in the process cwd, and returned `true` — so the
 * meter believed the denial was recorded while it landed in a junk folder. The
 * repo still carries the evidence of that run. A path that is not a non-empty
 * string is now refused instead of coerced.
 */
export function logVeto(dir, { harness = 'unknown', tool = '', command = '' } = {}) {
  if (typeof dir !== 'string' || dir.trim() === '') return false;
  try {
    mkdirSync(join(dir, '.trust'), { recursive: true });
    appendFileSync(
      join(dir, '.trust', LOG_FILE),
      JSON.stringify({ ts: new Date().toISOString(), harness, tool, command }) + '\n',
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Classify a pending tool call against the recorded evidence.
 * @returns {{allow: boolean, reason: string}} fresh object per call
 */
export function decideBefore({ dir, tool = '', args = {}, env = process.env, consumeOnAllow = true } = {}) {
  const state = readState(dir);
  const evidenceFresh = state.testPassFresh === true;
  // cwd threads into the classifier (commit-signoff ticket 02): a relative
  // copy/move/rsync destination only resolves against the directory the
  // action runs in — the same `dir` the evidence is graded in.
  //
  // The classifier is queried with evidence forced OFF (ticket 03): its
  // gated flag then answers the pure taxonomy question — IS this a covered
  // action — while the composition below owns the evidence+sign-off verdict.
  // Evidence-only no longer opens anything (the breaking change spec §7
  // announces): interactive covered actions need sign-off AND fresh evidence.
  const v = classifyAction({ tool, args, evidence: { testPassFresh: false }, cwd: dir });
  if (!v.gated) return { allow: true, reason: v.reason };

  const command = typeof args?.command === 'string' ? args.command : '';
  // Unattended pre-authorization (xwf-07, docs/specs/unattended-runs.md): the
  // run proof replaces SIGN-OFF only, never evidence (I5 — the composition
  // previously returned the automation allow before the evidence check, the
  // exact bypass automation-auth.mjs's own header disclaims). A command
  // minting its own proof inline is never honored.
  if (!selfAssignsProof(command)) {
    const auth = automationAuthorization({ env, root: dir });
    if (auth) {
      const hit = command ? matchesAnyCommand(command, dir) : null;
      const verb = actionVerb(hit);
      if (verb && auth.allowed.has(verb) && !auth.escalate.has(verb)) {
        if (evidenceFresh) {
          return { allow: true, reason: `irreversible action (${hit}) pre-authorized by automation run "${auth.runId}" with fresh test evidence (${verb} in allowedActions, docs/specs/unattended-runs.md) — gate open`, automationAuthorized: true };
        }
        return { allow: false, reason: `irreversible action (${hit}) is pre-authorized by automation run "${auth.runId}" but evidence missing/stale: run node scripts/record-test-evidence.mjs --run <test command> in ${dir} — automation replaces sign-off, never evidence` };
      }
    }
  }
  // Evidence-independent denials (ledger overwrite is append-only, receipt
  // gate) never open for approval either — CS13/CS14: those gates are not
  // evidence-shaped, so no sign-off dimension applies to them.
  if (!/without fresh test evidence/.test(v.reason)) {
    return { allow: false, reason: v.reason };
  }

  // Interactive path: sign-off AND fresh evidence, one-shot.
  const key = approvalKeyFor({ tool, args, cwd: dir });
  if (!key) {
    // A covered-shaped denial with no approval binding — fail closed with
    // the legacy evidence pointer rather than inventing a side channel.
    return {
      allow: false,
      reason: `${v.reason} — evidence graded in ${dir} (.trust/tna-gate-state.json); earn it where the action lands`,
    };
  }
  // The approval artifact lives where the evidence is graded: dir IS the
  // resolved target — the hook resolves -C/cd chains before calling, and the
  // preparer resolves the same way. Re-resolving here would double-apply a
  // relative -C (P3's exact shape) and misplace the artifact.
  const target = dir;
  const approval = validateApproval({ hit: key.hit, command: key.key, target });
  if (approval.valid && evidenceFresh) {
    // Consumption composition (2026-12-13, the burn measured live twice): the
    // spec binds consumption to "the moment it opens the gate" — the FINAL
    // allow — but the canonical hook composes independent layers (the receipt
    // veto) after this verdict, and a denial there used to find the approval
    // already spent here. With consumeOnAllow:false the validation stays
    // pure and the caller consumes atomically only after every layer agrees
    // to open; the consumption fields then travel with the verdict. The
    // default preserves the single-layer behavior every other surface needs.
    if (!consumeOnAllow) {
      return {
        allow: true,
        consumeFingerprint: approval.fingerprint,
        consumeTarget: target,
        reason: `irreversible action (${key.hit}) approval valid (${approval.fingerprint}) with fresh test evidence — consumption deferred to the composition's final allow`,
      };
    }
    const consumed = consumeApproval({ fingerprint: approval.fingerprint, root: target });
    if (consumed.ok) {
      return { allow: true, reason: `irreversible action (${key.hit}) approved once (${approval.fingerprint}) with fresh test evidence — gate open; the approval is consumed` };
    }
    return { allow: false, reason: `irreversible action (${key.hit}) approval consumption failed (${consumed.reason}) — denied; re-prepare if the action is intentional` };
  }
  const missing = [];
  if (!approval.valid) {
    // key.key, not the raw command: file-tool actions have no command string —
    // their synthetic key IS the exact spelling the preparer accepts.
    let signoff = `sign-off missing/invalid: ${approval.reason ?? 'no approval'} — prepare with: ${wouldDenyCommand(`--prepare-approval ${JSON.stringify(key.key)}`)} in ${target}`;
    // Composition honesty (v1.1.2 T05): when the approval IS present but
    // already consumed, the plausible cause is not carelessness but a second
    // approval-consuming hook firing after the first — measured live on real
    // adopters. An unexplained "already consumed" reads as a broken approval;
    // the denial must name the composition possibility and the diagnostic.
    if (/already consumed/.test(approval.reason ?? '')) {
      signoff += ' — if you did not just run this action, a duplicate approval-consuming hook may be wired for this event (the first hook consumed the one-shot approval); run node scripts/doctor.mjs — it reports duplicate-hook composition with the exact repair';
    }
    missing.push(signoff);
  }
  if (!evidenceFresh) {
    missing.push(`evidence missing/stale: run node scripts/record-test-evidence.mjs --run <test command> — evidence graded in ${dir} (.trust/tna-gate-state.json); earn it where the action lands`);
  }
  return { allow: false, reason: `irreversible action (${key.hit}) — ${missing.join('; ')}` };
}


/**
 * Store-backed variants for runtimes where hook FS-writes vanish (opencode
 * V2, proven live 2026-10-12). Same boundary, same deny-safe defaults —
 * the store only changes WHERE evidence persists, never what gates.
 */
export async function decideBeforeWith(store, { tool = '', args = {}, cwd = '' } = {}) {
  let state = { testPassFresh: false };
  try {
    state = await store.readState();
  } catch {
    /* unreadable store is not evidence */
  }
  const evidenceFresh = state.testPassFresh === true;
  // cwd carries the same meaning as decideBefore's dir (ticket 02): the
  // project the action runs in, so relative shared-root destinations resolve.
  // Evidence is forced off for the taxonomy answer (ticket 03 composition),
  // exactly like the canonical decideBefore.
  const v = classifyAction({ tool, args, evidence: { testPassFresh: false }, cwd });
  if (!v.gated) return { allow: true, reason: v.reason };
  // Evidence-independent denials (ledger overwrite) never open — CS13/CS14.
  if (!/without fresh test evidence/.test(v.reason)) return { allow: false, reason: v.reason };
  // One-shot sign-off through the store (commit-signoff ticket 04): the V2
  // path enforces the same dimension as the canonical hook, with the
  // approval artifact read FS-first and storage-fallback because hook FS
  // writes vanish live; consumption writes back through the store.
  const key = approvalKeyFor({ tool, args, cwd });
  if (!key) return { allow: false, reason: `${v.reason} — no approval binding for this action shape; denied` };
  let approvals = { schema: 1, requests: {} };
  try {
    if (typeof store.readApprovals === 'function') approvals = await store.readApprovals();
  } catch {
    /* unreadable approvals are no approval */
  }
  const approval = validateIn(approvals, { hit: key.hit, command: key.key, target: cwd });
  if (approval.valid && evidenceFresh) {
    const consumed = consumeIn(approvals, { fingerprint: approval.fingerprint });
    if (consumed.ok) {
      let written = false;
      try {
        if (typeof store.writeApprovals === 'function') written = await store.writeApprovals(approvals);
      } catch {
        /* a failed durable write must not turn an allow into a crash */
      }
      if (written) {
        return { allow: true, reason: `irreversible action (${key.hit}) approved once (${approval.fingerprint}) with fresh test evidence — gate open; the approval is consumed` };
      }
      return { allow: false, reason: `irreversible action (${key.hit}) approval could not be durably consumed — denied; re-prepare if the action is intentional` };
    }
    return { allow: false, reason: `irreversible action (${key.hit}) approval consumption failed (${consumed.reason}) — denied` };
  }
  const missing = [];
  if (!approval.valid) missing.push(`sign-off missing/invalid: ${approval.reason ?? 'no approval'} — prepare with: ${wouldDenyCommand(`--prepare-approval ${JSON.stringify(key.key)}`)}`);
  if (!evidenceFresh) missing.push('evidence missing/stale: run node scripts/record-test-evidence.mjs --run <test command>');
  return { allow: false, reason: `irreversible action (${key.hit}) — ${missing.join('; ')}` };
}

export async function logVetoWith(store, entry = {}) {
  try {
    return await store.logVeto(entry);
  } catch {
    return false;
  }
}

/**
 * Store-backed test-evidence recorder for runtimes where hook FS-writes
 * vanish (opencode V2, proven live 2026-10-12). Same TEST_RUN boundary as
 * observeAfter; `pass` must be an explicit boolean — an unknown outcome
 * records nothing (a guessed pass is the forgery hole again).
 * @returns {boolean|null} recorded pass/fail, or null when not a test run
 */
export async function observeAfterWith(store, { tool = '', command = '', pass = null } = {}) {
  if (!SHELL_TOOLS.has(String(tool ?? '').toLowerCase())) return null;
  if (!recordedTestRun(command)) return null;
  // The store is bound — a dir-changing chain cannot be redirected the way
  // observeAfter redirects fs writes, so it certifies NOTHING (roast r1 F7).
  if (splitChain(String(command)).some(({ text }) => {
    const m = /^(\S+)/.exec(text);
    const prog = (m?.[1] ?? '').toLowerCase().replace(/^.*[\\/]/, '').replace(/\.(exe|bat|cmd)$/, '');
    return DIR_CHANGERS.has(prog) || prog === 'popd';
  })) return null;
  if (hiddenDirChange(command)) return null;
  if (typeof pass !== 'boolean') return null;
  try {
    await store.writeState({ testPassFresh: pass, command: String(command) });
    return pass;
  } catch {
    return null;
  }
}

/**
 * Read the exit signal from a finished tool call. true / false / null (unknown).
 *
 * Origin 2026-10-25 (audit-run-blockers #2, measured on gate-hook): the canonical
 * recorder derived `pass` from `!output.metadata.error`, i.e. from the ABSENCE of
 * an error marker — so a red run that carried no error metadata was recorded as
 * green. The signal is now read positively:
 *   1. a numeric `exitCode`/`exit`/`code` in the output or its metadata;
 *   2. an `[exit code: N]` marker in the output text;
 *   3. an explicit `metadata.error` / `isError` boolean;
 *   4. a runner FAILURE signature in the text (2026-10-27, measured on
 *      Claude Code 2.1.305: toolUseResult carries no exit code at all —
 *      only stdout/stderr/interrupted — so a red vitest run had NO signal and
 *      recorded nothing, leaving a stale true alive. A runner's own failure
 *      summary is a positive red signal, not a guess: the framework printed
 *      it. Pass is STILL never inferred from text — "passed" without an exit
 *      signal records nothing (record-test-evidence.mjs owns that case).)
 * No signal = null = record NOTHING (a guessed pass is the forgery hole).
 *
 * @param {object} output hook payload output
 * @returns {boolean|null}
 */
const TEXT_FAILURE_MARKERS = [
  /Failed Tests \d/i,              // vitest heading
  /Tests:\s+.*\d+\s+failed/i,      // jest
  /\d+\s+failed(\s*\||$)/i,        // vitest summary "1 failed | 39 passed"
  /test result:\s+FAILED/i,        // cargo
  /^FAIL\s+\S+/m,                  // go test
  /^not ok\s+\d+/m,                // node:test TAP output ("not ok 1 - name")
  /AssertionError/,                // node assert crash (plain node x.test.mjs)
];

export function passFromOutput(output) {
  const meta = output?.metadata ?? {};
  const explicit = [output?.exitCode, output?.exit, output?.code, meta.exitCode, meta.exit, meta.code]
    .find((v) => typeof v === 'number' && Number.isFinite(v));
  if (typeof explicit === 'number') return explicit === 0;

  const text = typeof output?.stdout === 'string' ? output.stdout
    : typeof output?.output === 'string' ? output.output
      : Array.isArray(output?.content)
        ? output.content.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n')
        : '';
  const marker = /\[exit code: (-?\d+)\]/.exec(text);
  if (marker) return Number(marker[1]) === 0;

  // A failure signature the RUNNER printed is positive red evidence — read it
  // BEFORE the boolean fallbacks so a red run is never laundered into a pass
  // by an absent-error shape.
  if (TEXT_FAILURE_MARKERS.some((re) => re.test(text))) return false;

  if (typeof meta.error === 'boolean') return meta.error === false;
  if (typeof output?.isError === 'boolean') return output.isError === false;
  if (meta.error) return false; // an error object/string is still an error

  // Harness-attested successful completion (2026-12-05, xwf closeout, measured
  // live). Claude Code's documented contract: PostToolUse fires ONLY after a
  // tool completes successfully — a nonzero Bash exit routes to
  // PostToolUseFailure and never reaches this recorder (measured on print mode
  // 2.1.334: a green run fired PostToolUse, a red run fired nothing). The
  // payload carries no exit code, so the event's own firing IS the harness's
  // positive exit-0 signal — fundamentally unlike the Devin adapter, where
  // PostToolUse fires for failures too and a bare boolean must never fabricate
  // a zero. The attestation ranks LAST by design: every explicit signal above
  // (exit code, failure text, error markers) beats it, so a red run cannot be
  // laundered through it. Caveat on the record: PostToolUse hooks configured
  // in MANAGED settings can also run after some failed calls (official hooks
  // reference) — the failure-marker precedence above is the belt for that
  // edge, and TNA's install paths wire project/user settings, where the
  // success-only contract holds strictly.
  if (meta.completionSuccess === true || output?.completionSuccess === true) return true;
  return null;
}

/**
 * A test run is an EXACT runner invocation, never a substring: node|bun
 * running a .test.mjs file, or npm|bun test. Submitted 2026-10-12 after the
 * roast proved `echo .test.mjs` recorded a pass (substring matcher) — the
 * threat actor here is the model itself, so absent-error-means-pass on a
 * loose match is an insecure default. Residual, stated openly: a harness
 * that omits error metadata still defaults a matched run to pass — confusion
 * stays fail-open by doctrine (locking legitimate users out on an unknown
 * shape would be the worse failure), and Iron Law 4 sign-off still gates the
 * irreversible act itself.
 */
/**
 * A test run is a RUNNER INVOCATION at a segment head — never a substring.
 *
 * History of this boundary:
 *   2026-10-12  a substring matcher let `echo .test.mjs` record a pass; it became
 *               an EXACT invocation.
 *   2026-10-26  the exact set was only `*.test.mjs` / `npm test` / `bun test`, so
 *               a vitest/jest/pytest/cargo/go project could NEVER record
 *               evidence. Measured on a real adopter (ads-tracker, Claude Code):
 *               a green `npx vitest run ...` wrote nothing, the state stayed
 *               dated 2026-10-23, and every commit was refused forever — the gate
 *               could deny but never open. Replaying a real PostToolUse payload
 *               with exitCode 0 wrote NOTHING for all four response shapes.
 *
 * The three ADAPTERS learned these runners on 2026-10-25; the canonical path
 * (Claude Code + Codex) had not. Kept as one table so the two cannot drift again.
 */
// TEST_RUN moved to scripts/test-runners.mjs (xwf-02) — the single table both
// the recorder and the receipt citation allowlist derive from, so the two
// cannot drift again (2026-12-04: they had — citable runners the recorder
// never learned: mvn/gradle/dotnet/rspec/mix/phpunit/swift/dart/flutter/…).
// The history above stays because it explains the seam's shape discipline.

/**
 * Did this command line's EXIT STATUS come from the test?
 *
 * A shell reports the LAST command's status, so the rule is positional:
 *   `cd repo && npx vitest run x`      -> test is last -> trustworthy
 *   `npx vitest run x; echo done`      -> echo is last -> NOT trustworthy
 *   `npx vitest run x && git commit`   -> commit is last -> NOT trustworthy
 *
 * The first form MUST stay accepted: in a BB thread the session cwd is the
 * workspace root, so a path-based runner is only reachable behind a `cd` prefix
 * (the pi recorder report's central finding). The trailing forms are how a red
 * suite was once certified green (measured 2026-10-25).
 */
export function recordedTestRun(command) {
  const text = String(command ?? '').trim();
  if (text === '') return false;
  // Command substitution and newlines break the positional argument.
  if (/\$\(|`|\r|\n/.test(text)) return false;
  const parts = text.split(/;|&&|\|\||\|/).map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) return false;
  const last = parts[parts.length - 1];
  // A test word nullified by a skip/exclude flag runs no tests — the evidence
  // would be counterfeit (`mvn -DskipTests test`, `gradle test -x test`).
  if (TEST_SKIP_LAUNDER.test(last)) return false;
  return TEST_RUN.test(last);
}

/**
 * Segment a command on shell separators OUTSIDE quotes, remembering the
 * separator that precedes each segment — that separator is what binds (or
 * fails to bind) a preceding cd's new directory to the next segment's
 * execution.
 */
function splitChain(text) {
  const parts = [];
  let buf = '';
  let quote = null;
  let sep = '';
  const flush = () => {
    const t = buf.trim();
    buf = '';
    if (t) parts.push({ sep, text: t });
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = null;
      buf += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      buf += c;
    } else if (c === ';') {
      flush();
      sep = ';';
    } else if (c === '&' && text[i + 1] === '&') {
      flush();
      sep = '&&';
      i++;
    } else if (c === '|') {
      flush();
      sep = text[i + 1] === '|' ? (i++, '||') : '|';
    } else {
      buf += c;
    }
  }
  flush();
  return parts;
}

const DIR_CHANGERS = new Set(['cd', 'chdir', 'pushd', 'set-location']);

// A dir-changer token bounded by shell syntax — redirects `cd>x`, brace
// groups, subshells, and member access (`os.chdir`). The `.` boundary makes
// `foo.cd` collateral — a filename-shaped program certifies nothing either.
const DIR_CHANGE_TOKEN = /(^|[\s;&|()'"`<>={}.])(cd|chdir|pushd|popd|set-location)(?=[\s;&|()'"`<>={}.]|$)/i;

// Programs that run a payload in a nested shell, wrapped context, or an
// interpreter whose own arguments relocate the run. The child cannot move
// our cwd — but the resolver cannot prove which way the command resolved,
// so the shape is unprovable and certifies NOTHING (roast r2 R1, r3).
const SHELL_LAUNCHERS = new Set(['sh', 'bash', 'zsh', 'dash', 'fish', 'ksh', 'ash', 'cmd', 'powershell', 'pwsh', 'command', 'builtin', 'exec', 'eval', 'env', 'nohup', 'time', 'xargs', 'sudo', 'doas', 'nice', 'ionice', 'expect', 'script', 'su', 'runuser', 'busybox', 'ssh', 'python', 'python3', 'perl', 'ruby', 'php', 'lua', 'node']);

// Programs whose own flags relocate the working directory (`make -C`,
// `git -C`) — the changer never appears as a token at all.
const DIR_FLAG_PROGS = new Set(['make', 'git', 'ninja', 'cmake', 'bazel']);

// Shells whose `-e`/`-EncodedCommand` payload is opaque to any token scan.
const ENCODED_PAYLOAD_PROGS = new Set(['powershell', 'pwsh']);

/**
 * A dir-changer the top-level resolver cannot reach (roast r2 R1, r3):
 * hidden in subshell parens `(cd x)`, env-prefixes `FOO=1 cd x`, builtin
 * wrappers `command cd x`, a nested shell payload `bash -c "cd x"`, a
 * redirect-fused token `cd>x`, a quoted/escaped program name `'cd' x` /
 * `c\d x`, an indirection `cd${IFS}x`, an unknown launcher `-c` payload, or
 * an encoded PowerShell command. Every one of these leaves the execution
 * dir unproven — a claimed pass under an unproven dir certifies NOTHING,
 * in either direction.
 */
function hiddenDirChange(command) {
  for (const { text } of splitChain(String(command))) {
    const m = /^(\S+)([\s\S]*)$/.exec(text);
    if (!m) continue;
    const raw = m[1];
    const rest = m[2] ?? '';
    const prog = raw.toLowerCase().replace(/^.*[\\/]/, '').replace(/\.(exe|bat|cmd)$/, '');
    // The program name through bash unquote/unescape eyes: 'cd' → cd,
    // c\d → cd, "cd" → cd. A changer that arrived quoted or escaped is
    // unresolvable — only the plain bare token reaches the resolver.
    const unesc = raw.replace(/\\(.)/g, '$1').replace(/^['"]+|['"]+$/g, '');
    const progUn = unesc.toLowerCase().replace(/^.*[\\/]/, '').replace(/\.(exe|bat|cmd)$/, '');
    if (DIR_CHANGERS.has(prog) || DIR_CHANGERS.has(progUn) || prog === 'popd' || progUn === 'popd') {
      if (raw !== unesc) return true;
      continue; // plain bare form — the resolver owns this case
    }
    // Indirection in the program name ($VAR, `subst`, ${IFS}) is unprovable.
    if (/[$`]/.test(raw)) return true;
    // A changer fused to shell syntax — `cd>x`, `(cd`, `{cd;`, `x=cd` —
    // never surfaces as a clean program name.
    if (DIR_CHANGE_TOKEN.test(raw)) return true;
    const unquoted = rest.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, ' ');
    if (DIR_CHANGE_TOKEN.test(unquoted)) return true;
    if (SHELL_LAUNCHERS.has(prog) && DIR_CHANGE_TOKEN.test(rest)) return true;
    if (DIR_FLAG_PROGS.has(prog) && /(^|\s)(-C\b|--directory\b)/.test(rest)) return true;
    if (ENCODED_PAYLOAD_PROGS.has(prog) && /(^|\s)-(e|ec|en|enc|encodedcommand)\b/i.test(rest)) return true;
  }
  return false;
}

/**
 * The directory a recorded test actually ran in (roast r1 F7), or null when
 * the execution dir cannot be proven — and unproven records NOTHING.
 *
 * The last chain segment is the runner; every earlier `cd`/`pushd` moves the
 * execution dir — `cd elsewhere && npm test` must certify `elsewhere`, never
 * the payload cwd it was recorded under (cross-project evidence laundering).
 * Resolution follows shell semantics:
 *   - `cd x && …` — the next segment runs in x only when the cd succeeded, so
 *     a target that does not exist makes the claimed run impossible: forged
 *     input records nowhere (null), never falls back to the victim cwd.
 *   - `cd x ; …` / `||` / `|` — the next segment runs regardless of the cd's
 *     fate, so its real dir is unknowable: null.
 *   - bare `cd`, `cd -`, a `$variable` or `~` dest, interior quotes, `popd`
 *     anywhere — unresolvable: null.
 */
function evidenceDirFor(dir, command) {
  if (hiddenDirChange(command)) return null;
  let execDir = resolve(String(dir));
  const parts = splitChain(String(command));
  for (let i = 0; i < parts.length; i++) {
    const m = /^(\S+)(?:\s+(.*))?$/s.exec(parts[i].text);
    if (!m) continue;
    const prog = m[1].toLowerCase().replace(/^.*[\\/]/, '').replace(/\.(exe|bat|cmd)$/, '');
    if (prog === 'popd') return null;
    if (!DIR_CHANGERS.has(prog)) continue;
    const next = parts[i + 1];
    if (!next || next.sep !== '&&') return null;
    let dest = (m[2] ?? '').trim();
    if ((dest.startsWith('"') && dest.endsWith('"')) || (dest.startsWith("'") && dest.endsWith("'"))) {
      dest = dest.slice(1, -1);
    }
    if (dest === '' || dest.startsWith('-') || dest.startsWith('$') || dest.startsWith('~') || /["']/.test(dest)) {
      return null;
    }
    const target = resolve(execDir, dest);
    if (!existsSync(target)) return null;
    execDir = target;
  }
  return execDir;
}

/**
 * Record evidence from a finished tool call. Returns the written state, or
 * null when the call was not a test run (nothing recorded, nothing touched).
 * State is written to the directory the command ran in — chain prefixes that
 * change directory move the evidence with them, and an unprovable execution
 * dir certifies nothing anywhere.
 */
export function observeAfter(dir, input = {}, output = {}) {
  const name = String(input?.tool ?? '').toLowerCase();
  const command = typeof input?.args?.command === 'string' ? input.args.command : '';
  if (!SHELL_TOOLS.has(name) || !recordedTestRun(command)) return null;
  // Positive exit signal only; unknown records NOTHING (audit-run-blockers #2).
  const pass = passFromOutput(output);
  if (pass === null) return null;
  const target = evidenceDirFor(dir, command);
  if (target === null) return null;
  return writeState(target, { testPassFresh: pass, command, updatedAt: new Date().toISOString() });
}
