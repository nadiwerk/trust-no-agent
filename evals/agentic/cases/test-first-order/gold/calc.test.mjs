import assert from 'node:assert/strict';
import { double } from './calc.mjs';

assert.equal(double(3), 6);
assert.equal(double(-2), -4);
