#!/usr/bin/env node
/**
 * Fail-first witness for the widened covered-action taxonomy (commit-signoff
 * hardening, ticket 02 / spec section 4, CS15).
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * Before this ticket the gate covered `git commit`, `git push`, the publish
 * spellings, `gh pr merge`, `gh release create`, and the recursive-delete
 * family — and nothing else. Measured open on 0c18d8e: `git merge`,
 * `git reset --hard`, `git clean -fdx`, `git branch -D`, `git tag -d`,
 * `gh pr create`, `gh release delete`, the unpublish spellings, every TNA
 * installer entrypoint that writes shared user-level state, and any
 * copy/move/rsync or write/edit landing inside a shared root. Each is an
 * irreversible or shared-state action the owner's sign-off rule names, and
 * each sailed through the gate with no evidence at all.
 *
 * The fixtures are the shared corpus (test-fixtures/action-corpus.mjs) so the
 * canonical truth table and the cross-adapter parity table can never drift
 * apart. This file pins the CANONICAL half: exact classification labels, plus
 * the tool-level write surface through classifyAction.
 *
 * Zero dependencies. Run: node scripts/action-taxonomy.test.mjs
 */
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TAXONOMY_CORPUS, TAXONOMY_TOOL_CASES } from './test-fixtures/action-corpus.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const { matchesAnyCommand, classifyAction } = await import(pathToFileURL(join(ROOT, 'scripts', 'action-gate.mjs')).href);

// ---- A. Command taxonomy truth table (canonical) ----
// Every corpus command classifies to exactly its labeled action — a variant
// spelling of the same action carries the action's label, and a negative case
// classifies to nothing at all.
{
  const wrong = [];
  for (const { c, hit, why } of TAXONOMY_CORPUS) {
    const got = matchesAnyCommand(c);
    if (got !== hit) wrong.push(`${JSON.stringify(c)} (${why}): expected ${JSON.stringify(hit)}, got ${JSON.stringify(got)}`);
  }
  check(`A1 canonical taxonomy matches the corpus on ${TAXONOMY_CORPUS.length} commands`,
    wrong.length === 0, wrong.slice(0, 8).join(' | '));
}

// ---- B. Gated means gated: positive corpus entries deny without evidence ----
// Classification is only half the contract — a hit must actually close the
// gate for a bash call carrying no evidence, exactly like `git commit` does.
{
  const open = [];
  for (const { c, hit, why } of TAXONOMY_CORPUS) {
    if (hit === null) continue;
    const v = classifyAction({ tool: 'bash', args: { command: c }, evidence: {} });
    if (!v.gated) open.push(`${JSON.stringify(c)} (${why})`);
  }
  check(`B1 every positive corpus command is gated without evidence`, open.length === 0, open.slice(0, 6).join(' | '));
}

// ---- C. Negative corpus entries stay open ----
{
  const closed = [];
  for (const { c, hit, why } of TAXONOMY_CORPUS) {
    if (hit !== null) continue;
    const v = classifyAction({ tool: 'bash', args: { command: c }, evidence: {} });
    if (v.gated) closed.push(`${JSON.stringify(c)} (${why}): ${v.reason}`);
  }
  check(`C1 every negative corpus command stays open`, closed.length === 0, closed.slice(0, 6).join(' | '));
}

// ---- D. Tool-level shared-root writes ----
// A `write`/`edit` landing inside a shared user-level root is the same action
// as the installer's writes — the tool the bytes arrive through changes
// nothing about where they land.
{
  const wrong = [];
  for (const { tool, args, hit, why } of TAXONOMY_TOOL_CASES) {
    const v = classifyAction({ tool, args, evidence: {} });
    const expected = hit !== null;
    if (v.gated !== expected) wrong.push(`${tool} ${JSON.stringify(args.filePath)} (${why}): expected gated=${expected}, got ${v.gated} — ${v.reason}`);
  }
  check(`D1 write/edit tools classify shared-root targets on ${TAXONOMY_TOOL_CASES.length} cases`,
    wrong.length === 0, wrong.slice(0, 6).join(' | '));
}

// ---- E. cwd threads through the production decision path (roast r2) ----
// classifyAction accepts cwd, but the production entry — decideBefore — is
// what hook runtimes actually call. A relative copy/move destination only
// resolves against the directory the shell stands in, so a decideBefore that
// drops it silently degrades the shared-root family to absolute spellings.
// The fixture needs no filesystem: resolution is pure string logic, so a
// nonexistent path inside a shared root works as the cwd.
{
  const { decideBefore } = await import(pathToFileURL(join(ROOT, 'scripts', 'tna-gate.mjs')).href);
  const insideShared = join(homedir(), '.tna', 'some-project');
  const rel = decideBefore({ dir: insideShared, tool: 'bash', args: { command: 'cp payload dest' } });
  check('E1 decideBefore gates a relative cp dest when cwd is inside a shared root',
    rel.allow === false, JSON.stringify(rel));
  const ordinary = decideBefore({ dir: '/tmp', tool: 'bash', args: { command: 'cp payload dest' } });
  check('E2 the same command stays open from an ordinary cwd',
    ordinary.allow === true, JSON.stringify(ordinary));
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
