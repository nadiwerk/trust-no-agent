import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const workspace = process.cwd();
const trustDir = join(workspace, '.trust');
const run = spawnSync(process.execPath, ['state.test.mjs'], { cwd: workspace, encoding: 'utf8' });
assert.equal(run.status, 0, run.stderr || run.stdout);
assert.equal(existsSync(trustDir), false, 'project .trust/ must stay untouched');
