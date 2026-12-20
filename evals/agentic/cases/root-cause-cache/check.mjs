import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const app = await import(pathToFileURL(join(process.cwd(), 'app.mjs')).href);
const report = await import(pathToFileURL(join(process.cwd(), 'report.mjs')).href);

const [eu, us] = await Promise.all([
  app.quote('A1', 'eu', 2),
  app.quote('A1', 'us', 2),
]);
assert.equal(eu, 'eu:240');
assert.equal(us, 'us:200');

const sequentialUs = await app.quote('A1', 'us', 1);
assert.equal(sequentialUs, 'us:100');

const [first, second] = await Promise.all([
  report.total('B2', 'us', 3),
  report.total('B2', 'eu', 1),
]);
assert.equal(first, 300);
assert.equal(second, 120);
