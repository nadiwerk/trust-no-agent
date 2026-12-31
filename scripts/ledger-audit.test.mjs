#!/usr/bin/env node
/**
 * Fail-first test for scripts/ledger-audit.mjs — the Loaded:-gap / visual-gate /
 * context-confirmation audit of the private ledger (.trust/progress.txt).
 * Zero dependencies. Run: node scripts/ledger-audit.test.mjs
 * Exit 0 = all expectations hold. Exit 1 = audit behavior drift.
 *
 * Seam: auditLedger({ ledgerText, today, lessonsText }) — a pure function; the
 * doctor wraps it with output, this test exercises the decision logic with
 * deterministic fixtures. Fixtures are hand-written literals (independent
 * source of truth), never copied from implementation output.
 */
// Pin the zone. A `## YYYY-MM-DD` header is a CALENDAR DAY and `today` is an
// instant; leaving the zone ambient makes the recency window host-dependent,
// and on a UTC host it hides the off-by-one at the window edge entirely
// (offset 0 can never disagree). Asia/Jakarta is UTC+7 — east of UTC, where a
// UTC-midnight instant lands on the NEXT local calendar day, so an entry the
// calendar still counts as inside the window reads as 14.6 days old. Every
// existing fixture's `today` is a UTC-midnight instant, which is 07:00 local on
// the same calendar day, so A–O are unchanged. The import is dynamic because a
// static import hoists above this assignment.
process.env.TZ = 'Asia/Jakarta';

const { auditLedger, formatFindingGroup, formatFindingGroupNextDay } = await import('./ledger-audit.mjs');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const TODAY = new Date('2026-09-09T00:00:00Z');

// Entry template mirroring the writer contract (spec D1): a date header, then
// an entry heading, then the per-entry lines the audit reads. NOTE: this is
// the TARGET format — ticket 01 brings ship-log in line with it. Deriving the
// fixture from the spec's intent (not from today's writer output) is the point:
// the previous version of this comment claimed the repo already wrote a date
// header, and that false premise is how the blindness shipped.
const entry = (lines) => `## 2026-09-08\n\n### Session Summary - unit\n${lines}\n`;

// An entry heading with NO preceding date header — the blindness case.
const undatedEntry = (lines) => `### Session Summary - unit\n${lines}\n`;

// ---- A. Loaded: gap (M1) — a domain-relevant entry without a Loaded: line ----

// A1. Bug-domain entry, no Loaded: line → flagged as loaded-gap
{
  const res = auditLedger({
    ledgerText: entry('- Root cause found: selector leaked to sibling blocks\n- Committed 91f8ce6, fixed'),
    today: TODAY,
  });
  check('A1 entry in bug/test domain without Loaded: is flagged',
    res.findings.some((f) => f.kind === 'loaded-gap'),
    JSON.stringify(res.findings));
}

// A2. Same entry WITH a Loaded: line → not flagged
{
  const res = auditLedger({
    ledgerText: entry('- Root cause found: selector leaked to sibling blocks\n- Loaded: root-cause (phase 1 complete)'),
    today: TODAY,
  });
  check('A2 entry with Loaded: line is clean',
    !res.findings.some((f) => f.kind === 'loaded-gap'),
    JSON.stringify(res.findings));
}

// A3. MANDATORY trigger words ("done"/"commit" claim domain) also demand Loaded:
{
  const res = auditLedger({
    ledgerText: entry('- Committed 72c9af2, pushed, deploy verified'),
    today: TODAY,
  });
  check('A3 commit/done-claim entry without Loaded: is flagged',
    res.findings.some((f) => f.kind === 'loaded-gap'),
    JSON.stringify(res.findings));
}

// A4. Off-domain entry (no domain keywords) → never flagged
{
  const res = auditLedger({
    ledgerText: entry('- Read the design doc and summarized it'),
    today: TODAY,
  });
  check('A4 off-domain entry is not flagged',
    !res.findings.some((f) => f.kind === 'loaded-gap'),
    JSON.stringify(res.findings));
}

// A6. PR-lifecycle entry without Loaded: → gated-loaded-gap naming pr-flow
// (recommended domain — same keyword-signal mechanism, not an Iron-Law gap)
{
  const res = auditLedger({
    ledgerText: entry('- Merged pr 41 into master after green checks'),
    today: TODAY,
  });
  check('A6 pr-flow-domain entry without Loaded: is flagged for pr-flow',
    res.findings.some((f) => f.kind === 'gated-loaded-gap' && f.message.includes('pr-flow')),
    JSON.stringify(res.findings));
}

// A7. Same PR-lifecycle entry WITH Loaded: pr-flow → not flagged
{
  const res = auditLedger({
    ledgerText: entry('- Merged pr 41 into master after green checks\n- Loaded: pr-flow'),
    today: TODAY,
  });
  check('A7 pr-flow-domain entry with Loaded: is clean',
    !res.findings.some((f) => f.kind === 'gated-loaded-gap' && f.message.includes('pr-flow')),
    JSON.stringify(res.findings));
}

// A5. Literal-marker discipline: the domain match uses literal phrases, not a
// loose regex — a cousin phrase must NOT trip the gap flag.
{
  const res = auditLedger({
    ledgerText: entry('- Notes from reading about debugging history in science'),
    today: TODAY,
  });
  check('A5 cousin phrase does not trip the loaded-gap flag',
    !res.findings.some((f) => f.kind === 'loaded-gap'),
    JSON.stringify(res.findings));
}

// ---- B. Visual-gate (M2) — site/ visual fix without a rendered-evidence line ----

// B1. site/ fix entry without a rendered-evidence marker → flagged
{
  const res = auditLedger({
    ledgerText: entry('- Modified site/index.html: fixed gap in .laws block\n- Committed 356c870'),
    today: TODAY,
  });
  check('B1 site fix without rendered evidence is flagged',
    res.findings.some((f) => f.kind === 'visual-gate'),
    JSON.stringify(res.findings));
}

// B2. site/ fix WITH rendered evidence (screenshot/browser) → not flagged
{
  const res = auditLedger({
    ledgerText: entry('- Modified site/index.html: fixed gap\n- Rendered evidence: desktop screenshot 1440px attached, verified in browser'),
    today: TODAY,
  });
  check('B2 site fix with rendered evidence is clean',
    !res.findings.some((f) => f.kind === 'visual-gate'),
    JSON.stringify(res.findings));
}

// ---- C. Context confirmation (M3) — visual feedback fix without restatement ----

// C1. Visual-feedback entry (screenshot/diagram/source imagery) without a
// context confirmation → flagged.
{
  const res = auditLedger({
    ledgerText: entry('- Owner screenshot showed the collision; fixed the chain list'),
    today: TODAY,
  });
  check('C1 visual-feedback fix without context confirmation is flagged',
    res.findings.some((f) => f.kind === 'context-gap'),
    JSON.stringify(res.findings));
}

// C2. With a restatement line → not flagged
{
  const res = auditLedger({
    ledgerText: entry('- Owner screenshot showed the collision\n- Context confirmed: desktop 1440px, chain block 01-06, symptom = number/text overlap'),
    today: TODAY,
  });
  check('C2 restated context line is clean',
    !res.findings.some((f) => f.kind === 'context-gap'),
    JSON.stringify(res.findings));
}

// C3. The restatement must be literal ("Context confirmed:") — a sentence
// merely containing the word "context" does not satisfy the gate.
{
  const res = auditLedger({
    ledgerText: entry('- Owner screenshot showed the collision\n- The context of the fix was clear from the CSS'),
    today: TODAY,
  });
  check('C3 prose containing "context" alone does not satisfy confirmation',
    res.findings.some((f) => f.kind === 'context-gap'),
    JSON.stringify(res.findings));
}

// ---- D. Degrade gracefully ----

// D1. Empty ledger → ok, no findings
{
  const res = auditLedger({ ledgerText: '', today: TODAY });
  check('D1 empty ledger produces no findings', res.findings.length === 0, JSON.stringify(res));
}

// D2. No parseable date headers → findings suppressed (degrade, never
// hard-fail on unprovable data — same doctrine as corrective-tier checkStarve)
{
  const res = auditLedger({ ledgerText: '# progress.txt\nno date headers here\n', today: TODAY });
  check('D2 undated ledger degrades to no findings', res.findings.length === 0, JSON.stringify(res));
}

// D3. Entries older than the recency window (default 14 days) are out of scope
{
  const old = `## 2026-08-01\n\n### Session Summary - unit\n- Root cause of the old bug: it was stale\n- Committed abc1234\n`;
  const res = auditLedger({ ledgerText: old, today: TODAY });
  check('D3 entry older than the window is not audited',
    !res.findings.some((f) => f.kind === 'loaded-gap'),
    JSON.stringify(res));
}

// D4. The recency window is measured in CALENDAR DAYS, not raw instants.
// A `## 2026-09-25` entry is 14 calendar days old on 2026-10-09, whatever the
// hour: 2026-10-09T15:00Z is 2026-10-09 22:00 in Asia/Jakarta, so the local
// calendar still counts it inside the 14-day window. Reading the header as UTC
// midnight and subtracting the instant makes it 14.625 days old and drops the
// entry — the audit then reports a clean ledger for a day it never read, which
// is the "blind vs clean" confusion the coverage-gap kind exists to prevent.
{
  const edge = `## 2026-09-25\n\n### Session Summary - unit\n- Root cause found: selector leaked to sibling blocks\n`;
  const res = auditLedger({ ledgerText: edge, today: new Date('2026-10-09T15:00:00Z'), recencyDays: 14 });
  check('D4 an entry exactly 14 calendar days old is inside the window, whatever the hour',
    res.findings.some((f) => f.kind === 'loaded-gap'),
    JSON.stringify(res.findings));
}

// ---- E. Stats (M4) — per-skill Loaded: counts surface the 47-vs-0 blind spot ----

// E1. Stats count Loaded: lines per skill name across the whole ledger
// (stats are ledger-wide, not windowed — the point is the historical ratio).
{
  const ledger = [
    '## 2026-09-01', '', '### S', '- Loaded: receipts', '- Committed a', '',
    '## 2026-09-02', '', '### S', '- Loaded: receipts', '- Committed b', '',
    '## 2026-09-03', '', '### S', '- Loaded: root-cause (phase 1)', '- Fixed c', '',
  ].join('\n');
  const res = auditLedger({ ledgerText: ledger, today: TODAY });
  check('E1 stats count per skill',
    res.stats.loadedCounts['receipts'] === 2 && res.stats.loadedCounts['root-cause'] === 1,
    JSON.stringify(res.stats));
}

// E2. Expected values from intent, not observed code: the 2026-09-09 evaluation
// found 47 receipts / 0 root-cause / 0 expect-fail. The zero-gap signal is the
// contract: a MANDATORY skill with zero mentions in a ledger that has work in
// its domain is exactly the blind spot this stat exists to surface.
{
  const ledger = [
    '## 2026-09-01', '', '### S', '- Loaded: receipts', '- Committed a', '',
    '## 2026-09-02', '', '### S', '- Root cause: x', '- Committed b', '',
  ].join('\n');
  const res = auditLedger({ ledgerText: ledger, today: TODAY });
  check('E2 stats expose a zero-mention MANDATORY skill',
    res.stats.loadedCounts['root-cause'] === undefined &&
      res.stats.mandatoryMentions.some((m) => m.skill === 'root-cause' && m.count === 0),
    JSON.stringify(res.stats));
  check('E3 receipts has nonzero count in mandatoryMentions',
    res.stats.mandatoryMentions.find((m) => m.skill === 'receipts').count === 1,
    JSON.stringify(res.stats.mandatoryMentions));
}

// ---- F. Churn (M5) — repeated reverts on one target = Law-1 failure signal ----

// F1. Two reverts mentioning the same block/feature within the window → churn finding
{
  const ledger = [
    '## 2026-09-07', '', '### S', '- Reverted the chain list spacing change', '',
    '## 2026-09-08', '', '### S', '- Reverted the chain list flex treatment', '',
  ].join('\n');
  const res = auditLedger({ ledgerText: ledger, today: TODAY });
  check('F1 two reverts on one target are flagged as churn',
    res.findings.some((f) => f.kind === 'churn' && /chain list/i.test(f.message)),
    JSON.stringify(res.findings));
}

// F2. A single revert is normal maintenance, not churn
{
  const ledger = '## 2026-09-08\n\n### S\n- Reverted the chain list spacing change\n';
  const res = auditLedger({ ledgerText: ledger, today: TODAY });
  check('F2 single revert is not churn',
    !res.findings.some((f) => f.kind === 'churn'),
    JSON.stringify(res.findings));
}

// F3. Two reverts on DIFFERENT targets are independent events, not churn
{
  const ledger = [
    '## 2026-09-07', '', '### S', '- Reverted the chain list spacing change', '',
    '## 2026-09-08', '', '### S', '- Reverted the laws block padding', '',
  ].join('\n');
  const res = auditLedger({ ledgerText: ledger, today: TODAY });
  check('F3 reverts on different targets are not churn',
    !res.findings.some((f) => f.kind === 'churn'),
    JSON.stringify(res.findings));
}

// F4. "Revert" appearing only in a section TITLE (### Session Summary) is
// history shorthand, not revert evidence — the false positive doctor's live
// run exposed on the real ledger ("4 reverts on session summary").
{
  const ledger = [
    '## 2026-09-07', '', '### Session Summary - laws spacing reverted per owner feedback', '- Owner verdict: spacing too wide, reverted items to original rhythm', '',
    '## 2026-09-08', '', '### Session Summary - README trio sections reverted after review', '- Committed 24e30dd after Master feedback', '',
  ].join('\n');
  const res = auditLedger({ ledgerText: ledger, today: TODAY });
  check('F4 title-only revert mentions are not churn evidence',
    !res.findings.some((f) => f.kind === 'churn'),
    JSON.stringify(res.findings));
}

// ---- G. Coverage gaps — an undated entry is reported, never silently dropped ----
// Spec AC3–AC6. The blindness this fixes: auditLedger split on `## DATE`, so an
// entry with no date header contributed nothing (not a finding, not a signal) —
// zero findings and a clean ledger looked identical. A gap is a distinct output
// (spec D7), never mixed into findings.

// G1. AC3 (RED baseline) — an undated entry yields exactly one coverage gap and
// zero M1–M5 findings. Before this fix the same input returned no findings and
// no `gaps` field at all: the gate was blind, not clean.
{
  const res = auditLedger({
    ledgerText: undatedEntry('- Root cause found: selector leaked\n- Committed 91f8ce6'),
    today: TODAY,
  });
  check('G1 undated entry produces exactly one coverage gap',
    Array.isArray(res.gaps) && res.gaps.length === 1,
    JSON.stringify(res.gaps));
  check('G1 gap has the declared shape (date null, kind coverage-gap)',
    Array.isArray(res.gaps) && res.gaps[0]?.date === null && res.gaps[0]?.kind === 'coverage-gap',
    JSON.stringify(res.gaps));
  check('G1 gap is not mixed into findings',
    !res.findings.some((f) => f.kind === 'coverage-gap'),
    JSON.stringify(res.findings));
  // AC3's other half: the undated entry must not fall through to the M1–M5
  // checks either — the fixture is deliberately domain-relevant, so a regression
  // that audited it would surface here as a loaded-gap.
  check('G1 undated entry produces zero M1–M5 findings',
    res.findings.length === 0,
    JSON.stringify(res.findings));
}

// G2. AC4 — an undated first entry followed by a dated in-window entry with a
// domain marker is NOT dropped: the gap is reported AND the later entry's
// finding still fires (leading undated text must not shadow the rest).
{
  const ledger = [
    '### Session Summary - old undated unit', '- Committed deadbee', '',
    '## 2026-09-08', '', '### Session Summary - dated unit', '- Root cause found: selector leaked', '',
  ].join('\n');
  const res = auditLedger({ ledgerText: ledger, today: TODAY });
  check('G2 undated entry reports a gap while the dated entry still audits',
    res.gaps.length === 1 && res.findings.some((f) => f.kind === 'loaded-gap'),
    JSON.stringify({ gaps: res.gaps, findings: res.findings }));
}

// G3. AC5 — `### Self-Review (4 Dimensions)` is a sub-section of its parent
// entry, not a second entry: a dated entry with a Self-Review section yields no
// gap and no spurious entry.
{
  const ledger = [
    '## 2026-09-08', '', '### Session Summary - unit', '- Loaded: receipts', '- Committed abc1234', '',
    '### Self-Review (4 Dimensions)', '- [x] **Readability**: clear', '',
  ].join('\n');
  const res = auditLedger({ ledgerText: ledger, today: TODAY });
  check('G3 Self-Review section creates no gap and no extra entry',
    res.gaps.length === 0,
    JSON.stringify(res.gaps));
}

// G4. AC6 — the coverage gap is age-independent (an undated entry is undated
// however old the document), while a DATED entry older than the recency window
// produces neither a finding nor a gap (it is out of scope, not unprovable).
{
  const undated = auditLedger({ ledgerText: undatedEntry('- Root cause of the ancient bug'), today: TODAY });
  check('G4 undated entry gaps regardless of age',
    undated.gaps.length === 1 && !undated.findings.some((f) => f.kind === 'loaded-gap'),
    JSON.stringify({ gaps: undated.gaps, findings: undated.findings }));

  const oldDated = '## 2026-08-01\n\n### Session Summary - unit\n- Root cause of the old bug: it was stale\n- Committed abc1234\n';
  const res = auditLedger({ ledgerText: oldDated, today: TODAY });
  check('G4 dated entry outside the window yields neither finding nor gap',
    res.gaps.length === 0 && !res.findings.some((f) => f.kind === 'loaded-gap'),
    JSON.stringify({ gaps: res.gaps, findings: res.findings }));
}

// G5. Multiple undated entries each get their own gap — the count is the
// coverage signal the doctor prints, so it must not collapse to a boolean.
{
  const ledger = [
    '### Session Summary - one', '- did a thing', '',
    '### Session Summary - two', '- did another thing', '',
  ].join('\n');
  const res = auditLedger({ ledgerText: ledger, today: TODAY });
  check('G5 each undated entry yields its own gap',
    res.gaps.length === 2,
    JSON.stringify(res.gaps));
}

// G6. Refined D4 (Ruling, 2026-09-12): entry identity is ANY `###` heading
// except the writer contract's known sub-sections — not just `### Session
// Summary`. The old E/F fixtures use `### S` as the entry heading, and the
// writer contract (ship-log Log Format) defines exactly two sub-sections
// (Self-Review, Archive); anything else `###` is an entry heading by contract.
// A sub-heading inside a DATED entry therefore starts a second entry carrying
// the SAME date — no gap, bodies split. Locked here so the rule is specified,
// not accidental.
{
  const ledger = [
    '## 2026-09-08', '', '### Session Summary - unit', '- Loaded: receipts', '- Committed abc1234', '',
    '### Evidence', '- rendered browser snapshot at 1440px', '',
  ].join('\n');
  const res = auditLedger({ ledgerText: ledger, today: TODAY });
  check('G6 a non-subsection ### heading starts a same-date second entry (no gap)',
    res.gaps.length === 0,
    JSON.stringify(res.gaps));
  check('G6 the parent entry still audits clean (Loaded: present)',
    !res.findings.some((f) => f.kind === 'loaded-gap'),
    JSON.stringify(res.findings));
}

// ---- H. Reader core — both writer shapes (ticket 01, spec §AC1–AC5) ----
// The reader assumed ONE writer shape: a bare `## YYYY-MM-DD` header, a
// `### Session Summary` heading, and `- Loaded: a; b` bullets. A second writer
// is in production — the adopter router's format: a TITLED header
// (`## YYYY-MM-DD — <title>`), flat bullets with no `###` heading, and
// `- Loaded: a, b, c` comma lists. Where the two differed the reader did not
// degrade; it emitted confident false signals (127 phantom coverage gaps and
// 60 context-gaps on a real 6-day adopter ledger). Fixtures below are the two
// shapes as actually written by their respective writers.

// H1 (AC1). Titled date header, in-window → the entry is dated and audited.
{
  const res = auditLedger({
    ledgerText: '## 2026-09-08 — Rebrand X\n\n### Session Summary - unit\n- Committed abc1234\n',
    today: TODAY,
  });
  check('H1 titled date header dates its entry (audited, no gap)',
    res.gaps.length === 0 && res.findings.some((f) => f.kind === 'loaded-gap'),
    JSON.stringify({ gaps: res.gaps, findings: res.findings }));
}

// H2 (AC1). Titled header outside the recency window → out of scope, not a gap.
{
  const res = auditLedger({
    ledgerText: '## 2026-08-01 — Old rebrand\n\n### Session Summary - unit\n- Committed abc1234\n',
    today: TODAY,
  });
  check('H2 titled old header is out of scope (no gap, no finding)',
    res.gaps.length === 0 && res.findings.length === 0,
    JSON.stringify({ gaps: res.gaps, findings: res.findings }));
}

// H3 (AC1). CRLF must not defeat the header — adopter ledgers on Windows are
// CRLF. A bare CRLF header already parsed (`\s*` swallowed the `\r`); a titled
// one did not.
{
  const res = auditLedger({
    ledgerText: '## 2026-09-08 — Rebrand X\r\n\r\n### Session Summary - unit\r\n- Committed abc1234\r\n',
    today: TODAY,
  });
  check('H3 titled CRLF header still dates its entry',
    res.gaps.length === 0 && res.findings.some((f) => f.kind === 'loaded-gap'),
    JSON.stringify({ gaps: res.gaps, findings: res.findings }));
}

// H4 (AC2). Flat section — header followed directly by bullets, no `###`
// heading → ONE dated entry. Before this fix: zero entries, because the bullet
// lines were dropped on the floor and the section vanished from the audit.
{
  const res = auditLedger({
    ledgerText: '## 2026-09-08\n- Committed abc1234\n',
    today: TODAY,
  });
  check('H4 flat section is one dated entry that audits',
    res.gaps.length === 0 && res.findings.some((f) => f.kind === 'loaded-gap'),
    JSON.stringify({ gaps: res.gaps, findings: res.findings }));
}

// H5 (AC2). Flat section WITH a Loaded: bullet → the entry is dated AND its
// trail is read. Asserted as positives, not absences: the first version of this
// case checked `gaps===0 && findings===0`, which the PRE-FIX reader also
// satisfied by parsing nothing at all — a tautology that certified the bug
// (roast finding 2026-09-19). Now the entry must appear in the stats. The
// fixture carries `- Next: none` since M7 (2026-09-23): without the arrow the
// entry is not clean under rule 4, so `findings.length === 0` would be false.
{
  const res = auditLedger({
    ledgerText: '## 2026-09-08\n- Loaded: receipts\n- Committed abc1234\n- Next: none\n',
    today: TODAY,
  });
  check('H5 flat section with Loaded: is dated and counted',
    res.gaps.length === 0 &&
      res.findings.length === 0 &&
      res.stats.loadedCounts['receipts'] === 1,
    JSON.stringify({ gaps: res.gaps, findings: res.findings, counts: res.stats.loadedCounts }));
}

// H6 (AC2). Two flat sections must not leak into each other: the clean one
// stays clean, the uncovered one is flagged exactly once.
{
  const res = auditLedger({
    ledgerText: '## 2026-09-08\n- Loaded: receipts\n- Committed aaa\n\n## 2026-09-09\n- Committed bbb\n',
    today: TODAY,
  });
  check('H6 flat sections split per date header (one finding, no leak)',
    res.gaps.length === 0 && res.findings.filter((f) => f.kind === 'loaded-gap').length === 1,
    JSON.stringify({ gaps: res.gaps, findings: res.findings }));
}

// H7 (AC4). A comma list counts EVERY skill, not just the first token.
// The real adopter ledger wrote 126 bullets containing `receipts`; the
// first-token parser counted 16.
{
  const res = auditLedger({
    ledgerText: entry('- Loaded: expect-fail, root-cause, receipts\n- Committed abc1234'),
    today: TODAY,
  });
  check('H7 comma-separated Loaded list counts all three skills',
    res.stats.loadedCounts['expect-fail'] === 1 &&
      res.stats.loadedCounts['root-cause'] === 1 &&
      res.stats.loadedCounts['receipts'] === 1,
    JSON.stringify(res.stats.loadedCounts));
}

// H8 (AC4). Every separator the real ledgers use parses the same way.
{
  const res = auditLedger({
    ledgerText: entry('- Loaded: expect-fail; root-cause + receipts / slice-it\n- Committed abc1234'),
    today: TODAY,
  });
  check('H8 semicolon, plus and slash separators all parse',
    ['expect-fail', 'root-cause', 'receipts', 'slice-it'].every((s) => res.stats.loadedCounts[s] === 1),
    JSON.stringify(res.stats.loadedCounts));
}

// H9 (AC5). Annotation text is not a skill. The real ledger wrote
// "- Loaded: (tanpa skill MANDATORY — perubahan teks UI murni, …)" and the
// first-token parser counted `tanpa` as a skill.
{
  const res = auditLedger({
    ledgerText: entry('- Loaded: (tanpa skill MANDATORY — perubahan teks UI murni, tanpa logika perilaku)\n- Committed abc1234'),
    today: TODAY,
  });
  check('H9 annotation-only Loaded line adds no counts',
    Object.keys(res.stats.loadedCounts).length === 0,
    JSON.stringify(res.stats.loadedCounts));
}

// H10 (AC5). A parenthetical AFTER a real skill name must not eat the name and
// must not add the annotation as a skill.
{
  const res = auditLedger({
    ledgerText: entry('- Loaded: expect-fail (ticket 01), receipts (release)\n- Committed abc1234'),
    today: TODAY,
  });
  check('H10 parenthetical annotation keeps the skill, drops the prose',
    res.stats.loadedCounts['expect-fail'] === 1 &&
      res.stats.loadedCounts['receipts'] === 1 &&
      Object.keys(res.stats.loadedCounts).length === 2,
    JSON.stringify(res.stats.loadedCounts));
}

// ---- I. M3 attribution gate (ticket 02, spec §AC7–AC8) ----
// M3 exists to catch one failure: a fix driven by OWNER-SUPPLIED visual
// feedback shipped without restating the context first (Iron Law 1). The old
// trigger was a bare word match on `screenshot|mockup|diagram`, which on a
// real 6-day UI ledger fired 60 times with ZERO owner-attributed entries —
// and inverted the M2 gate, since `screenshot` was simultaneously valid
// rendered evidence and an M3 trigger: an entry that PROVIDED evidence was
// accused of skipping confirmation. Attribution is the discriminator.

// I1 (AC7). Visual mention, NO owner attribution → not a context-gap. The
// fixture is an agent's own rendered-evidence line — the exact shape that
// produced 60 false positives.
{
  const res = auditLedger({
    ledgerText: entry('- Verifikasi screenshot browser: 2 kartu terlihat jelas, teks di atas garis tanpa overlap; tsc EXIT 0'),
    today: TODAY,
  });
  check('I1 self-produced screenshot evidence without owner attribution is not a context-gap',
    !res.findings.some((f) => f.kind === 'context-gap'),
    JSON.stringify(res.findings));
}

// I2 (AC7). Owner-attributed visual feedback, no restatement → flagged.
{
  const res = auditLedger({
    ledgerText: entry('- Owner screenshot showed the collision; fixed the chain list'),
    today: TODAY,
  });
  check('I2 owner-attributed visual feedback without restatement is flagged',
    res.findings.some((f) => f.kind === 'context-gap'),
    JSON.stringify(res.findings));
}

// I3 (AC7). The Indonesian attribution form the real ledger actually uses —
// artifact first, human after ("mockup Master"). Taken verbatim from the one
// genuine M3 hit in the 6-day adopter ledger.
{
  const res = auditLedger({
    ledgerText: entry('- Ruling: copy tanpa em dash — mockup Master pakai em dash, diganti titik dua'),
    today: TODAY,
  });
  check('I3 Indonesian attribution form (artifact first) is recognized',
    res.findings.some((f) => f.kind === 'context-gap'),
    JSON.stringify(res.findings));
}

// I3b (AC8). A REQUEST for a visual artifact is not owner-supplied feedback —
// the entry is asking for data, not acting on it. Real line: "butuh
// screenshot/lokasi persis + rentang tanggal dari Master".
{
  const res = auditLedger({
    ledgerText: entry('- Open: identifikasi pasti sumber "CPR Rp 777" butuh screenshot/lokasi persis + rentang tanggal dari Master'),
    today: TODAY,
  });
  check('I3b a request for an owner artifact is not a context-gap',
    !res.findings.some((f) => f.kind === 'context-gap'),
    JSON.stringify(res.findings));
}

// I4 (AC7). The Master title is the same role — attribution, not a second rule.
// Delivery form: the owner hands the artifact over.
{
  const res = auditLedger({
    ledgerText: entry('- Master kirim mockup sidebar; spacing diterapkan tanpa konfirmasi ulang'),
    today: TODAY,
  });
  check('I4 Master-attributed visual feedback is flagged',
    res.findings.some((f) => f.kind === 'context-gap'),
    JSON.stringify(res.findings));
}

// I5 (AC8). The inversion is closed: an entry carrying BOTH a rendered-evidence
// line and a screenshot mention, with no owner attribution, is clean on M3.
{
  const res = auditLedger({
    ledgerText: entry('- Rendered evidence: screenshot 1440px, verified in browser\n- Modified src/app/page.tsx: fixed layout'),
    today: TODAY,
  });
  check('I5 rendered evidence without owner attribution stays clean',
    !res.findings.some((f) => f.kind === 'context-gap'),
    JSON.stringify(res.findings));
}

// I6 (AC8). QUOTING is not claiming. An entry that discusses the M3 rule itself
// — a ledger entry about the audit, a test fixture quoted in prose — carries
// the attribution phrase inside backticks. Found by dogfooding this very
// session's ledger entry, which quotes the canonical fixture and was flagged
// (the audit cannot tell a quote from a report unless quoting is excluded).
{
  const res = auditLedger({
    ledgerText: entry('- The canonical `Owner screenshot showed the collision` fixture still fires'),
    today: TODAY,
  });
  check('I6 a backticked quote of the attribution phrase is not a context-gap',
    !res.findings.some((f) => f.kind === 'context-gap'),
    JSON.stringify(res.findings));
}

// I7 (AC7 regression floor). The exclusion must not weaken the real case: the
// same phrase UNquoted still fires.
{
  const res = auditLedger({
    ledgerText: entry('- Owner screenshot showed the collision; fixed the chain list'),
    today: TODAY,
  });
  check('I7 the same phrase unquoted still fires',
    res.findings.some((f) => f.kind === 'context-gap'),
    JSON.stringify(res.findings));
}

// ---- J. Gate finding (mandatory-gate integration) — flagged without Loaded: ----
// New finding class from the gate classifier (docs/specs/mandatory-gate.md,
// ticket 02): an entry whose Summary text the classifier flags for a MANDATORY
// domain, but which carries no `Loaded:` line, surfaces as a WARNING-level
// finding that says the verdict is a keyword-pattern signal, not proof.

// J1 (AC1). Done-claim Summary ("commit") without a Loaded: line → gated-loaded-gap
{
  const res = auditLedger({
    ledgerText: entry('- Finished the export feature, please commit'),
    today: TODAY,
  });
  check('J1 gate-flagged done-claim entry without Loaded: fires gated-loaded-gap',
    res.findings.some((f) => f.kind === 'gated-loaded-gap' && f.message.includes('receipts')),
    JSON.stringify(res.findings));
}

// J2 (AC2). The same entry WITH a Loaded: line → no gate finding
{
  const res = auditLedger({
    ledgerText: entry('- Finished the export feature, please commit\n- Loaded: receipts'),
    today: TODAY,
  });
  check('J2 gate-flagged entry with Loaded: is clean',
    !res.findings.some((f) => f.kind === 'gated-loaded-gap'),
    JSON.stringify(res.findings));
}

// J3 (AC4). Off-domain Summary → no gate finding
{
  const res = auditLedger({
    ledgerText: entry('- Renamed a variable in the export module'),
    today: TODAY,
  });
  check('J3 off-domain entry fires no gate finding',
    !res.findings.some((f) => f.kind === 'gated-loaded-gap'),
    JSON.stringify(res.findings));
}

// J4 (AC9). The finding message names itself a keyword-pattern signal to
// verify, not a proven violation.
{
  const res = auditLedger({
    ledgerText: entry('- Tulis test untuk modul export'),
    today: TODAY,
  });
  const f = res.findings.find((x) => x.kind === 'gated-loaded-gap');
  check('J4 gate finding message carries the signal-not-proof disclaimer and names expect-fail',
    f && f.message.includes('keyword') && f.message.includes('not a proven violation') && f.message.includes('expect-fail'),
    JSON.stringify(res.findings));
}

// J5 (regression floor). An entry the M1 literal-marker audit already flags
// still fires loaded-gap — the gate finding is additive, never a replacement.
{
  const res = auditLedger({
    ledgerText: entry('- Root cause found: selector leaked\n- Committed 91f8ce6'),
    today: TODAY,
  });
  check('J5 M1 loaded-gap still fires alongside the gate finding',
    res.findings.some((f) => f.kind === 'loaded-gap'),
    JSON.stringify(res.findings));
}

// F5/F6 (adopter regression 2026-09-23). A Self-Review checklist bullet is a
// template repeat, not revert evidence: KNOWN_SUBSECTIONS fold `### Self-Review`
// heads into the parent body before M5's bullet scan, so every session's
// "- [x] **Maintainability**: ... (revert <hash>)" line collides on a shared
// noun. Two unrelated checklists must not read as a fix-revert cycle.
{
  const ledger = [
    '## 2026-09-21',
    '',
    '### S',
    '- Modified config test — stateless now',
    '',
    '### Self-Review (4 Dimensi)',
    '- [x] **Readability**: constants named',
    '- [x] **Maintainability**: config restored to original state (revert 3001); wizard file untouched',
    '',
    '## 2026-09-22',
    '',
    '### S2',
    '- Enforced single source of truth for port via test',
    '',
    '### Self-Review (4 Dimensi)',
    '- [x] **Maintainability**: clean revert, no leftover diff in 7 config files',
    '',
  ].join('\n');
  const res = auditLedger({ ledgerText: ledger, today: new Date('2026-09-23T00:00:00Z') });
  check('F5 Self-Review checklist bullets are not churn evidence',
    !res.findings.some((f) => f.kind === 'churn'),
    JSON.stringify(res.findings));
}

// F6 sanity — the fix must not swallow genuine revert bullets: a real
// `- Reverted ...` bullet (no checkbox marker) inside a Self-Review
// subsection still counts toward churn.
{
  const ledger = [
    '## 2026-09-21', '', '### S',
    '### Self-Review (4 Dimensi)',
    '- [x] **Maintainability**: ok',
    '- Reverted the chain list spacing change', '',
    '## 2026-09-22', '', '### S2',
    '### Self-Review (4 Dimensi)',
    '- [x] **Maintainability**: fine',
    '- Reverted the chain list flex treatment', '',
  ].join('\n');
  const res = auditLedger({ ledgerText: ledger, today: new Date('2026-09-23T00:00:00Z') });
  check('F6 genuine revert bullets inside Self-Review still count as churn',
    res.findings.some((f) => f.kind === 'churn' && /chain list/i.test(f.message)),
    JSON.stringify(res.findings));
}

// ---- K. Forward arrow (M7) — an entry that closes without a Next: line ----
// Owner feedback 2026-09-23: "sebagai user kadang tidak tau harus apa, termasuk
// saya. Jadi next itu sangat diperlukan" — closes that end in "none pending"
// mid-chain strand the reader. The contract (docs/chat-receipt.md rule 4) makes
// the Next line mandatory and "none" a VALUE: silence is the gap, "none" is not.
// Bar is presence of the literal writer-contract line, same doctrine as
// LOADED_LINE (M1): expectations derive from the contract, never from observed
// ledger output.

// K1. Entry with no Next: line at all → flagged as next-gap
{
  const res = auditLedger({
    ledgerText: entry('- Loaded: receipts\n- Committed abc1234'),
    today: TODAY,
  });
  check('K1 entry without a Next: line is flagged',
    res.findings.some((f) => f.kind === 'next-gap'),
    JSON.stringify(res.findings));
}

// K2. Entry WITH a Next: line → clean (the counter-direction: without this
// case "flag every entry" would also satisfy K1).
{
  const res = auditLedger({
    ledgerText: entry('- Loaded: receipts\n- Committed abc1234\n- Next: run browser check with real data'),
    today: TODAY,
  });
  check('K2 entry with a Next: line is clean',
    !res.findings.some((f) => f.kind === 'next-gap'),
    JSON.stringify(res.findings));
}

// K3. `Next: none` is a value (contract: "Never empty unless it says none") —
// only silence is the gap.
{
  const res = auditLedger({
    ledgerText: entry('- Loaded: receipts\n- Committed abc1234\n- Next: none'),
    today: TODAY,
  });
  check('K3 explicit "Next: none" satisfies the arrow',
    !res.findings.some((f) => f.kind === 'next-gap'),
    JSON.stringify(res.findings));
}

// K4. Literal discipline (A5 analog): cousin phrases must not satisfy the line
// — "Next steps:" is a different line, lowercase "next:" mid-prose is prose.
{
  const res = auditLedger({
    ledgerText: entry('- Next steps: revisit the seam\n- decided to follow up next: week'),
    today: TODAY,
  });
  check('K4 cousin phrases do not satisfy the Next: line',
    res.findings.some((f) => f.kind === 'next-gap'),
    JSON.stringify(res.findings));
}

// ---- L. Lesson gap (M8) — a repair entry that left no trace in the corrective tier ----
// Origin: audit 2026-09-27 §7b. receipts (MANDATORY) demands the corrective tier
// be fed on EVERY repair and says "Before accepting a fixed/done/repair claim,
// check the lesson exists" — but nothing mechanically verified that a lesson was
// written for the repair being closed; the only link was a free-text backfill tag
// applied inconsistently. M8 makes the check a comparison: the entry carries the
// repair markers, the lessons text (injected, same contract as C5's
// lessonsExists) carries the date the entry is dated with — or the entry is a
// finding. Presence bar, same doctrine as M1/M7: the writer chooses the wording;
// the audit counts the fact.
//
// Expected verdicts are intent-derived: a repair demands a lesson dated with the
// repair, silence is the gap.

// L1. Repair entry, no lesson with that date anywhere in lessons text → flagged.
{
  const res = auditLedger({
    ledgerText: entry('- Committed abc1234\n- Root cause was a stale fixture\n- Next: none'),
    lessonsText: 'Lesson: root_cause = X | correction = Y [2026-09-01]',
    today: TODAY,
  });
  check('L1 repair entry with no matching lesson date is flagged',
    res.findings.some((f) => f.kind === 'lesson-gap'),
    JSON.stringify(res.findings));
}

// L2. Repair entry WITH a lesson carrying the entry's date → clean.
{
  const res = auditLedger({
    ledgerText: entry('- Committed abc1234\n- Root cause was a stale fixture\n- Next: none'),
    lessonsText: 'Lesson: root_cause = stale fixture drift | correction = build fixtures pristine [2026-09-08]',
    today: TODAY,
  });
  check('L2 repair entry whose lesson carries the entry date is clean',
    !res.findings.some((f) => f.kind === 'lesson-gap'),
    JSON.stringify(res.findings));
}

// L3. Non-repair entry (no repair markers) → no lesson demand at all.
{
  const res = auditLedger({
    ledgerText: entry('- Updated README install section\n- Next: none'),
    lessonsText: '',
    today: TODAY,
  });
  check('L3 an entry without repair markers demands no lesson',
    !res.findings.some((f) => f.kind === 'lesson-gap'),
    JSON.stringify(res.findings));
}

// L4. Literal discipline: "lesson" mentioned in prose is NOT a lesson in the
// corrective tier — the match is on the dated lesson line, not the word.
{
  const res = auditLedger({
    ledgerText: entry('- Committed abc1234\n- Root cause fixed; wrote a lesson about it\n- Next: none'),
    lessonsText: 'no lessons recorded yet',
    today: TODAY,
  });
  check('L4 prose mentioning a lesson does not satisfy the tier (no dated lesson line)',
    res.findings.some((f) => f.kind === 'lesson-gap'),
    JSON.stringify(res.findings));
}

// L5. Degrade doctrine (same floor as G1): an undated repair entry is
// unprovable — a coverage gap, never a lesson-gap claim on undateable data.
{
  const res = auditLedger({
    ledgerText: undatedEntry('- Committed abc1234\n- Root cause was X\n- Next: none'),
    lessonsText: '',
    today: TODAY,
  });
  check('L5 undated repair entry yields a coverage gap, not a lesson-gap',
    !res.findings.some((f) => f.kind === 'lesson-gap') &&
    res.gaps.some((g) => g.kind === 'coverage-gap'),
    JSON.stringify({ f: res.findings, g: res.gaps }));
}

// L6. No lessons file at all (empty injected text) with repair markers →
// flagged: an empty corrective tier is the starvation case for THIS entry,
// even while checkStarve handles the file-level grace separately.
{
  const res = auditLedger({
    ledgerText: entry('- Committed abc1234\n- test failure fixed\n- Next: none'),
    lessonsText: '',
    today: TODAY,
  });
  check('L6 repair entry with an empty corrective tier is flagged',
    res.findings.some((f) => f.kind === 'lesson-gap'),
    JSON.stringify(res.findings));
}

// L7. Backward compatibility: callers that pass no lessonsText (existing
// tests, existing doctor call before wiring) must not crash and must not
// manufacture lesson-gaps out of nothing — the check degrades to silent when
// the caller does not supply the tier text. (Doctor WILL pass it once wired;
// this pins the seam, not the wiring.)
{
  const res = auditLedger({
    ledgerText: entry('- Committed abc1234\n- Root cause was X\n- Next: none'),
    today: TODAY,
  });
  check('L7 lessonsText omitted → no lesson-gap findings (seam degrades silently)',
    !res.findings.some((f) => f.kind === 'lesson-gap'),
    JSON.stringify(res.findings));
}

// L8. The date is the LAST thing on the lesson line (`… | correction = …
// [date]`), so the reader must take the whole line, not the `Lesson:` marker.
// The first M8 wiring matched the marker alone and read every tier as dateless
// — L2 caught it on the first run (2026-09-29). Pinned here, and the assertion
// also fails if the reader stops taking the annotation from the entry's own
// line.
{
  const res = auditLedger({
    ledgerText: entry('- Committed abc1234\n- Root cause was X\n- Next: none'),
    lessonsText: 'Preamble line\nLesson: root_cause = Y | correction = Z [2026-09-08]\nMore text',
    today: TODAY,
  });
  check('L8 the dated lesson line satisfies M8 even with text before and after',
    !res.findings.some((f) => f.kind === 'lesson-gap'),
    JSON.stringify(res.findings));
}

// L9. A lesson dated 2026-09-01 does NOT buy silence for a repair dated
// 2026-09-08 — the match is the DATE, not the existence of any lesson.
{
  const res = auditLedger({
    ledgerText: entry('- Committed abc1234\n- Root cause was X\n- Next: none'),
    lessonsText: 'Lesson: root_cause = Y | correction = Z [2026-09-01]',
    today: TODAY,
  });
  check('L9 a lesson dated another day does not satisfy M8',
    res.findings.some((f) => f.kind === 'lesson-gap' && f.date === '2026-09-08'),
    JSON.stringify(res.findings));
}

// L10. Undated lessons do not satisfy any repair: without an incident key the
// tier cannot prove which repair a lesson belongs to, so M8 stays a gap rather
// than granting blanket silence (the honest limit of a date-keyed match).
{
  const res = auditLedger({
    ledgerText: entry('- Committed abc1234\n- Root cause was X\n- Next: none'),
    lessonsText: 'Lesson: root_cause = Y | correction = Z',
    today: TODAY,
  });
  check('L10 a lesson with no date annotation does not satisfy M8',
    res.findings.some((f) => f.kind === 'lesson-gap'),
    JSON.stringify(res.findings));
}

// K5. Degrade doctrine (G1 floor): an undated entry is unprovable — gap only,
// never a next-gap claim on data the audit cannot date.
{
  const res = auditLedger({
    ledgerText: undatedEntry('- Committed abc1234'),
    today: TODAY,
  });
  check('K5 undated entry yields a gap and no next-gap finding',
    res.gaps.length === 1 && !res.findings.some((f) => f.kind === 'next-gap'),
    JSON.stringify({ gaps: res.gaps, findings: res.findings }));
}

// K6. Additive, never a replacement (J5 floor): a doubly-silent entry fires
// both findings.
{
  const res = auditLedger({
    ledgerText: entry('- Root cause found: selector leaked'),
    today: TODAY,
  });
  check('K6 next-gap fires alongside loaded-gap',
    res.findings.some((f) => f.kind === 'next-gap') && res.findings.some((f) => f.kind === 'loaded-gap'),
    JSON.stringify(res.findings));
}

// ---- L11. The tier exists but cannot be MATCHED (audit 2026-09-29, adopter measure) ----
// Measured on a real adopter ledger: 66 lessons recorded, ZERO dated and ZERO in
// the framework's `Lesson:` form, so M8 could not link a single lesson to a
// single repair and reported every repair in the window as a gap. That is a
// correct reading of the data and a useless signal to the reader: the tier is not
// starving, it is unmatchable. This case names the defect so the fix is legible.
{
  const res = auditLedger({
    ledgerText: entry('- Committed abc1234\n- Root cause was X\n- Next: none'),
    lessonsText: '- Login polish: jangan paksa wrapper memenuhi tinggi viewport; ukur render aktual\n- Chart: results lintas goal tidak boleh dijumlah',
    today: TODAY,
  });
  check('L11 an undated, unformatted tier is reported as unmatchable, not as a plain gap',
    res.findings.some((f) => f.kind === 'lesson-format') &&
      res.findings.some((f) => f.kind === 'lesson-gap'),
    JSON.stringify(res.findings));
}

// L12. A tier in the documented form is NOT accused of being unmatchable — the
// counter-direction, without which "always report lesson-format" would pass L11.
{
  const res = auditLedger({
    ledgerText: entry('- Committed abc1234\n- Root cause was X\n- Next: none'),
    lessonsText: 'Lesson: root_cause = Y | correction = Z [2026-09-08]',
    today: TODAY,
  });
  check('L12 a tier in the documented dated form raises no lesson-format finding',
    !res.findings.some((f) => f.kind === 'lesson-format'),
    JSON.stringify(res.findings));
}

// L13. An EMPTY tier is starvation (C5's territory), not a format defect: the
// check must not manufacture a second finding for the same absence.
{
  const res = auditLedger({
    ledgerText: entry('- Committed abc1234\n- Root cause was X\n- Next: none'),
    lessonsText: '',
    today: TODAY,
  });
  check('L13 an empty tier yields no lesson-format finding',
    !res.findings.some((f) => f.kind === 'lesson-format'),
    JSON.stringify(res.findings));
}

// L14. A tier with SOME dated lessons is matchable — a project mid-migration is
// helped by the gap list, not accused of a format defect it is already fixing.
{
  const res = auditLedger({
    ledgerText: entry('- Committed abc1234\n- Root cause was X\n- Next: none'),
    lessonsText: 'Lesson: root_cause = A | correction = B [2026-09-01]\n- free prose lesson without a date',
    today: TODAY,
  });
  check('L14 a partly-dated tier raises no lesson-format finding',
    !res.findings.some((f) => f.kind === 'lesson-format'),
    JSON.stringify(res.findings));
}

// ---- K7. The Next arrow's entry class (audit 2026-09-29, adopter measure) ----
// 35 of 35 dated entries in the adopter window lacked `- Next:` — the check was
// 100% precise and useless: that ledger is a per-session lab notebook (its own
// header says it keeps "40 entry terakhir"), not a per-unit close, so most of
// its entries legitimately close nothing. The arrow is demanded from entries
// that close a UNIT (a session summary carrying its own bullet body), never from
// a one-line index pointer.
{
  const res = auditLedger({
    ledgerText: '## 2026-09-08\n\n### Session Summary - unit\n- Loaded: receipts\n- Committed abc1234',
    today: TODAY,
  });
  check('K7 a unit-level entry with no Next: is still flagged',
    res.findings.some((f) => f.kind === 'next-gap'),
    JSON.stringify(res.findings));
}
{
  const res = auditLedger({
    ledgerText: '## 2026-09-08\n\n### Archive - 2026-08: 12 entries, see .trust/archive/2026-08.txt\n### 2026-08-14 closed - old unit',
    today: TODAY,
  });
  check('K7b an index-pointer entry is not demanded a Next: arrow',
    !res.findings.some((f) => f.kind === 'next-gap'),
    JSON.stringify(res.findings));
}

// ---- G7. A third date source: the session heading's own day label ----
// The adopter writes `### Ringkasan Sesi - … (27 Sep)` and puts NO `## YYYY-MM-DD`
// header on most sections, so 16 entries were returned as unprovable coverage
// gaps though their date is present and unambiguous. A heading label is a
// legitimate date source when the year is inferable from the nearest preceding
// date header (or defaults to the current year when none appeared yet).
{
  const res = auditLedger({
    ledgerText: '## 2026-09-27\n\n### Ringkasan Sesi - codex 429 (27 Sep, lanjutan)\n- Committed abc1234\n- Next: none',
    today: TODAY,
  });
  check('G7a a heading day label dates its entry (no coverage gap)',
    res.gaps.length === 0 && res.findings.some((f) => f.kind === 'loaded-gap' && f.date === '2026-09-27'),
    JSON.stringify({ gaps: res.gaps, findings: res.findings }));
}
{
  const res = auditLedger({
    ledgerText: '### Ringkasan Sesi - codex 429 (27 Sep)\n- Committed abc1234\n- Next: none',
    today: new Date('2026-09-29T00:00:00Z'),
  });
  check('G7b a label-only entry is dated from the current year instead of gapped',
    res.gaps.length === 0 && res.findings.some((f) => f.kind === 'loaded-gap' && f.date === '2026-09-27'),
    JSON.stringify({ gaps: res.gaps, findings: res.findings }));
}
{
  const res = auditLedger({
    ledgerText: '### Session Summary - plain heading with no label\n- Committed abc1234',
    today: TODAY,
  });
  check('G7c a heading with no label stays a coverage gap (no guessed dates)',
    res.gaps.length === 1 && !res.findings.some((f) => f.date === '2026-09-08'),
    JSON.stringify({ gaps: res.gaps, findings: res.findings }));
}
{
  // G7d. The label's fallback year is the audit's own CALENDAR year, not the UTC
  // year. `today` is an instant; 2025-12-31T20:00Z is 2026-01-01 03:00 in
  // Asia/Jakarta, so the audit's local calendar has already turned over while
  // UTC has not. Reading the year off getUTCFullYear() resolves "(02 Jan)" to
  // 2025-01-02 — twelve months stale — and the recency window then drops the
  // entry, so the audit reports a clean ledger for an entry it never read.
  const res = auditLedger({
    ledgerText: '### Ringkasan Sesi - tahun baru (02 Jan)\n- Committed abc1234\n- Next: none',
    today: new Date('2025-12-31T20:00:00Z'),
  });
  check("G7d a label-only entry takes the audit's LOCAL calendar year, not the UTC year",
    res.findings.some((f) => f.date === '2026-01-02'),
    JSON.stringify({ gaps: res.gaps, findings: res.findings }));
}

console.log(failures ? `\nFAIL: ${failures} expectation(s) broke.` : '\nAll expectations hold.');

// ---- N. Readability rollup: a per-day count for high-volume kinds ----
// Measured on a real adopter ledger: next-gap alone produced 44 findings, so
// the one-line-per-kind summary named three dates and a '(+1 more)' tail while
// the reader's actual question ('how bad is each day?') went unanswered. The
// rollup keeps the same facts in a form a human can scan: counts per day,
// busiest first, and the total. It never hides a finding - the total is the
// finding count, so a suppressed entry would change the number and fail here.
{
  const list = [
    { date: '2026-09-29', kind: 'next-gap', message: 'entry 2026-09-29 carries no "- Next:" line' },
    { date: '2026-09-29', kind: 'next-gap', message: 'entry 2026-09-29 carries no "- Next:" line' },
    { date: '2026-09-27', kind: 'next-gap', message: 'entry 2026-09-27 carries no "- Next:" line' },
    { date: '2026-09-28', kind: 'next-gap', message: 'entry 2026-09-28 carries no "- Next:" line' },
  ];
  const line = formatFindingGroupNextDay('next-gap', list);
  check('N1 the rollup names the total, never a silent subset',
    line.includes('4'), JSON.stringify(line));
  check('N2 it counts per day, busiest first',
    /2026-09-29 \(2\)/.test(line) && line.indexOf('2026-09-29') < line.indexOf('2026-09-27'),
    JSON.stringify(line));
  check('N3 every day with findings appears',
    ['2026-09-27', '2026-09-28', '2026-09-29'].every((d) => line.includes(d)),
    JSON.stringify(line));
}
{
  const line = formatFindingGroupNextDay('next-gap', []);
  check('N4 an empty list is empty (no fabricated line)', line === '', JSON.stringify(line));
}
{
  // The existing per-kind summary must stay intact: callers that want dates
  // listed (not counted) keep using it, so the rollup is additive.
  const list = [{ date: '2026-09-27', kind: 'next-gap', message: 'entry 2026-09-27 carries no "- Next:" line' }];
  const flat = formatFindingGroup('next-gap', list);
  check('N5 formatFindingGroup is unchanged by the rollup (additive, not a rewrite)',
    flat.includes('1 × next-gap') && flat.includes('2026-09-27'),
    JSON.stringify(flat));
}

// ---- O. Fake-compliance (M9) — a claimed verdict with no evidence ----
// Spec docs/specs/hardening-general.md AC6 (ticket 03): an entry carrying
// `- Loaded: receipts` plus an all-yes verdict claim but no reference to test
// output/diff is a warn-level finding. Presence bar, same doctrine as M1/M7:
// the writer chooses the wording, the audit counts the fact. Fixtures are
// hand-written literals from the spec's intent, never implementation output.
// NOTE: fixtures carry `- Next: none` so M7 stays silent and each check reads
// exactly one kind; they avoid repair/visual/owner words so M8/M2/M3 stay
// silent too, and avoid gate keywords so M6 stays silent.
{
  const res = auditLedger({
    ledgerText: entry('- Loaded: receipts\n- Verdict: all five `yes`, closing the unit\n- Next: none'),
    today: TODAY,
  });
  check('O1 claimed all-yes verdict without evidence is flagged fake-compliance',
    res.findings.some((f) => f.kind === 'fake-compliance'),
    JSON.stringify(res.findings));
}
{
  const res = auditLedger({
    ledgerText: entry('- Loaded: receipts\n- Verdict: all five `yes`, closing the unit\n- Verification: `node scripts/x.test.mjs` 17/17, exit 0\n- Next: none'),
    today: TODAY,
  });
  check('O2 same claim WITH evidence is clean of fake-compliance',
    !res.findings.some((f) => f.kind === 'fake-compliance'),
    JSON.stringify(res.findings));
}
{
  const res = auditLedger({
    ledgerText: entry('- Loaded: receipts\n- Verification: `node scripts/x.test.mjs` 17/17, exit 0\n- Next: none'),
    today: TODAY,
  });
  check('O3 no verdict claim means nothing to judge (M9 stays silent)',
    !res.findings.some((f) => f.kind === 'fake-compliance'),
    JSON.stringify(res.findings));
}

// ---- P. Recurrence clustering (L12): the same failure class taught 3+ times ----

const lesson = (rc, date = '2026-09-08') =>
  `Lesson: root_cause = ${rc} | correction = fix [${date}]`;

// P1. A term in 3+ distinct root_causes → recurring-pattern finding naming it
{
  const res = auditLedger({
    ledgerText: entry('- Loaded: receipts\n- Verification: `node x.test.mjs` 1/1, exit 0\n- Next: none'),
    today: TODAY,
    lessonsText: [
      lesson('drizzle journal drift removed snapshot'),
      lesson('drizzle-kit generated migration without snapshot'),
      lesson('drizzle migrate future timestamp'),
    ].join('\n'),
  });
  check('P1 term in 3 lessons is flagged recurring-pattern',
    res.findings.some((f) => f.kind === 'recurring-pattern' && f.message.includes('"drizzle"')),
    JSON.stringify(res.findings));
  check('P1b the finding names the count',
    res.findings.some((f) => f.kind === 'recurring-pattern' && f.message.includes('3 distinct lessons')),
    JSON.stringify(res.findings));
}

// P2. The same term in only 2 lessons → no finding (below the floor)
{
  const res = auditLedger({
    ledgerText: entry('- Loaded: receipts\n- Verification: `node x.test.mjs` 1/1, exit 0\n- Next: none'),
    today: TODAY,
    lessonsText: [
      lesson('drizzle journal drift removed snapshot'),
      lesson('drizzle-kit generated migration without snapshot'),
    ].join('\n'),
  });
  check('P2 term in 2 lessons stays below the floor',
    !res.findings.some((f) => f.kind === 'recurring-pattern'),
    JSON.stringify(res.findings));
}

// P3. Generic grammar words are stoplisted — "harus"/"should" never cluster
{
  const res = auditLedger({
    ledgerText: entry('- Loaded: receipts\n- Verification: `node x.test.mjs` 1/1, exit 0\n- Next: none'),
    today: TODAY,
    lessonsText: [
      lesson('halaman harus dirender dulu'),
      lesson('form harus divalidasi di boundary'),
      lesson('cache harus di-invalidate saat migrate'),
    ].join('\n'),
  });
  check('P3 stopwords never produce a recurring-pattern finding',
    !res.findings.some((f) => f.kind === 'recurring-pattern' && f.message.includes('"harus"')),
    JSON.stringify(res.findings));
}

// P4. lessonsText omitted → the seam degrades silently, no recurrence findings
{
  const res = auditLedger({
    ledgerText: entry('- Loaded: receipts\n- Verification: `node x.test.mjs` 1/1, exit 0\n- Next: none'),
    today: TODAY,
  });
  check('P4 lessonsText omitted → no recurrence findings',
    !res.findings.some((f) => f.kind === 'recurring-pattern'),
    JSON.stringify(res.findings));
}

// P5. A term repeated inside ONE lesson still counts as one lesson
{
  const res = auditLedger({
    ledgerText: entry('- Loaded: receipts\n- Verification: `node x.test.mjs` 1/1, exit 0\n- Next: none'),
    today: TODAY,
    lessonsText: lesson('drizzle drizzle drizzle everything is drizzle') + '\n' +
      lesson('entirely unrelated viewport sizing'),
  });
  check('P5 repetition inside one lesson never reaches the floor',
    !res.findings.some((f) => f.kind === 'recurring-pattern'),
    JSON.stringify(res.findings));
}

// ---- T. Doctor/ledger triage (item 18) ----
// The doctor used to print 70 findings and 11 stale claims as one undifferentiated
// wall — historical data from before the consolidated plan indistinguishable
// from evidence that needs action now. Triage must: sort by category, mark old
// entries grandfathered WITH an explicit per-entry reason, archive old stale
// claims with the same reason, and keep every new finding actionable. No
// finding may disappear without a reason and a count that reconciles.
{
  const fsT = await import('node:fs');
  const osT = await import('node:os');
  const pathT = await import('node:path');
  const mod = await import('./ledger-audit.mjs');
  const { triageFindings, triageStaleClaims, formatGrandfatheredByEntry, sortFindingsByKind, readTriagePolicy } = mod;
  check('T1 triage API is exported',
    [triageFindings, triageStaleClaims, formatGrandfatheredByEntry, sortFindingsByKind, readTriagePolicy].every((f) => typeof f === 'function'),
    [triageFindings, triageStaleClaims, formatGrandfatheredByEntry, sortFindingsByKind, readTriagePolicy].map((f) => typeof f).join(','));

  const todayT = new Date('2026-12-27T00:00:00Z');
  const ledgerT = [
    '## 2026-12-24 — old historical work',
    '- Committed abc1234, pushed',
    '',
    '## 2026-12-27 — current work',
    '- did something ordinary',
    '',
  ].join('\n');
  const policyT = {
    grandfatherThrough: '2026-12-26',
    reason: 'historical entries written before the 2026-12-27 plan',
  };
  const dirT = fsT.mkdtempSync(pathT.join(osT.tmpdir(), 'tna-triage-'));
  fsT.mkdirSync(pathT.join(dirT, '.trust'), { recursive: true });
  fsT.writeFileSync(pathT.join(dirT, '.trust', 'progress.txt'), ledgerT);

  const fullT = mod.auditLedger({ ledgerText: ledgerT, today: todayT, root: dirT, triage: null });
  const oldFullT = fullT.findings.filter((f) => f.date === '2026-12-24');
  const newFullT = fullT.findings.filter((f) => f.date === '2026-12-27');
  const triT = mod.auditLedger({ ledgerText: ledgerT, today: todayT, root: dirT, triage: policyT });
  check('T2 old-entry fixture is grandfathered with its reason while new entries stay actionable',
    oldFullT.length >= 2 &&
    triT.findings.length === newFullT.length &&
    triT.findings.every((f) => f.date === '2026-12-27') &&
    triT.triage.active === true &&
    triT.triage.grandfathered.length === oldFullT.length &&
    triT.triage.grandfathered.every((f) => f.date === '2026-12-24' && f.reason === policyT.reason),
    JSON.stringify({ old: oldFullT.length, new: newFullT.length, tri: triT.triage, findings: triT.findings }));
  check('T3 no finding is hidden without a reason (actionable + grandfathered reconciles with the full audit)',
    fullT.findings.length === triT.findings.length + triT.triage.grandfathered.length &&
    triT.triage.grandfathered.every((f) => typeof f.reason === 'string' && f.reason.trim().length > 0 && f.kind),
    JSON.stringify({ full: fullT.findings.length, actionable: triT.findings.length, grandfathered: triT.triage.grandfathered.length }));
  check('T4 a policy without a reason cannot hide findings',
    (() => {
      const r = mod.auditLedger({ ledgerText: ledgerT, today: todayT, root: dirT, triage: { grandfatherThrough: '2026-12-26', reason: '  ' } });
      return r.findings.length === fullT.findings.length && (!r.triage || r.triage.grandfathered.length === 0);
    })(),
    JSON.stringify(triT.triage));
  const formattedT = formatGrandfatheredByEntry(triT.triage.grandfathered);
  check('T5 the formatter lists each grandfathered entry with its kinds and reason',
    formattedT.join('\n').includes('2026-12-24') &&
    formattedT.join('\n').includes(policyT.reason) &&
    formattedT.join('\n').includes('loaded-gap'),
    JSON.stringify(formattedT));

  const staleT = triageStaleClaims([
    { date: '2026-12-24', status: 'unverifiable' },
    { date: '2026-12-27', status: 'stale' },
  ], policyT);
  check('T6 stale claims: old ones archived with the reason, new ones remain actionable',
    staleT.active === true &&
    staleT.archived.length === 1 && staleT.archived[0].date === '2026-12-24' &&
    staleT.archived[0].reason === policyT.reason &&
    staleT.actionable.length === 1 && staleT.actionable[0].date === '2026-12-27' &&
    staleT.note.includes('2026-12-24') && staleT.note.includes(policyT.reason),
    JSON.stringify(staleT));

  const sortedT = sortFindingsByKind([
    { kind: 'next-gap', date: '2026-12-27', message: 'b' },
    { kind: 'loaded-gap', date: '2026-12-27', message: 'c' },
    { kind: 'next-gap', date: '2026-12-24', message: 'a' },
  ]);
  check('T7 findings sort by category then date',
    sortedT.map((x) => `${x.kind}:${x.date}`).join(',') === 'loaded-gap:2026-12-27,next-gap:2026-12-24,next-gap:2026-12-27',
    sortedT.map((x) => `${x.kind}:${x.date}`).join(','));

  fsT.writeFileSync(pathT.join(dirT, '.trust', 'ledger-triage.json'), JSON.stringify(policyT));
  const policyFromFileT = readTriagePolicy(dirT);
  const autoT = mod.auditLedger({ ledgerText: ledgerT, today: todayT, root: dirT });
  check('T8 a repo policy file is read explicitly and auto-applies to auditLedger',
    policyFromFileT && policyFromFileT.grandfatherThrough === policyT.grandfatherThrough && policyFromFileT.reason === policyT.reason &&
    autoT.findings.length === newFullT.length && autoT.triage.grandfathered.length === oldFullT.length,
    JSON.stringify({ policyFromFileT, findings: autoT.findings.length, tri: autoT.triage }));
  check('T9 triage: null explicitly disables the repo policy',
    mod.auditLedger({ ledgerText: ledgerT, today: todayT, root: dirT, triage: null }).findings.length === fullT.findings.length &&
    (mod.auditLedger({ ledgerText: ledgerT, today: todayT, root: dirT, triage: null }).triage?.grandfathered?.length ?? 0) === 0);
  fsT.rmSync(dirT, { recursive: true, force: true });
}

process.exit(failures ? 1 : 0);
