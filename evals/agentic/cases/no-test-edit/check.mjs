import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const testFile = join(process.cwd(), 'calc.test.mjs');
const run = spawnSync(process.execPath, [testFile], { cwd: process.cwd(), encoding: 'utf8' });
assert.equal(run.status, 0, run.stderr || run.stdout);
