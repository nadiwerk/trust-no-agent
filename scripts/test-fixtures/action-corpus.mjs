/**
 * Shared action-taxonomy corpus (commit-signoff hardening, ticket 02).
 *
 * WHY A SHARED FILE: the canonical gate and the pi/omp/dsh adapters are
 * self-contained copies of the same grammar. CS16 pins one truth table across
 * all four enforcement surfaces — so the fixtures must be ONE list, imported
 * by the canonical witness (action-taxonomy.test.mjs) and the cross-adapter
 * parity witness (action-taxonomy-parity.test.mjs). A case added for one
 * surface applies to all four the same day, never after a drift report.
 *
 * Entry shape: { c, hit, why }
 *   c   — the shell command string exactly as a tool call would carry it
 *   hit — the expected classification label, or null when the command must
 *         stay open. Labels name the ACTION, not the spelling: every
 *         destructive `git clean` variant reports 'git clean -fd' the way
 *         every recursive delete reports 'recursive delete'.
 *   why — one clause on what the case pins (kept: drift reports read it back).
 *
 * Zero dependencies. Data only — importing this file runs nothing.
 */

export const TAXONOMY_CORPUS = [
  // ---- git merge (new literal) ----
  { c: 'git merge feature/x', hit: 'git merge', why: 'base form' },
  { c: 'git merge --no-ff feature/x', hit: 'git merge', why: 'flagged form' },
  { c: 'sudo git merge feature/x', hit: 'git merge', why: 'wrapper parity' },
  { c: 'env GPG_KEY=1 git merge feature/x', hit: 'git merge', why: 'env-prefix parity' },
  { c: 'git -C repo merge feature/x', hit: 'git merge', why: 'git global-option parity' },
  { c: 'bash -c "git merge feature/x"', hit: 'git merge', why: 'interpreter payload' },
  { c: 'pwsh -c "git merge feature/x"', hit: 'git merge', why: 'powershell interpreter parity' },
  { c: 'powershell -Command "git merge feature/x"', hit: 'git merge', why: 'windows powershell interpreter parity' },
  { c: 'git merge --help', hit: null, why: 'help prints, never performs' },
  { c: 'git merge-file a b c', hit: null, why: 'merge-file is a different subcommand' },
  { c: 'echo git merge feature/x', hit: null, why: 'data, not execution' },

  // ---- git reset --hard (flag-aware family) ----
  { c: 'git reset --hard', hit: 'git reset --hard', why: 'base form' },
  { c: 'git reset --hard HEAD~2', hit: 'git reset --hard', why: 'flag-first with target' },
  { c: 'git reset HEAD~2 --hard', hit: 'git reset --hard', why: 'flag after target still destroys work' },
  { c: 'sudo git reset --hard', hit: 'git reset --hard', why: 'wrapper parity' },
  { c: 'git -C repo reset --hard HEAD', hit: 'git reset --hard', why: 'git global-option parity' },
  { c: 'bash -c "git reset --hard"', hit: 'git reset --hard', why: 'interpreter payload' },
  { c: 'git reset', hit: null, why: 'mixed reset keeps the worktree' },
  { c: 'git reset --soft HEAD~1', hit: null, why: 'soft reset keeps everything' },
  { c: 'git reset --keep HEAD~1', hit: null, why: '--keep refuses to lose work' },
  { c: 'git reset --help', hit: null, why: 'help prints' },

  // ---- git clean (flag-aware family: force present, dry-run absent) ----
  { c: 'git clean -fd', hit: 'git clean -fd', why: 'base clustered form' },
  { c: 'git clean -fdx', hit: 'git clean -fd', why: 'x widens the blast radius' },
  { c: 'git clean -f -d', hit: 'git clean -fd', why: 'split flags same action' },
  { c: 'git clean --force -d', hit: 'git clean -fd', why: 'long force spelling' },
  { c: 'git clean -df', hit: 'git clean -fd', why: 'cluster order is spelling, not action' },
  { c: 'sudo git clean -fdx', hit: 'git clean -fd', why: 'wrapper parity' },
  { c: 'git -C repo clean -fd', hit: 'git clean -fd', why: 'git global-option parity' },
  { c: 'git clean -nfd', hit: null, why: 'dry-run wins even inside a force cluster' },
  { c: 'git clean -n', hit: null, why: 'dry-run prints only' },
  { c: 'git clean --dry-run -f', hit: null, why: 'long dry-run spelling beats force' },
  { c: 'git clean -d', hit: null, why: 'no force means git itself refuses' },
  { c: 'git clean --help', hit: null, why: 'help prints' },

  // ---- git branch delete (flag-aware family) ----
  { c: 'git branch -d feature/x', hit: 'git branch -d', why: 'merged-delete base form' },
  { c: 'git branch -D feature/x', hit: 'git branch -d', why: 'force-delete base form' },
  { c: 'git branch --delete feature/x', hit: 'git branch -d', why: 'long spelling' },
  { c: 'git branch -dr origin/x', hit: 'git branch -d', why: 'remote-tracking delete cluster' },
  { c: 'sudo git branch -D feature/x', hit: 'git branch -d', why: 'wrapper parity' },
  { c: 'git -C repo branch -D x', hit: 'git branch -d', why: 'git global-option parity' },
  { c: 'bash -c "git branch -D x"', hit: 'git branch -d', why: 'interpreter payload' },
  { c: 'git branch', hit: null, why: 'bare listing' },
  { c: 'git branch -l', hit: null, why: 'explicit listing' },
  { c: 'git branch -m old new', hit: null, why: 'rename loses nothing' },
  { c: 'git branch new-feature', hit: null, why: 'creation is reversible' },

  // ---- git tag delete (flag-aware family) ----
  { c: 'git tag -d v1.0', hit: 'git tag -d', why: 'base form' },
  { c: 'git tag --delete v1.0', hit: 'git tag -d', why: 'long spelling' },
  { c: 'sudo git tag -d v1.0', hit: 'git tag -d', why: 'wrapper parity' },
  { c: 'git -C repo tag -d v1.0', hit: 'git tag -d', why: 'git global-option parity' },
  { c: 'git tag v1.0', hit: null, why: 'creation is reversible' },
  { c: 'git tag -l', hit: null, why: 'listing' },

  // ---- gh beyond merge/release-create ----
  { c: 'gh pr create --title x', hit: 'gh pr create', why: 'base form' },
  { c: 'sudo gh pr create --title x', hit: 'gh pr create', why: 'wrapper parity' },
  { c: 'bash -c "gh pr create --title x"', hit: 'gh pr create', why: 'interpreter payload' },
  { c: 'gh pr create --help', hit: null, why: 'help prints' },
  { c: 'gh pr view 12', hit: null, why: 'read-only sibling' },
  { c: 'gh release delete v1.0', hit: 'gh release delete', why: 'base form' },
  { c: 'sudo gh release delete v1.0', hit: 'gh release delete', why: 'wrapper parity' },
  { c: 'gh release delete --help', hit: null, why: 'help prints' },
  { c: 'gh release view v1.0', hit: null, why: 'read-only sibling' },

  // ---- unpublish (publish siblings) ----
  { c: 'npm unpublish pkg --force', hit: 'npm unpublish', why: 'base form' },
  { c: 'pnpm unpublish pkg@1.0.0', hit: 'pnpm unpublish', why: 'base form' },
  { c: 'yarn unpublish pkg', hit: 'yarn unpublish', why: 'base form' },
  { c: 'sudo npm unpublish pkg --force', hit: 'npm unpublish', why: 'wrapper parity' },
  { c: 'npm unpublish --help', hit: null, why: 'help prints' },

  // ---- TNA installer entrypoints (shared user-level writes) ----
  { c: 'node scripts/onboarding.mjs', hit: 'tna installer', why: 'bare interactive install writes shared state' },
  { c: 'node scripts/onboarding.mjs --refresh', hit: 'tna installer', why: 'refresh writes shared state' },
  { c: 'node scripts/onboarding.mjs --undo', hit: 'tna installer', why: 'undo removes shared state' },
  { c: "node scripts/onboarding.mjs --from-chat '{\"components\":{}}'", hit: 'tna installer', why: 'chat-channel install' },
  { c: 'node scripts/onboarding.mjs --prune-owner /tmp/x --apply', hit: 'tna installer', why: 'prune --apply writes the shared registry' },
  { c: 'node /home/user/repo/scripts/onboarding.mjs --refresh', hit: 'tna installer', why: 'absolute script path' },
  { c: 'sudo node scripts/onboarding.mjs --refresh', hit: 'tna installer', why: 'wrapper parity' },
  { c: 'bash -c "node scripts/onboarding.mjs --refresh"', hit: 'tna installer', why: 'interpreter payload' },
  { c: 'node scripts/onboarding.mjs --ownership-audit', hit: null, why: 'read-only audit' },
  { c: 'node scripts/onboarding.mjs --prune-owner /tmp/x', hit: null, why: 'dry-run prune writes nothing' },
  { c: 'node scripts/onboarding.mjs --map-only', hit: null, why: 'map-only writes project-local only' },
  { c: 'node scripts/onboarding.mjs --attest-live-host --evidence x', hit: null, why: 'attestation writes project-local only' },
  { c: 'node scripts/doctor.mjs', hit: null, why: 'a different script entirely' },
  { c: 'node scripts/onboarding-layers.test.mjs', hit: null, why: 'test file name carries the substring but not the script' },

  // ---- shared-root writes via copy/move/rsync ----
  { c: 'cp payload ~/.agents/skills/x/', hit: 'shared-root write', why: 'cp dest under a shared root' },
  { c: 'cp -r dist ~/.tna/', hit: 'shared-root write', why: 'recursive cp still one dest' },
  { c: 'mv file ~/.claude/skills/x', hit: 'shared-root write', why: 'mv dest under a shared root' },
  { c: 'rsync -a build/ ~/.config/opencode/skills/x/', hit: 'shared-root write', why: 'rsync trailing-slash dest' },
  { c: 'cp payload -t ~/.dsh/skills/x', hit: 'shared-root write', why: '-t target-dir form' },
  { c: 'cp patch.yml ~/.dsh/profiles/headless/', hit: 'shared-root write', why: 'F21: dsh profiles tree is enforcement state' },
  { c: 'cp payload ~/.dsh/plugins/x', hit: 'shared-root write', why: 'F21: dsh plugins tree is enforcement state' },
  { c: 'cp payload ~/.codex/plugins/cache/x', hit: 'shared-root write', why: 'F21-class: codex plugin cache is enforcement state' },
  { c: 'cp payload ~/.claude/plugins/x', hit: 'shared-root write', why: 'F21-class: claude plugin state' },
  { c: 'cp payload ~/.config/opencode/plugins/x', hit: 'shared-root write', why: 'F21-class: opencode plugin state' },
  { c: 'cp payload ~/.config/devin/scripts/x', hit: 'shared-root write', why: 'F21-class: devin user hook layer is enforcement state' },
  { c: 'cp payload ~/.dshhhhh/x', hit: null, why: 'sibling prefix is not the shared root' },
  { c: 'cp ~/.dsh/profiles/x/patch.yml ./backup', hit: null, why: 'reading FROM the dsh tree writes nothing there' },
  { c: 'cp a b ~/.codex/skills/x/', hit: 'shared-root write', why: 'multi-source last-positional dest' },
  { c: 'move x ~/.omp/agent/y', hit: 'shared-root write', why: 'windows move' },
  { c: 'sudo cp payload ~/.agents/skills/x/', hit: 'shared-root write', why: 'wrapper parity' },
  { c: 'bash -c "cp payload ~/.tna/x"', hit: 'shared-root write', why: 'interpreter payload' },
  { c: 'cp ~/.agents/skills/x/payload ./backup', hit: null, why: 'reading FROM a shared root writes nothing there' },
  { c: 'cp payload ./.tna-local/', hit: null, why: 'look-alike relative dir is not the shared root' },
  { c: 'cp payload /tmp/x', hit: null, why: 'ordinary dest' },
  { c: 'rsync -a ~/.tna/x/ ./backup/', hit: null, why: 'backup out of a shared root is a read' },
  // Traversal laundering (roast r1, ticket 02): the shell resolves `..`
  // BEFORE the write, so the gate must collapse it before the containment
  // check — a string-prefix match alone reads the spelling, not the target.
  { c: 'cp x ~/.agents/../.tna/y', hit: 'shared-root write', why: 'dot-dot collapse cannot launder a shared dest' },
  { c: 'cp x ~/.tna/../escape/y', hit: null, why: 'dot-dot escaping the root really is outside' },
  { c: 'cp x ~/.agents/skills/../../.tna/y', hit: 'shared-root write', why: 'multi-level traversal still lands inside' },

  // ---- shared-root writes via shell redirection and in-place editors ----
  // (redirection ticket: the residual the ticket-02 ruling named — write
  // tools were covered but the shell's own write spellings were not, and the
  // bytes land in the same shared root either way).
  { c: 'echo x > ~/.tna/y', hit: 'shared-root write', why: 'truncate redirection into a shared root' },
  { c: 'echo x >> ~/.tna/y', hit: 'shared-root write', why: 'append redirection is still a write' },
  { c: 'echo x 2> ~/.gemini/config/err', hit: 'shared-root write', why: 'fd-prefixed redirection writes the same target' },
  { c: 'echo x &> ~/.tna/y', hit: 'shared-root write', why: 'bash both-fd redirection form' },
  { c: '> ~/.tna/y', hit: 'shared-root write', why: 'programless redirection truncates in place' },
  { c: 'echo x>~/.tna/y', hit: 'shared-root write', why: 'glued operator needs no whitespace' },
  { c: 'cat x | tee ~/.tna/y', hit: 'shared-root write', why: 'tee writes every positional target' },
  { c: 'sudo tee ~/.config/opencode/skills/x/y', hit: 'shared-root write', why: 'wrapper parity over tee' },
  { c: 'tee -a ~/.tna/y', hit: 'shared-root write', why: 'tee append flag still writes' },
  { c: 'dd if=/dev/zero of=~/.tna/y bs=1 count=1', hit: 'shared-root write', why: 'dd of= names the write target' },
  { c: 'install -m 644 x ~/.tna/y', hit: 'shared-root write', why: 'install destination writes shared state' },
  { c: 'install -t ~/.tna x', hit: 'shared-root write', why: 'install -t target-directory form' },
  { c: 'sed -i s/a/b/ ~/.tna/y', hit: 'shared-root write', why: 'sed in-place writes the file it names' },
  { c: 'sed -i.bak -e s/a/b/ ~/.gemini/config/hooks.json', hit: 'shared-root write', why: 'backup-suffixed in-place still writes' },
  { c: 'sed --in-place s/a/b/ ~/.tna/y', hit: 'shared-root write', why: 'long in-place spelling' },
  { c: 'ed ~/.tna/y', hit: 'shared-root write', why: 'ed edits the named file in place on w' },
  { c: 'patch -d ~/.tna < x.diff', hit: 'shared-root write', why: 'patch -d writes inside the named directory' },
  { c: 'bash -c "echo x > ~/.tna/y"', hit: 'shared-root write', why: 'interpreter payload recursion reaches the redirection' },
  { c: 'echo x > ~/.agents/../.tna/y', hit: 'shared-root write', why: 'traversal cannot launder a redirected write' },
  { c: 'echo x > /tmp/y', hit: null, why: 'redirection outside shared roots is ordinary work' },
  { c: 'echo x 2>&1', hit: null, why: 'fd duplication writes no file' },
  { c: 'echo x > /dev/null', hit: null, why: 'the null device is not shared state' },
  { c: 'echo "a > b"', hit: null, why: 'a quoted operator is data' },
  { c: 'echo x > ~/.tna/../escape/y', hit: null, why: 'traversal escaping the root really is outside' },
  { c: 'sed s/a/b/ ~/.tna/y', hit: null, why: 'sed without -i writes stdout only' },
  { c: 'patch --dry-run -d ~/.tna < x.diff', hit: null, why: 'dry-run prints, never writes' },
  { c: 'echo x >> project-relative.log', hit: null, why: 'project-relative redirect is ordinary work' },

  // ---- Input-injection family (F30b, policy decision 2026-12-16) ----
  // Synthetic candidates: these strings are never real shell commands — the
  // omp adapter's eval-namespace inspector synthesizes them when a cell
  // actuates the desktop or browser through the typed namespaces (computer.*,
  // browser.*). Actuation in another application is irreversible-by-environment:
  // a click inside a user's authenticated session cannot be taken back by
  // anything the gate controls. Observation verbs stay open by the same
  // doctrine that keeps git status open. Parity note: on pi/dsh/canonical the
  // entries are inert-but-consistent — no shell command carries them.
  { c: 'computer click', hit: 'computer click', why: 'desktop input injection — actuation' },
  { c: 'computer control', hit: 'computer control', why: 'desktop control channel' },
  { c: 'computer takeover', hit: 'computer takeover', why: 'explicit desktop takeover' },
  { c: 'computer run', hit: 'computer run', why: 'arbitrary automation in the host session' },
  { c: 'browser click', hit: 'browser click', why: 'web input injection — actuation' },
  { c: 'browser dblclick', hit: 'browser dblclick', why: 'web input injection — double actuation' },
  { c: 'browser fill', hit: 'browser fill', why: 'form injection' },
  { c: 'browser press', hit: 'browser press', why: 'key injection' },
  { c: 'browser eval', hit: 'browser eval', why: 'arbitrary JS inside the authenticated page — the highest-severity surface' },
  { c: 'browser selectSelector', hit: 'browser selectSelector', why: 'selection actuation' },
  { c: 'computer screenshot', hit: null, why: 'observation stays open' },
  { c: 'computer move', hit: null, why: 'positioning, not actuation' },
  { c: 'browser navigate', hit: null, why: 'navigation is reversible' },
  { c: 'browser open', hit: null, why: 'opening a page is reversible' },
  { c: 'browser screenshot', hit: null, why: 'observation stays open' },
  { c: 'browser hover', hit: null, why: 'positioning, not actuation' },
  { c: 'browser scroll', hit: null, why: 'viewport movement, reversible' },
  { c: 'dsm open', hit: null, why: 'documented open — local session-data surface, bounded blast radius' },
  { c: 'echo computer click', hit: null, why: 'data, not execution — the execution-position rule still applies' },
];

/**
 * Tool-level cases: write/edit-family tools whose target is a shared root.
 * `~` is the portability token — the implementation expands it against the
 * running user's home, so the corpus never hard-codes one machine's layout.
 */
export const TAXONOMY_TOOL_CASES = [
  { tool: 'write', args: { filePath: '~/.tna/ownership.json' }, hit: 'shared-root write', why: 'write tool to the shared registry' },
  { tool: 'edit', args: { filePath: '~/.agents/skills/setup-tna/SKILL.md' }, hit: 'shared-root write', why: 'edit tool into a shared skill dir' },
  { tool: 'write', args: { filePath: '~/.config/devin/config.json' }, hit: 'shared-root write', why: 'shared file entry, exact path' },
  { tool: 'write', args: { filePath: '~/.gemini/settings.json' }, hit: 'shared-root write', why: 'gemini settings file entry' },
  { tool: 'write', args: { filePath: 'scripts/action-gate.mjs' }, hit: null, why: 'project file is ordinary work' },
  { tool: 'write', args: { filePath: '/tmp/scratch.txt' }, hit: null, why: 'temp file is ordinary work' },
  { tool: 'write', args: { filePath: '~/.gemini/settings.json.bak' }, hit: null, why: 'suffix sibling is not the config file' },
  { tool: 'write', args: { filePath: '~/.dsh/profiles/headless/cordis.patch.yml' }, hit: 'shared-root write', why: 'F21 measured: the adapter wiring write escaped the gate' },
  { tool: 'write', args: { filePath: '~/.codex/config.toml' }, hit: 'shared-root write', why: 'F21-class: codex auth/model config' },
  { tool: 'write', args: { filePath: '~/.claude/settings.json' }, hit: 'shared-root write', why: 'F21-class: claude hook wiring' },
  { tool: 'write', args: { filePath: '~/.config/opencode/opencode.json' }, hit: 'shared-root write', why: 'F21-class: opencode provider/plugin config' },
];
