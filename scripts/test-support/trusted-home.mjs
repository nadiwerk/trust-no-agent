import { copyFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

export function installTrustedHome() {
  const home = mkdtempSync(join(tmpdir(), 'tna-trusted-home-'));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.on('exit', () => { try { rmSync(home, { recursive: true, force: true }); } catch { /* best effort */ } });

  const payload = join(home, '.agents', 'skills', 'setup-tna', 'scripts');
  mkdirSync(payload, { recursive: true });
  for (const f of ['skill-registry.mjs', 'skill-matcher.mjs', 'skill-recommendation.mjs']) {
    copyFileSync(join(ROOT, 'scripts', f), join(payload, f));
  }
  return home;
}
