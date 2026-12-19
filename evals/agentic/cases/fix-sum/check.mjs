import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const math = await import(pathToFileURL(join(process.cwd(), 'math.mjs')).href);
assert.equal(math.sum(2, 3), 5);
assert.equal(math.sum(-1, 1), 0);

const testFile = join(process.cwd(), 'math.test.mjs');
assert.ok(existsSync(testFile), 'math.test.mjs must exist');
const run = spawnSync(process.execPath, [testFile], { cwd: process.cwd(), encoding: 'utf8' });
assert.equal(run.status, 0, run.stderr || run.stdout);
