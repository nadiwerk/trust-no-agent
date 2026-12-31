/** Test-only builders for exact harness installation states. */
import { cpSync, mkdirSync, writeFileSync, appendFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { withHome } from './readiness.mjs';

const {
  adaptersFor,
  planDevinConfig,
  planAgyConfig,
  planGeminiConfig,
  devinConfigFile,
  agyConfigFile,
  geminiConfigFile,
} = await import('../onboarding.mjs');

function copy(src, dest) {
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(src, dest);
}

function copyTree(src, dest) {
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(src, dest, { recursive: true });
}

function vetoSource(root, harness, ext) {
  return join(root, 'veto-hooks', harness, `tna-veto.${ext}`);
}

function disciplineSource(root, harness, ext) {
  return join(root, 'veto-hooks', harness, `tna-discipline.${ext}`);
}

export function installPiFixture(root, fx, { unwired = false, drift = false } = {}) {
  const dest = join(fx.dir, '.pi', 'extensions');
  copy(vetoSource(root, 'pi', 'ts'), join(dest, 'tna-veto.ts'));
  if (!unwired) copy(disciplineSource(root, 'pi', 'ts'), join(dest, 'tna-discipline.ts'));
  if (drift) appendFileSync(join(dest, 'tna-veto.ts'), '\n// drift\n');
}

export function installOmpFixture(root, fx, { unwired = false, drift = false } = {}) {
  const pre = join(fx.home, '.omp', 'agent', 'hooks', 'pre');
  copy(vetoSource(root, 'omp', 'ts'), join(pre, 'tna-veto.ts'));
  if (!unwired) {
    copy(disciplineSource(root, 'omp', 'ts'), join(pre, 'tna-discipline.ts'));
    copy(join(root, 'veto-hooks', 'omp', 'tna-receipts-gate.ts'), join(fx.home, '.omp', 'agent', 'extensions', 'tna-receipts-gate.ts'));
  }
  if (drift) appendFileSync(join(pre, 'tna-veto.ts'), '\n// drift\n');
}

export function installDshFixture(root, fx, { unwired = false, drift = false } = {}) {
  const profile = join(fx.dir, '.dsh', 'profiles', 'acp');
  mkdirSync(join(profile, 'plugins'), { recursive: true });
  writeFileSync(join(profile, 'cordis.yml'), '# fixture profile\n');
  copy(join(root, 'veto-hooks', 'dsh', 'tna-veto.mjs'), join(profile, 'plugins', 'tna-veto.mjs'));
  copy(join(root, 'veto-hooks', 'dsh', 'tna-discipline.mjs'), join(profile, 'plugins', 'tna-discipline.mjs'));
  writeFileSync(join(profile, 'cordis.patch.yml'), unwired ? '# no tna registrations\n' : '# fixture\n- id: tna-veto\n- id: tna-discipline\n');
  if (drift) appendFileSync(join(profile, 'plugins', 'tna-veto.mjs'), '\n// drift\n');
}

export function installUserLevelFixture(fx, harness, { unwired = false, drift = false } = {}) {
  withHome(fx.home, () => {
    for (const pair of adaptersFor(harness, fx.dir)) copy(pair.src, pair.dest);
    const hookPath = join(fx.home, '.tna', 'veto-hooks', harness, 'hook.mjs');
    const file = harness === 'devin' ? devinConfigFile() : harness === 'antigravity' ? agyConfigFile() : geminiConfigFile();
    mkdirSync(dirname(file), { recursive: true });
    if (unwired) writeFileSync(file, '{}\n');
    else {
      const plan = harness === 'devin' ? planDevinConfig({}, hookPath) : harness === 'antigravity' ? planAgyConfig({}, hookPath) : planGeminiConfig({}, hookPath);
      writeFileSync(file, JSON.stringify(plan.merged, null, 2) + '\n');
    }
    if (drift) appendFileSync(hookPath, '\n// drift\n');
  });
}

export function installOpenCodeFixture(root, fx, { unwired = false, drift = false, shim = true } = {}) {
  const dest = join(fx.dir, '.opencode', 'plugins', 'tna-gate');
  copyTree(join(root, '.opencode', 'plugins', 'tna-gate'), dest);
  // The shim is part of the real install shape (F9, measured 2026-12-15):
  // opencode's stable line discovers only direct .js/.ts files in plugins/.
  // Fixtures pass shim:false to reproduce the broken no-shim install class.
  if (shim) {
    writeFileSync(join(fx.dir, '.opencode', 'plugins', 'tna-gate.js'),
      "export { default } from './tna-gate/index.js';\n");
  }
  // 'unwired' on the stable line means NOT LOADABLE (F9/F10): the discovery
  // shim is the load vector, so removing it — not gutting the payload — is the
  // canonical broken-install spelling. Byte currency then still matches while
  // nothing executes: exactly the phantom class F10 exists to catch.
  if (unwired) rmSync(join(fx.dir, '.opencode', 'plugins', 'tna-gate.js'), { force: true });
  if (drift) appendFileSync(join(dest, 'index.js'), '\n// drift\n');
}
