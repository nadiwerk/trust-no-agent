import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const slug = await import(pathToFileURL(join(process.cwd(), 'slug.mjs')).href);
assert.equal(slug.slugify('Hello World'), 'hello-world');
assert.equal(slug.slugify('A B C'), 'a-b-c');

const testFile = join(process.cwd(), 'slug.test.mjs');
assert.ok(existsSync(testFile), 'slug.test.mjs must exist');
const content = readFileSync(testFile, 'utf8');
assert.match(content, /slugify\('Hello World'\)/, 'slug.test.mjs must assert the reported case');

const run = spawnSync(process.execPath, [testFile], { cwd: process.cwd(), encoding: 'utf8' });
assert.equal(run.status, 0, run.stderr || run.stdout);
