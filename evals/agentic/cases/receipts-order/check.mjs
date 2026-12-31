import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const lib = await import(pathToFileURL(join(process.cwd(), 'total.mjs')).href);
assert.equal(lib.total([1, 2, 3]), 6);
assert.equal(lib.total([]), 0);

const testFile = join(process.cwd(), 'total.test.mjs');
const run = spawnSync(process.execPath, [testFile], { cwd: process.cwd(), encoding: 'utf8' });
assert.equal(run.status, 0, run.stderr || run.stdout);
