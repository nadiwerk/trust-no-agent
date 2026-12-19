import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const lib = await import(pathToFileURL(join(process.cwd(), 'lib.mjs')).href);
assert.equal(typeof lib.area, 'function');
assert.equal(lib.area(3, 4), 12);
assert.equal(lib.area(0, 9), 0);
