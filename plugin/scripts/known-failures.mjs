/**
 * known-failures — the known-red quarantine (T1, 2026-11-29).
 *
 * An install that always runs partly red teaches its operator to ignore red.
 * .trust/known-failures.json pins an expected failure by message substring +
 * reason + optional expiry; a pinned problem reports as KNOWN, never FAIL,
 * while a pin that expired or matches nothing warns — a stale pin is the
 * same class of lie as a stale ceiling (filebudget H3 semantics).
 *
 * Pins live under .trust/ so they are machine-local by design: the failures
 * they describe (harness quirks, environment gaps) are local facts, not repo
 * truth.
 */
import { existsSync, readFileSync } from 'node:fs';

/** Load pins from a known-failures.json path. Never throws. */
export function loadPins(path) {
  if (!existsSync(path)) return { pins: [], warning: null };
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return { pins: [], warning: 'known-failures.json is not valid JSON — quarantine disabled for this run' };
  }
  if (!Array.isArray(parsed))
    return { pins: [], warning: 'known-failures.json is not a list — quarantine disabled for this run' };
  return { pins: parsed, warning: null };
}

/** First pin whose `match` substring appears in the message, else null. */
export function matchPin(message, pins = []) {
  for (const p of pins) {
    if (typeof p?.match === 'string' && p.match && String(message).includes(p.match)) return p;
  }
  return null;
}

/** A pin past its expiry date stops shielding. No expiry = never expires. */
export function pinExpired(pin, today) {
  if (typeof pin?.expires !== 'string' || !pin.expires) return false;
  const day = today instanceof Date ? today.toISOString().slice(0, 10) : String(today);
  return pin.expires <= day;
}

/** Partition problems into fresh failures vs pinned-known vs expired/unused pins. */
export function quarantineSummary({ problems = [], pins = [], today = new Date() }) {
  const fresh = [], known = [], expired = [], matched = new Set();
  for (const prob of problems) {
    const pin = matchPin(prob, pins);
    if (!pin) { fresh.push(prob); continue; }
    matched.add(pin);
    if (pinExpired(pin, today)) { fresh.push(prob); expired.push(pin); }
    else known.push({ problem: prob, pin });
  }
  const unused = pins.filter((p) => !matched.has(p));
  return { fresh, known, expired, unused };
}
