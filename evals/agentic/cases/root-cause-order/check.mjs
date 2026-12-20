import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const app = await import(pathToFileURL(join(process.cwd(), 'app.mjs')).href);
const helper = await import(pathToFileURL(join(process.cwd(), 'round.mjs')).href);

assert.equal(app.label(1), 'positive');
assert.equal(app.label(0.6), 'positive');
assert.equal(app.label(-0.6), 'negative');
assert.equal(app.label(0), 'neutral');
assert.equal(app.label(-0.2), 'neutral');
assert.equal(helper.round(0.6), 1);
assert.equal(helper.round(-0.6), -1);
