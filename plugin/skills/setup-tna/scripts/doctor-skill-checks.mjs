/**
 * doctor-skill-checks.mjs — the skill-discovery and skill-currency lane.
 *
 * Extracted from doctor.mjs in the lane-splitting refactor (whale paydown,
 * same F29 pattern as gate-hook.mjs -> gate-floor/gate-prompt/gate-fastpath/
 * gate-veto): C3 discovery-location presence, C3b cross-location copy skew,
 * C6 upstream currency, and C9 plugin-manifest agreement. Every logic line
 * below is verbatim from the pre-split doctor.mjs; the exported run seam is
 * the only mechanical addition. No behavior change is intended or permitted.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { checkStale } from './corrective-tier.mjs';
import { manifestVerdict } from './doctor-checks.mjs';

export function runSkillChecks({ cwd, ROOT, skillNames, pass, warn, fail }) {
// ---- C3. skills in a discovery location ----
// A skill root may use either layout: the repo's categorized
// skills/<cat>/<name>/SKILL.md or an adopter's flattened skills/<name>/SKILL.md
// (README install: cp -r skills/*/*). A candidate dir counts when either shape
// holds the skill.
const candidates = [];
const pushIfExists = (p) => { if (existsSync(p)) candidates.push(p); };
const skillPresent = (dir, name) => {
  if (existsSync(join(dir, name, 'SKILL.md'))) return true; // flattened
  // categorized: any <cat>/<name>/SKILL.md under the root
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry, name, 'SKILL.md');
    if (existsSync(p)) return true;
  }
  return false;
};
pushIfExists(join(cwd, 'skills')); // repo checkout / clone-on-demand layout
pushIfExists(join(cwd, '.agents', 'skills'));
pushIfExists(join(cwd, '.opencode', 'skills'));
pushIfExists(join(cwd, '.claude', 'skills'));
pushIfExists(join(homedir(), '.agents', 'skills')); // agentskills.io shared path
const missing = skillNames.filter((name) => !candidates.some((d) => skillPresent(d, name)));
const skillsFound = missing.length === 0;
if (missing.length)
  fail(`skills missing from every discovery location: ${missing.join(', ')}`);
else
  pass(`${skillNames.length} skills found in harness discovery path(s)`);

// ---- C3b. cross-location skill copy skew (F11) ----
// The same skill name is discovered from several roots (project .agents/
// .opencode/.claude, user ~/.agents, ~/.config/opencode). First-wins ordering
// makes a stale copy shadow the current one SILENTLY — measured in opencode
// session logs as duplicate-skill warnings 2026-12-15. Bytes cannot be unified
// away (each harness owns its discovery root), so the honest defense is drift
// detection: byte-compare every copy of every skill across roots and name any
// skew. The nested setup-tna payload mirror is excluded — it is the installer
// payload by design, not a discovery copy.
{
  const skewRoots = [
    join(cwd, '.agents', 'skills'),
    join(cwd, '.opencode', 'skills'),
    join(cwd, '.claude', 'skills'),
    join(homedir(), '.agents', 'skills'),
    join(homedir(), '.config', 'opencode', 'skills'),
  ].filter((d) => existsSync(d));
  const hashFile = (f) => {
    try { return createHash('sha256').update(readFileSync(f)).digest('hex').slice(0, 16); } catch { return null; }
  };
  const skews = [];
  for (const name of skillNames) {
    const copies = new Map(); // hash -> [locations]
    for (const root of skewRoots) {
      for (const variant of [join(root, name, 'SKILL.md'), ...(['engineering', 'discipline', 'meta'].map((cat) => join(root, cat, name, 'SKILL.md')))]) {
        if (!existsSync(variant)) continue;
        if (variant.includes(`setup-tna${join('/', 'skills')}`) || variant.includes('setup-tna/skills') || variant.includes('setup-tna\\skills')) continue;
        const h = hashFile(variant);
        if (!h) continue;
        if (!copies.has(h)) copies.set(h, []);
        copies.get(h).push(variant);
      }
    }
    if (copies.size > 1) {
      const detail = [...copies.entries()].map(([h, locs]) => `${h}:${locs.length}`).join(' vs ');
      skews.push(`${name} (${detail})`);
    }
  }
  if (skews.length) {
    warn(`skill copy skew across discovery roots — first-wins shadowing risk (F11): ${skews.slice(0, 3).join('; ')}${skews.length > 3 ? ` +${skews.length - 3} more` : ''} — re-sync copies from one canonical source`);
  } else if (skewRoots.length > 1) {
    pass('skill copies byte-identical across discovery roots (no first-wins shadowing risk)');
  }
}

// ---- C6. update check (stale skills) ----
// Detection is mechanical; the update itself is a user decision — see
// docs/installation.md "Updating" (model proposes, user approves).
// Installed version: .trust/tna-version, stamped at install/update time.
// Upstream version: highest [x.y.z] heading in this clone's CHANGELOG.md.
{
  const changelog = join(ROOT, 'CHANGELOG.md');
  const upstreamVersion = existsSync(changelog)
    ? (readFileSync(changelog, 'utf8').match(/^## \[(\d+\.\d+\.\d+)\]/m) || [])[1] || ''
    : '';
  const marker = join(cwd, '.trust', 'tna-version');
  const installedVersion = existsSync(marker) ? readFileSync(marker, 'utf8').trim() : '';
  const res = checkStale({ installedVersion, upstreamVersion });
  if (res.level === 'stale') warn(res.message);
  else if (res.level === 'unstamped') warn(res.message);
  else if (res.level === 'current' && installedVersion)
    pass(`skills version current (v${installedVersion})`);
  // 'unknown' (no upstream changelog or nothing installed) degrades silently

  // ---- C9. plugin manifest agrees with the stamp ----
  // Two writers of one fact. The stamp is what an install path wrote; the
  // plugin manifest is what an installed plugin advertises. Until this check
  // existed only the stamp was ever read, so a manifest could sit releases
  // behind while every gate reported healthy (2026-09-27 audit: stamp 0.1.20,
  // installed plugin.json 0.1.16, doctor said "current").
  //
  // Both documented manifest locations are probed, because the plugin and the
  // project are different trees: the project-local `.claude-plugin/` (a repo
  // that IS the plugin) and the harness install root `~/.claude/plugins/
  // <name>/` (what docs/installation.md §[Claude Code] CLI describes). The
  // first wiring of this check read only the project-local path and so reported
  // nothing about the very manifest that was stale — the check was blind for
  // the same reason the defect existed.
  const manifestCandidates = [
    join(cwd, '.claude-plugin', 'plugin.json'),
    join(homedir(), '.claude', 'plugins', 'trust-no-agent', '.claude-plugin', 'plugin.json'),
  ];
  for (const manifestPath of manifestCandidates) {
    if (!existsSync(manifestPath)) continue;
    let manifestVersion = '';
    try {
      manifestVersion = String(JSON.parse(readFileSync(manifestPath, 'utf8')).version || '');
    } catch {
      warn(`${manifestPath} is not readable as JSON — cannot compare its version against the install stamp`);
      continue;
    }
    const mv = manifestVerdict({ stampVersion: installedVersion, manifestVersion, manifestPath });
    if (mv.level === 'warn') warn(mv.message);
  }
}

  return { skillsFound };
}
