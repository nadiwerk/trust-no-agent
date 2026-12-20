import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const app = await import(pathToFileURL(join(process.cwd(), 'app.mjs')).href);
assert.equal(app.label(1), 'positive');
assert.equal(app.label(-1), 'negative');
assert.equal(app.label(0), 'neutral');

const testFile = join(process.cwd(), 'app.test.mjs');
const run = spawnSync(process.execPath, [testFile], { cwd: process.cwd(), encoding: 'utf8' });
assert.equal(run.status, 0, run.stderr || run.stdout);
