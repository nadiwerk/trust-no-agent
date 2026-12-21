# Commit sign-off — the one-shot approval mechanism

**Since the commit-signoff hardening batch (unreleased v1.1.1), covered
irreversible actions need sign-off AND fresh evidence. Fresh evidence alone no
longer opens them. This is an intentionally breaking change** — before the
batch, a green test run within its TTL was sufficient; the owner incident that
motivated the batch was a batch-scope approval read as covering one
irreversible commit, and prose rules proved unable to prevent it.

## The workflow, three steps

1. **Prepare.** Run the preparer against the exact command you intend:

   ```
   node scripts/would-deny.mjs --prepare-approval "git commit -m \"exact message\""
   ```

   This is the only mode that writes — it records a **pending** request and
   prints a proposal. Plain `would-deny` stays read-only. For
   file-tool actions (a shared-root `write`/`edit`/`apply_patch`) prepare with
   the synthetic key string the denial message prints.
2. **Approve.** Choose one:
   - **Short reply (Droid transcript hook).** Explain the impact first, then
     send the preparer's exact `Setujui …?` question as a standalone message.
     It binds the command, target and expiry. Reply `commit`, `push`, `merge`
     or `publish` for the matching action, or `oke commit`, `approve`,
     `oke lakukan`, `setuju`, `lanjutkan` or `go ahead` for a matching offer.
     Only one live pending request may exist in that target. Other repositories
     are not searched: the target must be the session directory or a registered
     worktree sharing its Git common directory. Never infer consent from prose.
     Evidence, expiry and one-shot checks still apply. For terminal clients
     and older hooks set `TNA_APPROVAL_FORMAT=legacy` during preparation.
   - **Prompt seam** — send a prompt whose entire trimmed text is exactly
     `TNA-APPROVE <24 lowercase hex>`. Prose around the token never approves;
     discussing the fingerprint in a sentence cannot authorize anything.
   - **Manual fallback** — `node scripts/would-deny.mjs --record-approval <fingerprint>`.
     Use an interactive terminal in the target directory for unrelated repositories.
3. **Act.** The gated action now passes — **once**. The approval is consumed
   atomically at the moment it opens the gate; the second identical attempt is
   denied and needs a new approval.

   Composition semantics: on the canonical hook the consumption happens after
   every independent layer has agreed to open — a denial from the receipt veto
   (or any other layer) leaves the approval unspent, so fixing the other hole
   and retrying works with the approval you already made.

## What the fingerprint binds

The fingerprint is a hash over canonical JSON: action family, exact command
hash, state hash, target directory. Changing any of them lands on a different
fingerprint — the approval silently does not match:

- `git commit` state = HEAD + the staged diff + the exact `-F` message file
  bytes; the `-m` text binds through the command hash instead. Re-staging
  invalidates. Editor-only commits are
  refused at preparation time: use `-m`/`-F` so the message is bound.
- other git families = HEAD + refs.
- publish/PR families add the package manifest.
- installer refresh binds the installer script bytes and destination root.
- deletion/shared-root families bind the command, home, and cwd. The family covers write/edit/apply_patch tools, copy/move/rsync destinations, and the shell write spellings — redirection (`>`/`>>`), `tee`, `dd of=`, `install`, and the in-place editors (`sed -i`, `ed`, `patch -d`) — when the target lands inside a shared root.

Approvals expire after **10 minutes**; future-dated records are rejected. The
artifact schema is strict — a malformed file reads as *no approval* — never as partial trust. Raw commands are never stored, only hashes.

## Per-surface capture

| Surface | Capture seam |
|---|---|
| canonical gate-hook | `UserPromptSubmit` |
| OpenCode V2 plugin | prompt hook (mirrored into `ctx.storage` because V2 hook FS writes can vanish) |
| pi / omp veto adapters | `before_agent_start` — after stripping the host-injected AGENTS.md block the harness adds to the wire prompt (measured: omp fix-list #11); exactness binds the user text |
| dsh veto adapter | `agent/pre-step`, newest user message |

All four surfaces validate the same artifact byte-for-byte: an approval
prepared by the canonical CLI opens the gate in pi, omp, or dsh identically
(CS16 parity, pinned across four state-hash families).

## Where `scripts/` resolves in an adopted project

The denial text names the canonical spelling `node scripts/would-deny.mjs …`.
In this framework's own checkout that path is literal. In an **adopted**
project, `scripts/` is the installed payload's scripts directory — resolve it
as `<plugin-root>/scripts/would-deny.mjs` (plugin installs) or the harness
payload's scripts dir, e.g. `.agents/skills/setup-tna/plugin/scripts/would-deny.mjs`
for a skill-payload install or `~/.tna/plugin/scripts/would-deny.mjs` for the
devin/antigravity/gemini user-level runtime. Everything else — arguments, artifact location
(`<target>/.trust/action-approvals.json`), fingerprints — is identical.

## Automation

On the canonical surface, a valid `.trust/automation.json` run proof replaces
**sign-off only** — fresh evidence is still required, and a self-assigned
`TNA_AUTOMATION_RUN` remains denied. The OpenCode store path and the pi/omp/dsh
adapters currently enforce sign-off **without** the automation composition (no
env-proof seam exists there): an unattended run on those surfaces cannot
pre-authorize irreversibles — a documented deviation, not an accident.

## The local-artifact residual — read this before relying on the gate

`.trust/action-approvals.json` is a plain local file. An attacker — or a
confused process — that can write the project's `.trust` directory can forge
approvals, refresh the consumption lock, or delete evidence. The artifact is
an **authorization-workflow mechanism** (it forces the exact sign-off step
into the loop and makes batch-scope drift impossible), not a cryptographic
boundary against a writer who already controls the project directory. The
same residual applies to `.trust/tna-gate-state.json` evidence and always has.

**`--record-approval` is executable by anything with shell access to the
project — including the gated agent itself.** The manual channel flips a
pending request to approved with no prompt interaction and no identity check.
The sign-off half therefore binds the agent only where the operator can see
the prompts (or where the agent chooses not to self-approve); its enforced
guarantee is the *exactness* of what gets approved — one fingerprint, one
action, one shot — not the physical impossibility of self-approval. A
deployment that needs self-approval to be impossible must keep shell access
out of the agent's reach, which is outside this framework's trust model.

**Cross-target approvals must be recorded from the target repository root.**
`--record-approval` resolves the artifact at the process cwd, not at the
command's embedded `-C`/cd-chain target: prepare may write the pending request
into another repository's `.trust`, so run the record command with that
repository as the working directory.

## Migration notes

- No change to `tna-gate-state.json`; existing test evidence stays valid for
  its 30-minute TTL.
- The approval file absent = no approval = covered actions deny. There is no
  grandfathering: the first covered action after upgrading must be prepared
  and approved.
- Existing automation configs keep their shape; only the evidence composition
  is stricter.
- Existing installs must refresh the payload to receive the new modules —
  doctor reports the drift and names the refresh command. No automatic
  refresh.
- The `slice-it` batch-approval contract is amended: batch approval never
  covers Iron-Law-4 actions (eval check 12b pins the sentence).
