#!/usr/bin/env node
/**
 * A structural guard for .github/workflows/ci.yml — the artifact that went DARK
 * for two releases without any local gate noticing.
 *
 * The defect this exists to end (2026-09-30, ledger: "CI was dark for two
 * releases"): the step added in v0.1.25 carried TWO `run:` keys in one step
 * item. Two keys of the same name on one mapping node is invalid YAML, so GitHub
 * never BUILT the job — every run for v0.1.25 and v0.1.26 failed at 0s with
 * "failed because of a workflow file issue", and `gh run --log-failed` answered
 * "log not found" because no job existed to log. Meanwhile the pre-commit hook
 * ran 12 suites green, so every claim about "gates EXIT 0" was true about the
 * local proxy and misleading about the artifact the owner reads (the CI email).
 *
 * The lesson recorded in the ledger is not "be careful with YAML": it is that a
 * green local gate says nothing about a remote check that never started, and a
 * 0-second failure is the signature worth recognizing. So this guard checks the
 * workflow FILE where the damage is done, and it checks it structurally — with
 * no YAML dependency — so the pre-commit hook can run it on any machine.
 *
 * What is structurally true of a workflow GitHub can build, and checkable:
 *
 *   1. The file parses as YAML when a parser is genuinely reachable (M1) —
 *      probed by loading the module, not by asking whether the specifier
 *      resolves: `require('yaml')` resolves in some sandboxes where the module
 *      cannot be loaded, which would let M1 claim a verdict it never computed.
 *      A duplicated mapping key and tab indentation — the incident's shapes —
 *      are caught by the structural walk in either case.
 *   2. Structurally, in the step blocks: no step item repeats a key (M2), every
 *      step item has exactly one of `run:`/`uses:` (M3), and `jobs:` exists with
 *      at least one job that has at least one step (M4) — a workflow with no
 *      buildable job reports "success" while testing nothing.
 *   3. Every `run:` in this repo names a script that EXISTS (M5). A workflow
 *      whose step calls a renamed or deleted script fails remotely for a reason
 *      no local suite can see.
 *   4. No line is indented with a TAB (M6). YAML forbids tabs as indentation, so
 *      such a file is not parseable and GitHub does not build the job — the same
 *      class as the duplicated key, and the one member of that class the step
 *      walk cannot fail on by construction: a tab-indented step line still READS
 *      as a step line, so the shape has to be named explicitly. A tab inside a
 *      value is legal and is not reported.
 *
 * The structural walk deliberately stands alone rather than delegating to a
 * parser: a corrupt shape must be caught on a machine where no YAML package is
 * installed (this repo ships none, and the pre-commit hook runs everywhere).
 * M1 is the extra opinion when a parser is truly present; M5 resolves its
 * `run:` targets by path, with no parsing at all.
 *
 * Exit 0 = buildable shape; exit 1 = a workflow file that cannot run.
 *
 * Usage: node scripts/ci-guard.mjs [path]   (default: every file in .github/workflows/)
 */
import { readFileSync, existsSync, readdirSync, lstatSync } from 'node:fs';
import { join, dirname, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Infer the workflow target from the file name. Only ci.yml is the CI target. */
export function workflowTarget(filePath) {
  const name = basename(filePath);
  if (name === 'ci.yml' || name === 'ci.yaml') return 'ci';
  if (name === 'release.yml' || name === 'release.yaml') return 'release';
  if (name === 'deploy-pages.yml' || name === 'deploy-pages.yaml') return 'pages';
  return 'other';
}

const PYYAML_SCRIPT = `
import json, sys
try:
    import yaml
except Exception as exc:
    sys.stdout.write(json.dumps({"reachable": False, "error": str(exc)}))
    sys.exit(0)
text = sys.stdin.read()
try:
    data = yaml.safe_load(text)
    sys.stdout.write(json.dumps({"reachable": True, "ok": True, "data": data}, default=str))
except Exception as exc:
    msg = " | ".join(line.strip() for line in str(exc).strip().splitlines()[:4])
    sys.stdout.write(json.dumps({"reachable": True, "ok": False, "error": msg}))
`;

/**
 * Parse YAML with a real parser: first reachable Node module (`yaml`/`js-yaml`),
 * then python3 PyYAML. A parse exception from a loaded parser is a verdict
 * (`valid:false`), never a reason to silently try the next parser.
 */
async function tryParseYaml(text) {
  try {
    const { createRequire } = await import('node:module');
    const req = createRequire(import.meta.url);
    for (const name of ['yaml', 'js-yaml']) {
      let mod;
      try {
        mod = req(name);
      } catch {
        continue;
      }
      if (typeof mod.parse !== 'function') continue;
      try {
        const parsed = mod.parse(text);
        return { parser: name, parsed, valid: parsed != null && typeof parsed === 'object' };
      } catch (error) {
        return { parser: name, parsed: null, valid: false, error: String(error?.message ?? error) };
      }
    }
  } catch {
    /* no module system here — try the next parser */
  }
  const probe = spawnSync('python3', ['-c', PYYAML_SCRIPT], {
    input: text,
    encoding: 'utf8',
    timeout: 15000,
  });
  if (!probe.error && typeof probe.stdout === 'string' && probe.stdout.trim()) {
    try {
      const out = JSON.parse(probe.stdout);
      if (out.reachable) {
        if (out.ok) {
          const parsed = out.data;
          return { parser: 'pyyaml', parsed, valid: parsed != null && typeof parsed === 'object' };
        }
        return { parser: 'pyyaml', parsed: null, valid: false, error: out.error || 'parse failed' };
      }
    } catch {
      /* malformed probe output — treat as unreachable */
    }
  }
  return { parser: 'no YAML parser reachable', parsed: null, valid: null };
}

/** Parse `run: <script>` / `- run: <script>` commands into script paths to check. */
function scriptsRunIn(command) {
  // Only `node scripts/x.mjs` invocations are resolvable here; anything else is
  // treated as opaque (shell pipelines, `git clone …`, heredocs).
  const out = [];
  for (const m of command.matchAll(/\bnode\s+([^\s;&|]+\.mjs)/g)) out.push(m[1]);
  return out;
}

/** Strip a shell comment from one command line, respecting simple quotes. */
function stripShellComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"') quote = c;
    else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
  }
  return line;
}

/** Extract only executed `run:` bodies from a parsed workflow (or line fallback). */
function extractExecutedRuns(text, parsed) {
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.jobs && typeof parsed.jobs === 'object') {
    const runs = [];
    for (const job of Object.values(parsed.jobs)) {
      const steps = Array.isArray(job?.steps) ? job.steps : [];
      for (const step of steps) {
        if (typeof step?.run === 'string') runs.push(step.run);
      }
    }
    return runs;
  }
  const lines = String(text).split(/\r?\n/);
  const runs = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*#/.test(line)) continue;
    if (/^\s*$/.test(line)) continue;
    if (/^\s*-\s*#/.test(line)) continue;
    const m = /^(\s*)(?:-\s*)?run:\s*(.*)$/.exec(line);
    if (!m) continue;
    const rest = m[2].trim();
    const indent = line.length - line.trimStart().length;
    if (/^[|>][+-]?\d*\s*$/.test(rest)) {
      const body = [];
      for (let j = i + 1; j < lines.length; j++) {
        const l = lines[j];
        if (!l.trim()) {
          body.push('');
          continue;
        }
        const lind = l.length - l.trimStart().length;
        if (lind <= indent) break;
        body.push(l);
      }
      runs.push(body.join('\n'));
    } else if (rest) {
      runs.push(rest);
    }
  }
  return runs;
}

/** Suite files actually invoked by node in a run body. Comments/echo don't count. */
function executedTestSuites(runBody) {
  const active = String(runBody)
    .split(/\r?\n/)
    .map(stripShellComment)
    .filter((line) => line.trim())
    .join('\n');
  const out = [];
  for (const m of active.matchAll(/\bnode\s+(?:(?:--?[\w-]+(?:=\S+)?)\s+)*['"]?scripts\/([\w.-]+\.test\.mjs)/g)) {
    out.push(m[1]);
  }
  return out;
}

/**
 * @param {string} text workflow file contents
 * @param {{resolveScript?: (p: string) => string | null, target?: string, root?: string}} [opts]
 *   resolver for M5, target ('ci' gets M7/M8; release/pages don't), root for M8 discovery
 * @returns {{valid: boolean|null, errors: string[], stats: {jobs: number, steps: {job: string, name: string}[], scriptRefs: string[], parser: string}}}
 */
export async function checkWorkflow(text, opts = {}) {
  const errors = [];
  const lines = text.split(/\r?\n/);
  const target = opts.target ?? 'ci';
  const repoRoot = opts.root ?? ROOT;
  const resolveScript = opts.resolveScript ?? ((p) => (existsSync(resolve(repoRoot, p)) ? null : p));

  // ---- M1: a real YAML parser validates the file ----
  // One reachable parser is MEASURED against the file, not trusted by name.
  // A parse exception is a verdict, not a reason to fall back silently. Only
  // when no parser is reachable at all does the structural walk stand alone.
  let valid = null;
  let parserNote = 'no YAML parser reachable';
  let parsedYaml = null;
  // Shapes that make the file unparseable on their own, caught without a parser.
  // Declared before the parser probe: M6 (below, and the duplicate-key walk)
  // both write it, and a `let` read before its declaration is a TDZ crash, not a
  // default (this cost one RED run, 2026-09-30).
  let unparseableShape = false;
  const parsedInfo = await tryParseYaml(text);
  parserNote = parsedInfo.parser;
  parsedYaml = parsedInfo.parsed;
  if (parsedInfo.valid !== null) valid = parsedInfo.valid;
  if (parsedInfo.error) {
    unparseableShape = true;
    errors.push(`YAML parse error (${parsedInfo.parser}): ${parsedInfo.error}`);
  }

  // ---- M6: YAML forbids tabs as indentation ----
  // This is the shape the walk below cannot catch by construction: a line
  // indented with a tab (or with spaces followed by a tab) still PARSES as a
  // mapping key for a reader that trims, so every other check here stays quiet
  // while YAML rejects the file and GitHub refuses to build the job. Named
  // explicitly because a check that never examines a shape cannot fail on it.
  // A tab inside a value is legal, so only indentation counts: the tab must
  // appear before the line's first non-space character.
  for (let i = 0; i < lines.length; i++) {
    const lead = lines[i].match(/^[ \t]*/)[0];
    if (lead.includes('\t')) {
      unparseableShape = true;
      errors.push(
        `line ${i + 1} is indented with a TAB — YAML forbids tabs as indentation, so GitHub will not build the job (same class as the duplicated \`run:\` key: no job log exists to read)`,
      );
    }
  }

  // ---- M2/M3: hand-rolled step-block walk, parser-free ----
  // A step item is a `- key:` line inside a `steps:` block whose indentation is
  // deeper than the `steps:` key. Keys of that item are the block's own-role
  // lines indented one level deeper than the dash.
  const jobs = [];
  const stepItems = []; // { job, name, keys: [{key, line}], indent }
  let structuralDuplicate = false;
  let currentJob = null;
  let inSteps = false;
  let stepsIndent = -1;
  let jobsIndent = -1;
  let currentItem = null;
  // `steps: []` — a job whose step list is explicitly empty. The block walk has
  // no lines to read, so the shape is recorded here and judged below.
  const emptyStepJobs = new Set();
  let sawJobsKey = false;

  const flushItem = () => {
    if (currentItem) stepItems.push(currentItem);
    currentItem = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNo = i + 1;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;

    // Job headings sit directly under `jobs:` (two-space indent, no dash). Two
    // guards keep the trigger narrow, because the first version matched `push:`
    // and `pull_request:` under the `on:` trigger and invented two jobs:
    //   (a) nothing is a job heading before the `jobs:` key appears;
    //   (b) the indentation baseline comes from THAT key's own column, so an
    //       `on:` body indented two spaces can never be read as jobs.
    // (2026-09-30, the guard's own bug hunt — twice: the earlier version also
    // gave every step `job: undefined` by letting the step walk at indent 2 eat
    // the heading line.)
    if (/^jobs:\s*$/.test(trimmed)) {
      sawJobsKey = true;
      jobsIndent = indent;
      inSteps = false;
      flushItem();
      continue;
    }
    const atJobsIndent = sawJobsKey && jobsIndent !== -1 && indent === jobsIndent + 2;

    if (atJobsIndent && /^([A-Za-z0-9_-]+):\s*$/.test(trimmed)) {
      flushItem();
      inSteps = false;
      currentJob = trimmed.slice(0, -1);
      jobs.push(currentJob);
      continue;
    }

    // `steps:` with a value on the same line (`steps: []`) — an explicit empty
    // step list. Still enters the block so the job counts as having one.
    const stepsInline = /^steps:\s*(\S.*)$/.exec(trimmed);
    if (stepsInline) {
      inSteps = true;
      stepsIndent = indent;
      flushItem();
      if (/^\[\s*\]$/.test(stepsInline[1].trim())) emptyStepJobs.add(currentJob);
      continue;
    }

    if (/^steps:\s*$/.test(trimmed)) {
      inSteps = true;
      stepsIndent = indent;
      flushItem();
      continue;
    }
    // any key at or above the steps indent that is not a step line ends the block
    if (inSteps && indent <= stepsIndent) {
      inSteps = false;
      flushItem();
    }

    if (!inSteps) continue;

    const itemStart = /^-\s*(.*)$/.exec(trimmed);
    if (itemStart && indent === stepsIndent + 2) {
      flushItem();
      currentItem = { job: currentJob, name: '', keys: [], indent: indent + 2, line: lineNo };
      const rest = itemStart[1].trim();
      const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(rest);
      if (kv) {
        currentItem.keys.push({ key: kv[1], line: lineNo });
        if (kv[1] === 'name') currentItem.name = kv[2].trim().replace(/^["']|["']$/g, '');
      } else if (rest && !rest.startsWith('#')) {
        currentItem.name = rest;
      }
      continue;
    }
    if (!currentItem) continue;
    // a continuation/heredoc body line may be deeper than the item keys
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(trimmed);
    if (kv && indent === currentItem.indent) {
      currentItem.keys.push({ key: kv[1], line: lineNo });
      if (kv[1] === 'name' && !currentItem.name) currentItem.name = kv[2].trim().replace(/^["']|["']$/g, '');
    }
  }
  flushItem();

  for (const item of stepItems) {
    const seen = new Map();
    for (const { key, line } of item.keys) {
      if (seen.has(key)) {
        structuralDuplicate = true;
        unparseableShape = true;
        errors.push(
          `duplicate key \`${key}:\` in the step at line ${line} (job \`${item.job}\`) — a duplicated key is invalid YAML and GitHub will not build the job at all (the 2026-09-30 incident, twice)`,
        );
      } else seen.set(key, line);
    }
    const hasRun = seen.has('run');
    const hasUses = seen.has('uses');
    if (!hasRun && !hasUses)
      errors.push(
        `step at line ${item.line} (job \`${item.job}\`) has neither \`run:\` nor \`uses:\` — a step that runs nothing`,
      );
    if (hasRun && hasUses)
      errors.push(
        `step at line ${item.line} (job \`${item.job}\`) has BOTH \`uses:\` and \`run:\` — GitHub's schema accepts only one`,
      );
  }

  if (!jobs.length) errors.push('no `jobs:` mapping found — a workflow with no job can never fail, so it reports success while testing nothing');
  for (const job of jobs) {
    if (!stepItems.some((s) => s.job === job) && !emptyStepJobs.has(job))
      errors.push(`job \`${job}\` has no steps — a job that runs nothing`);
  }
  for (const job of emptyStepJobs)
    errors.push(`job \`${job}\` has an empty \`steps: []\` list — a job that runs nothing (and cannot fail anything)`);

  // ---- M5: every `node scripts/…` a step invokes must exist ----
  const scriptRefs = [];
  for (const item of stepItems) {
    const runLine = item.keys.find((k) => k.key === 'run');
    if (!runLine) continue;
    // A step's `run:` may be a block scalar; walk forward to the next step key.
    const start = runLine.line;
    const body = [lines[start - 1].replace(/^\s*[-\s]*run:\s*/, '')];
    for (let i = start; i < lines.length; i++) {
      const l = lines[i];
      if (!l.trim()) break;
      const ind = l.length - l.trimStart().length;
      if (ind < item.indent + 2) break;
      body.push(l);
    }
    for (const ref of scriptsRunIn(body.join('\n'))) {
      scriptRefs.push(ref);
      const missing = resolveScript(ref);
      if (missing)
        errors.push(`step at line ${start} (job \`${item.job}\`) runs \`${missing}\`, which does not exist — the remote job would fail for a reason no local suite sees`);
    }
  }

  // ---- M7: boundary-gate suites must run in CI (full-enforcement 04/AC6) ----
  // A CI that silently drops a gate suite stays green while the boundary it
  // enforced goes unwatched — the v0.1.25/26 darkness in a new shape (there
  // the job never built; here the job builds but checks nothing). Each ref
  // below is a suite whose absence must fail the file, by name. CI-target only:
  // release/deploy workflows are not responsible for the CI gate list.
  if (target === 'ci') {
    for (const ref of [
      'scripts/eval.mjs',
      'scripts/action-gate.test.mjs',
      'scripts/tna-gate.test.mjs',
      'scripts/tna-gate-v2.test.mjs',
      'scripts/tna-store.test.mjs',
      'scripts/tna-portable.test.mjs',
      'scripts/gate-hook.test.mjs',
      'scripts/ledger-audit.test.mjs',
      'scripts/plugin.test.mjs',
      'scripts/eval-adapter.test.mjs',
      'scripts/autonomy-ladder.test.mjs',
      'scripts/stale-probe.test.mjs',
      'scripts/local-judge.test.mjs',
      'scripts/overlay-registry.test.mjs',
      'scripts/spec-scrub.test.mjs',
      'scripts/floor-composer.test.mjs',
      'scripts/onboarding.test.mjs',
      'scripts/receipt-enforcement.test.mjs',
    ]) {
      if (!scriptRefs.includes(ref))
        errors.push(
          `workflow never runs \`${ref}\` — a boundary gate missing from CI stays green while its boundary goes unwatched (same class as the 2026-09-30 darkness: the check that cannot fail is not a check)`,
        );
    }
  }

  // ---- M8: NO suite may be left out of CI (2026-11-03) ----
  // M7's list above was hardcoded to the SAME 18 suites ci.yml already ran, so it
  // could not notice the opposite problem — 19 of 48 `scripts/*.test.mjs` files
  // were never invoked by any job at all (measured: 29 refs in ci.yml, 48 suite
  // files on disk). A guard that lists what is already run pins the past; the
  // check has to be derived from the filesystem and the executed `run:` steps of
  // the workflows, so a NEW test file cannot be born unwired. Comments, step
  // names and echo/arguments do not count as wired.
  if (target === 'ci') {
    const scriptsDir = join(repoRoot, 'scripts');
    const suiteFiles = existsSync(scriptsDir)
      ? readdirSync(scriptsDir).filter((f) => f.endsWith('.test.mjs')).sort()
      : [];
    const wired = new Set();
    const walkYaml = async (dir) => {
      let names;
      try { names = readdirSync(dir); } catch { return; }
      for (const name of names) {
        const p = join(dir, name);
        let st;
        try { st = lstatSync(p); } catch { continue; }
        if (st.isDirectory()) { await walkYaml(p); continue; }
        if (!/\.ya?ml$/i.test(name)) continue;
        const text = readFileSync(p, 'utf8');
        const info = await tryParseYaml(text);
        const runs = extractExecutedRuns(text, info.parsed);
        for (const body of runs) for (const suite of executedTestSuites(body)) wired.add(suite);
      }
    };
    await walkYaml(join(repoRoot, '.github', 'workflows'));
    const unwired = suiteFiles.filter((f) => !wired.has(f));
    if (unwired.length)
      errors.push(
        `workflow never runs ${unwired.length} suite(s): ${unwired.join(', ')} — a test file no job invokes is not a test but a comment with a shebang (2026-11-03 audit: 19 of 48 were in that state)`,
      );
    if (suiteFiles.length < 40)
      errors.push(`only ${suiteFiles.length} suite file(s) found under scripts/ — the discovery is broken, so "all wired" would be a vacuous pass`);
  }

  // The parser's verdict was absent; the structural walk is the verdict. Any
  // shape a YAML reader would reject (a duplicated key, a step that runs
  // nothing, a job-less workflow) is reported as `valid: false` — never left at
  // `null` while errors exist, which is how a reader of this function gets told
  // "not checked" about a file that is known broken.
  if (valid === null && errors.length) valid = false;

  // A parser that loaded without throwing has already accepted the file; these
  // shapes can survive structural reading and still be unbuildable, so the walk
  // keeps its veto in that case too.
  return {
    valid: unparseableShape ? false : valid,
    errors,
    stats: { jobs: jobs.length, steps: stepItems.map((s) => ({ job: s.job, name: s.name })), scriptRefs, parser: parserNote },
  };
}

// ---- CLI ----
const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  let targets;
  if (process.argv[2]) {
    targets = [resolve(ROOT, process.argv[2])];
  } else {
    const dir = join(ROOT, '.github', 'workflows');
    targets = existsSync(dir)
      ? readdirSync(dir).filter((f) => /\.ya?ml$/i.test(f)).sort().map((f) => join(dir, f))
      : [];
  }
  if (!targets.length) {
    console.error(`FAIL: no workflow files found under ${join(ROOT, '.github', 'workflows')}`);
    process.exit(1);
  }
  let failed = 0;
  for (const file of targets) {
    if (!existsSync(file)) {
      console.error(`FAIL: ${file} does not exist`);
      failed++;
      continue;
    }
    const target = workflowTarget(file);
    const label = target === 'other' ? basename(file) : target;
    const { valid, errors, stats } = await checkWorkflow(readFileSync(file, 'utf8'), { target });
    if (errors.length) {
      for (const e of errors) console.error(`ERROR ${label}: ${e}`);
      console.error(
        `\nFAIL: ${basename(file)} — ${errors.length} workflow structural error(s) — ${stats.jobs} job(s), ${stats.steps.length} step(s)`,
      );
      failed++;
      continue;
    }
    if (valid === false) {
      console.error(`FAIL: ${basename(file)} is not valid YAML — GitHub would not build any job`);
      failed++;
      continue;
    }
    console.log(
      `OK: ${basename(file)} buildable (${stats.jobs} job(s), ${stats.steps.length} step(s), ${stats.scriptRefs.length} script reference(s) resolved; YAML: ${stats.parser})`,
    );
  }
  process.exit(failed ? 1 : 0);
}
