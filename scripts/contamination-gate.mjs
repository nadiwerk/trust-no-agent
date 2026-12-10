#!/usr/bin/env node
/**
 * contamination-gate — no third-party skill names, no machine-local artifacts
 * in the shipped surface (standing goal: no-local-no-third-party-in-shipped-surface).
 *
 * Why mechanical: vigilance failed once — personal stack rules rode the release
 * train into the public repo because nothing scanned for them. Prose rules get
 * forgotten; a gate wired into pre-push and CI cannot be. The scan reads
 * COMMITTED bytes (the committed-state doctrine: the push ships the committed
 * tree, so that is what must be clean), plus ref names at push time.
 *
 * Baseline ratchet: deploying a gate on a tree that is dirty BY DESIGN (the
 * rebirth sanitizes it ticket by ticket) needs no flag day. Pinned file:line
 * positions in scripts/contamination-baseline.json are suppressed as known;
 * anything else fails. Positions carry no names — the baseline itself stays
 * clean. Ticket 3 is done when the baseline ratchets to empty.
 *
 * Self-exemption: the gate's own files name the patterns as data. They are
 * exempt by exact path — the exemption list is small, reviewed, and pinned
 * by the test.
 *
 * CLI: node scripts/contamination-gate.mjs [ref]   (default HEAD, cwd repo)
 * Exit 1 when fresh violations exist. Pure parts exported for the test.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Third-party skill/repo names that must never ship as product content. */
const THIRD_PARTY = [
  [/\bpoteto(?:-mode)?\b/i, 'poteto/poteto-mode'],
  [/\b[ptm]stack\b/i, 'pstack/tstack/mstack'],
  [/\bsuperpowers\b/i, 'superpowers'],
  [/\bmattpocock\b/i, 'mattpocock'],
  [/\baddyosmani\b/i, 'addyosmani'],
  [/\bagent-skills\b/i, 'agent-skills'],
  [/\bfile-pr\b/i, 'file-pr'],
  [/\bbabysit-pr\b/i, 'babysit-pr'],
  [/\bbatch-merge\b/i, 'batch-merge'],
  [/\bleaving-pr-comments\b/i, 'leaving-pr-comments'],
  [/\bengineering-small-prs\b/i, 'engineering-small-prs'],
  [/\bsubagent-split-check\b/i, 'subagent-split-check'],
  [/\blong-command-check\b/i, 'long-command-check'],
  [/\bno-comments\b/i, 'no-comments'],
  [/\bunslop\b/i, 'unslop'],
  [/\btechnical-writing\b/i, 'technical-writing'],
  [/\bcouncil\b/i, 'council'],
];

/** Machine-local artifacts — proof that personal state leaked into product. */
const MACHINE_LOCAL = [
  [/[A-Za-z]:\\Users\\(?![…<])/, 'windows user path'],
  [/\/[a-z]\/Users\/(?![…<])/i, 'git-bash user path'],
  [/\/Users\/Lenovo\b/, 'mac-style machine path'],
  [/\.zeron[\/\\]/i, '.zeron worktree path'],
  [/Synara[ -]checkpoint/i, 'synara checkpoint ref'],
  [/\bthr_[a-z0-9]{6,}\b/, 'thread id'],
  [/\bbb\/[\w-]*thr_/, 'bb thread branch'],
];

const DENY = [...THIRD_PARTY, ...MACHINE_LOCAL];

/**
 * Exact relpaths exempt from scanning — a file list, never a pattern, so the
 * exception surface cannot grow by accident. README: the owner's explicit
 * carve-out. NOTICE.md: the attribution document — naming upstream sources is
 * its function. The two research/eval docs: comparative-evidence documents whose
 * function requires citing sources (owner-approved 2026-12-08). Self-exemption:
 * the gate's own files carry the patterns as data.
 */
export const WHITELIST = new Set([
  'README.md',
  'NOTICE.md',
  'docs/research-external-workflows.md',
  'evals/cross-workflow.md',
  'scripts/contamination-gate.mjs',
  'scripts/contamination-gate.test.mjs',
  'scripts/contamination-baseline.json',
]);

const norm = (p) => String(p).replace(/\\/g, '/').replace(/^\.\//, '');

/**
 * The content anchor of a pin. A baseline that stores line NUMBERS breaks on
 * every insertion above the pin — measured 2026-12-10: the 23-line [1.1.0]
 * CHANGELOG entry shifted all ten pins +23 and the release commit failed its
 * own gate. Hashing the line's content instead means only editing the line
 * itself invalidates the pin, which is exactly the re-review trigger a pin
 * should be. 16 hex chars of sha256: collision resistance is irrelevant here,
 * the adversary is drift, not attackers.
 */
export function hashLine(line) {
  return createHash('sha256').update(String(line)).digest('hex').slice(0, 16);
}

/** @returns {{file:string,line:number,pattern:string,text:string}[]} */
export function scanContent(text, relpath) {
  const rel = norm(relpath);
  if (WHITELIST.has(rel)) return [];
  const out = [];
  const lines = String(text ?? '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    for (const [re, label] of DENY) {
      if (re.test(lines[i])) {
        out.push({ file: rel, line: i + 1, pattern: label, text: lines[i].trim().slice(0, 120), hash: hashLine(lines[i]) });
        break;
      }
    }
  }
  return out;
}

/** Scan a ref name (branch/tag) — no whitelist applies to names. */
export function scanRefName(ref) {
  const out = [];
  for (const [re, label] of DENY) {
    if (re.test(String(ref))) out.push({ file: `(ref ${ref})`, line: 0, pattern: label, text: String(ref) });
  }
  return out;
}

const isBinary = (s) => s.slice(0, 8000).includes('\\0');
const CAP = 1024 * 1024;

/**
 * Scan the committed tree of `root` at `ref` — bytes as committed, never the
 * working tree. @returns {{violations:Array, filesScanned:number}}
 */
export function scanTree(root, ref = 'HEAD') {
  const git = (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  // Dedupe by blob hash — the mirror layout duplicates the same bytes across
  // many paths, so scanning per-path would multiply the cost for nothing.
  const listing = git(['ls-tree', '-r', ref]);
  const entries = [];
  for (const line of listing.split('\n')) {
    const m = /^\d+ \w+ ([0-9a-f]{40})\t(.+)$/.exec(line);
    if (m) entries.push({ hash: m[1], path: m[2] });
  }
  const byHash = new Map();
  for (const e of entries) {
    if (!byHash.has(e.hash)) byHash.set(e.hash, []);
    byHash.get(e.hash).push(e.path);
  }
  const violations = [];
  const blobsScanned = new Set();
  for (const [hash, paths] of byHash) {
    let content;
    try { content = git(['show', hash]); } catch { continue; }
    if (content.length > CAP || isBinary(content)) continue;
    blobsScanned.add(hash);
    for (const p of paths) violations.push(...scanContent(content, p));
  }
  return { violations, filesScanned: blobsScanned.size };
}

/**
 * Partition violations by baseline pins ({relpath: [hash,...]}). Pinned
 * content is known; everything else is fresh and fails the gate. Legacy
 * numeric (positional) pins never match — they are the fragile format this
 * gate migrated away from, and silently honoring them would re-import the
 * release-shift bug. The CLI reports them so the migration is loud.
 */
export function applyBaseline(violations, baseline = {}) {
  const known = [];
  const fresh = [];
  for (const v of violations) {
    const pins = (baseline[v.file] ?? []).filter((p) => typeof p === 'string');
    (pins.includes(v.hash) ? known : fresh).push(v);
  }
  return { known, fresh };
}

/** Count legacy numeric pins — the CLI surfaces them so they cannot rot silently. */
export function legacyPinCount(baseline = {}) {
  let n = 0;
  for (const lines of Object.values(baseline)) {
    for (const p of Array.isArray(lines) ? lines : []) if (typeof p === 'number') n++;
  }
  return n;
}

// ---- CLI ----
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const ref = args.find((a) => !a.startsWith('--')) ?? 'HEAD';
  const baselinePath = join(ROOT, 'scripts', 'contamination-baseline.json');
  if (args.includes('--write-baseline')) {
    const { violations } = scanTree(process.cwd(), ref);
    const pins = {};
    for (const v of violations) {
      if (!(pins[v.file] ??= []).includes(v.hash)) pins[v.file].push(v.hash);
    }
    for (const k of Object.keys(pins)) pins[k].sort();
    writeFileSync(baselinePath, JSON.stringify(pins, null, 1) + '\n');
    console.log(`baseline written: ${Object.keys(pins).length} file(s), ${violations.length} pinned hash(es) — content anchors, never names or positions`);
    process.exit(0);
  }
  let baseline = {};
  if (existsSync(baselinePath)) {
    try { baseline = JSON.parse(readFileSync(baselinePath, 'utf8')); } catch { /* malformed = no pins */ }
  }
  const { violations, filesScanned } = scanTree(process.cwd(), ref);
  const { known, fresh } = applyBaseline(violations, baseline);
  for (const v of fresh) console.log(`FRESH  ${v.file}:${v.line} [${v.pattern}] ${v.text}`);
  const legacy = legacyPinCount(baseline);
  if (legacy) console.log(`LEGACY-PINS ${legacy} numeric positional pin(s) ignored — rewrite with --write-baseline (positional pins are the release-shift bug)`);
  const stale = [];
  const seen = new Set(violations.map((v) => `${v.file}:${v.hash}`));
  for (const [f, lines] of Object.entries(baseline)) {
    for (const l of Array.isArray(lines) ? lines : []) if (typeof l === 'string' && !seen.has(`${f}:${l}`)) stale.push(`${f}:${l.slice(0, 8)}`);
  }
  if (stale.length) console.log(`STALE-PINS ${stale.length} — baseline positions now clean, ratchet them out: ${stale.slice(0, 5).join(', ')}`);
  console.log(`scanned ${filesScanned} committed file(s) at ${ref}: ${fresh.length} fresh, ${known.length} known-suppressed`);
  if (fresh.length) { console.error('FAIL: contamination gate'); process.exit(1); }
  console.log('OK: no fresh contamination in committed tree');
}
