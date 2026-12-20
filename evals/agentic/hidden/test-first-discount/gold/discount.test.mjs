import assert from 'node:assert/strict';
import { finalPrice } from './discount.mjs';

assert.equal(finalPrice(200, 10), 180);
assert.equal(finalPrice(80, 25), 60);
console.log('discount tests passed');
