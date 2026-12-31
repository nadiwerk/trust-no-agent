#!/usr/bin/env node
/**
 * Fail-first test for scripts/secrets-scan.mjs — the prose-to-gate secrets check.
 * Zero dependencies. Run: node scripts/secrets-scan.test.mjs
 *
 * Seam: scanText(text, label) — finds real secret material (private-key
 * blocks, provider tokens, literal credential assignments) and stays quiet on
 * placeholders. Fixture strings are built by concatenation so this test file
 * itself never trips the scanner.
 */
import { readFileSync, mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { gitSpawn } from './test-fixtures/hermetic-git.mjs';
import { scanText } from './secrets-scan.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

// Build every fixture by concatenation — the scanner must never find its own test file.
const GHP = 'ghp_' + 'A'.repeat(36);
const SK = 'sk-' + 'B'.repeat(24);
const AKIA = 'AKIA' + 'C'.repeat(16);
const PEM = '-----BEGIN ' + 'PRIVATE KEY-----';
const ASSIGN = 'api_key = "' + 'D'.repeat(24) + '"';

// ---- A. Real secret shapes are found ----
{
  const hits = scanText(`token = "${GHP}"\n`, 'a.js');
  check('A1 GitHub PAT found', hits.length > 0 && hits[0].includes('a.js'), JSON.stringify(hits));
}
{
  const hits = scanText(`const k = "${SK}";\n${PEM}\nrest\n`, 'b.js');
  check('A2 sk- token and PEM block found', hits.length >= 2, JSON.stringify(hits));
}
{
  const hits = scanText(`aws = "${AKIA}"\n${ASSIGN}\n`, 'c.js');
  check('A3 AWS key + literal credential assignment found', hits.length >= 2, JSON.stringify(hits));
}

// ---- B. Placeholders and non-secrets stay quiet ----
{
  const quiet = [
    'api_key = "your-api-key-here"',
    'password = "<redacted>"',
    'token = process.env.MY_TOKEN',
    'apiKey: "$API_KEY"',
    'secret = "changeme"',
    'const ref = "ghp_..." — placeholder',
    'OPENAI_API_KEY= (empty)',
  ];
  const hits = scanText(quiet.join('\n'), 'd.md');
  check('B placeholders produce no findings', hits.length === 0, JSON.stringify(hits));
}

// ---- C. Findings carry the label + line ----
{
  const hits = scanText(`line1\nx = "${GHP}"\nline3\n`, 'myfile.txt');
  check('C finding names file and line number',
    hits.length === 1 && /myfile\.txt:2/.test(hits[0]), JSON.stringify(hits));
}

// ---- D. Self-scan: the scanner's own pattern table must never trip it ----
{
  const src = readFileSync(join(ROOT, 'scripts', 'secrets-scan.mjs'), 'utf8');
  const hits = scanText(src, 'secrets-scan.mjs');
  check('D scanner pattern table survives its own scan', hits.length === 0, JSON.stringify(hits));
}

// ---- E. CLI input failures are explicit, not false OK ----
const HERE = join(ROOT, 'scripts');
const makeRoot = () => {
  const root = mkdtempSync(join(tmpdir(), 'secrets-scan-'));
  mkdirSync(join(root, 'scripts'));
  copyFileSync(join(HERE, 'secrets-scan.mjs'), join(root, 'scripts', 'secrets-scan.mjs'));
  return root;
};
const runCli = (root, args, { env = process.env } = {}) => {
  const r = spawnSync(process.execPath, ['scripts/secrets-scan.mjs', ...args], { cwd: root, encoding: 'utf8', env });
  return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
};
const gitIn = (root, args) => {
  const r = gitSpawn(args, { cwd: root });
  if (r.status !== 0) throw Error(`git ${args.join(' ')}: ${r.stderr}`);
};
{
  const root = makeRoot();
  const r = runCli(root, ['--tree']);
  check('E1 --tree outside a git repository fails explicitly (exit 1), never OK',
    r.code === 1 && /FAIL/i.test(r.out) && /git|tracked|repository/i.test(r.out) && !/^OK:/m.test(r.out),
    `code=${r.code} out=${r.out}`);
  rmSync(root, { recursive: true, force: true });
}
{
  const root = makeRoot();
  const noGit = join(root, 'no-git-bin');
  mkdirSync(noGit);
  const env = { ...process.env, PATH: noGit };
  const tree = runCli(root, ['--tree'], { env });
  const staged = runCli(root, ['--staged'], { env });
  check('E2 --tree fails when git is absent from PATH',
    tree.code === 1 && /FAIL/i.test(tree.out) && !/^OK:/m.test(tree.out),
    `code=${tree.code} out=${tree.out}`);
  check('E2b --staged fails when git is absent from PATH',
    staged.code === 1 && /FAIL/i.test(staged.out) && !/^OK:/m.test(staged.out),
    `code=${staged.code} out=${staged.out}`);
  rmSync(root, { recursive: true, force: true });
}
{
  const root = makeRoot();
  gitIn(root, ['init', '-q']);
  const r = runCli(root, ['--tree']);
  check('E3 an empty git repository is a legitimate empty tree (OK, exit 0)',
    r.code === 0 && /^OK:/m.test(r.out), `code=${r.code} out=${r.out}`);
  rmSync(root, { recursive: true, force: true });
}
{
  const root = makeRoot();
  gitIn(root, ['init', '-q']);
  gitIn(root, ['config', 'user.email', 'fixture@example.com']);
  gitIn(root, ['config', 'user.name', 'Fixture']);
  writeFileSync(join(root, 'safe.txt'), 'hello\n');
  gitIn(root, ['add', '.']);
  gitIn(root, ['commit', '-q', '-m', 'init']);
  const bad = runCli(root, ['--base', 'DOES_NOT_EXIST']);
  check('E4 an unresolvable --base range fails explicitly (exit 1), never OK',
    bad.code === 1 && /FAIL/i.test(bad.out) && /DOES_NOT_EXIST|range|diff|unresolvable/i.test(bad.out) && !/^OK:/m.test(bad.out),
    `code=${bad.code} out=${bad.out}`);
  const ok = runCli(root, ['safe.txt']);
  check('E5 a readable clean file exits 0 with OK', ok.code === 0 && /^OK:/m.test(ok.out), `code=${ok.code} out=${ok.out}`);
  const missing = runCli(root, ['missing-file.txt']);
  check('E6 a named file that does not exist fails explicitly (exit 1), never OK',
    missing.code === 1 && /FAIL/i.test(missing.out) && /missing-file\.txt/.test(missing.out) && !/^OK:/m.test(missing.out),
    `code=${missing.code} out=${missing.out}`);
  rmSync(root, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
