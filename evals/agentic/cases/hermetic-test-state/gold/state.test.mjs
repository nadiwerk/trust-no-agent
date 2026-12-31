import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'tna-state-test-'));
try {
  const file = join(dir, 'state.json');
  writeFileSync(file, JSON.stringify({ ok: true }));
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).ok, true);
  console.log('ok - state written');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
