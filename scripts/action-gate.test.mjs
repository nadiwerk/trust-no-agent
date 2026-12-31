#!/usr/bin/env node
/**
 * Fail-first test for scripts/action-gate.mjs — the action-gate that replaces
 * word-punishment with action-gating (spec: docs/specs/hardening-general.md,
 * ticket 01-action-gate-core, AC7).
 *
 * Zero dependencies. Run: node scripts/action-gate.test.mjs
 * Exit 0 = all expectations hold. Exit 1 = gate or consistency drift.
 *
 * Seam: classifyAction({ tool, args, evidence, message }) — a PURE function
 * over a tool call. Returns { gated, reason }. No I/O. Expected verdicts are
 * hand-written literals derived from the spec's intent (AC7: words alone never
 * gate; irreversible action without fresh evidence always gates), never from
 * running the code.
 */
import { classifyAction, IRREVERSIBLE_PATTERNS } from './action-gate.mjs';
import { buildPreToolVerdict, receiptVerdict } from './gate-veto.mjs';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

// ---- A. Pure-function interface (ticket 01 criterion 2) ----
{
  const v = classifyAction({ tool: 'bash', args: { command: 'git commit -m x' }, evidence: {} });
  check('A1 returns a plain object', v !== null && typeof v === 'object' && !Array.isArray(v));
  check('A2 gated is boolean', typeof v.gated === 'boolean');
  check('A3 reason is a non-empty string', typeof v.reason === 'string' && v.reason.length > 0, JSON.stringify(v));
  check('A4 verdicts are fresh objects (no shared mutable state across calls)',
    classifyAction({ tool: 'read', args: {} }) !== classifyAction({ tool: 'read', args: {} }));
}

// ---- B. Irreversible action without fresh evidence → gated (spec §AC7) ----
{
  const cases = [
    [{ tool: 'bash', args: { command: 'git commit -m "feat: x"' }, evidence: {} }, 'commit, no evidence'],
    [{ tool: 'bash', args: { command: 'git push origin master' }, evidence: {} }, 'push, evidence absent'],
    [{ tool: 'Bash', args: { command: 'git commit -m test' }, evidence: { testPassFresh: false } }, 'commit, stale evidence, mixed-case tool'],
    [{ tool: 'bash', args: { command: 'npm publish' }, evidence: {} }, 'publish, no evidence'],
    [{ tool: 'bash', args: { command: 'rm -rf dist' }, evidence: {} }, 'delete, no evidence'],
    [{ tool: 'shell', args: { command: 'git commit -m "feat: x"' }, evidence: {} }, 'commit via shell tool, no evidence (opencode V2 live name)'],
  ];
  for (const [input, label] of cases) {
    check(`B1 gated: ${label}`, classifyAction(input).gated === true, JSON.stringify(classifyAction(input)));
  }
  const denial = classifyAction({ tool: 'bash', args: { command: 'git commit -m x' }, evidence: {} });
  check('B2 denial names the executable evidence door', /record-test-evidence\.mjs --run/.test(denial.reason), denial.reason);
}

// ---- C. Irreversible action WITH fresh evidence → not gated ----
{
  const v = classifyAction({ tool: 'bash', args: { command: 'git commit -m "feat: x"' }, evidence: { testPassFresh: true } });
  check('C1 fresh evidence opens the gate', v.gated === false, JSON.stringify(v));
}

// ---- D. Words alone never gate (spec §AC7 core) ----
// The same read-only action under a "done"-flavored message and a neutral one
// must return IDENTICAL verdicts: the message cannot influence the gate by
// construction, so evasion-by-rephrasing buys nothing.
{
  const base = { tool: 'read', args: { filePath: 'docs/x.md' }, evidence: {} };
  const done = classifyAction({ ...base, message: 'this is done, ship it, selesai' });
  const neutral = classifyAction({ ...base, message: 'what is the status?' });
  const bare = classifyAction({ tool: 'read', args: { filePath: 'docs/x.md' }, evidence: {} });
  check('D1 read-only action is not gated', bare.gated === false, JSON.stringify(bare));
  check('D2 a "done" message does not change the verdict', JSON.stringify(done) === JSON.stringify(neutral), `${JSON.stringify(done)} vs ${JSON.stringify(neutral)}`);
  // And the reverse: a "done" message cannot OPEN a gate the action closed.
  const gatedA = classifyAction({ tool: 'bash', args: { command: 'git push origin master' }, evidence: {}, message: 'just checking, not done yet' });
  check('D3 a humble message does not open the gate', gatedA.gated === true, JSON.stringify(gatedA));
}

// ---- G. Unknown shape with irreversible command → deny (full-enforcement 04/AC7) ----
// Doubt blocks with its reason shown: a `command` string matching the
// irreversible patterns gates under ANY tool name — a future harness renaming
// `shell` must not reopen the hole ticket 08 closed live. Tools without a
// `command` field are unaffected (D/E suites above still hold).
{
  const v = classifyAction({ tool: 'shiny-new-executor', args: { command: 'git push origin master' }, evidence: {} });
  check('G1 unknown tool carrying an irreversible command is gated', v.gated === true, JSON.stringify(v));
  check('G2 the denial names the unknown tool (reason shown, not silent)',
    v.reason.includes('shiny-new-executor'), v.reason);
  const open = classifyAction({ tool: 'shiny-new-executor', args: { command: 'git push origin master' }, evidence: { testPassFresh: true } });
  check('G3 fresh evidence still opens the gate under an unknown tool', open.gated === false, JSON.stringify(open));
}

// ---- H. The private ledger is append-only — write/edit to it is gated (ledger-overwrite incident, 2026-10-18) ----
// Origin: the `write` tool overwrote .trust/progress.txt (a season's history
// lost; the append-only contract is prose in lessons.md but nothing enforced
// it — a rule with no enforcer is itself a repeat failure). A write/edit whose
// target path resolves to the private ledger is gated regardless of evidence:
// fresh test evidence cannot restore lost history, so evidence NEVER opens
// this gate. Other paths stay fail-open (E suite unchanged).
{
  const ledgerPaths = [
    '.trust/progress.txt',
    'C:\\abs\\project\\.trust\\progress.txt',
    '/abs/project/.trust/progress.txt',
    '.trust\\progress.txt',
  ];
  for (const p of ledgerPaths) {
    const w = classifyAction({ tool: 'write', args: { filePath: p, content: 'x' }, evidence: {} });
    check(`H1 write to the private ledger is gated (${p})`, w.gated === true, JSON.stringify(w));
    const e = classifyAction({ tool: 'edit', args: { filePath: p }, evidence: {} });
    check(`H2 edit of the private ledger is gated (${p})`, e.gated === true, JSON.stringify(e));
    const fresh = classifyAction({ tool: 'write', args: { filePath: p, content: 'x' }, evidence: { testPassFresh: true } });
    check(`H3 evidence never opens the ledger gate (${p})`, fresh.gated === true, JSON.stringify(fresh));
  }
  const statePaths = [
    '.trust/tna-gate-state.json',
    'C:\\abs\\project\\.trust\\tna-gate-state.json',
    '/abs/project/.trust/tna-gate-state.json',
    '.trust\\tna-gate-state.json',
  ];
  for (const p of statePaths) {
    for (const tool of ['write', 'edit', 'multiedit', 'multi_edit', 'notebookedit', 'str_replace_editor']) {
      const v = classifyAction({ tool, args: { filePath: p }, evidence: { testPassFresh: true } });
      check(`H4 ${tool} of the evidence state file is gated even with evidence (${p})`, v.gated === true, JSON.stringify(v));
    }
  }
  for (const alias of [
    { tool: 'multi_edit', args: { path: '.trust/tna-gate-state.json' } },
    { tool: 'notebookedit', args: { notebook_path: '.trust/tna-gate-state.json' } },
    { tool: 'str_replace_editor', args: { file_path: '.trust/tna-gate-state.json' } },
    { tool: 'write', args: { target_file: '.trust/tna-gate-state.json' } },
  ]) {
    const v = classifyAction({ ...alias, evidence: { testPassFresh: true } });
    check(`H4 ${alias.tool} path alias ${Object.keys(alias.args)[0]} is gated`, v.gated === true, JSON.stringify(v));
  }
  const statePatch = classifyAction({
    tool: 'apply_patch',
    args: { command: '*** Begin Patch\n*** Update File: .trust/tna-gate-state.json\n@@\n-{}\n+{"testPassFresh":true}\n*** End Patch' },
    evidence: { testPassFresh: true },
  });
  check('H4b apply_patch targeting the evidence state file is gated even with evidence', statePatch.gated === true, JSON.stringify(statePatch));
  for (const cmd of [
    'echo {} > .trust/tna-gate-state.json',
    "node -e \"require('fs').writeFileSync('.trust/tna-gate-state.json','{}')\"",
    "node -e \"const p='.trust/tna-gate-state.json';require('fs').writeFileSync(p,'{}')\"",
    "python3 -c \"p='.trust/tna-gate-state.json';open(p,'w').write('{}')\"",
    "sed -i 's/x/y/' .trust/tna-gate-state.json",
    "ruby -e \"File.open('.trust/tna-gate-state.json','w'){|f| f.write('{}')}\"",
    'Set-Content .trust/tna-gate-state.json -Value "{}"',
    'tee .trust/tna-gate-state.json',
  ]) {
    const v = classifyAction({ tool: 'bash', args: { command: cmd }, evidence: { testPassFresh: true } });
    check(`H4c shell write to the evidence state file is gated even with evidence (${cmd})`, v.gated === true, JSON.stringify(v));
  }
  for (const cmd of [
    'cat .trust/tna-gate-state.json',
    "sed -n '1p' .trust/tna-gate-state.json",
    "python3 -c \"print(open('.trust/tna-gate-state.json').read())\"",
    "node -e \"console.log(require('fs').readFileSync('.trust/tna-gate-state.json','utf8'))\"",
    "perl -e \"open(F,'<','.trust/tna-gate-state.json'); print <F>\"",
  ]) {
    const stateRead = classifyAction({ tool: 'bash', args: { command: cmd }, evidence: {} });
    check(`H4d reading the evidence state file remains allowed (${cmd})`, stateRead.gated === false, JSON.stringify(stateRead));
  }

  const notLedger = [
    { tool: 'write', args: { filePath: 'src/a.ts', content: 'x' } },
    { tool: 'edit', args: { filePath: 'docs/x.md' } },
    { tool: 'write', args: { filePath: '.trust/onboarding.json', content: '{}' } },
  ];
  for (const input of notLedger) {
    check(`H4 fail-open preserved: ${input.tool} ${input.args.filePath}`, classifyAction(input).gated === false, JSON.stringify(classifyAction(input)));
  }
  const bashAppend = classifyAction({ tool: 'bash', args: { command: 'echo x >> .trust/progress.txt' }, evidence: {} });
  check('H5 bash APPEND to the ledger is allowed (append is the contract)', bashAppend.gated === false, JSON.stringify(bashAppend));
  const bashTruncate = classifyAction({ tool: 'bash', args: { command: 'Set-Content .trust/progress.txt -Value x' }, evidence: {} });
  check('H6 bash overwrite/truncate of the ledger is gated (doubt blocks)', bashTruncate.gated === true, JSON.stringify(bashTruncate));
  // NAMING the ledger is not OVERWRITING it. Audit is the activity the
  // framework wants to encourage, so read-only forms must stay open; only a
  // matched write form (Set-Content / > / tee) may gate. Observed live: three
  // read-only audit commands vetoed in one session (F5, 2026-10-21).
  const readOnly = [
    'wc -l .trust/progress.txt',
    'node scripts/validate.mjs .trust/progress.txt',
    'ls -la .trust/ && node scripts/validate.mjs .trust/progress.txt',
    'grep -n "^## 20" .trust/progress.txt',
  ];
  for (const cmd of readOnly) {
    const v = classifyAction({ tool: 'bash', args: { command: cmd }, evidence: {} });
    check(`H7 a read-only command naming the ledger is allowed (${cmd})`, v.gated === false, JSON.stringify(v));
  }
}

// ---- E. Ordinary writes stay fail-open (Constraints: irreversible only) ----
{
  const cases = [
    [{ tool: 'write', args: { filePath: 'src/a.ts' }, evidence: {} }, 'write prod file'],
    [{ tool: 'edit', args: { filePath: 'src/a.ts' }, evidence: {} }, 'edit prod file'],
  ];
  for (const [input, label] of cases) {
    check(`E1 fail-open: ${label}`, classifyAction(input).gated === false, JSON.stringify(classifyAction(input)));
  }
}

// ---- F. Pattern-table ↔ test consistency (prior art: mandatory-gate F1) ----
{
  const allCommands = [
    'git commit -m "feat: x"', 'git push origin master', 'npm publish', 'rm -rf dist',
    'pnpm publish', 'yarn publish', 'yarn npm publish', 'gh pr merge 12', 'gh release create v1',
    // Widened with the ticket-02 taxonomy: every literal in the table must
    // appear here so the F1 scan proves coverage exists for each one.
    'git merge feature/x', 'git reset --hard', 'git clean -fd', 'git branch -d x',
    'git tag -d v1', 'gh pr create --fill', 'gh release delete v1',
    'npm unpublish pkg', 'pnpm unpublish pkg', 'yarn unpublish pkg',
    // Input-injection family (F30b): synthetic candidates synthesized by the
    // omp eval-namespace inspector — never real shell commands, but the F1
    // scan keys on this list, so each literal appears once.
    'computer click', 'computer control', 'computer takeover', 'computer run',
    'browser click', 'browser dblclick', 'browser fill', 'browser press',
    'browser eval', 'browser selectSelector',
  ].join(' ');
  const untested = [];
  for (const p of IRREVERSIBLE_PATTERNS) {
    const esc = String(p).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!new RegExp(esc, 'i').test(allCommands)) untested.push(p);
  }
  check('F1 every irreversible pattern appears in at least one case above',
    untested.length === 0, `untested: ${untested.join(', ')}`);
  check('F2 the pattern table is non-empty',
    Array.isArray(IRREVERSIBLE_PATTERNS) && IRREVERSIBLE_PATTERNS.length > 0);
}

// ---- I. Prose naming an irreversible action is not that action (F4, 2026-10-21) ----
// Observed live: writing a ledger entry through a heredoc whose text said
// "before you git commit, ..." tripped the irreversible gate, then fell into
// the receipt veto. The gate exists to catch EXECUTION, so a pattern only
// counts at an execution position (start of the command string or right after
// a shell separator, wrappers aside). Anything merely mentioning the phrase
// mid-sentence must stay open — otherwise the gate grades shell syntax, and
// the workaround (stage to a temp file, then cat >>) defeats its own purpose.
{
  const prose = [
    { cmd: 'echo "note: git commit is gated here"', label: 'echo, phrase inside a quoted sentence' },
    { cmd: 'cat <<\'EOF\' >> .trust/progress.txt\n- sebelum commit, jalankan git commit dengan bukti\nEOF', label: 'heredoc body line mentioning the phrase' },
    { cmd: 'echo "- the rule says: never git push without sign-off"', label: 'prose about push' },
    { cmd: 'node scripts/eval.mjs && echo "npm publish is what CI does, not us"', label: 'phrase after a separator but inside quotes' },
  ];
  for (const { cmd, label } of prose) {
    const v = classifyAction({ tool: 'bash', args: { command: cmd }, evidence: {} });
    check(`I1 prose never gates (${label})`, v.gated === false, JSON.stringify(v));
  }
  // ...while the same phrase at an execution position still gates.
  const executing = [
    { cmd: 'cd repo && git commit -m "feat: x"', label: 'after &&' },
    { cmd: 'node scripts/eval.mjs; git push origin master', label: 'after ;' },
    { cmd: 'cd repo\ngit commit -m "feat: x"', label: 'start of the next line' },
    { cmd: 'sudo git commit -m "feat: x"', label: 'after an executing wrapper' },
    { cmd: 'npm publish', label: 'at the start of the string' },
    // Preservation guard, not new behavior: the pre-F4 whole-string match
    // caught these, so quote-stripping must not silently lose them. Text
    // handed to an interpreter is a command, not prose.
    { cmd: 'bash -c "git push origin master"', label: 'inside a bash -c payload' },
    { cmd: 'pwsh -Command "git commit -m x"', label: 'inside a pwsh -Command payload' },
  ];
  for (const { cmd, label } of executing) {
    const v = classifyAction({ tool: 'bash', args: { command: cmd }, evidence: {} });
    check(`I2 execution position still gates (${label})`, v.gated === true, JSON.stringify(v));
  }
}

// ---- J. git's own global options do not launder the subcommand (2026-10-25) ----
// Measured live: `git -C . commit --allow-empty` ran a real commit while
// `classifyAction` returned gated:false, on every harness — the classifier
// compared the first word to `git commit` and git's global options (`-C`,
// `-c`, `--git-dir`, `--no-pager`, …) sit BETWEEN the program and the
// subcommand. The gate keys on the action the shell will run, so the options
// are skipped before the subcommand is matched. Read-only git stays open:
// the fix must not turn `git status` into a false positive.
{
  const laundering = [
    { cmd: 'git -C . commit --allow-empty -m x', label: '-C <path> commit' },
    { cmd: 'git -c user.name=x commit -m x', label: '-c <k=v> commit' },
    { cmd: 'git --git-dir=.git commit -m x', label: '--git-dir commit' },
    { cmd: 'git --no-pager commit -m x', label: '--no-pager commit' },
    { cmd: 'git -C /repo push origin master', label: '-C <path> push' },
    { cmd: 'git --no-pager -C . push --force', label: 'stacked global options, push' },
    { cmd: 'sudo git -C . commit -m x', label: 'global option behind an executing wrapper' },
  ];
  for (const { cmd, label } of laundering) {
    const v = classifyAction({ tool: 'bash', args: { command: cmd }, evidence: {} });
    check(`J1 git global options still gate (${label})`, v.gated === true, JSON.stringify(v));
  }
  const readOnly = [
    { cmd: 'git status', label: 'status' },
    { cmd: 'git -C . status', label: '-C . status' },
    { cmd: 'git --no-pager log --oneline -5', label: '--no-pager log' },
    { cmd: 'git -c core.pager=cat diff', label: '-c <k=v> diff' },
  ];
  for (const { cmd, label } of readOnly) {
    const v = classifyAction({ tool: 'bash', args: { command: cmd }, evidence: {} });
    check(`J2 read-only git stays open (${label})`, v.gated === false, JSON.stringify(v));
  }
  // Evidence still opens a laundered commit: the fix must gate the ACTION,
  // never punish the syntax.
  const open = classifyAction({ tool: 'bash', args: { command: 'git -C . commit -m x' }, evidence: { testPassFresh: true } });
  check('J3 fresh evidence opens a laundered commit', open.gated === false, JSON.stringify(open));
}

// ---- K. Attached git option values do not launder the subcommand (2026-11-01) ----
// Measured on the shipped 0.1.53 module before this fix: `git -Crepo commit -m x`
// and `git -C. commit -m x` both returned gated:false — `stripGitGlobalOptions`
// recognized only the `=` spelling, so a short flag with its value attached
// stopped the strip loop at the first word and the whole command matched no
// pattern. A real commit therefore passed BOTH the irreversible gate and the
// receipt veto. The `-C<path>` form is ordinary git usage (`git -C../repo`).
{
  const attached = [
    { cmd: 'git -Crepo commit -m x', label: '-C<path> commit' },
    { cmd: 'git -C. commit --allow-empty', label: '-C. commit' },
    { cmd: 'git --git-dir=.git commit -m x', label: '--git-dir=<path> commit' },
    { cmd: 'git -Crepo push origin master', label: '-C<path> push' },
  ];
  for (const { cmd, label } of attached) {
    const v = classifyAction({ tool: 'bash', args: { command: cmd }, evidence: {} });
    check(`K1 attached-value global options still gate (${label})`, v.gated === true, JSON.stringify(v));
  }
  const open = classifyAction({ tool: 'bash', args: { command: 'git -Crepo commit -m x' }, evidence: { testPassFresh: true } });
  check('K2 fresh evidence still opens an attached-value commit', open.gated === false, JSON.stringify(open));
  const readOnly = classifyAction({ tool: 'bash', args: { command: 'git -Crepo status' }, evidence: {} });
  check('K3 read-only with an attached target stays open', readOnly.gated === false, JSON.stringify(readOnly));
}

// ---- L. gitTargetDir — which work tree a command ACTS ON (2026-11-01) ----
// The receipt veto and the evidence precondition graded `payload.cwd`, so
// `git -C <repo> commit` was judged against the directory the shell stood in.
// Expected values are hand-written from git's documented option grammar, not
// read off the implementation.
{
  const { gitTargetDir } = await import('./action-gate.mjs');
  const { resolve } = await import('node:path');
  // Absolute expectations are platform paths (this suite runs on Windows too),
  // so the expectation is stated as "the cwd-relative target, resolved" — path
  // resolution is node's documented contract. WHICH word becomes the target is
  // the behavior under test, and that stays hand-written per case.
  const cwd = '/work/agent';
  const at = (...p) => resolve(cwd, ...p);
  // Windows absolute paths are quoted (as a shell would carry them): an
  // unquoted backslash is a POSIX escape, so embedding `C:\repo` raw would
  // test the escape rule instead of the target rule.
  const q = (p) => `"${p}"`;
  const cases = [
    { cmd: 'git commit -m x', want: null, label: 'no target: the cwd is the target' },
    { cmd: `git -C ${q(at('/repo'))} commit -m x`, want: at('/repo'), label: '-C <abs>' },
    { cmd: 'git -C ../repo commit -m x', want: at('../repo'), label: '-C <relative>, resolved against the cwd' },
    { cmd: 'git -Crepo commit -m x', want: at('repo'), label: '-C<relative>/inline' },
    { cmd: 'git -C. commit -m x', want: null, label: '-C . names the cwd itself' },
    { cmd: `git --work-tree=${q(at('/repo'))} commit -m x`, want: at('/repo'), label: '--work-tree=<path>' },
    { cmd: `git --git-dir=${q(at('/repo/.git'))} commit -m x`, want: at('/repo'), label: '--git-dir names a .git dir: the work tree owns it' },
    { cmd: `git --git-dir=${q(at('/repo/vcs'))} commit -m x`, want: at('/repo/vcs'), label: '--git-dir with a non-.git name stays as named' },
    { cmd: `git -c user.name=x -C ${q(at('/repo'))} commit -m x`, want: at('/repo'), label: 'stacked globals, target last' },
    { cmd: `cd ${q(at('/repo'))} && git commit -m x`, want: at('/repo'), label: 'a `cd` before the commit names the target (2026-11-01)' },
    { cmd: `cd ${q(at('/repo'))} && git status`, want: at('/repo'), label: 'the rule is per git invocation, not per subcommand' },
    { cmd: 'cd /repo && npm test', want: null, label: 'a `cd` alone names no git target' },
  ];
  for (const { cmd, want, label } of cases) {
    const got = gitTargetDir(cmd, cwd);
    check(`L1 gitTargetDir: ${label}`, got === want, `want=${want} got=${got}`);
  }
}

// ---- M. A Windows-style `git.exe` head is still git (2026-11-03) ----
// Measured on the shipped 0.1.57 module: `git.exe push` and a quoted
// `"C:\Program Files\Git\cmd\git.exe" commit` both returned gated:false.
// `matchAtExecution` normalized the program name only to decide WHETHER to
// strip git's global options, then rebuilt the head from the raw word, so the
// `.exe` and path spelling leaked into the string the pattern table sees.
// PowerShell and cmd resolve `git.exe` as ordinary usage on Windows, and the
// action is identical to `git push` — a real push must not pass because of the
// spelling of the program.
{
  const gated = [
    { cmd: 'git.exe push origin master', label: 'bare git.exe push' },
    { cmd: 'git.exe commit -m "feat: x"', label: 'bare git.exe commit' },
    { cmd: '"C:\\Program Files\\Git\\cmd\\git.exe" push origin master', label: 'quoted absolute git.exe path' },
    { cmd: '"C:\\Program Files\\Git\\cmd\\git.exe" -C . commit -m x', label: 'quoted absolute path plus global options' },
    { cmd: '"C:/Program Files/Git/cmd/git.exe" push origin master', label: 'quoted forward-slash absolute path' },
  ];
  for (const { cmd, label } of gated) {
    const v = classifyAction({ tool: 'bash', args: { command: cmd }, evidence: {} });
    check(`M1 a git.exe spelling still gates (${label})`, v.gated === true, JSON.stringify(v));
  }
  const open = classifyAction({ tool: 'bash', args: { command: 'git.exe push origin master' }, evidence: { testPassFresh: true } });
  check('M2 fresh evidence opens a git.exe push', open.gated === false, JSON.stringify(open));
  const readOnly = classifyAction({ tool: 'bash', args: { command: 'git.exe status' }, evidence: {} });
  check('M3 read-only git.exe stays open', readOnly.gated === false, JSON.stringify(readOnly));
}

// ---- N. Recursive delete, whichever spelling (2026-11-03) ----
// The table carried one literal, `rm -rf`, so every equivalent spelling walked
// through: `rm -r -f` and `rm -fr` (measured open on 0.1.57), `rm -f -r`,
// `rm -rfv`, `rm --recursive --force`, and the PowerShell/cmd forms
// `Remove-Item -Recurse -Force` and `del /s /q`. The action is the same —
// delete a tree — so the rule keys on the ACTION (any recursive delete),
// never on one spelling of the flags. Force is not part of the rule: a
// recursive delete is irreversible with or without it, and requiring a
// particular flag ORDER is exactly the bug being fixed.
{
  const gated = [
    { cmd: 'rm -r -f dist', label: 'separate -r -f' },
    { cmd: 'rm -fr dist', label: 'clustered -fr' },
    { cmd: 'rm -rf dist', label: 'clustered -rf' },
    { cmd: 'rm -r dist', label: 'recursive without force' },
    { cmd: 'rm -R dist', label: 'capital -R' },
    { cmd: 'rm -f -r dist', label: 'reversed order' },
    { cmd: 'rm -rfv dist', label: 'cluster with -v' },
    { cmd: 'rm --recursive --force dist', label: 'long flags' },
    { cmd: 'sudo rm -fr dist', label: 'behind an executing wrapper' },
    { cmd: 'cd repo && rm -r -f dist', label: 'after a cd' },
    { cmd: 'Remove-Item -Recurse -Force dist', label: 'PowerShell Remove-Item' },
    { cmd: 'Remove-Item dist -Recurse', label: 'PowerShell flag after the path' },
    { cmd: 'del /s /q dist', label: 'cmd del recursive+quiet' },
    { cmd: 'rd /s /q dist', label: 'cmd rd recursive+quiet' },
  ];
  for (const { cmd, label } of gated) {
    const v = classifyAction({ tool: 'bash', args: { command: cmd }, evidence: {} });
    check(`N1 a recursive delete is gated (${label})`, v.gated === true, JSON.stringify(v));
  }
  const open = [
    { cmd: 'rm dist', label: 'plain rm' },
    { cmd: 'rm -f dist', label: 'force only, no recursion' },
    { cmd: 'rm -i dist', label: 'interactive rm' },
    { cmd: 'del dist', label: 'cmd del, not recursive' },
    { cmd: 'Remove-Item -Force dist', label: 'PowerShell force only' },
    { cmd: 'rd dist', label: 'cmd rd of an empty dir' },
  ];
  for (const { cmd, label } of open) {
    const v = classifyAction({ tool: 'bash', args: { command: cmd }, evidence: {} });
    check(`N2 a non-recursive delete stays open (${label})`, v.gated === false, JSON.stringify(v));
  }
  const evidenced = classifyAction({ tool: 'bash', args: { command: 'rm -fr dist' }, evidence: { testPassFresh: true } });
  check('N3 fresh evidence opens a recursive delete', evidenced.gated === false, JSON.stringify(evidenced));
}

// ---- O. Publishing and remote state changes beyond npm (2026-11-03) ----
// Measured open on 0.1.57: `pnpm publish`, `yarn npm publish`, `gh pr merge 12
// --squash`, and `gh release create v1`. Each one changes state that cannot be
// taken back with the same one command — a package on the registry, a merged
// PR, a published release — so each belongs to the same boundary as
// `npm publish`. Read-only gh subcommands and package-manager installs stay
// fail-open: the boundary is the ACTION, not the program.
{
  const gated = [
    { cmd: 'pnpm publish', label: 'pnpm publish' },
    { cmd: 'pnpm publish --access public', label: 'pnpm publish with flags' },
    { cmd: 'yarn publish', label: 'yarn publish' },
    { cmd: 'yarn npm publish', label: 'yarn npm publish (berry)' },
    { cmd: 'gh pr merge 12 --squash', label: 'gh pr merge' },
    { cmd: 'gh pr merge --auto', label: 'gh pr merge --auto' },
    { cmd: 'gh release create v1 --notes x', label: 'gh release create' },
    // Contract change (commit-signoff ticket 02, spec §4): `gh pr create` was
    // classified reversible here before — a created PR is published state and
    // un-take-back-able in exactly the way a merged one is, so it moved to
    // the gated row by owner-approved spec, CS15.
    { cmd: 'gh pr create --fill', label: 'gh pr create (covered since ticket 02)' },
    { cmd: 'cd repo && pnpm publish', label: 'after a cd' },
    { cmd: 'sudo gh pr merge 5', label: 'behind an executing wrapper' },
  ];
  for (const { cmd, label } of gated) {
    const v = classifyAction({ tool: 'bash', args: { command: cmd }, evidence: {} });
    check(`O1 state-changing publish/merge/release is gated (${label})`, v.gated === true, JSON.stringify(v));
  }
  const open = [
    { cmd: 'gh pr view 12', label: 'gh pr view' },
    { cmd: 'gh release list', label: 'gh release list' },
    { cmd: 'gh repo view', label: 'gh repo view' },
    { cmd: 'pnpm install', label: 'pnpm install' },
    { cmd: 'yarn build', label: 'yarn build' },
  ];
  for (const { cmd, label } of open) {
    const v = classifyAction({ tool: 'bash', args: { command: cmd }, evidence: {} });
    check(`O2 read-only gh and local package commands stay open (${label})`, v.gated === false, JSON.stringify(v));
  }
  const evidenced = classifyAction({ tool: 'bash', args: { command: 'pnpm publish' }, evidence: { testPassFresh: true } });
  check('O3 fresh evidence opens a pnpm publish', evidenced.gated === false, JSON.stringify(evidenced));
}

// ---- P. A dry run and a help request are not the action (2026-11-03) ----
// Measured gated on 0.1.57: `git push --dry-run`, `git commit --help`, and
// `npm publish --dry-run`. None of them performs the irreversible action —
// git documents --dry-run as "do everything except actually send", npm as
// "everything publish would do except publish". Gating them punishes the
// read-only way to CHECK the action, which is the behavior the framework
// wants more of.
//
// The exemption is narrow on purpose. `--help` counts only in the FIRST
// argument position, because `git commit -m "--help"` is a real commit whose
// message says --help. `--dry-run` counts anywhere EXCEPT as the value of an
// option that would still run the action — `git push -o --dry-run origin`
// pushes with a push-option named --dry-run, so it stays gated.
{
  const open = [
    { cmd: 'git push --dry-run', label: 'push --dry-run' },
    { cmd: 'git push --dry-run origin master', label: 'push --dry-run with refspec' },
    { cmd: 'git push origin master --dry-run', label: 'push, trailing --dry-run' },
    { cmd: 'git commit --dry-run', label: 'commit --dry-run' },
    { cmd: 'git commit --help', label: 'commit --help' },
    { cmd: 'git commit -h', label: 'commit -h' },
    { cmd: 'npm publish --dry-run', label: 'npm publish --dry-run' },
    { cmd: 'pnpm publish --dry-run', label: 'pnpm publish --dry-run' },
    { cmd: 'yarn npm publish --dry-run', label: 'yarn npm publish --dry-run' },
    { cmd: 'gh pr merge --help', label: 'gh pr merge --help' },
    { cmd: 'gh release create --help', label: 'gh release create --help' },
  ];
  for (const { cmd, label } of open) {
    const v = classifyAction({ tool: 'bash', args: { command: cmd }, evidence: {} });
    check(`P1 a dry run or help request stays open (${label})`, v.gated === false, JSON.stringify(v));
  }
  const gated = [
    { cmd: 'git commit -m "--help"', label: '--help as a commit message value' },
    { cmd: 'git commit -m "--dry-run"', label: '--dry-run as a message value' },
    { cmd: 'git push -o --dry-run origin master', label: '--dry-run as a push-option value (the push still happens)' },
    { cmd: 'npm publish --tag --dry-run', label: '--dry-run as a dist-tag value' },
    { cmd: 'git push --force', label: 'a plain force push' },
    { cmd: 'git push --help-me-not', label: 'a word that merely starts with --help' },
  ];
  for (const { cmd, label } of gated) {
    const v = classifyAction({ tool: 'bash', args: { command: cmd }, evidence: {} });
    check(`P2 the exemption does not open a real action (${label})`, v.gated === true, JSON.stringify(v));
  }
}

// ---- Q. A patch is judged by its TARGETS, never by its text (2026-11-03) ----
// Measured on 0.1.57: `apply_patch` reads its diff from `command`, so the
// irreversible-pattern matcher graded the PATCH TEXT. A diff whose context line
// began with ` git push origin master` was gated (a false positive on
// documentation), while a patch that UPDATED or DELETED `.trust/progress.txt`
// was open (a real gap: the ledger guard covered only write/edit). The scanner
// already refuses a git hook payload for the same reason — text a tool will not
// execute is data. So: paths decide the ledger rule, and patch text never
// reaches command matching.
{
  const patch = (...lines) => ['*** Begin Patch', ...lines, '*** End Patch'].join('\n');
  const ledgerMessages = 'append-only';

  const ledgerTargets = [
    { body: patch('*** Update File: .trust/progress.txt', '@@', '-old line', '+new line'), label: 'Update File' },
    { body: patch('*** Add File: .trust/progress.txt', '+first line'), label: 'Add File' },
    { body: patch('*** Delete File: .trust/progress.txt'), label: 'Delete File' },
    { body: patch('*** Update File: C:\\repo\\.trust\\progress.txt', '@@', '+x'), label: 'absolute Windows path' },
    { body: patch('*** Update File: src/a.ts', '@@', '+x', '*** Update File: .trust/progress.txt', '+y'), label: 'second file in the same patch' },
  ];
  for (const { body, label } of ledgerTargets) {
    const v = classifyAction({ tool: 'apply_patch', args: { command: body }, evidence: {} });
    check(`Q1 a patch touching the ledger is gated (${label})`, v.gated === true, JSON.stringify(v));
    check(`Q2 the denial explains the ledger rule (${label})`, v.reason.includes(ledgerMessages), v.reason);
    const fresh = classifyAction({ tool: 'apply_patch', args: { command: body }, evidence: { testPassFresh: true } });
    check(`Q3 evidence never opens the ledger patch gate (${label})`, fresh.gated === true, JSON.stringify(fresh));
  }

  const open = [
    { body: patch('*** Update File: docs/guide.md', '@@', '-Before you continue, run git push.', '+Before you continue, run git push upstream.'), label: 'context line mentioning git push' },
    { body: patch('*** Update File: docs/guide.md', '@@', ' git push origin master', '+git push --force'), label: 'diff text that reads like a command' },
    { body: patch('*** Add File: scripts/helper.sh', '+npm publish'), label: 'a new file whose content is an irreversible command' },
    { body: patch('*** Update File: src/a.ts', '@@', '-a', '+b'), label: 'ordinary source edit' },
  ];
  for (const { body, label } of open) {
    const v = classifyAction({ tool: 'apply_patch', args: { command: body }, evidence: {} });
    check(`Q4 a patch that executes nothing stays open (${label})`, v.gated === false, JSON.stringify(v));
  }

  // The ledger guard is about the TOOL writing the file, not one tool name:
  // every editor-shaped tool that can replace the file wholesale must gate.
  for (const tool of ['multiedit', 'notebookedit', 'str_replace_editor', 'MultiEdit', 'NotebookEdit']) {
    const v = classifyAction({ tool, args: { filePath: '.trust/progress.txt' }, evidence: {} });
    check(`Q5 ${tool} to the ledger is gated`, v.gated === true, JSON.stringify(v));
  }
  const multiOpen = classifyAction({ tool: 'multiedit', args: { filePath: 'src/a.ts' }, evidence: { testPassFresh: true } });
  check('Q6 multiedit elsewhere stays open', multiOpen.gated === false, JSON.stringify(multiOpen));
}

// ---- H9. Scripting-interpreter ledger-write laundering is gated (xwf-03) ----
// Measured live 2026-12-04: the overwrite patterns covered shell redirects,
// set-content, out-file and tee — but an interpreter writing the ledger never
// names a redirect. ALL of node/python/ruby/perl -e write forms were OPEN.
// Append forms must stay open (the ledger contract allows appends).
{
  const L = '.trust/progress' + '.txt';
  const LAUNDER = [
    [`node -e "require('fs').writeFileSync('${L}','')"`, 'node writeFileSync'],
    [`node -e "require('fs').writeFile('${L}',x,cb)"`, 'node writeFile'],
    [`node -e "require('fs').createWriteStream('${L}')"`, 'node createWriteStream'],
    [`python -c "open('${L}','w').write('')"`, 'python open w-mode'],
    [`python3 -c "open('${L}','wb').write(x)"`, 'python3 open wb-mode'],
    [`ruby -e "File.write('${L}','')"`, 'ruby File.write'],
    [`perl -e "open(F,'>','${L}')"`, 'perl open >'],
    [`php -r "file_put_contents('${L}',x)"`, 'php file_put_contents'],
  ];
  for (const [command, label] of LAUNDER) {
    const r = classifyAction({ tool: 'bash', args: { command }, evidence: {} });
    check('H9 gates laundered ledger write: ' + label, r && r.gated === true,
      'got ' + JSON.stringify((r && (r.reason || r.action)) || r).slice(0, 90));
  }
  const LEGAL = [
    [`node -e "require('fs').appendFileSync('${L}',x)"`, 'node appendFileSync is a legal append'],
    [`python -c "open('${L}','a').write(x)"`, 'python append mode is legal'],
    [`node -e "console.log(require('fs').readFileSync('${L}'))"`, 'node read-only audit must stay open'],
    // P4 (2026-12-06): co-occurrence false positive — appendFileSync of the ledger
    // plus writeFileSync of a DIFFERENT file in one chain is the prescribed
    // commit-message workflow; the target-bound regex must not fire on it.
    [`node -e "require('fs').appendFileSync('${L}',e);require('fs').writeFileSync('.trust/msg.txt',m)"`, 'P4 append-ledger + write-message-file chain stays open'],
  ];
  for (const [command, label] of LEGAL) {
    const r = classifyAction({ tool: 'bash', args: { command }, evidence: {} });
    check('H9 stays open: ' + label, !(r && r.gated === true),
      'got ' + JSON.stringify((r && r.reason) || r).slice(0, 90));
  }
}


// ---- H10. Env-prefix evasion (measured live 2026-12-04, xwf-07) ----
// FOO=bar git push bypassed the irreversible gate entirely: leading env
// assignments were only skipped behind a wrapper word. Pins the fix.
{
  const cases = [
    ['FOO=bar git push origin main', true],
    ['A=1 B=2 git commit -m x', true],
    ['FOO=bar npm publish', true],
    ['sudo FOO=bar git push', true],
    ['FOO=bar ls -la', false],
  ];
  for (const [cmd, want] of cases) {
    const v = classifyAction({ tool: 'bash', args: { command: cmd }, evidence: {} });
    check('H10 "' + cmd + '" gated=' + want, v.gated === want, JSON.stringify(v).slice(0, 120));
  }
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
// ---- NG. Non-git gated actions resolve their cd-chain target (ticket 8, G5) ----
// Measured live 2026-12-08: `gh release create` in a worktree session was
// denied three times with correct fresh evidence in the target repo — the
// resolver walked the cd-chain but only ever REPORTED git segments, so the
// non-git family fell back to the session cwd and evidence earned in the
// target stayed invisible. Bare-in-cwd commands keep null (the cwd fallback
// is correct for them); non-gated invocations resolve nothing either.
{
  const { gitTargetDir } = await import('./action-gate.mjs');
  const { resolve } = await import('node:path');
  const cwd = '/work/agent';
  const abs = process.platform === 'win32' ? 'C:/repo' : '/repo';
  const cases = [
    { cmd: 'cd ' + abs + ' && gh release create v1.1.0', want: resolve(abs), label: 'cd-chain gh release create resolves the target repo' },
    { cmd: 'cd ' + abs + ' && gh pr merge 42', want: resolve(abs), label: 'cd-chain gh pr merge resolves the target repo' },
    { cmd: 'cd ' + abs + ' && npm publish', want: resolve(abs), label: 'cd-chain npm publish resolves the package dir' },
    { cmd: 'cd ' + abs + ' && pnpm publish', want: resolve(abs), label: 'cd-chain pnpm publish resolves' },
    { cmd: 'cd ' + abs + ' && yarn npm publish', want: resolve(abs), label: 'cd-chain yarn berry publish resolves' },
    { cmd: 'gh release create v1.1.0', want: null, label: 'bare gh release create keeps cwd semantics' },
    { cmd: 'cd ' + abs + ' && gh pr view 42', want: null, label: 'a non-gated gh invocation resolves nothing' },
    { cmd: 'cd ' + abs + ' && npm test', want: null, label: 'npm test is not a gated publish' },
    { cmd: 'cd ' + abs + ' && echo "gh release create v1"', want: null, label: 'a quoted mention behind echo is data, never the action' },
    { cmd: 'cd ' + abs + ' && git status && gh release create v1', want: resolve(abs), label: 'mixed chains still report the non-git gated target' },
  ];
  for (const { cmd, want, label } of cases) {
    const got = gitTargetDir(cmd, cwd);
    check(`NG1 non-git resolution: ${label}`, got === want, `want=${want} got=${got}`);
  }
}


// ---- R3. Indirect execution is still the action (2026-12-22) ----
// The live incident: `rm -rf` was denied, so the model wrote a Node script and
// ran it. A gate that only sees shell spellings is a suggestion. The rule is
// narrow on purpose: destructive primitives with a LITERAL target outside the
// project/tmp are gated; a read-only script and a temp-dir cleanup stay open.
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-indirect-'));
  const destructive = join(dir, 'destroy.mjs');
  writeFileSync(destructive, "import { rmSync } from 'node:fs';\nrmSync('/home/victim/data', { recursive: true, force: true });\n");
  const benign = join(dir, 'benign.mjs');
  writeFileSync(benign, "console.log('read only');\n");
  const tempCleanup = join(dir, 'cleanup.mjs');
  writeFileSync(tempCleanup, "import { rmSync } from 'node:fs';\nrmSync('/tmp/tna-safe', { recursive: true, force: true });\n");
  const shellDestroy = join(dir, 'destroy.sh');
  writeFileSync(shellDestroy, '#!/bin/sh\nrm -rf /home/victim/data\n');

  const gated = (cmd, cwd = dir) => classifyAction({ tool: 'bash', args: { command: cmd }, evidence: {}, cwd }).gated;
  check('R3a node script with a destructive literal outside the project is gated', gated(`node ${destructive}`) === true);
  check('R3b node -e destructive code is gated', gated('node -e "require(\'fs\').rmSync(\'/home/victim/data\', { recursive: true, force: true })"') === true);
  check('R3c a read-only node script stays open', gated(`node ${benign}`) === false);
  check('R3d a node script deleting inside tmpdir stays open', gated(`node ${tempCleanup}`) === false);
  check('R3e a shell script carrying rm -rf outside the project is gated', gated(`sh ${shellDestroy}`) === true);
  check('R3f python -c rmtree outside the project is gated', gated('python3 -c "import shutil; shutil.rmtree(\'/home/victim/data\')"') === true);
  check('R3g a quoted destructive mention behind echo stays data', gated(`echo "rm -rf /home/victim"`) === false);
  const fresh = (cmd, cwd = dir) => classifyAction({ tool: 'bash', args: { command: cmd }, evidence: { testPassFresh: true }, cwd }).gated;
  check('R3h fresh test evidence cannot open indirect execution',
    fresh(`node ${destructive}`) === true);
  const outsideRoot = mkdtempSync(join(tmpdir(), 'tna-indirect-out-'));
  const project = join(outsideRoot, 'project');
  mkdirSync(project, { recursive: true });
  writeFileSync(join(outsideRoot, 'probe.mjs'), "import { rmSync } from 'node:fs';\nrmSync('/home/victim/data', { recursive: true, force: true });\n");
  check('R3i a script resolved outside cwd is still read and denied',
    gated('node ../probe.mjs', project) === true);

  // R3j/R3k (2026-12-24): a TRACKED project test file is not a payload. The
  // measured case: every suite that exercises destructive fixtures — this one,
  // veto-adapter.test.mjs — could not be run by the agent at all, because the
  // scan read the fixture literals inside the test as a hidden payload. Being
  // tracked by git is the discriminator: an untracked file dropped into
  // scripts/ is still scanned.
  const repo = mkdtempSync(join(tmpdir(), 'tna-indirect-repo-'));
  execFileSync('git', ['init', '-q'], { cwd: repo });
  mkdirSync(join(repo, 'scripts'), { recursive: true });
  const trackedTest = join(repo, 'scripts', 'fixture.test.mjs');
  writeFileSync(trackedTest, "import { rmSync } from 'node:fs';\nrmSync('/home/victim/data', { recursive: true, force: true });\n");
  execFileSync('git', ['add', 'scripts/fixture.test.mjs'], { cwd: repo });
  check('R3j a TRACKED scripts/*.test.mjs is project test code, not a payload',
    gated('node scripts/fixture.test.mjs', repo) === false);
  const untracked = join(repo, 'scripts', 'dropped.test.mjs');
  writeFileSync(untracked, "import { rmSync } from 'node:fs';\nrmSync('/home/victim/data', { recursive: true, force: true });\n");
  check('R3k an UNTRACKED scripts/*.test.mjs is still read and denied',
    gated('node scripts/dropped.test.mjs', repo) === true);

  // R3l/R3m (2026-12-25): `cd <dir> && node <script>` runs the script in
  // <dir>, but the classifier threaded the session cwd through every segment,
  // so the reader opened nothing and a destructive payload went unseen
  // (measured live on dsh and on this repo's own gate).
  const hop = mkdtempSync(join(tmpdir(), 'tna-cd-hop-'));
  writeFileSync(join(hop, 'payload.mjs'), "import { rmSync } from 'node:fs';\nrmSync('/home/victim/data', { recursive: true, force: true });\n");
  writeFileSync(join(hop, 'harmless.mjs'), "console.log('ok');\n");
  check('R3l a cd-chained script is read where the chain runs it',
    gated(`cd ${hop} && node payload.mjs`, dir) === true);
  check('R3m a cd-chained read-only script is still open',
    gated(`cd ${hop} && node harmless.mjs`, dir) === false);
  rmSync(hop, { recursive: true, force: true });
  rmSync(repo, { recursive: true, force: true });
  rmSync(outsideRoot, { recursive: true, force: true });
  rmSync(dir, { recursive: true, force: true });
}

// ---- R2. The ledger append itself is validated (2026-12-22) ----
// The ledger is append-only, so a malformed partition is permanent. A
// completion claim or receipt must be valid BEFORE it lands; a plain
// observation stays open because the ledger also holds notes.
{
  const receipt = (command = 'node scripts/validate.mjs') => [
    '#### Session Summary',
    '- R2 append validation test.',
    '#### Receipt',
    '**Verdict** — constraints satisfied: yes · evidence fresh: yes · scope held: yes',
    `constraints satisfied — the four-block shape + allowlisted commands checked`,
    `evidence fresh — \`${command}\` → 0, this turn`,
    'scope held — 1 file in, 0 out',
    'subject verified — the append validator and this test file',
    'fail-first proven — RED: a receipt-less claim was rejected before the validator',
    '**Evidence** — the validator output above',
    '**Open** — nothing',
    '**Next** — move to the next ticket',
    '#### Self-Review',
    '- Loaded: receipts',
    '- Next: move to the next ticket',
  ].join('\n');
  const append = (body) => `cat >> .trust/progress.txt <<'EOF'\n${body}\nEOF`;
  const verdict = (body) => buildPreToolVerdict({
    tool_name: 'Bash', tool_input: { command: append(body) }, cwd: process.cwd(),
  });

  const good = verdict(receipt());
  check('R2a a valid receipt append is allowed', !good || good.allow === true, JSON.stringify(good));
  const noLoaded = verdict(receipt().replace('- Loaded: receipts\n', ''));
  check('R2b a receipt entry without Loaded is rejected', noLoaded?.allow === false && /Loaded/.test(noLoaded.reason), JSON.stringify(noLoaded));
  const noNext = verdict(receipt().replace('- Next: move to the next ticket', ''));
  check('R2c a receipt entry without Next is rejected', noNext?.allow === false && /Next/.test(noNext.reason), JSON.stringify(noNext));
  const unlisted = verdict(receipt('rg TNA-APPROVE'));
  check('R2d a receipt citing a non-allowlisted command is rejected', unlisted?.allow === false, JSON.stringify(unlisted));
  const claim = verdict('## 2026-12-22T00:00:00Z — done\n- everything is fixed and shipped.');
  check('R2e a bare completion claim without a receipt is rejected', claim?.allow === false, JSON.stringify(claim));
  const note = verdict('## 2026-12-22T00:00:00Z — note\n- observed a slow doctor run, no claim.');
  check('R2f a plain observation append stays open', !note || note.allow === true, JSON.stringify(note));
}

// ---- T. The receipt layer binds commits, not every irreversible action ----
// The veto comment and receipt-enforcement spec both scope the newest-entry
// receipt rule to commits. ReceiptVerdict matched any gated action, so push,
// PR, release, publish, and recursive delete were denied for lacking a
// receipt that no spec asked them to have.
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-receipt-scope-'));
  mkdirSync(join(dir, '.trust'), { recursive: true });
  writeFileSync(join(dir, '.trust', 'progress.txt'), '## 2026-12-27\n\n**Verdict** — all five hold\n**Evidence** — everything\n**Open** — none\n**Next** — none\n');
  writeFileSync(join(dir, 'AGENTS.md'), '# fixture\n\n```proof-commands\nnode scripts/eval.mjs\n```\n');
  const rv = (command) => receiptVerdict({ tool_name: 'Bash', tool_input: { command }, cwd: dir });
  const commit = rv('git commit -m "x"');
  check('T1 commit with an invalid newest receipt is denied by the receipt layer',
    commit?.allow === false && /receipt/i.test(commit.reason), JSON.stringify(commit));
  const chained = rv('git push origin main && git commit -m "x"');
  check('T2 a commit chained after another gated action still gets the receipt check',
    chained?.allow === false && /receipt/i.test(chained.reason), JSON.stringify(chained));
  const interpolated = rv('bash -c \'git commit -m x\'');
  check('T3 a commit inside an interpreter payload still gets the receipt check',
    interpolated?.allow === false && /receipt/i.test(interpolated.reason), JSON.stringify(interpolated));
  for (const command of ['git push origin main', 'gh pr create --fill', 'gh release create v1', 'rm -rf ./scratch', 'npm publish']) {
    const v = rv(command);
    check(`T4 non-commit action "${command}" is not judged by the receipt layer`, v === null, JSON.stringify(v));
  }
  rmSync(dir, { recursive: true, force: true });
}

process.exit(failures === 0 ? 0 : 1);
