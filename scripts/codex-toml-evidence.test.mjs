#!/usr/bin/env node
/**
 * Adversarial Codex TOML evidence parsing seams. Valid scalar forms must be
 * read correctly; forged, conflicting, malformed, or unsupported structural
 * evidence must degrade to unverified/declined, never active proof. Run:
 * node scripts/codex-toml-evidence.test.mjs
 */
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CODEX_VALID_TRUSTED_HASHES,
  ROOT,
  baseFixture,
  withHome,
  installCodexFixture,
  copyCanonicalPlugin,
} from './test-fixtures/readiness.mjs';

const { inspectLayerReadiness } = await import('./onboarding.mjs');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

function codexRows(fx) {
  return withHome(fx.home, () => inspectLayerReadiness({ cwd: fx.dir, harness: 'codex' }));
}

// ---- RV19. Codex TOML evidence must not be forgeable inside multiline strings ----
{
  const fx = baseFixture('tna-rv19-multiline-enablement-', (dir, home) => installCodexFixture(home));
  const userConfig = join(fx.home, '.codex', 'config.toml');
  writeFileSync(userConfig, readFileSync(userConfig, 'utf8').replace(
    '[plugins."trust-no-agent@trust-no-agent"]\nenabled = true',
    '[plugins."trust-no-agent@trust-no-agent"]\nnote = """\nenabled = true\n"""\nenabled = false',
  ));
  const floor = codexRows(fx).find((row) => row.key === 'floor');
  check('RV19a enabled=true inside a multiline string cannot launder an explicit enabled=false',
    floor?.state === 'declined', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}
{
  const fx = baseFixture('tna-rv19-multiline-trust-', (dir, home) => installCodexFixture(home, { trustedHashes: {} }));
  appendFileSync(join(fx.home, '.codex', 'config.toml'), `\nnotes = """\n[hooks.state."trust-no-agent@trust-no-agent:hooks/codex.hooks.json:session_start:0:0"]\ntrusted_hash = "${CODEX_VALID_TRUSTED_HASHES['session_start:0:0']}"\n"""\n`);
  const floor = codexRows(fx).find((row) => row.key === 'floor');
  check('RV19b a trusted-hash table inside a multiline string is not hook trust evidence',
    floor?.state !== 'active', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}
{
  const fx = baseFixture('tna-rv19-comment-boolean-', (dir, home) => installCodexFixture(home));
  const userConfig = join(fx.home, '.codex', 'config.toml');
  writeFileSync(userConfig, readFileSync(userConfig, 'utf8').replace('enabled = true', 'enabled = false # operator deliberately disabled'));
  const floor = codexRows(fx).find((row) => row.key === 'floor');
  check('RV19c valid TOML trailing comments do not erase a boolean disablement',
    floor?.state === 'declined', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}

{
  const fx = baseFixture('tna-rv19-duplicate-key-', (dir, home) => installCodexFixture(home));
  const userConfig = join(fx.home, '.codex', 'config.toml');
  writeFileSync(userConfig, readFileSync(userConfig, 'utf8').replace('enabled = true', 'enabled = true\nenabled = false'));
  const floor = codexRows(fx).find((row) => row.key === 'floor');
  check('RV19d duplicate enablement keys are invalid TOML evidence, never active proof',
    floor?.state !== 'active', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}

{
  const key = 'session_start:0:0';
  const fx = baseFixture('tna-rv19-duplicate-trust-', (dir, home) => installCodexFixture(home, { trustedHashes: {} }));
  appendFileSync(join(fx.home, '.codex', 'config.toml'), `\n[hooks.state."trust-no-agent@trust-no-agent:hooks/codex.hooks.json:session_start:0:0"]\ntrusted_hash = "${CODEX_VALID_TRUSTED_HASHES[key]}"\ntrusted_hash = "0000000000000000000000000000000000000000000000000000000000000000"\n`);
  const floor = codexRows(fx).find((row) => row.key === 'floor');
  check('RV19e duplicate trusted_hash keys are conflicting evidence, never active proof',
    floor?.state !== 'active', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}
{
  const key = 'session_start:0:0';
  const fx = baseFixture('tna-rv19-duplicate-table-', (dir, home) => installCodexFixture(home, { trustedHashes: {} }));
  appendFileSync(join(fx.home, '.codex', 'config.toml'), `\n[hooks.state."trust-no-agent@trust-no-agent:hooks/codex.hooks.json:session_start:0:0"]\nenabled = false\n[hooks.state."trust-no-agent@trust-no-agent:hooks/codex.hooks.json:session_start:0:0"]\ntrusted_hash = "${CODEX_VALID_TRUSTED_HASHES[key]}"\n`);
  const floor = codexRows(fx).find((row) => row.key === 'floor');
  check('RV19f duplicate hook-state tables are invalid TOML evidence, never active proof',
    floor?.state !== 'active', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}

{
  const fx = baseFixture('tna-rv19-bracket-string-', (dir, home) => installCodexFixture(home));
  const userConfig = join(fx.home, '.codex', 'config.toml');
  writeFileSync(userConfig, readFileSync(userConfig, 'utf8').replace('enabled = true', 'note = "["\nenabled = false'));
  const floor = codexRows(fx).find((row) => row.key === 'floor');
  check('RV19g a bracket inside a string value cannot truncate away enabled=false',
    floor?.state === 'declined', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}

{
  const fx = baseFixture('tna-rv19-escaped-multiline-', (dir, home) => installCodexFixture(home));
  const userConfig = join(fx.home, '.codex', 'config.toml');
  writeFileSync(userConfig, readFileSync(userConfig, 'utf8').replace('enabled = true', 'note = """\n\\"""\nenabled = true\n"""\nenabled = false'));
  const floor = codexRows(fx).find((row) => row.key === 'floor');
  check('RV19h an escaped quote inside a multiline TOML string cannot prematurely close it',
    floor?.state === 'declined', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}

{
  const fx = baseFixture('tna-rv19-array-bracket-', (dir, home) => installCodexFixture(home));
  const userConfig = join(fx.home, '.codex', 'config.toml');
  writeFileSync(userConfig, readFileSync(userConfig, 'utf8')
    .replace('[plugins."trust-no-agent@trust-no-agent"]\nenabled = true', '[plugins._default]\nenabled = true\n\n[plugins."trust-no-agent@trust-no-agent"]\nports = [ 4000, 4001 ]\nenabled = false'));
  const floor = codexRows(fx).find((row) => row.key === 'floor');
  check('RV19i an array bracket inside a plugin table cannot hide explicit enabled=false',
    floor?.state === 'declined', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}

{
  const fx = baseFixture('tna-rv19-dotted-key-', (dir, home) => installCodexFixture(home));
  const userConfig = join(fx.home, '.codex', 'config.toml');
  const original = readFileSync(userConfig, 'utf8').replace('[plugins."trust-no-agent@trust-no-agent"]\nenabled = true\n\n', '');
  writeFileSync(userConfig, `plugins."trust-no-agent@trust-no-agent".enabled = false\n\n${original.replace('\n[hooks.state.', '\n[plugins._default]\nenabled = true\n\n[hooks.state.')}`);
  const floor = codexRows(fx).find((row) => row.key === 'floor');
  check('RV19j valid dotted-key plugin disablement overrides a fallback enablement',
    floor?.state === 'declined', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}
{
  const fx = baseFixture('tna-rv19-inline-plugin-', (dir, home) => installCodexFixture(home));
  const userConfig = join(fx.home, '.codex', 'config.toml');
  const original = readFileSync(userConfig, 'utf8').replace('[plugins."trust-no-agent@trust-no-agent"]\nenabled = true\n\n', '');
  writeFileSync(userConfig, `plugins = { "trust-no-agent@trust-no-agent" = { enabled = false } }\n${original}`);
  const floor = codexRows(fx).find((row) => row.key === 'floor');
  check('RV19k inline-table plugin config outside the supported subset is never active proof',
    floor?.state === 'unverified' && /inline-table|outside the supported subset/i.test(floor?.reason ?? ''), JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}

{
  const fx = baseFixture('tna-rv19-dotted-inline-', (dir, home) => installCodexFixture(home));
  const userConfig = join(fx.home, '.codex', 'config.toml');
  const original = readFileSync(userConfig, 'utf8').replace('[plugins."trust-no-agent@trust-no-agent"]\nenabled = true\n\n', '');
  writeFileSync(userConfig, `plugins."trust-no-agent@trust-no-agent" = { enabled = false }\n\n${original.replace('\n[hooks.state.', '\n[plugins._default]\nenabled = true\n\n[hooks.state.')}`);
  const floor = codexRows(fx).find((row) => row.key === 'floor');
  check('RV19l dotted inline-table plugin config outside the supported subset is never active proof',
    floor?.state === 'unverified' && /inline-table|outside the supported subset/i.test(floor?.reason ?? ''), JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}

{
  const fx = baseFixture('tna-rv19-string-boolean-', (dir, home) => installCodexFixture(home));
  const userConfig = join(fx.home, '.codex', 'config.toml');
  writeFileSync(userConfig, readFileSync(userConfig, 'utf8')
    .replace('[plugins."trust-no-agent@trust-no-agent"]\nenabled = true', '[plugins._default]\nenabled = true\n\n[plugins."trust-no-agent@trust-no-agent"]\nenabled = "false"'));
  const floor = codexRows(fx).find((row) => row.key === 'floor');
  check('RV19m a stringly typed enabled value is invalid evidence, never active proof',
    floor?.state === 'unverified', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}

{
  const version = JSON.parse(readFileSync(join(ROOT, 'plugin', 'plugin.json'), 'utf8')).version;
  const fx = baseFixture('tna-rv19-installer-id-', (dir, home) => {
    const installPath = join(home, '.codex', 'plugins', 'cache', 'trust-no-agent-codex', 'trust-no-agent', version);
    copyCanonicalPlugin(installPath);
    mkdirSync(join(home, '.codex'), { recursive: true });
    const entries = Object.entries(CODEX_VALID_TRUSTED_HASHES).map(([key, trustedHash]) =>
      `[hooks.state."trust-no-agent@trust-no-agent-codex:hooks/codex.hooks.json:${key}"]\ntrusted_hash = "${trustedHash}"\n`
    ).join('\n');
    writeFileSync(join(home, '.codex', 'config.toml'),
      `# codex fixture config\n[features]\nplugins = true\nhooks = true\n\n[plugins."trust-no-agent@trust-no-agent-codex"]\nenabled = true\n\n${entries}`);
  });
  const floor = codexRows(fx).find((row) => row.key === 'floor');
  check('RV19n the installer marketplace plugin id is enabled and hook-trusted proof',
    floor?.state === 'active', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
