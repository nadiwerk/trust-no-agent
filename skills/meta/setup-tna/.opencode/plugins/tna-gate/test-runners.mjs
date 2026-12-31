/**
 * Single source of truth for TEST-RUNNER shapes (xwf-02, 2026-12-04).
 *
 * Two consumers, one table — they cannot drift apart because there is nothing
 * to drift:
 *
 *   scripts/tna-gate.mjs            — TEST_RUN: which shell invocations record
 *                                     fresh test evidence (the recorder).
 *   scripts/receipt-enforcement.mjs — RUNNER_PROGRAMS: which programs may head
 *                                     a gate command cited as evidence in a
 *                                     receipt (the citation allowlist).
 *
 * The measured cost of the drift (2026-12-04 audit): receipts could cite
 * mvn/gradle/dotnet/ruby/rake/php/composer/mix/swift/dart/flutter gates while
 * the recorder knew none of them — those projects could never open the gate.
 *
 * Shape discipline: false-positive recording is a security hole (it certifies
 * a run that never tested anything), false-negative is friction. Shapes are
 * therefore conservative: a test-ish word must appear as a whole word or a
 * lifecycle position, never as a substring.
 *
 * Skip-laundering guards live here too: `mvn -DskipTests test` and
 * `gradle test -x test` RUN no tests — the evidence would be counterfeit.
 */
// Skip/exclude flags that nullify the test phase even when a test word is
// present. `-DskipTests=false` does NOT match (it means the opposite).
export const TEST_SKIP_LAUNDER =
  /(?:^|\s)-DskipTests(?:\s|$|=true)|-Dmaven\.test\.skip(?:\s|$|=true)|(?:^|\s)-x\s+test\b/;

const PARTS = [
  // runtime + test-file: node/bun/deno/tsx x.test.(mjs|js|ts|cjs|mts)
  String.raw`^\s*(node|bun|deno|tsx)\s+(?:--test\s+)?[^\s]*\.test\.(mjs|js|ts|cjs|mts)(\s|$)`,
  // package-manager test scripts: npm/pnpm/yarn [run] test[:<script>]
  String.raw`^\s*(npm|pnpm|yarn)\s+(run\s+)?test(:[\w.:-]+)?(\s|$)`,
  // js test runners, bare or behind npx/pnpm/yarn/bunx
  String.raw`^\s*(npx\s+|pnpm\s+|yarn\s+|bunx\s+)?(vitest|jest)(\s|$)`,
  // pytest — bare, behind python(3)/py -m, or behind uv/poetry/pipenv run
  String.raw`^\s*((python3?|py)\s+-m\s+|(uv|poetry|pipenv)\s+run\s+)?pytest(\s|$)`,
  // rust / go
  String.raw`^\s*cargo\s+(test|nextest(\s+run)?)(\s|$)`,
  String.raw`^\s*go\s+test(\s|$)`,
  // bun/deno subcommand form
  String.raw`^\s*(bun|deno)\s+test(\s|$)`,
  // maven / gradle — a test-ish lifecycle as a whole word after the program
  // (verify/check run the test phase in both build systems)
  String.raw`^\s*(\.\/)?(mvn|mvnw|gradle|gradlew)\s+([^\s]+\s+)*(test|verify|check|integration-test)(?::[^\s]*)?(\s|$)`,
  // .net
  String.raw`^\s*dotnet\s+(test|vstest)(\s|$)`,
  // ruby ecosystem
  String.raw`^\s*rspec(\s|$)`,
  String.raw`^\s*rake\s+(test|spec)(:[\w:]+)?(\s|$)`,
  String.raw`^\s*ruby\s+(-I\s*[^\s]+\s+)*\S+(_test|_spec)\.rb(\s|$)`,
  // php ecosystem
  String.raw`^\s*(\.\/)?(vendor\/bin\/)?phpunit(\s|$)`,
  String.raw`^\s*php\s+artisan\s+test(\s|$)`,
  String.raw`^\s*composer\s+(run\s+)?test(\s|$)`,
  // elixir
  String.raw`^\s*mix\s+(test|spec)(\s|$)`,
  // swift / dart / flutter
  String.raw`^\s*swift\s+test(\s|$)`,
  String.raw`^\s*(dart|flutter)\s+test(\s|$)`,
  // c/c++ + make
  String.raw`^\s*ctest(\s|$)`,
  String.raw`^\s*make\s+(test|check)(\s|$)`,
  // nx / turbo monorepo wrappers — a test task must appear as a word or a
  // `:test`-suffixed target (nx affected:test, turbo run test, nx test myapp)
  String.raw`^\s*(npx\s+|pnpm\s+|yarn\s+)?(nx|turbo)\s+([^\s]+\s+)*(run\s+)?test(:[\w*-]*)?(\s|$)`,
  String.raw`^\s*(npx\s+|pnpm\s+|yarn\s+)?(nx|turbo)\s+([^\s]+\s+)*[^\s]+:test(:[\w*-]*)?(\s|$)`,
];

export const TEST_RUN = new RegExp(PARTS.map((p) => `(?:${p})`).join('|'));

/**
 * Quote-aware shell segmentation for exit attribution (item 12; K2).
 * Separators are remembered on the segment that follows them. A single `&`
 * outside redirections (`2>&1`, `&>file`) marks a background command, which
 * never attributes its exit status to the test.
 */
function splitAttribution(text) {
  const parts = [];
  let buf = '';
  let quote = null;
  let nextSep = '';
  const push = () => {
    const t = buf.trim();
    buf = '';
    if (t) parts.push({ sep: nextSep, text: t });
    nextSep = '';
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\' && quote === '"' && i + 1 < text.length) {
        buf += c + text[++i];
        continue;
      }
      if (c === quote) quote = null;
      buf += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      buf += c;
    } else if (c === ';') {
      push();
      nextSep = ';';
    } else if (c === '&' && text[i + 1] === '&') {
      push();
      nextSep = '&&';
      i++;
    } else if (c === '|' && text[i + 1] === '|') {
      push();
      nextSep = '||';
      i++;
    } else if (c === '|') {
      push();
      nextSep = '|';
    } else if (c === '&' && text[i - 1] !== '>' && text[i + 1] !== '>') {
      push();
      nextSep = '&';
    } else {
      buf += c;
    }
  }
  const tail = buf.trim();
  if (tail) parts.push({ sep: nextSep, text: tail });
  else if (nextSep === '&') parts.push({ sep: '&', text: '' });
  return parts;
}

const ASSIGNMENT_PREFIX = /^[A-Za-z_][A-Za-z0-9_]*=(?:"(?:[^"\\]|\\.)*"|'[^']*'|[^\s]+)\s+/;

/**
 * Strip only prefixes that preserve the wrapped command's exit status and do
 * not change what command is invoked. `command -v` is deliberately NOT
 * stripped: it prints a path instead of running the test.
 */
function stripAttributionPrefix(raw) {
  let t = String(raw ?? '').trim();
  for (let guard = 0; guard < 16; guard++) {
    const assign = ASSIGNMENT_PREFIX.exec(t);
    if (assign) { t = t.slice(assign[0].length); continue; }
    const word = /^(env|time|command|nice|nohup|timeout)\b/.exec(t)?.[1];
    if (!word) break;
    t = t.slice(word.length).replace(/^\s+/, '');
    if (word === 'timeout') {
      for (;;) {
        if (/^--(?:preserve-status|foreground)\b\s*/.test(t)) {
          t = t.replace(/^--(?:preserve-status|foreground)\b\s*/, '');
          continue;
        }
        if (/^-[ks]\s+\S+\s*/.test(t)) {
          t = t.replace(/^-[ks]\s+\S+\s*/, '');
          continue;
        }
        if (/^--(?:signal|kill-after)=\S+\s*/.test(t)) {
          t = t.replace(/^--(?:signal|kill-after)=\S+\s*/, '');
          continue;
        }
        break;
      }
      const duration = /^\d+(?:\.\d+)?[smhd]?\s+/.exec(t);
      if (duration) t = t.slice(duration[0].length);
      continue;
    }
    if (word === 'env') {
      for (;;) {
        if (/^-u\s+\S+\s*/.test(t)) { t = t.replace(/^-u\s+\S+\s*/, ''); continue; }
        if (/^--unset=\S+\s*/.test(t)) { t = t.replace(/^--unset=\S+\s*/, ''); continue; }
        if (/^-[i0]+\s*/.test(t)) { t = t.replace(/^-[i0]+\s*/, ''); continue; }
        if (/^--\s*/.test(t)) { t = t.replace(/^--\s*/, ''); continue; }
        const am = ASSIGNMENT_PREFIX.exec(t);
        if (am) { t = t.slice(am[0].length); continue; }
        break;
      }
      continue;
    }
    if (word === 'nice') {
      t = t.replace(/^(?:-n\s*-?\d+|--adjustment=-?\d+|-\d+)\s*/, '');
      continue;
    }
    if (word === 'time' || word === 'command') {
      t = t.replace(/^-p\s*/, '');
      continue;
    }
    // nohup takes no options and preserves the child's exit status.
  }
  return t;
}

/**
 * Exit-attribution contract (item 12; K2).
 *
 * Returns true only when the shell's exit status for `command` belongs to a
 * test-runner invocation:
 *   - the test is in the final statement (a `;`-separated earlier test is
 *     superseded by the last statement's exit status);
 *   - every `&&` link preserves exit attribution (exit 0 means each link
 *     including the test succeeded);
 *   - the test is the last pipeline segment (an earlier segment's failure is
 *     masked by the pipeline's last command);
 *   - `||`, background `&`, command substitution, newlines, or a skip flag
 *     nullify attribution — return false.
 *
 * Light decoration that preserves status is accepted: env assignments,
 * env/time/command/nice/nohup/timeout wrappers, redirections, and trailing
 * `&&` commands. A trailing `;` command remains unattributable because the
 * shell reports that command's status, not the test's.
 */
export function testExitAttribution(command) {
  const text = String(command ?? '').trim();
  if (text === '') return false;
  if (/\$\(|`|\r|\n/.test(text)) return false;
  const parts = splitAttribution(text);
  if (parts.length === 0) return false;
  if (parts.some((p) => p.sep === '&')) return false;

  let statementStart = 0;
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].sep === ';') statementStart = i;
  }
  const statement = parts.slice(statementStart);
  if (statement.some((p) => p.sep === '||')) return false;

  const groups = [];
  let current = [];
  for (const part of statement) {
    if (part.sep === '&&' && current.length) {
      groups.push(current);
      current = [];
    }
    if (part.text) current.push(part);
  }
  if (current.length) groups.push(current);

  let attributed = false;
  for (const group of groups) {
    for (let i = 0; i < group.length; i++) {
      const normalized = stripAttributionPrefix(group[i].text);
      const isRunner = TEST_RUN.test(normalized);
      if (i < group.length - 1) {
        // A runner earlier in a pipeline has its status masked by the last
        // segment: the pipeline's exit code cannot certify the test.
        if (isRunner) return false;
        continue;
      }
      if (isRunner) {
        if (TEST_SKIP_LAUNDER.test(normalized)) return false;
        attributed = true;
      }
    }
  }
  return attributed;
}

/**
 * Does the command invoke a test runner anywhere? Used only to admit a
 * PostToolUse payload to the recorder and to decide whether the purity
 * advisory is relevant — never as evidence by itself.
 */
export function commandInvokesTestRunner(command) {
  const text = String(command ?? '').trim();
  if (text === '') return false;
  return splitAttribution(text).some((part) => part.text && TEST_RUN.test(stripAttributionPrefix(part.text)));
}

/** Decode output-trim's PreToolUse wrapper so PostToolUse sees the real command. */
export function unwrapOutputTrimCommand(command) {
  const text = String(command ?? '').trim();
  const hit = /output-trim\.mjs["']?\s+--wrap\b/.exec(text);
  if (!hit) return text;
  const tail = text.slice(hit.index + hit[0].length);
  const m = /(?:^|\s)--b64\s+([A-Za-z0-9+/=_-]+)/.exec(tail);
  if (m) try { const d = Buffer.from(m[1], 'base64').toString('utf8').trim(); if (d) return d; } catch {}
  const dash = /(?:^|\s)--\s+([\s\S]+)$/.exec(tail);
  return dash ? dash[1].trim() : text;
}

/**
 * Programs that may head a citable gate command — the recorder runners plus
 * the build/toolchain entry points a project gate legitimately uses (build,
 * lint, typecheck gates are citable even though they are not test evidence).
 * Kept as the pipe-separated alternation receipt-enforcement expects.
 */
export const RUNNER_PROGRAMS =
  'npm|npx|pnpm|yarn|bun|bunx|node|deno|tsx|vitest|jest|pytest|python|python3|py|uv|poetry|pipenv|go|cargo|make|ctest|mvn|mvnw|gradlew|gradle|dotnet|ruby|rake|rspec|php|composer|phpunit|mix|swift|dart|flutter|nx|turbo';
