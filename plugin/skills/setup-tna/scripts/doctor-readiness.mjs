/**
 * doctor-readiness.mjs — the harness-readiness and install-currency lane.
 *
 * Extracted from doctor.mjs in the lane-splitting refactor (whale paydown,
 * same F29 pattern as gate-hook.mjs -> gate-floor/gate-prompt/gate-fastpath/
 * gate-veto): per-harness adapter state, layered readiness matrix rendering,
 * installed setup-tna payload freshness, and the real Claude plugin install
 * check. Every logic line below is verbatim from the pre-split doctor.mjs;
 * exported run/check seams are the only mechanical additions. No behavior
 * change is intended or permitted here.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { codexHome } from './codex-readiness.mjs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { detectHarness, detectInstalledAdapters, parseStamp } from './onboarding.mjs';
import { buildHarnessReadinessMatrix, renderHarnessReadinessMatrix, reportAdapterState } from './harness-readiness-matrix.mjs';
import { payloadDriftVerdict, installedPluginVerdict, collectPayloadPairs } from './doctor-checks.mjs';

export function runHarnessReadiness({ cwd, pass, warn, gateHookAdapterSelfTest }) {
// ---- AD. Per-harness adapter state (C10, 2026-10-25) ----
// Capture the project harness before the adapter scan: dshProfileDirs' legacy
// fallback can create a project .dsh probe dir, and letting that side effect
// reclassify a devin project would make readiness inspect the wrong harness.
const readinessHarness = detectHarness(cwd);
const installedAdapterScan = detectInstalledAdapters(cwd);
reportAdapterState({ cwd, groups: installedAdapterScan.groups, pass, warn });

// ---- LR. Layered readiness verdict (first-install trust-layer AC11) ----
// Doctor's subprocess probe is adapter evidence only. Since doctor is not the
// live host consuming the hook, live host proof is explicitly open unless a
// future harness-owned proof surface can attest it. A missing, drifted,
// declined, unsupported, or uninspectable layer therefore caps the final
// verdict instead of being folded into "installation healthy".
let readinessRows = [];
let readinessMatrix = [];
let liveHostProof = { state: 'unattested', reason: 'no live harness-session proof is recorded' };
{
  let components = null;
  let onboardingStamp = null;
  try {
    onboardingStamp = parseStamp(readFileSync(join(cwd, '.trust', 'onboarding.json'), 'utf8'));
    components = onboardingStamp?.components ?? null;
  } catch { /* no stamp */ }
  readinessMatrix = buildHarnessReadinessMatrix({
    cwd,
    readinessHarness,
    groups: installedAdapterScan.groups,
    components,
    routerVersion: onboardingStamp?.routerVersion ?? '',
  });
  const primaryEntry = readinessMatrix.find((entry) => entry.harness === readinessHarness) ?? readinessMatrix[0] ?? null;
  const reportingEntry = primaryEntry && !primaryEntry.dormant
    ? primaryEntry
    : readinessMatrix.find((entry) => !entry.dormant) ?? primaryEntry;
  readinessRows = reportingEntry?.rows ?? [];
  liveHostProof = reportingEntry?.proof ?? liveHostProof;
  for (const line of renderHarnessReadinessMatrix(readinessMatrix, { readinessHarness, adapterSelfTest: gateHookAdapterSelfTest })) console.log(line);
}

  return { readinessRows, readinessMatrix, liveHostProof };
}

export function checkPayloadFreshness({ cwd, ROOT, pass, warn }) {
// ---- PL. Installed skill payload freshness (C11, omp fix-list #3) ----
// The payload under ~/.agents/skills/setup-tna (and each harness's skills dir) is
// what a FRESH install copies from. Doctor used to PASS on the live adapters
// while that payload shipped a pre-2026-10-25 veto with no recorder — a wall for
// anyone who followed the skill's own instruction.
{
  const payloadPairs = [];
  const home = homedir();
  const shippedRoot = join(ROOT, 'skills', 'meta', 'setup-tna');
  const installedRoots = [
    join(home, '.agents', 'skills', 'setup-tna'),
    join(home, '.omp', 'agent', 'skills', 'setup-tna'),
    join(home, '.pi', 'agent', 'skills', 'setup-tna'),
    join(home, '.claude', 'skills', 'setup-tna'),
    join(home, '.dsh', 'skills', 'setup-tna'),
    // P1-1 (2026-12-22): mirrors that fresh installs copy from were outside
    // this scope — codex/opencode user dirs, the project-local copy, and the
    // Droid claude-shape marketplace + installed cache payloads.
    join(codexHome(), 'skills', 'setup-tna'),
    join(home, '.config', 'opencode', 'skills', 'setup-tna'),
    join(cwd, '.agents', 'skills', 'setup-tna'),
    join(cwd, '.claude', 'skills', 'setup-tna'),
    join(cwd, '.opencode', 'skills', 'setup-tna'),
  ];
  try {
    for (const mkt of readdirSync(join(home, '.tna', 'marketplaces'), { withFileTypes: true })) {
      if (mkt.isDirectory()) installedRoots.push(join(home, '.tna', 'marketplaces', mkt.name, 'payload', 'skills', 'setup-tna'));
    }
  } catch { /* no marketplaces dir */ }
  try {
    const droidCache = join(home, '.factory', 'plugins', 'cache');
    for (const vendor of readdirSync(droidCache, { withFileTypes: true })) {
      if (!vendor.isDirectory() || !vendor.name.includes('trust-no-agent')) continue;
      const vendorDir = join(droidCache, vendor.name);
      for (const plugin of readdirSync(vendorDir, { withFileTypes: true })) {
        if (!plugin.isDirectory()) continue;
        const pluginDir = join(vendorDir, plugin.name);
        for (const ver of readdirSync(pluginDir, { withFileTypes: true })) {
          if (ver.isDirectory()) installedRoots.push(join(pluginDir, ver.name, 'skills', 'setup-tna'));
        }
      }
    }
  } catch { /* no droid cache */ }
  const sha = (p) => {
    try { return createHash('sha256').update(readFileSync(p)).digest('hex'); } catch { return ''; }
  };
  // Whole-tree byte currency (ticket 9, G3): the fixed four-file rel list
  // never looked at skill prose, so a payload could sit a release behind on
  // the version label's green face (measured 2026-12-08: root-cause 6463B
  // installed vs 6619B canonical, doctor said current). Currency is a byte
  // property — walk the shipped tree and grade every file present in both.
  for (const root of installedRoots) {
    if (!existsSync(root)) continue;
    payloadPairs.push(...collectPayloadPairs({ shippedRoot, installedRoot: root }));
  }
  const pv = payloadDriftVerdict({ pairs: payloadPairs });
  if (pv.level === 'warn') warn(pv.message);
  else pass(pv.message);
}

}

export function checkInstalledPluginFreshness({ ROOT, pass, warn }) {
// ---- CC. The REAL Claude Code plugin install (C12, audit #9) ----
// C9 looks for a path Claude Code never creates. The source of truth is
// `~/.claude/plugins/installed_plugins.json`; without reading it a 0.1.50 install
// sat beside a 0.1.52 repo while doctor said "version current", and the stale
// classifier allowed `git -C . commit`.
{
  const home = homedir();
  const registry = join(home, '.claude', 'plugins', 'installed_plugins.json');
  const installed = [];
  try {
    const parsed = JSON.parse(readFileSync(registry, 'utf8'));
    for (const [key, entries] of Object.entries(parsed?.plugins ?? {})) {
      if (!key.startsWith('trust-no-agent@')) continue;
      for (const e of Array.isArray(entries) ? entries : []) {
        installed.push({ name: key.split('@')[0], version: String(e?.version ?? ''), installPath: String(e?.installPath ?? '') });
      }
    }
  } catch { /* not installed here */ }
  let repoVersion = '';
  // The plugin manifest lives under plugin/, not at the repo root.
  for (const rel of ['plugin.json', join('plugin', '.claude-plugin', 'plugin.json'), join('plugin', 'plugin.json')]) {
    if (repoVersion) break;
    try { repoVersion = JSON.parse(readFileSync(join(ROOT, rel), 'utf8')).version ?? ''; } catch { /* try next */ }
  }
  const pv = installedPluginVerdict({ repoVersion, installed });
  if (pv.level === 'warn') warn(pv.message);
  else pass(pv.message);
}

}
