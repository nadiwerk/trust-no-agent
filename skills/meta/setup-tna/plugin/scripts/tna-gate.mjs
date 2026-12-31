#!/usr/bin/env node
/**
 * tna-gate — veto core behind the opencode plugin (spec:
 * docs/specs/hardening-general.md). observeAfter records shell test-run
 * evidence in <project>/.trust/ (clean sets testPassFresh true, error sets
 * it false); decideBefore classifies via action-gate.mjs. Absent or corrupt
 * state reads as testPassFresh:false — never silent allow. Zero dependencies.
 */
import { readFileSync, writeFileSync, mkdirSync, appendFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { classifyAction, SHELL_TOOLS, matchesAnyCommand, coveredActionFor, gitTargetDir } from './action-gate.mjs';
import { automationAuthorization, actionVerb, selfAssignsProof } from './automation-auth.mjs';
import { testExitAttribution } from './test-runners.mjs';
import { bindingFields, evidenceStatus } from './evidence-binding.mjs';

const STATE_FILE = 'tna-gate-state.json';
const LOG_FILE = 'tna-gate-log.jsonl';

/**
 * @returns {{testPassFresh: boolean, command?: string, updatedAt?: string, stale?: boolean}}
 */
export function readState(dir) {
  try {
    const raw = readFileSync(join(String(dir), '.trust', STATE_FILE), 'utf8');
    const s = JSON.parse(raw);
    if (s && typeof s === 'object' && typeof s.testPassFresh === 'boolean') {
      // Only content-bound state can open the gate; a timestamp-only legacy
      // claim is stale. A stale claim is NOT evidence (fail-closed to "no
      // evidence").
      if (s.testPassFresh === true) {
        const st = evidenceStatus(s, dir);
        if (!st.fresh) return { ...s, testPassFresh: false, stale: true };
      }
      return s;
    }
  } catch {
    /* absent or corrupt state is not evidence — fall through to deny */
  }
  return { testPassFresh: false };
}

function writeState(dir, state) {
  let bound = state;
  if (state && state.testPassFresh === true && !state.treeHash) {
    const fields = bindingFields(dir);
    if (!/^[a-f0-9]{64}$/.test(String(fields.treeHash ?? ''))) return null;
    bound = { ...state, ...fields };
  }
  mkdirSync(join(String(dir), '.trust'), { recursive: true });
  writeFileSync(join(String(dir), '.trust', STATE_FILE), JSON.stringify(bound, null, 2) + '\n');
  return bound;
}

/**
 * Append one denial to the veto-fire log; returns true when landed. Logging
 * never breaks the veto; non-string/empty dir is refused instead of coerced
 * to "[object Object]" (audit-run-blockers #14).
 */
export function logVeto(dir, { harness = 'unknown', tool = '', command = '', reason = '', category = '' } = {}) {
  if (typeof dir !== 'string' || dir.trim() === '') return false;
  try {
    mkdirSync(join(dir, '.trust'), { recursive: true });
    appendFileSync(
      join(dir, '.trust', LOG_FILE),
      JSON.stringify({ ts: new Date().toISOString(), harness, tool, command, reason, category }) + '\n',
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Decide a covered action against the recorded evidence.
 * @returns {{allow: boolean, reason: string}} fresh object per call
 */
function decideEvidenceOnly({
  dir, tool = '', args = {}, env = process.env,
  evidenceFresh, hit = null, denialReason = null,
}) {
  const command = typeof args?.command === 'string' ? args.command : '';
  // Unattended pre-authorization (xwf-07, docs/specs/unattended-runs.md):
  // the run proof never bypasses evidence. A command minting its own proof
  // inline is never honored.
  if (!selfAssignsProof(command)) {
    const auth = automationAuthorization({ env, root: dir });
    if (auth) {
      const autoHit = hit ?? (command ? matchesAnyCommand(command, dir) : null);
      const verb = actionVerb(autoHit);
      if (verb && auth.allowed.has(verb) && !auth.escalate.has(verb)) {
        if (evidenceFresh) {
          return { allow: true, reason: `irreversible action (${autoHit}) pre-authorized by automation run "${auth.runId}" with fresh test evidence (${verb} in allowedActions, docs/specs/unattended-runs.md) — gate open`, automationAuthorized: true };
        }
        return { allow: false, reason: `irreversible action (${autoHit}) is pre-authorized by automation run "${auth.runId}" but evidence missing/stale: run node scripts/record-test-evidence.mjs --run <test command> in ${dir} — automation never bypasses evidence` };
      }
    }
  }
  // Evidence-independent denials (ledger overwrite is append-only) stay denied.
  if (denialReason !== null) return { allow: false, reason: denialReason };
  const label = hit ?? 'covered action';
  if (evidenceFresh) {
    return { allow: true, reason: `irreversible action (${label}) with fresh test evidence — gate open` };
  }
  return {
    allow: false,
    reason: `irreversible action (${label}) — evidence missing/stale: run node scripts/record-test-evidence.mjs --run <test command> — evidence graded in ${dir} (.trust/tna-gate-state.json); earn it where the action lands`,
  };
}

export function decideBefore({ dir, tool = '', args = {}, env = process.env } = {}) {
  const state = readState(dir);
  const evidenceFresh = state.testPassFresh === true;
  // cwd threads into the classifier: a relative copy/move/rsync destination
  // only resolves against the directory the action runs in — the same `dir`
  // the evidence is graded in. Evidence is forced OFF so the classifier
  // answers the pure taxonomy question; this layer owns the evidence verdict.
  const v = classifyAction({ tool, args, evidence: { testPassFresh: false }, cwd: dir });
  if (!v.gated) return { allow: true, reason: v.reason };
  if (!/without fresh test evidence/.test(v.reason)) {
    return decideEvidenceOnly({ dir, tool, args, env, evidenceFresh, denialReason: v.reason });
  }
  const binding = coveredActionFor({ tool, args, cwd: dir });
  const hit = binding?.hit ?? /irreversible action \(([^)]+)\)/.exec(v.reason)?.[1] ?? 'covered action';
  return decideEvidenceOnly({ dir, tool, args, env, evidenceFresh, hit });
}

/**
 * Decide a call already classified by an adapter's payload translator (eval
 * cells, delegation instructions). One evidence engine — no second path.
 */
export function decideClassified({ dir, tool = '', args = {}, hit = '', key = null, env = process.env } = {}) {
  const state = readState(dir);
  const evidenceFresh = state.testPassFresh === true;
  const label = hit || key || coveredActionFor({ tool, args, cwd: dir })?.hit || 'covered action';
  return decideEvidenceOnly({ dir, tool, args, env, evidenceFresh, hit: label });
}


/**
 * Store-backed variants for runtimes where hook FS-writes vanish (opencode
 * V2, proven live 2026-10-12). Same boundary, same deny-safe defaults —
 * the store only changes WHERE evidence persists, never what gates.
 */
export async function decideBeforeWith(store, { tool = '', args = {}, cwd = '' } = {}) {
  const command = typeof args?.command === 'string' ? args.command : '';
  const dir = (() => { const t = command && matchesAnyCommand(command) ? gitTargetDir(command, cwd) : null; return t && existsSync(t) ? t : cwd; })();
  let state = { testPassFresh: false };
  try {
    state = dir !== cwd ? readState(dir) : await store.readState();
  } catch {
    /* unreadable store is not evidence */
  }
  const evidenceFresh = state.testPassFresh === true;
  const v = classifyAction({ tool, args, evidence: { testPassFresh: false }, cwd: dir });
  if (!v.gated) return { allow: true, reason: v.reason };
  if (!/without fresh test evidence/.test(v.reason)) return { allow: false, reason: v.reason };
  const binding = coveredActionFor({ tool, args, cwd: dir });
  const hit = binding?.hit ?? /irreversible action \(([^)]+)\)/.exec(v.reason)?.[1] ?? 'covered action';
  if (evidenceFresh) return { allow: true, reason: `irreversible action (${hit}) with fresh test evidence — gate open` };
  return {
    allow: false,
    reason: `irreversible action (${hit}) — evidence missing/stale: run node scripts/record-test-evidence.mjs --run <test command> — evidence graded in ${dir} (.trust/tna-gate-state.json); earn it where the action lands`,
  };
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
 * Read the exit signal from a finished tool call: true / false / null.
 * Positive signals: numeric exit code, `[exit code: N]` marker, explicit
 * metadata.error/isError, or a runner FAILURE signature (audit-run-blockers
 * #2). Pass is never inferred from text; no signal = null = record NOTHING.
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
  if (output?.isError === true) return false;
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

  // Harness-attested completion: Claude PostToolUse fires only on success
  // (failed Bash routes to PostToolUseFailure), so firing is a positive
  // exit-0 signal — ranked LAST so explicit failure markers above still win.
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
 *               evidence. Measured on a real adopter (Claude Code):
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
 * The exit-attribution contract lives in scripts/test-runners.mjs (item 12;
 * K2) so the canonical hook and the generated adapters read one rule. A shell
 * reports the final statement's status, so:
 *   `cd repo && npx vitest run x`        -> attributable
 *   `npx vitest run x && git commit`     -> attributable (exit 0 requires both)
 *   `npx vitest run x; echo done`        -> NOT attributable (echo reports)
 *   `npx vitest run x | tee log`         -> NOT attributable (tee reports)
 *   `npx vitest run x || true`           -> NOT attributable (masked)
 *   `npx vitest run x &`                 -> NOT attributable (background)
 *
 * Light decoration that preserves the test's status (env/wrappers, redirects,
 * trailing `&&`) is accepted without forcing a rerun.
 */
export function recordedTestRun(command) {
  return testExitAttribution(command);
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
export function evidenceDirFor(dir, command) {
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
export function observeAfter(dir, input = {}, output = {}, opts = {}) {
  const name = String(input?.tool ?? '').toLowerCase();
  const command = typeof input?.args?.command === 'string' ? input.args.command : '';
  if (!SHELL_TOOLS.has(name) || !recordedTestRun(command)) return null;
  // Positive exit signal only; unknown records NOTHING (audit-run-blockers #2).
  const pass = passFromOutput(output);
  if (pass === null) return null;
  const target = evidenceDirFor(dir, command);
  if (target === null) return null;
  const binding = pass && opts?.binding && /^[a-f0-9]{64}$/.test(String(opts.binding.treeHash ?? ''))
    ? opts.binding : {};
  return writeState(target, { testPassFresh: pass, command, updatedAt: new Date().toISOString(), ...binding });
}
