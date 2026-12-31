#!/usr/bin/env node
/**
 * Fail-first test for scripts/ledger-append.mjs — R9, one ledger writer.
 * Run: node scripts/ledger-append.test.mjs
 */
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ledgerAppendVerdict } from './gate-veto.mjs';

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const CLI = join(process.cwd(), 'scripts', 'ledger-append.mjs');
const repo = mkdtempSync(join(tmpdir(), 'tna-ledger-append-'));
mkdirSync(join(repo, '.trust'), { recursive: true });
writeFileSync(join(repo, 'AGENTS.md'), '# fixture\n\n```proof-commands\nnode scripts/validate.mjs\n```\n');
const ledger = join(repo, '.trust', 'progress.txt');
writeFileSync(join(repo, '.trust', 'lessons.md'), '# Lessons\nLesson: test = fixture repair | correction = write the lesson same date [2026-12-23]\n');

const entry = [
  '## 2026-12-23',
  '',
  '### Session Summary - fixture',
  '',
  '- Harness: test',
  '- Loaded: receipts',
  '- Ruling: fixture entry',
  '- Recipe: task_type = repair | steps = validate fixture',
  '- Tags: fixture',
  '- Next: none',
  '- Lesson: test = fixture repair | correction = write the lesson same date [2026-12-23]',
  '',
  '#### Receipt',
  '',
  '**Verdict** - fixed the fixture',
  '- constraints satisfied - one',
  '- evidence fresh - `node scripts/validate.mjs` -> 0',
  '- scope held - one',
  '- subject verified - fixture',
  '- fail-first proven - RED before the writer',
  '',
  '**Evidence** - node scripts/validate.mjs -> 0',
  '',
  '**Open** - none',
  '',
  '**Next** - none',
  '',
  '- Loaded: receipts',
  '- Next: none',
  '',
].join('\n');

const run = (text, args = []) => spawnSync(process.execPath, [CLI, ...args], { cwd: repo, input: text, encoding: 'utf8' });

const checked = run(entry, ['--check']);
check('A1 --check validates a good entry without writing', checked.status === 0 && !existsSync(ledger), `${checked.status} ${checked.stderr}`);

const appended = run(entry);
check('A2 a valid entry is appended', appended.status === 0 && readFileSync(ledger, 'utf8').includes('fixture'), `${appended.status} ${appended.stderr}`);
const indexText = existsSync(join(repo, '.trust', 'index.md')) ? readFileSync(join(repo, '.trust', 'index.md'), 'utf8') : '';
check('A2b the same close writes a consistent index line with date, title, verdict and next',
  /- 2026-12-23 — Session Summary - fixture — fixed the fixture — Next: none/.test(indexText), indexText);

const before = readFileSync(ledger, 'utf8');
const noLesson = run(entry.replace(/- Lesson:.*\n/, ''));
check('A7 a repair entry without an inline - Lesson: line is refused and writes nothing',
  noLesson.status === 1 && /Lesson:/.test(noLesson.stderr) && readFileSync(ledger, 'utf8') === before,
  `${noLesson.status} ${noLesson.stderr}`);

writeFileSync(join(repo, '.trust', 'lessons.md'), '# Lessons\nLesson: test = other date | correction = stale [2026-12-22]\n');
const noDatedLesson = run(entry.replace('- Next: none\n\n#### Receipt', '- Next: none\n\n#### Receipt'));
check('A8 a repair entry with a Lesson line but no same-date entry in lessons.md is refused',
  noDatedLesson.status === 1 && /lessons\.md|2026-12-23/.test(noDatedLesson.stderr), `${noDatedLesson.status} ${noDatedLesson.stderr}`);
writeFileSync(join(repo, '.trust', 'lessons.md'), '# Lessons\nLesson: test = fixture repair | correction = write the lesson same date [2026-12-23]\n');

const invalid = run(entry.replaceAll('- Loaded: receipts\n', ''));
check('A3 an invalid entry exits 1 and writes nothing', invalid.status === 1 && readFileSync(ledger, 'utf8') === before, `${invalid.status} ${invalid.stderr}`);

const note = run('## 2026-12-23\n\n- plain observation, no claim.\n');
check('A4 a plain observation is allowed', note.status === 0, `${note.status} ${note.stderr}`);

// A verdict line is a claim even when it avoids the claim vocabulary: "PASS",
// "landed" and "no FAIL" all read as done to a human, so the entry must carry
// a receipt block instead of slipping through as a note.
const verdictOnly = run('## 2026-12-25\n\n**Verdict** — all checks PASS and the fix landed.\n\n- Next: none\n');
check('A6 a Verdict line without a receipt block is refused', verdictOnly.status === 1,
  `${verdictOnly.status} ${verdictOnly.stderr}`);

const variableTarget = ledgerAppendVerdict({
  tool_input: { command: 'T=.trust/progress.txt; echo "Done, all tests pass." >> "$T"' },
  cwd: repo,
});
check('A5 a variable-target ledger append is denied when it cannot be resolved',
  variableTarget?.allow === false, JSON.stringify(variableTarget));

const validAppend = ledgerAppendVerdict({
  tool_input: { command: `cat <<'EOF' >> .trust/progress.txt\n${entry}\nEOF` },
  cwd: repo,
});
check('A6 a valid heredoc receipt append is allowed', validAppend === null, JSON.stringify(validAppend));

rmSync(repo, { recursive: true, force: true });
process.exit(failures ? 1 : 0);
