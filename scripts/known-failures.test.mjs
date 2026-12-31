// known-failures.test.mjs — fail-first coverage for the known-red quarantine.
// A pinned FAIL stays visible as KNOWN but stops being red; a NEW fail is
// always red; an expired or never-matching pin warns — the suite's red only
// means something while stale pins are also surfaced.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadPins, matchPin, pinExpired, quarantineSummary } from './known-failures.mjs';

const pins = [
  { match: 'dead-gate', reason: 'false positive on this install', expires: '2027-01-01' },
  { match: 'floor', reason: 'by-design gap on adopter', expires: '2026-01-01' },
];

test('A1 a current pin matches its failure message', () => {
  const p = matchPin('dead-gate hook fires on every tool', pins);
  assert.equal(p.reason, 'false positive on this install');
});

test('A2 no pin matches an unseen failure — new reds stay red', () => {
  assert.equal(matchPin('skills-lock.json drifted', pins), null);
});

test('A3 a pin with no match key never matches', () => {
  assert.equal(matchPin('anything', [{ reason: 'no match key' }]), null);
});

test('B1 a pin past its expiry is expired', () => {
  assert.equal(pinExpired(pins[1], '2026-11-29'), true);
});

test('B2 a pin inside its window is not expired', () => {
  assert.equal(pinExpired(pins[0], '2026-11-29'), false);
});

test('B3 a pin with no expiry never expires', () => {
  assert.equal(pinExpired({ match: 'x', reason: 'permanent gap' }, '2026-11-29'), false);
});

test('C1 quarantine summary counts known vs fresh vs unused pins', () => {
  const s = quarantineSummary({
    problems: ['dead-gate hook fires', 'new unexpected break'],
    pins,
    today: '2026-11-29',
  });
  assert.equal(s.fresh.length, 1);
  assert.equal(s.fresh[0], 'new unexpected break');
  assert.equal(s.known.length, 1);
  assert.equal(s.unused.length, 1);
  assert.equal(s.unused[0].match, 'floor');
});

test('C2 an expired pin stops shielding — its problem returns to fresh', () => {
  const s = quarantineSummary({
    problems: ['floor section missing'],
    pins,
    today: '2026-11-29',
  });
  assert.equal(s.fresh.length, 1);
  assert.equal(s.known.length, 0);
  assert.equal(s.expired.length, 1);
});

test('C3 a pin matching nothing is reported stale (mirrors filebudget H3)', () => {
  const s = quarantineSummary({
    problems: ['something else broke'],
    pins: [{ match: 'never-seen', reason: 'old pin' }],
    today: '2026-11-29',
  });
  assert.equal(s.unused.length, 1);
  assert.equal(s.unused[0].match, 'never-seen');
});

test('D1 doctor.mjs consumes the quarantine — wiring exists', () => {
  // Structural lane split: quarantine rendering moved into doctor-report.mjs;
  // the assertion follows the implementation lane rather than demanding that
  // the thin entrypoint keep rendering code inline.
  const src = readFileSync(new URL('./doctor-report.mjs', import.meta.url), 'utf8');
  assert.match(src, /matchPin|quarantineSummary/);
});
