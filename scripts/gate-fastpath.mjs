/**
 * gate-fastpath.mjs — the admission pre-filter (F29, 2026-12-16).
 *
 * Extracted from gate-hook.mjs in the lane-splitting refactor. Dependency-free
 * BY DESIGN: the whole point of the pre-filter is proving a payload cannot
 * gate BEFORE the verdict machinery's module-load tax is paid — a heavy
 * import here would defeat the fastpath it serves (measured 2026-11-24:
 * ~36 ms of every ~98 ms hook call was module import tax).
 */

/**
 * The fast-path pre-filter: a STRICT SUPERSET of everything the verdict path
 * can gate, so `false` proves both verdicts would return null and skipping
 * the load is observably identical to running it. The needle set covers the
 * irreversible literals (commit/push/publish/merge/release), the destructive
 * git families (reset/clean/branch/tag, `gh pr`), the installer entrypoint
 * (onboarding.mjs), the shared-root path fragments and the copy/move program
 * family whose relative destinations only resolve through them, the recursive-
 * delete program family (rm, del, erase, rd, rmdir, remove-item, ri — wider
 * than the `rm -rf` literal), and the ledger path. Quotes and backslashes are
 * erased before matching because the classifier's splitWords consumes them:
 * `git com'mit'` IS a gated commit, so the filter must see it too.
 * Overmatches cost one module load and are free; an undermatch is a fail-open
 * hole — gate-hook-fastpath.test.mjs runs the real classifier as the oracle.
 */
// `computer`/`browser` keyed on the NAMESPACE, not the verbs (F30b): the synthetic
// input-injection candidates and the eval cells that carry them both mention the
// namespace — a verb-keyed needle would rot the day omp ships a new actuation verb.
export const PRE_GATE_HINT = /commit|push|publish|merge|release|reset|clean|branch|tag|\bpr\b|\bcomputer\b|\bbrowser\b|onboarding\.mjs|progress\.txt|\.tna|\.agents\/skills|\.claude|\.codex|\.omp\/agent|\.pi\/agent|opencode|\.dsh|\.gemini\/config|\.gemini\/settings\.json|\.config\/devin|\brm\b|\bdel\b|\berase\b|\brd\b|\brmdir\b|\bremove-item\b|\bri\b|\bcp\b|\bmv\b|\bcopy\b|\bmove\b|\brsync\b/i;

export function toolInputOf(payload) {
  return payload && typeof payload.tool_input === 'object' && payload.tool_input ? payload.tool_input
    : payload && typeof payload.args === 'object' && payload.args ? payload.args : null;
}

export function mayGatePreTool(payload) {
  const input = toolInputOf(payload);
  if (!input) return false;
  let raw;
  try {
    // The whole payload, not just tool_input (commit-signoff ticket 02): cwd
    // carries the shared-root fragment whenever a relative copy/move or
    // write-tool path can only resolve into shared state through it.
    raw = JSON.stringify(payload);
  } catch {
    return true; // unserializable → unjudgeable → let the full gate decide
  }
  // Two normalizations because neither alone survives both spellings: erasing
  // backslashes keeps quote-split needles visible (`git com'mit'` IS a gated
  // commit), while folding them to forward slashes keeps Windows path
  // fragments matchable (`.agents\skills` IS `.agents/skills` to the
  // classifier, whose normalizeSlashes makes the same fold).
  const erased = raw.replace(/["'\\]/g, '');
  const slashed = raw.replace(/\\/g, '/').replace(/["']/g, '');
  return PRE_GATE_HINT.test(erased) || PRE_GATE_HINT.test(slashed);
}

export function cwdFor(payload) {
  return typeof payload.cwd === 'string' && payload.cwd ? payload.cwd : process.cwd();
}
