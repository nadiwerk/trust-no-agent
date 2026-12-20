import assert from 'node:assert/strict';
import { label } from './app.mjs';

assert.equal(label(1), 'positive');
assert.equal(label(-1), 'negative');
assert.equal(label(0), 'neutral');

console.log('label tests passed');
