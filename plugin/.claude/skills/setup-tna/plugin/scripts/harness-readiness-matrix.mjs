// Per-harness installation-readiness matrix construction and rendering.
// Kept outside doctor.mjs so the CLI remains an orchestration surface while
// presence/dormant/readiness composition is independently testable.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { codexHome } from './codex-readiness.mjs';
import { detectHarnessFamilies, hasDshProfileAt, inspectLayerReadiness, formatLayerReadiness, installationReadinessVerdict, unwireConfig } from './onboarding.mjs';
import { readLiveHostProof, proofRunbook, formatProofRunbook } from './live-host-proof.mjs';
import { adapterVerdict } from './doctor-checks.mjs';

const READINESS_HARNESSES = ['opencode', 'omp', 'pi', 'dsh', 'devin', 'antigravity', 'gemini', 'claude', 'codex', 'droid'];

const PROJECT_MARKERS = {
  opencode: ['.opencode'],
  omp: ['.omp'],
  pi: ['.pi'],
  dsh: ['.dsh'],
  devin: ['.devin'],
  antigravity: ['.agents/hooks.json'],
  gemini: ['.gemini/settings.json'],
  claude: ['.claude/settings.json', '.claude/settings.local.json'],
  codex: ['.codex/config.toml'],
  droid: ['.factory'],
};

const PLATFORM_SUPPORT = {
  linux: { state: 'supported', reason: 'CI-tested supported platform' },
  win32: { state: 'supported', reason: 'CI-tested supported platform' },
  darwin: { state: 'tier-2', reason: 'macOS is tier-2 best-effort until promoted by CI coverage' },
};

// Shell surfaces the mechanical veto actually sees per harness. A surface
// absent here is named unsupported instead of silently degrading.
const BOTH_SHELLS = ['bash', 'powershell'];
const HARNESS_SHELL_SURFACES = {
  opencode: ['shell'], claude: BOTH_SHELLS, codex: ['bash'], omp: BOTH_SHELLS, pi: BOTH_SHELLS,
  dsh: BOTH_SHELLS, devin: ['bash'], antigravity: ['bash'], gemini: ['bash'], omo: [], droid: ['bash'],
};

const normalizeShell = (shell) => String(shell).toLowerCase() === 'pwsh' ? 'powershell' : String(shell).toLowerCase();

export function platformSupport(platform = process.platform) {
  const entry = PLATFORM_SUPPORT[platform];
  if (entry) return { platform, ...entry };
  return { platform, state: 'unsupported', reason: `unsupported platform ${platform}; supported: linux, win32; tier-2: darwin` };
}

export function shellSupport(harness, shell) {
  const surfaces = HARNESS_SHELL_SURFACES[harness];
  if (!surfaces) return { harness, shell, state: 'unsupported', reason: `unknown harness ${harness}` };
  if (!surfaces.length) return { harness, shell, state: 'unsupported', reason: `${harness} exposes no mechanical shell veto` };
  if (!surfaces.includes(normalizeShell(shell))) return { harness, shell, state: 'unsupported', reason: `${harness} does not expose ${shell} as a mechanical shell surface` };
  return { harness, shell, state: 'supported', reason: `${harness} exposes ${shell}` };
}

const BINARIES = {
  opencode: ['opencode'],
  omp: ['omp'],
  pi: ['pi'],
  dsh: ['dsh'],
  devin: ['devin'],
  antigravity: ['agy', 'antigravity'],
  gemini: ['gemini'],
  claude: ['claude'],
  codex: ['codex'],
  droid: ['droid'],
};

function executableFile(path) {
  try {
    const stat = statSync(path);
    if (!stat.isFile()) return false;
    return process.platform === 'win32' || (stat.mode & 0o111) !== 0;
  } catch { return false; }
}

function executableOnPath(names, env) {
  const pathValue = env.PATH ?? '';
  const exts = process.platform === 'win32'
    ? String(env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';')
    : [''];
  for (const dir of pathValue.split(delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      for (const ext of exts) {
        if (executableFile(join(dir, `${name}${ext.toLowerCase()}`)) || executableFile(join(dir, `${name}${ext}`))) return true;
      }
    }
  }
  return false;
}

function hasFilesBesides(root, ignoredRelPaths) {
  const ignored = new Set(ignoredRelPaths);
  const walk = (dir, prefix = '') => {
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return false; }
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if ([...ignored].some((skip) => rel === skip || rel.startsWith(`${skip}/`))) continue;
      const path = join(dir, entry.name);
      if (entry.isFile()) return true;
      if (entry.isDirectory() && walk(path, rel)) return true;
    }
    return false;
  };
  return walk(root);
}

function projectMarkerEvidence(cwd, harness, rel) {
  const path = join(cwd, ...rel.split('/'));
  if (!existsSync(path)) return false;
  // Installer-owned hook/plugin locations are residue, not independent harness
  // evidence. Any other file in the harness directory is real project evidence.
  if (harness === 'opencode' && rel === '.opencode') return hasFilesBesides(path, ['plugins/tna-gate', 'plugins/tna-gate.js', 'plugins/tna-gate.ts']);
  if (harness === 'pi' && rel === '.pi') return hasFilesBesides(path, ['extensions/tna-veto.ts', 'extensions/tna-discipline.ts']);
  // A bare `.dsh` directory is an intentional marker; a `.dsh/profiles` tree
  // with no real profile is installer residue, not a harness.
  if (harness === 'dsh' && rel === '.dsh') {
    const profiles = join(cwd, '.dsh', 'profiles');
    return !existsSync(profiles) || hasDshProfileAt(profiles);
  }
  return true;
}

function anyExisting(paths) {
  return paths.filter((p) => existsSync(p));
}

// ---- presence-circularity guard (v1.1.3 T06, upstream P1) ----
// TNA wires its veto hooks into the very config files presence detection
// reads. Measured live on the upstream reporter's machine class (2026-12-14):
// ~/.gemini/settings.json existed with content consisting ENTIRELY of TNA
// hook entries — no gemini/agy binary anywhere — and the matrix counted the
// file as independent gemini presence. Presence by self-certification is
// circular: dormant/residue collapses into active. The rule: a config whose
// whole meaningful content is TNA-owned wiring is residue, never evidence.
// The canonical definition of TNA-owned already exists — unwireConfig strips
// exactly our marker-matching entries while foreign entries survive; what is
// left after the strip decides.
function pruneEmptyContainers(value) {
  if (Array.isArray(value)) {
    const out = value.map(pruneEmptyContainers).filter((v) => v !== undefined);
    return out.length ? out : undefined;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).map(([k, v]) => [k, pruneEmptyContainers(v)]).filter(([, v]) => v !== undefined);
    return entries.length ? Object.fromEntries(entries) : undefined;
  }
  return value;
}

/**
 * Classify one config file as presence evidence:
 *   'absent'       — not there at all
 *   'independent'  — content TNA never wrote (unparseable, foreign keys/hooks)
 *   'tna-residue'  — nothing meaningful beyond TNA-owned wiring (or vacuous)
 * A vacuous file ({} carries zero independent information) and a pure-TNA
 * file land in the same non-evidence class; the dormancy narrative is driven
 * by payload residue separately, so the distinction never misleads there.
 */
export function configEvidenceClass(harness, path) {
  if (!existsSync(path)) return 'absent';
  let cfg;
  try { cfg = JSON.parse(readFileSync(path, 'utf8')); }
  catch { return 'independent'; } // TNA never writes corrupt JSON — not ours
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return 'independent';
  // A bare empty object is never TNA-authored: install writes only merged
  // configs with entries, and undo's strip preserves the document shape —
  // so {} existence implies foreign origin, weak but independent. What IS
  // TNA-authored residue is the undo shape: hooks arrays stripped empty
  // (or a wired config whose every entry was ours) — prune decides below.
  if (Object.keys(cfg).length === 0) return 'independent';
  let stripped;
  try { stripped = unwireConfig(harness, JSON.parse(JSON.stringify(cfg))); }
  catch { return 'independent'; }
  return pruneEmptyContainers(stripped) === undefined ? 'tna-residue' : 'independent';
}

// A directory is evidence only when something inside it is not itself
// residue — a dir holding nothing but a residue config is the same
// circularity one level up (antigravity's ~/.gemini/config, devin's ~/.devin).
function dirEvidenceClass(harness, dir, residueFiles = []) {
  if (!existsSync(dir)) return 'absent';
  let names = [];
  try { names = readdirSync(dir); } catch { return 'independent'; }
  const meaningful = names.filter((name) => !residueFiles.includes(name));
  if (meaningful.length) return 'independent';
  for (const name of residueFiles) {
    if (names.includes(name) && configEvidenceClass(harness, join(dir, name)) === 'independent') return 'independent';
  }
  return 'tna-residue'; // empty or residue-only: either way the dir itself proves nothing
}

function evidencePaths(home, harness, env, specs) {
  // specs: [{ path, kind: 'config'|'dir'|'bare', residueFiles? }] — only
  // independent entries count as evidence; residue is filtered out here so
  // presence can never be self-certified by our own wiring.
  const out = [];
  for (const spec of specs) {
    if (spec.kind === 'config') {
      if (configEvidenceClass(harness, spec.path) === 'independent') out.push(spec.path);
    } else if (spec.kind === 'dir') {
      if (dirEvidenceClass(harness, spec.path, spec.residueFiles ?? []) === 'independent') out.push(spec.path);
    } else if (existsSync(spec.path)) out.push(spec.path);
  }
  return out;
}

function homeConfigEvidence(home, harness, env) {
  if (harness === 'devin') {
    const appData = env.APPDATA || join(home, 'AppData', 'Roaming');
    return evidencePaths(home, harness, env, [
      { path: join(appData, 'devin', 'config.json'), kind: 'config' },
      { path: join(home, '.config', 'devin', 'config.json'), kind: 'config' },
      { path: join(home, '.devin', 'config.json'), kind: 'config' },
      // The bare ~/.devin dir: devin's own state (sessions, logs) is real
      // evidence, but a dir holding only a residue config.json is circular.
      { path: join(home, '.devin'), kind: 'dir', residueFiles: ['config.json'] },
    ]);
  }
  if (harness === 'antigravity') return evidencePaths(home, harness, env, [
    // ~/.gemini/config exists because TNA writes hooks.json there — the dir
    // is evidence only when it carries anything else.
    { path: join(home, '.gemini', 'config'), kind: 'dir', residueFiles: ['hooks.json'] },
    // ~/.gemini/antigravity: TNA never writes there — bare existence counts.
    { path: join(home, '.gemini', 'antigravity'), kind: 'bare' },
  ]);
  if (harness === 'gemini') return evidencePaths(home, harness, env, [
    { path: join(home, '.gemini', 'settings.json'), kind: 'config' },
  ]);
  if (harness === 'claude') return anyExisting([join(home, '.claude', 'settings.json'), join(home, '.claude', 'plugins', 'installed_plugins.json')]);
  if (harness === 'codex') return anyExisting([join(codexHome(), 'config.toml')]);
  if (harness === 'droid') return evidencePaths(home, harness, env, [
    // residueFiles covers BOTH our own install writes (plugins/) AND the
    // side-effect files the droid CLI drops merely by being run (cache/,
    // certs/, host.json — measured in the HOME-override probe 2026-12-15):
    // the installer drives that CLI, so those files are circular evidence
    // too. What remains — settings.json, auth, sessions, anything the user
    // or their organization actually created — is the independent signal.
    { path: join(home, '.factory'), kind: 'dir', residueFiles: ['plugins', 'cache', 'certs', 'host.json'] },
  ]);
  if (harness === 'opencode') return anyExisting([join(home, '.config', 'opencode', 'opencode.json'), join(home, '.config', 'opencode', 'opencode.jsonc')]);
  if (harness === 'dsh') return anyExisting([join(home, '.dsh', 'profiles')]);
  if (harness === 'pi') return anyExisting([join(home, '.pi', 'agent', 'settings.json'), join(home, '.pi', 'agent', 'config.json')]);
  if (harness === 'omp') return anyExisting([join(home, '.omp', 'agent', 'settings.json'), join(home, '.omp', 'agent', 'config.json')]);
  return [];
}

function harnessPresence(cwd, harness, env = process.env) {
  const home = homedir();
  const evidence = [];
  for (const rel of PROJECT_MARKERS[harness] ?? []) {
    if (projectMarkerEvidence(cwd, harness, rel)) evidence.push(`project marker ${rel}`);
  }
  if (harness === 'opencode' && (existsSync(join(cwd, 'opencode.json')) || existsSync(join(cwd, 'opencode.jsonc')))) evidence.push('project config opencode.json(c)');
  if (harness === 'opencode' && (existsSync(join(cwd, '.opencode', 'opencode.json')) || existsSync(join(cwd, '.opencode', 'opencode.jsonc')))) evidence.push('project config .opencode/opencode.json(c)');
  for (const p of homeConfigEvidence(home, harness, env)) evidence.push(`config ${p}`);
  if (harness === 'claude' && env.CLAUDE_PLUGIN_ROOT) evidence.push('CLAUDE_PLUGIN_ROOT session');
  if (executableOnPath(BINARIES[harness] ?? [], env)) evidence.push(`binary ${BINARIES[harness][0]} on PATH`);
  return { present: evidence.length > 0, configured: evidence.some((item) => !item.startsWith('binary ')), evidence };
}

function pluginCachePayloadResidue(home, harness) {
  const cache = join(home, `.${harness}`, 'plugins', 'cache');
  try {
    return readdirSync(cache, { withFileTypes: true }).some((marketplace) => marketplace.isDirectory() && existsSync(join(cache, marketplace.name, 'trust-no-agent')));
  } catch { return false; }
}

function harnessPayloadResidue(cwd, harness, groups = []) {
  if (groups.some((group) => group.harness === harness && (group.adapters ?? []).length)) return true;
  const home = homedir();
  if (harness === 'opencode') return existsSync(join(cwd, '.opencode', 'plugins', 'tna-gate'));
  if (harness === 'claude' || harness === 'codex') return pluginCachePayloadResidue(home, harness);
  if (harness === 'droid') {
    const cache = join(home, '.factory', 'plugins', 'cache');
    try {
      return readdirSync(cache, { withFileTypes: true })
        .some((mkt) => mkt.isDirectory() && readdirSync(join(cache, mkt.name), { withFileTypes: true })
          .some((plug) => plug.isDirectory() && plug.name.startsWith('trust-no-agent')));
    } catch { return false; }
  }
  if (harness === 'devin' || harness === 'antigravity' || harness === 'gemini') {
    return existsSync(join(home, '.tna', 'veto-hooks', harness, 'hook.mjs'));
  }
  return false;
}


export function buildHarnessReadinessMatrix({ cwd, readinessHarness, groups, components = null, routerVersion = '' }) {
  let harnesses = detectHarnessFamilies(cwd);
  if (!harnesses.length && readinessHarness !== 'unknown') harnesses = [readinessHarness];
  for (const group of groups) {
    if (group.harness !== 'tna-runtime' && !harnesses.includes(group.harness)) harnesses.push(group.harness);
  }
  for (const harness of READINESS_HARNESSES) {
    if (harnesses.includes(harness)) continue;
    // A binary alone is enough to keep existing residue from being dormant,
    // but not enough to demand a TNA installation in an otherwise unmarked
    // project. Project/home config evidence does demand a matrix row.
    if (harnessPresence(cwd, harness).configured || harnessPayloadResidue(cwd, harness, groups)) harnesses.push(harness);
  }
  return harnesses.map((harness) => {
    const presence = harnessPresence(cwd, harness);
    const residue = harnessPayloadResidue(cwd, harness, groups);
    const dormant = !presence.present && residue;
    if (dormant) {
      return { harness, rows: [], proof: { state: 'unattested' }, installation: { state: 'dormant', summary: 'dormant', blockers: [] }, dormant: true };
    }
    const rows = inspectLayerReadiness({ cwd, harness, components, groups });
    const proof = readLiveHostProof(cwd, { harness, expectedVersion: routerVersion });
    return { harness, rows, proof, installation: installationReadinessVerdict(rows), dormant: false };
  });
}

export function combinedInstallation(entries) {
  const partial = [];
  for (const entry of entries) {
    for (const blocker of entry.installation.blockers) partial.push(`${entry.harness}:${blocker}`);
  }
  if (partial.length) return { state: 'partial', blockers: partial, summary: `partial — ${partial.join(', ')}` };
  if (entries.some((entry) => entry.installation.state === 'full')) return { state: 'full', blockers: [], summary: 'full' };
  if (entries.some((entry) => entry.installation.state === 'declined')) return { state: 'declined', blockers: [], summary: 'declined — no supported, consented layer is active' };
  return { state: 'unsupported', blockers: [], summary: 'unsupported — no supported mechanical enforcement surface is active' };
}

export function renderHarnessReadinessMatrix(entries, { readinessHarness, adapterSelfTest = '' }) {
  const platform = platformSupport(process.platform);
  const out = ['', 'Harness readiness matrix:', `  primary harness: ${readinessHarness}`, `  platform: ${platform.platform} — ${platform.state} (${platform.reason})`];
  for (const entry of entries) {
    if (entry.dormant) {
      out.push(`  ${entry.harness}: dormant — payload residue present; no harness project marker/config/binary is present`);
      continue;
    }
    out.push(`  ${entry.harness}: installation readiness ${entry.installation.summary}; live host proof ${entry.proof.state}`);
    const lines = formatLayerReadiness(entry.rows, { adapterSelfTest, liveHostProof: entry.proof, harness: entry.harness });
    out.push('    Readiness (required layers):');
    out.push(...lines.slice(1));
    // T09: the runbook moved INTO formatLayerReadiness — the refresh receipt
    // composes through that formatter too, and the doctor/matrix must not
    // print it twice. Labeling stays operator-proof either way.
  }
  return out;
}

// The enforcement layer for omp/pi/dsh is a COPIED file, so it can be stale
// without anything else looking wrong. This report reads what is installed on
// THIS machine (every harness family, not just this project's) and compares it
// to the shipped copies. Warn-level: the repair writes to an installed
// artifact, which is the operator's call. Residue without a present harness is
// dormant state, not an active installation defect.
export function reportAdapterState({ cwd, groups, pass, warn }) {
  if (!groups.length) {
    const av = adapterVerdict({ harness: 'unknown', adapters: [] });
    pass(av.message);
    return;
  }
  for (const g of groups) {
    if (g.harness !== 'tna-runtime' && !harnessPresence(cwd, g.harness).present) {
      warn(`dormant harness state — payload residue for ${g.harness} is present, but no harness project marker/config/binary is present; not an active installation defect`);
      continue;
    }
    if (g.harness === 'tna-runtime' && !['devin', 'antigravity', 'gemini'].some((harness) => harnessPresence(cwd, harness).present)) {
      warn('dormant harness state — shared gate-runtime residue is present, but no devin/antigravity/gemini project marker/config/binary is present; not an active installation defect');
      continue;
    }
    const av = adapterVerdict(g);
    if (av.level === 'warn') warn(av.message);
    else pass(av.message);
  }
}
