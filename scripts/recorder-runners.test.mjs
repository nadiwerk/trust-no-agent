#!/usr/bin/env node
/**
 * Fail-first test for RECORDER RUNNER COVERAGE on the canonical path.
 *
 * WHY THIS EXISTS — measured on a real adopter (Claude Code,
 * plugin 0.1.50), 2026-10-26:
 *
 *   state file: {"command":"npm test 2>&1 | tail -15","updatedAt":"2026-10-23..."}
 *   the agent ran:  npx vitest run --config vitest.db-heavy.config.ts <file>   (green)
 *   then:           every `git commit` refused — "no fresh test evidence"
 *
 * The recorder only knew `*.test.mjs`, `npm test` and `bun test`. A vitest/jest/
 * pytest/cargo/go project could therefore never record evidence: the gate could
 * DENY but never OPEN — the wall this framework exists to prevent. Replaying a
 * real PostToolUse payload with `exitCode: 0` against the installed hook wrote
 * NOTHING, for all four response shapes.
 *
 * The three ADAPTERS already learned these runners (pi/omp/dsh, 2026-10-25); the
 * canonical path used by Claude Code and Codex had not. This pins it.
 *
 * Seam: observeAfter(dir, input, output) — the same seam gate-hook calls.
 * Zero dependencies. Run: node scripts/recorder-runners.test.mjs
 */
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, fileURLToPath as fu } from 'node:url';
import { observeAfter, readState } from './tna-gate.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const STATE_REL = join('.trust', 'tna-gate-state.json');

/** Run one PostToolUse-shaped call and report what the state file says. */
function record(command, response = { stdout: 'passed', exitCode: 0 }) {
  const dir = mkdtempSync(join(tmpdir(), 'tna-runners-'));
  const out = observeAfter(dir, { tool: 'PowerShell', args: { command } }, response);
  const state = existsSync(join(dir, STATE_REL)) ? JSON.parse(readFileSync(join(dir, STATE_REL), 'utf8')) : null;
  rmSync(dir, { recursive: true, force: true });
  return { out, state };
}

// ---- R1. The runners that real projects use must record evidence ----
{
  const RUNNERS = [
    ['npx vitest run src/x.test.ts', 'vitest (the adopter command)'],
    // A `cd X; test` chain is deliberately absent: after the roast-r1 F7
    // evidence-binding fix, a `;` separator means the runner executes whether
    // or not the cd succeeded — the execution dir is unprovable, and an
    // unprovable dir certifies NOTHING (records nowhere). The `&&` form is
    // pinned below as its own case.
    ['vitest run', 'bare vitest'],
    ['npx jest src/x.test.ts', 'jest'],
    ['jest --ci', 'bare jest'],
    ['pytest -q', 'pytest'],
    ['python -m pytest tests/', 'python -m pytest'],
    ['cargo test', 'cargo test'],
    ['go test ./...', 'go test'],
    ['npm test', 'npm test (already worked)'],
    ['npm run test:unit', 'npm run test:*'],
    ['pnpm test', 'pnpm test'],
    ['yarn test', 'yarn test'],
    ['node x.test.mjs', 'node *.test.mjs (already worked)'],
    ['node --test x.test.mjs', 'node --test *.test.mjs (measured live in scenario 15)'],
    ['bun test', 'bun test (already worked)'],
  ];
  for (const [command, label] of RUNNERS) {
    const { out, state } = record(command);
    // observeAfter returns the written state object (not `true`), or null.
    check(`R1 records evidence: ${label}`, state?.testPassFresh === true && out !== null,
      `out=${JSON.stringify(out)} state=${JSON.stringify(state)}`);
  }
  // A cd prefix followed by `&&` binds the evidence to the RESOLVED dir —
  // the dest must exist for the binding to be provable (roast r1 F7). The
  // evidence lands in `repo`, and the payload dir keeps nothing.
  {
    const dir = mkdtempSync(join(tmpdir(), 'tna-runners-'));
    mkdirSync(join(dir, 'repo'));
    const out = observeAfter(dir, { tool: 'PowerShell', args: { command: 'cd repo && npx vitest run src/x.test.ts' } }, { stdout: 'passed', exitCode: 0 });
    const destState = existsSync(join(dir, 'repo', STATE_REL)) ? JSON.parse(readFileSync(join(dir, 'repo', STATE_REL), 'utf8')) : null;
    check('R1 records evidence: vitest behind a cd prefix (binds to the resolved dir)',
      destState?.testPassFresh === true && out !== null && !existsSync(join(dir, STATE_REL)),
      `out=${JSON.stringify(out)} dest=${JSON.stringify(destState)}`);
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---- R2. A RED run must record false, not nothing and not true ----
{
  const { state } = record('npx vitest run src/x.test.ts', { stdout: 'FAIL 1', exitCode: 1 });
  check('R2 a red vitest run records testPassFresh=false', state?.testPassFresh === false, JSON.stringify(state));
}

// ---- R3. Non-test commands still record NOTHING (no false evidence) ----
{
  const NOT_TESTS = [
    'git status',
    'npm run build',
    'node deploy.mjs',
    'npx tsc --noEmit',
    'echo "npm test"',
    'cat vitest.config.ts',
    'npm install',
  ];
  for (const command of NOT_TESTS) {
    const { out, state } = record(command);
    check(`R3 records nothing: ${command}`, out === null && state === null,
      `out=${out} state=${JSON.stringify(state)}`);
  }
}

// ---- R4. A mention is not a run ----
{
  const { out } = record('git commit -m "run npx vitest run before this"');
  check('R4 a quoted mention records nothing', out === null, String(out));
}

// ---- R5. A compound line only counts when the TEST is last ----
// A shell reports the LAST command's status; anything after the test makes the
// exit code unattributable (the dsh round found this the hard way).
{
  const AFTER = record('npx vitest run; echo done');
  check('R5a a trailing non-test command records nothing', AFTER.out === null, String(AFTER.out));

  // A leading `cd repo &&` moves the evidence WITH the resolved dir (the
  // BB-thread shape): the dest exists so the binding is provable — evidence
  // lands in `repo`, never in the payload dir it was recorded under.
  {
    const dir = mkdtempSync(join(tmpdir(), 'tna-runners-'));
    mkdirSync(join(dir, 'repo'));
    const out = observeAfter(dir, { tool: 'PowerShell', args: { command: 'cd repo && npx vitest run src/x.test.ts' } }, { stdout: 'passed', exitCode: 0 });
    const destState = existsSync(join(dir, 'repo', STATE_REL)) ? JSON.parse(readFileSync(join(dir, 'repo', STATE_REL), 'utf8')) : null;
    check('R5b a leading cd still records evidence, bound to the resolved dir',
      destState?.testPassFresh === true && out !== null && !existsSync(join(dir, STATE_REL)),
      `dest=${JSON.stringify(destState)}`);
    rmSync(dir, { recursive: true, force: true });
  }

  // Exit attribution contract (item 12): a trailing `&&` command preserves
  // exit-0 attribution — the shell cannot reach the trailing command unless
  // the test itself succeeded. The old positional-purity rule rejected this
  // reasonable decoration and forced a rerun.
  const CHAIN = record('npx vitest run && git commit -m x');
  check('R5c a trailing && command still attributes exit 0 to the test',
    CHAIN.out !== null && CHAIN.state?.testPassFresh === true, `out=${JSON.stringify(CHAIN.out)} state=${JSON.stringify(CHAIN.state)}`);
}

// ---- R6. The adopter scenario end to end ----
// The report's exact command used a `;` separator. Under the roast-r1 F7
// evidence-binding contract that shape is honestly UNPROVABLE — the runner
// executes regardless of the cd's fate, so nothing is recorded anywhere
// (crediting either dir would be the laundering hole F7 closed). The `&&`
// form is the provable spelling: the resolved dest owns the evidence.
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-adopter-'));
  const project = join(dir, 'adopter-project');
  mkdirSync(project);
  const semicolon = `cd ${project}; npx vitest run --config vitest.db-heavy.config.ts src/test/db-heavy/import-replace-owner-only.test.ts`;
  observeAfter(dir, { tool: 'PowerShell', args: { command: semicolon } }, { stdout: 'Test Files 1 passed', exitCode: 0 });
  check('R6a a `cd X; test` chain records nothing (execution dir unprovable)',
    readState(dir).testPassFresh !== true && !existsSync(join(project, STATE_REL)),
    `dir=${JSON.stringify(readState(dir))}`);

  const anded = `cd ${project} && npx vitest run --config vitest.db-heavy.config.ts src/test/db-heavy/import-replace-owner-only.test.ts`;
  const out = observeAfter(dir, { tool: 'PowerShell', args: { command: anded } }, { stdout: 'Test Files 1 passed', exitCode: 0 });
  const destState = existsSync(join(project, STATE_REL)) ? JSON.parse(readFileSync(join(project, STATE_REL), 'utf8')) : null;
  check('R6b the `cd X && test` spelling writes fresh evidence to the resolved dir',
    destState?.testPassFresh === true && out !== null && !existsSync(join(dir, STATE_REL)),
    `dest=${JSON.stringify(destState)}`);
  check('R6c the state records the command that produced it', /vitest/.test(String(destState?.command)), String(destState?.command));
  rmSync(dir, { recursive: true, force: true });
}

// ---- R7. Non-JS ecosystems must record evidence (xwf-02) ----
// Measured gap 2026-12-04: receipt-enforcement's GATE_PROGRAMS lets receipts
// cite mvn/gradle/dotnet/ruby/rake/php/composer/mix/swift/dart/flutter gates,
// but the recorder knew none of them — a Java/.NET/Ruby/Elixir/PHP project
// could cite a gate in a receipt yet NEVER record evidence for it. Same wall
// shape as the 2026-10-26 vitest incident, one layer wider.
{
  const RUNNERS = [
    ['mvn test', 'maven'],
    ['./mvnw clean verify', 'maven wrapper (+ verify lifecycle runs tests)'],
    ['gradle test', 'gradle'],
    ['./gradlew check', 'gradle wrapper (check lifecycle)'],
    ['dotnet test', 'dotnet'],
    ['dotnet vstest out/x.dll', 'dotnet vstest'],
    ['rspec spec/', 'rspec'],
    ['rake test', 'rake test'],
    ['rake spec', 'rake spec'],
    ['ruby -Itest test/foo_test.rb', 'ruby *_test.rb'],
    ['phpunit tests/', 'phpunit'],
    ['./vendor/bin/phpunit', 'vendor phpunit'],
    ['php artisan test', 'laravel artisan test'],
    ['composer test', 'composer test'],
    ['mix test', 'elixir mix test'],
    ['swift test', 'swift test'],
    ['dart test', 'dart test'],
    ['flutter test', 'flutter test'],
    ['ctest --output-on-failure', 'ctest'],
    ['make test', 'make test'],
    ['make check', 'make check'],
    ['uv run pytest', 'uv run pytest'],
    ['poetry run pytest', 'poetry run pytest'],
    ['pipenv run pytest -q', 'pipenv run pytest'],
    ['nx test myapp', 'nx test'],
    ['turbo run test', 'turbo run test'],
    ['npx nx affected:test', 'nx affected:test behind npx'],
    ['tsx x.test.ts', 'tsx test file'],
    ['python3 -m pytest tests/', 'python3 -m pytest'],
  ];
  for (const [command, label] of RUNNERS) {
    const { out, state } = record(command);
    check(`R7 records evidence: ${label}`, state?.testPassFresh === true && out !== null,
      `out=${JSON.stringify(out)} state=${JSON.stringify(state)}`);
  }
}

// ---- R8. Non-test invocations of the same ecosystems record NOTHING ----
// False-positive evidence is a security hole (it certifies a run that never
// tested anything); conservative shapes are deliberate.
{
  const NOT_TESTS = [
    'mvn package',
    'mvn -DskipTests package',
    'gradle build',
    'dotnet build',
    'dotnet run --project app',
    'mix compile',
    'make build',
    'composer install',
    'php artisan serve',
    'cargo build',
    'swift build',
    'dart compile exe bin/main.dart',
    'ruby app.rb',
    'nx build myapp',
    'turbo run build',
    // Skip-laundering: the test word is present but the flag nullifies the
    // test phase — recording either would certify a run that tested nothing.
    // (Vacuously green pre-xwf-02 because the families were unrecognized;
    // pinned here so the guard cannot regress.)
    'mvn -DskipTests test',
    'mvn test -Dmaven.test.skip',
    'gradle test -x test',
  ];
  for (const command of NOT_TESTS) {
    const { out, state } = record(command);
    check(`R8 records nothing: ${command}`, out === null && state === null,
      `out=${out} state=${JSON.stringify(state)}`);
  }
}

// ---- R9. Exit-attribution contract (item 12; K2) ----
// "Light decoration" never changes whose exit status the shell reports:
// env/wrapper prefixes, redirections, and trailing `&&` commands are
// attributable; trailing `;`, pipelines, `||`, background, and skip flags
// mask the runner's status and certify NOTHING. A run with no exit signal is
// never recorded, and a red run is never recorded green.
{
  const LIGHT_GREEN = [
    ['CI=1 npx vitest run', 'env prefix'],
    ['npx vitest run > out.log', 'stdout redirect'],
    ['npx vitest run 2>&1', 'stderr redirect'],
    ['timeout 30 npx vitest run', 'timeout wrapper'],
    ['npx vitest run && echo done', 'trailing &&'],
  ];
  for (const [command, label] of LIGHT_GREEN) {
    const { out, state } = record(command, { stdout: 'passed', exitCode: 0 });
    check(`R9a records green with light decoration: ${label}`,
      out !== null && state?.testPassFresh === true,
      `out=${JSON.stringify(out)} state=${JSON.stringify(state)}`);
  }

  for (const [command, label] of [
    ['npx vitest run > out.log', 'redirected'],
    ['npx vitest run && echo done', 'chained'],
  ]) {
    const { state } = record(command, { stdout: 'FAIL 1', exitCode: 1 });
    check(`R9b a red decorated run never records green: ${label}`,
      state?.testPassFresh === false, JSON.stringify(state));
  }

  {
    const { out, state } = record('npx vitest run > out.log', { stdout: 'passed' });
    check('R9c a decorated run with no exit signal records NOTHING',
      out === null && state === null, `out=${JSON.stringify(out)} state=${JSON.stringify(state)}`);
  }

  const MANIPULATED = [
    ['npx vitest run; echo done', 'semicolon decoration masks status'],
    ['npx vitest run || true', '|| masks failure'],
    ['npx vitest run | tee out.log', 'pipe reports tee status'],
    ['npx vitest run &', 'background returns immediately'],
    ['npx vitest run; exit 0', 'forced exit 0'],
    ['mvn -DskipTests test && echo done', 'skip laundering'],
  ];
  for (const [command, label] of MANIPULATED) {
    const { out, state } = record(command, { stdout: 'passed', exitCode: 0 });
    check(`R9d manipulated run is rejected: ${label}`,
      out === null && state === null, `out=${JSON.stringify(out)} state=${JSON.stringify(state)}`);
  }
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exitCode = failures === 0 ? 0 : 1;
