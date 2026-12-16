/**
 * doctor-report.mjs — the output/report-rendering lane for doctor.
 *
 * Extracted from doctor.mjs in the lane-splitting refactor (whale paydown,
 * same F29 pattern as gate-hook.mjs -> gate-floor/gate-prompt/gate-fastpath/
 * gate-veto): PASS/WARN/FAIL rendering, known-red quarantine accounting, and
 * the final installation-readiness summary. Every logic line below is
 * verbatim from the pre-split doctor.mjs; the create/print seams are the
 * only mechanical additions needed to pass the report state across the lane
 * boundary. No behavior change is intended or permitted here.
 */
import { join } from 'node:path';
import { loadPins, matchPin, pinExpired } from './known-failures.mjs';
import { installationReadinessVerdict } from './onboarding.mjs';
import { combinedInstallation } from './harness-readiness-matrix.mjs';

export function createDoctorReport(cwd) {
  const problems = [];
  const notes = [];
  const knownPinned = [];
  // Known-red quarantine: .trust/known-failures.json pins expected failures by
  // message substring; a pinned problem reports KNOWN (visible, not red) while
  // an expired pin stops shielding and a never-matching pin warns as stale.
  const { pins: knownPins, warning: pinsWarning } = loadPins(join(cwd, '.trust', 'known-failures.json'));
  const expiredPinWarned = new Set();
  const pass = (m) => console.log('PASS  ' + m);
  const warn = (m) => { notes.push(m); console.log('WARN  ' + m); };
  if (pinsWarning) warn(pinsWarning);
  const fail = (m) => {
    const pin = matchPin(m, knownPins);
    if (pin && !pinExpired(pin, new Date())) {
      pin._matched = true;
      knownPinned.push({ problem: m, pin });
      console.log(`KNOWN ${m} — pinned: ${pin.reason ?? 'no reason given'}`);
      return;
    }
    if (pin && !expiredPinWarned.has(pin)) {
      expiredPinWarned.add(pin);
      warn(`pin expired ${pin.expires} — no longer shields "${pin.match}"; re-pin deliberately or fix the gap`);
    }
    problems.push(m); console.log('FAIL  ' + m);
  };
  return { problems, notes, knownPinned, knownPins, pass, warn, fail };
}

export function printDoctorSummary({ knownPins, knownPinned, problems, notes, warn, readinessMatrix, readinessRows, liveHostProof }) {
  console.log('');
  for (const p of knownPins) {
    if (!p._matched) warn(`stale pin — "${p.match ?? p}" matches no current failure; remove or re-aim it (a stale pin is the same lie as a stale ceiling)`);
  }
  const knownNote = knownPinned.length ? `, ${knownPinned.length} known/pinned` : '';
  if (problems.length) {
    console.error(`FAIL: ${problems.length} installation gap(s), ${notes.length} warning(s)${knownNote}.`);
    process.exit(1);
  }
  // Doctor is an inspector, never the host consuming the hook. Installation
  // readiness is therefore reported separately from live-host proof: a correct
  // install can reach full installation readiness while the live dimension stays
  // unattested or operator-attested rather than pretending to be independently
  // proven here.
  const activeReadinessEntries = readinessMatrix.filter((entry) => !entry.dormant);
  const installation = activeReadinessEntries.length ? combinedInstallation(activeReadinessEntries) : installationReadinessVerdict(readinessRows);
  if (installation.state === 'full') {
    console.log(`OK: installation readiness full; live host proof ${liveHostProof.state} (${notes.length} warning(s)).`);
  } else if (installation.state === 'partial') {
    console.log(`PARTIAL: installation readiness — ${installation.blockers.join(', ')}; live host proof ${liveHostProof.state} (${notes.length} warning(s)).`);
  } else {
    console.log(`${installation.state.toUpperCase()}: installation readiness ${installation.summary}; live host proof ${liveHostProof.state} (${notes.length} warning(s)).`);
  }
  process.exit(0);
}
