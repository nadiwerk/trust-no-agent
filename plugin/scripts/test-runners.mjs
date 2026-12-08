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
 * Programs that may head a citable gate command — the recorder runners plus
 * the build/toolchain entry points a project gate legitimately uses (build,
 * lint, typecheck gates are citable even though they are not test evidence).
 * Kept as the pipe-separated alternation receipt-enforcement expects.
 */
export const RUNNER_PROGRAMS =
  'npm|npx|pnpm|yarn|bun|bunx|node|deno|tsx|vitest|jest|pytest|python|python3|py|uv|poetry|pipenv|go|cargo|make|ctest|mvn|mvnw|gradlew|gradle|dotnet|ruby|rake|rspec|php|composer|phpunit|mix|swift|dart|flutter|nx|turbo';
