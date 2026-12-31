#!/usr/bin/env node
/**
 * secrets-scan.mjs — the prose-to-gate secrets check (process pack item 4).
 *
 * pr-flow already says "secrets scan before push" — this is the mechanism that
 * makes the sentence real. Zero-dependency regex scan over added lines (staged
 * diff) or whole files; precision first — a placeholder like "your-api-key"
 * or an env reference is not a secret, and a scanner that cries wolf gets
 * bypassed, which is the actual failure mode.
 *
 * CLI:
 *   node scripts/secrets-scan.mjs --staged   scan added lines of staged diff
 *   node scripts/secrets-scan.mjs <files..>  scan whole files
 *   node scripts/secrets-scan.mjs --base <ref>  scan added lines vs <ref>
 * Exit 1 on any finding.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const PROVIDER_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /ghp_[A-Za-z0-9]{36}/,
  /github_pat_[A-Za-z0-9_]{22,}/,
  /sk-[A-Za-z0-9]{20,}/,
  /sk-ant-[A-Za-z0-9-]{20,}/,
  /AKIA[0-9A-Z]{16}/,
  /xox[baprs]-[A-Za-z0-9-]{10,}/,
];

// Credential-looking assignments with a literal value long enough to matter.
const ASSIGNMENT = /(?:password|passwd|secret|api[_-]?key|apikey|access[_-]?token|auth[_-]?token|private[_-]?key)\s*[:=]\s*['"]([^'"]{8,})['"]/i;

// Values that are placeholders, not secrets.
const PLACEHOLDER = /^(your[-_ ]|you[-_ ]|change|changeme|xxx|test|example|dummy|fake|placeholder|redacted|insert|todo|none|null|<|\$|\{)/i;

export function scanText(text, label = '<text>') {
  const findings = [];
  const lines = String(text).split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const p of PROVIDER_PATTERNS) {
      if (p.test(line)) { findings.push(`${label}:${i + 1}: provider-token pattern (${p.source.slice(0, 30)}…)`); break; }
    }
    const m = ASSIGNMENT.exec(line);
    if (m && !PLACEHOLDER.test(m[1].trim())) {
      findings.push(`${label}:${i + 1}: literal credential assignment (${m[1].slice(0, 4)}…)`);
    }
  }
  return findings;
}

function addedLines(diffText) {
  return diffText.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).map((l) => l.slice(1)).join('\n');
}

// ---- CLI ----
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const errDetail = (error) => String(error?.stderr ?? error?.message ?? error).trim().split('\n').slice(0, 3).join(' | ');
  let findings = [];
  let unreadable = [];
  if (args.includes('--tree')) {
    let tracked;
    try {
      tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).split('\n').filter(Boolean);
    } catch (error) {
      console.error(`FAIL: git ls-files failed — cannot read the tracked file list (${errDetail(error) || 'git unavailable'}); refusing a silent OK`);
      process.exit(1);
    }
    for (const f of tracked) {
      if (/\.(png|jpg|jpeg|gif|ico|woff2?|ttf|otf|lock|min\.js|min\.css)$/i.test(f)) continue;
      const p = join(ROOT, f);
      if (!existsSync(p)) continue;
      try { findings.push(...scanText(readFileSync(p, 'utf8'), f)); } catch { /* binary */ }
    }
  } else if (args.includes('--staged') || args.includes('--base')) {
    const baseIdx = args.indexOf('--base');
    const gitArgs = baseIdx >= 0 ? ['diff', `${args[baseIdx + 1]}...HEAD`, '-U0'] : ['diff', '--staged', '-U0'];
    let diff;
    try {
      diff = execFileSync('git', gitArgs, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      console.error(`FAIL: git ${gitArgs.join(' ')} failed — cannot read the changed lines (${errDetail(error) || 'git unavailable'}); refusing a silent OK`);
      process.exit(1);
    }
    findings = scanText(addedLines(diff), 'diff');
  } else {
    const files = args.filter((a) => !a.startsWith('--'));
    if (!files.length) {
      console.error('FAIL: no scan mode (--tree/--staged/--base) or file paths given');
      process.exit(1);
    }
    for (const f of files) {
      if (!existsSync(f)) {
        unreadable.push(f);
        continue;
      }
      try { findings.push(...scanText(readFileSync(f, 'utf8'), f)); } catch (error) {
        unreadable.push(`${f} (${errDetail(error)})`);
      }
    }
  }
  for (const f of findings) console.error(`SECRET? ${f}`);
  if (unreadable.length) {
    for (const f of unreadable) console.error(`FAIL: cannot read input file ${f}`);
    process.exit(1);
  }
  if (findings.length) {
    console.error(`FAIL: ${findings.length} possible secret(s) — verify each before dismissing`);
    process.exit(1);
  }
  console.log('OK: no secret patterns found.');
}
