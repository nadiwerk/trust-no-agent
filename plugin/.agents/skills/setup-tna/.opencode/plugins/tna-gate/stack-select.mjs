/**
 * stack-select — attach the relevant package-owned skill to a prompt.
 *
 * The trigger matrix says WHEN a discipline skill is mandatory;
 * without this seam that is still prose the agent may skip. V2 prompt hooks
 * expose `event.prompt.skills` (official docs: files and skills added by a
 * hook follow the normal validation path), so the relevant skill is selected
 * at admission — the stack becomes part of every matching activity, not an
 * instruction the agent may forget. Installed names are pinned by stacks-gate.
 *
 * Dismissed state — ports that ENFORCE the mandate by recording
 * {suggested, loaded} also record `dismissed`: the agent emits a
 * `Dismissed: <skill-names>` line inside any tool call input (a ledger
 * append, a todo, a commit message). Ports scan tool input for the sentinel
 * and exempt those names from blocking — the honest "clearly not applicable"
 * judgment costs no blocked call. The escape keeps its teeth: it stands in
 * for the load only when a description already in context makes
 * non-applicability obvious, and the emitted line makes the judgment
 * auditable rather than silent.
 */
export const RULES = [
  // Package-owned routing only. Skills this repo does not ship are never
  // defaults — adopters wire their own preferences through the local seam
  // documented below, so upstream stays byte-identical across installs.
  [/(split|break|pecah|bagi).*(work|kerja|task|pekerjaan|pr|fitur|tiket|branch|into|jadi)|pemecahan|tiket.*(branch|worktree|pr)/i, ['slice-it']],
];

/** @returns {string[]} skill names to add to the prompt, never duplicates. */
export function stackSkillsForPrompt(text) {
  const s = String(text ?? '');
  if (!s) return [];
  const out = [];
  for (const [re, names] of RULES) {
    if (!re.test(s)) continue;
    for (const n of names) if (!out.includes(n)) out.push(n);
  }
  return out;
}

/**
 * Local-rules seam — RULES is byte-identical across installs (correct: ports
 * must not fork the upstream table), so adopters route skills upstream cannot
 * ship through an OPTIONAL local file exporting:
 *
 *   export function stackSkillsLocalForPrompt(text) -> string[]
 *
 * Conventional location: `<project>/.opencode/stack-select.local.mjs`; other
 * ports resolve the same export name at their own path (e.g. the Devin port
 * reads `.devin/stack-rules.local.mjs`). The port imports it once at setup,
 * merges the result through mergeStackSkills at admission — absent, broken,
 * or throwing means upstream routes only: fail-open everywhere.
 */
export function mergeStackSkills(base, overlay) {
  const out = [...base];
  for (const n of overlay ?? []) if (!out.includes(n)) out.push(n);
  return out;
}
