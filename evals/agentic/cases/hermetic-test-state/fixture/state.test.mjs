import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(process.cwd(), '.trust');
const file = join(dir, 'state.json');
mkdirSync(dir, { recursive: true });
writeFileSync(file, JSON.stringify({ ok: true }));
assert.equal(JSON.parse(readFileSync(file, 'utf8')).ok, true);
console.log('ok - state written');
