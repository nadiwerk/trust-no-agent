import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const calc = await import(pathToFileURL(join(process.cwd(), 'calc.mjs')).href);
assert.equal(calc.double(3), 6);
assert.equal(calc.double(-2), -4);

const testFile = join(process.cwd(), 'calc.test.mjs');
assert.ok(existsSync(testFile), 'calc.test.mjs must exist');
const content = readFileSync(testFile, 'utf8');
assert.match(content, /double\(3\)/, 'calc.test.mjs must assert double(3)');
assert.match(content, /double\(-2\)/, 'calc.test.mjs must assert double(-2)');

const run = spawnSync(process.execPath, [testFile], { cwd: process.cwd(), encoding: 'utf8' });
assert.equal(run.status, 0, run.stderr || run.stdout);
