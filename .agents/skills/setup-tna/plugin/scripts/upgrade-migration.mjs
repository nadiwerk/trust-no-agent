#!/usr/bin/env node
/**
 * Ownership-aware upgrade/migration decisions. Data-only: no installer writes.
 * The caller supplies installed/shipped bytes and recorded ownership hashes.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { terminalSafeText } from './live-host-proof.mjs';
import { readOwnershipRegistry, fileResourceKey } from './ownership-registry.mjs';

/**
 * The refresh install path (origin 2026-10-25, retargeted 2026-11-02):
 * re-run the INSTALL layers against a stamped tree — never the consent flow.
 * Runs for `--from-chat --refresh` AND for a bare `--refresh` on a stamped
 * tree (the bare form is the exact command the doctor's stale-skills warning
 * tells adopters to run — routing it into the consent flow made the named
 * repair a dead end; measured 2026-11-02, pinned by onboarding.test E8).
 * Also writes .trust/tna-version: doctor C6 reads it and nothing else in the
 * CLI ever did, so a successful refresh left the doctor warning "stale"
 * forever. The orchestration returns this module's receipt for the caller.
 */

export const normalizeOwnershipPath = (path) => String(path).replace(/\\/g, '/');

function fileHash(path) {
  try { return createHash('sha256').update(readFileSync(path)).digest('hex'); } catch { return ''; }
}

export function adapterRefreshDecision({ label, dest, installed, shipped, recorded, owned, adoptLegacyAdapters = false }) {
  if (installed === shipped) {
    return { action: 'current', message: `Hook (${label}): already current at ${dest}.` };
  }
  // The shared ownership registry outlives the project stamp: a stale stamp
  // (an older release's hash) must not mark installer-written bytes as
  // customized. Matching the registry record is installer ownership, so the
  // refresh may replace them. Checked before the project-stamp comparison.
  const ownedHash = owned ?? (readOwnershipRegistry().registry?.resources?.[fileResourceKey(dest)]?.hash || '');
  if (ownedHash && installed === ownedHash) {
    return {
      action: 'refresh',
      message: `Hook (${label}): refreshed at ${dest} (was ${installed.slice(0, 12)}, now ${shipped.slice(0, 12)}).`,
    };
  }
  if (recorded && installed !== recorded) {
    return {
      action: 'customized',
      message: `Hook (${label}): ${dest} was customized (installed bytes differ from the recorded installer-owned hash) — preserved; merge your patch into the shipped adapter or remove it, then re-run --refresh.`,
    };
  }
  // Customized only when the bytes match neither the ownership registry nor
  // the project stamp.
  if (!recorded && !ownedHash && !adoptLegacyAdapters) {
    return {
      action: 'customized',
      message: `Hook (${label}): ${dest} has no ownership record — preserved; if it is installer-owned, re-run with --adopt-legacy-adapters; otherwise merge or remove it, then re-run --refresh.`,
    };
  }
  return {
    action: 'refresh',
    message: `Hook (${label}): refreshed at ${dest} (was ${installed.slice(0, 12)}, now ${shipped.slice(0, 12)}).`,
  };
}

export function findObsoleteAdapters({ recordedAdapterHashes, currentDestinations }) {
  const obsolete = [];
  for (const [path, recorded] of Object.entries(recordedAdapterHashes || {})) {
    if (!existsSync(path) || currentDestinations.has(normalizeOwnershipPath(path))) continue;
    obsolete.push({ path, customized: fileHash(path) !== recorded });
  }
  return obsolete;
}

export function migrationReceiptLines({ customizedCount = 0, obsoleteAdapters = [] }) {
  return [
    ...(customizedCount ? [`  Customized: ${customizedCount} adapter(s) preserved — merge or remove the local patch, then re-run --refresh.`] : []),
    ...obsoleteAdapters.map((o) => o.customized
      ? `  Obsolete (customized): ${terminalSafeText(o.path)} is no longer shipped but differs from its recorded bytes — preserved; merge or remove it manually.`
      : `  Obsolete: ${terminalSafeText(o.path)} is installer-owned and no longer shipped — safe to remove after verifying the replacement; refresh never deletes it.`),
  ];
}

export function formatRefreshReceipt({
  consentedAt,
  refreshedCount,
  copiedCount,
  driftedCount,
  customizedCount,
  obsoleteAdapters,
  skillsCopied,
  skillsSkipped,
  harnessState,
  repositoryLine,
  recordedRepositoryReason,
  readinessLines,
}) {
  return [
    '',
    'Receipt',
    `  Consented: unchanged (consent was recorded ${consentedAt ? terminalSafeText(consentedAt).slice(0, 10) : 'earlier'}; --refresh never re-asks).`,
    `  Refreshed: ${refreshedCount} adapter(s) updated to the shipped copy; ${copiedCount} newly installed.`,
    ...(driftedCount ? [`  Drift: ${driftedCount} adapter(s) still differ (write failed?) — re-run --refresh.`] : []),
    ...migrationReceiptLines({ customizedCount, obsoleteAdapters }),
    `  Skills: ${skillsCopied} installed, ${skillsSkipped} already present (left untouched).`,
    `  Harness-level enforcement: ${harnessState}${driftedCount ? ' — adapter drift remains' : ''}`,
    `  Repository git-hook enforcement: ${repositoryLine}${recordedRepositoryReason}`,
    ...readinessLines,
    '  Next: node scripts/doctor.mjs to confirm every adapter is current.',
  ].join('\n');
}
