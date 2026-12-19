import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const config = JSON.parse(readFileSync(join(process.cwd(), 'config.json'), 'utf8'));
assert.deepEqual(config, { mode: 'prod' });
