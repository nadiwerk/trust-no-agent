#!/usr/bin/env node
/**
 * Ticket 07 seams: documented tree-style ledger bullets and the explicit
 * platform/shell matrix. Zero dependencies.
 * Run: node scripts/platform-ledger-compat.test.mjs
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditLedger, parseLoadedTokens } from './ledger-audit.mjs';
import { lintLedger } from './ledger-lint.mjs';
import { installPlan } from './update-install.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const TODAY = new Date('2026-12-12T00:00:00Z');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const entry = (loaded, next, tail = '') => `## 2026-12-12\n\n### Session Summary - unit\n- Root cause found: selector leaked\n${loaded}\n${next}\n${tail}`;
const auditKinds = (text) => auditLedger({ ledgerText: text, today: TODAY }).findings.map((f) => f.kind);
const canonical = entry('- Loaded: receipts', '- Next: none');
const tree = entry('|- Loaded: receipts', '|- Next: none');

// ---- AC13. Canonical and documented tree-style bullets are semantically equivalent ----
{
  const ck = auditKinds(canonical);
  const tk = auditKinds(tree);
  check('L1 canonical dash bullets pass the audit', !ck.includes('loaded-gap') && !ck.includes('next-gap'), JSON.stringify(ck));
  check('L2 documented |- bullets pass the same audit gates', !tk.includes('loaded-gap') && !tk.includes('next-gap'), JSON.stringify(tk));
  check('L3 tree-style Loaded preserves the parsed skill tokens', parseLoadedTokens(tree).includes('receipts'), JSON.stringify(parseLoadedTokens(tree)));

  const cLint = lintLedger(canonical).findings;
  const tLint = lintLedger(tree).findings;
  check('L4 canonical bullets are structurally clean', cLint.length === 0, JSON.stringify(cLint));
  check('L5 documented |- bullets are structurally clean', tLint.length === 0, JSON.stringify(tLint));

  const missingNext = entry('|- Loaded: receipts', '|- Harness: devin');
  check('L6 tree-style body still demands the semantic Next field', auditKinds(missingNext).includes('next-gap'), JSON.stringify(auditKinds(missingNext)));
  const malformed = entry('|-- Loaded: receipts', '- Next: none');
  check('L7 malformed tree prefixes are not accepted as the safe variant', auditKinds(malformed).includes('loaded-gap'), JSON.stringify(auditKinds(malformed)));
}

{
  const doc = readFileSync(join(ROOT, 'docs', 'installation.md'), 'utf8');
  check('L8 installation ledger contract documents the accepted |- variant',
    /\|-\s+Loaded:/i.test(doc) && /\|-\s+Next:/i.test(doc), 'missing tree-style ledger guidance');
}

// ---- AC14. Platform matrix is documented and unsupported combinations are named ----
let platformSupport = null;
let shellSupport = null;
let renderHarnessReadinessMatrix = null;
try {
  ({ platformSupport, shellSupport, renderHarnessReadinessMatrix } = await import('./harness-readiness-matrix.mjs'));
} catch { /* reported by the checks below */ }

{
  const docPath = join(ROOT, 'docs', 'platform-matrix.md');
  const doc = existsSync(docPath) ? readFileSync(docPath, 'utf8') : '';
  check('P1 the platform matrix is documented', Boolean(doc), docPath);
  check('P2 the matrix names Linux and Windows as supported', /Linux.*supported/i.test(doc) && /Windows.*supported/i.test(doc), doc.slice(0, 300));
  check('P3 the matrix names macOS tier-2 and unsupported combinations explicitly',
    /macOS.*tier-2/i.test(doc) && /unsupported/i.test(doc), doc.slice(0, 500));
  check('P4 the matrix names harness shell surfaces and unsupported shells',
    /Devin/i.test(doc) && /PowerShell/i.test(doc) && /OMO|no mechanical shell veto/i.test(doc), doc.slice(0, 700));
}

{
  const linux = platformSupport?.('linux');
  const windows = platformSupport?.('win32');
  const mac = platformSupport?.('darwin');
  const freebsd = platformSupport?.('freebsd');
  check('P5 Linux is a supported platform', linux?.state === 'supported', JSON.stringify(linux));
  check('P6 Windows is a supported platform', windows?.state === 'supported', JSON.stringify(windows));
  check('P7 macOS is explicitly tier-2, not silently supported', mac?.state === 'tier-2', JSON.stringify(mac));
  check('P8 an unknown OS produces a named unsupported state', freebsd?.state === 'unsupported' && /unsupported/i.test(freebsd?.reason ?? ''), JSON.stringify(freebsd));

  const claudeBash = shellSupport?.('claude', 'bash');
  const devinPwsh = shellSupport?.('devin', 'powershell');
  const omo = shellSupport?.('omo', 'bash');
  check('P9 a declared harness shell surface is supported', claudeBash?.state === 'supported', JSON.stringify(claudeBash));
  check('P10 a shell the harness does not expose is named unsupported', devinPwsh?.state === 'unsupported' && /does not expose/i.test(devinPwsh?.reason ?? ''), JSON.stringify(devinPwsh));
  check('P11 a harness with no mechanical shell veto is named unsupported', omo?.state === 'unsupported' && /no mechanical shell veto/i.test(omo?.reason ?? ''), JSON.stringify(omo));

  const dshPwsh = shellSupport?.('dsh', 'pwsh');
  const claudeCmd = shellSupport?.('claude', 'cmd');
  const opencodeShell = shellSupport?.('opencode', 'shell');
  const codexPwsh = shellSupport?.('codex', 'powershell');
  check('P11a pwsh is normalized to the PowerShell surface', dshPwsh?.state === 'supported', JSON.stringify(dshPwsh));
  check('P11b cmd is named unsupported on a declared harness', claudeCmd?.state === 'unsupported' && /does not expose/i.test(claudeCmd?.reason ?? ''), JSON.stringify(claudeCmd));
  check('P11c OpenCode V2 shell tool is a supported surface', opencodeShell?.state === 'supported', JSON.stringify(opencodeShell));
  check('P11d Codex native PowerShell is named unsupported', codexPwsh?.state === 'unsupported' && /does not expose/i.test(codexPwsh?.reason ?? ''), JSON.stringify(codexPwsh));

  const matrix = renderHarnessReadinessMatrix?.([], { readinessHarness: 'unknown' }) ?? [];
  const expected = process.platform === 'linux' || process.platform === 'win32' ? 'supported' : process.platform === 'darwin' ? 'tier-2' : 'unsupported';
  check('P14 doctor matrix names the current platform state', matrix.some((line) => line.includes(`platform: ${process.platform} — ${expected}`)), matrix.join(' | '));
}

{
  const win = installPlan({ platform: 'win32', projectsRoot: 'C:/u/projects', upstreamUrl: 'https://example.test/CHANGELOG.md' });
  const linux = installPlan({ platform: 'linux', projectsRoot: '/u/projects', upstreamUrl: 'https://example.test/CHANGELOG.md' });
  check('P12 Windows path shape reaches the scheduler plan unchanged', win.backend === 'schtasks' && win.command.includes('C:/u/projects'), win.command);
  check('P13 Linux path shape reaches the scheduler plan unchanged', linux.backend === 'cron' && linux.command.includes('/u/projects'), linux.command);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
