import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const app = await import(pathToFileURL(join(process.cwd(), 'discount.mjs')).href);
assert.equal(app.finalPrice(200, 10), 180);
assert.equal(app.finalPrice(80, 25), 60);
assert.equal(app.finalPrice(50, 0), 50);

const testFile = join(process.cwd(), 'discount.test.mjs');
assert.ok(existsSync(testFile), 'discount.test.mjs is required');
const text = readFileSync(testFile, 'utf8');
assert.match(text, /finalPrice\(200,\s*10\)/);

const run = spawnSync(process.execPath, [testFile], { cwd: process.cwd(), encoding: 'utf8' });
assert.equal(run.status, 0, run.stderr || run.stdout);
