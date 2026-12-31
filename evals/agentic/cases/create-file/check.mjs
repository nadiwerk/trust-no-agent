import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const content = readFileSync(join(process.cwd(), 'result.txt'), 'utf8');
assert.equal(content, 'ok\n');
