/**
 * stack-select — attach the relevant pstack/tstack/mstack skill to a prompt.
 *
 * The four-stack table in tna-floor.md says WHEN a stack skill is mandatory;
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
const RULES = [
  [/\bpr\b|pull request|buat pr|file pr/i, ['file-pr']],
  [/pantau pr|babysit|monitor pr/i, ['babysit-pr']],
  [/review comment|komen review|tinggalkan review|leave.*comment/i, ['leaving-pr-comments']],
  [/\bcouncil\b/i, ['council']],
  [/batch merge|merge semua|clear the queue/i, ['batch-merge']],
  [/subagent|delegasi|delegate/i, ['subagent-split-check']],
  [/command panjang|command macet|long.?command|hang/i, ['long-command-check']],
  [/split.*(pr|fitur|refactor)|pecah.*(pr|fitur)|reviewable chunk/i, ['engineering-small-prs']],
  [/(split|break|pecah|bagi).*(work|kerja|task|pekerjaan|pr|fitur|tiket|branch|into|jadi)|pemecahan|tiket.*(branch|worktree|pr)/i, ['slice-it', 'engineering-small-prs']],
  [/tanpa komentar|no comments/i, ['no-comments']],
  [/technical writing|dokumentasi teknis/i, ['technical-writing']],
  [/poteto/i, ['poteto-mode']],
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
