# Session forensics (P4, opt-in)

`scripts/session-forensics.mjs` is an explicit, opt-in, read-only summary of
local Claude Code and Codex session logs. It is never called by a hook, skill,
or automatic workflow. The default output goes to stdout; `--out <file>` is the
only write path.

## Contract

- **Opt-in:** run it by hand only; nothing invokes it automatically.
- **Project-scoped by default:** selects the project's Claude project directory
  and Codex sessions whose recorded `cwd` belongs to the current project.
  `--all` widens the scan to every project and prints an explicit warning.
- **Read-only:** no session log is modified; default output is stdout.
- **No network:** no HTTP/HTTPS/net/TLS imports or calls, and no credential or
  provider-billing access.
- **Redaction is best-effort:** provider tokens, bearer tokens, URL credentials,
  emails, long hashes, and credential-like assignments become labels such as
  `[REDACTED]` / `[EMAIL]`. Regex redaction is not a guarantee; review output
  before sharing it.
- **Never a raw dump:** reports command families/durations, repeated commands,
  errors shared by more than one session, user-correction counts, and machine
  limit signs. It does not print a transcript.
- **`.jsonl.zst`:** read only when the `zstd` binary is available. When it is
  absent or decode fails, the file is reported as `unread` — never silently
  skipped.
- **Unreadable plain `.jsonl`:** reported as `unread` with `unread files: N
  (read failed)`; the rest of the report still prints and exits zero.
- **Malformed JSONL:** bad lines are counted as `malformed lines`; remaining
  records still process.

## Usage

```bash
node scripts/session-forensics.mjs
node scripts/session-forensics.mjs --cwd /path/to/project
node scripts/session-forensics.mjs --all
node scripts/session-forensics.mjs --out report.txt
```

`--home <dir>` exists for isolated fixture tests. Exit code 0 means the summary
was produced; argument errors or an unexpected write failure exit non-zero.

## Tests

`node scripts/session-forensics.test.mjs` covers project scoping vs `--all`
(including ancestor-cwd exclusion), malformed JSONL, shared errors,
repeated/slow commands, corrections, machine limit signs, secret/email
redaction, `--out` as the only write path, unread `.jsonl.zst` when zstd is
unavailable, unread plain `.jsonl`, and the absence of network imports. The
test is wired into CI `validate`; the script itself adds to the pinned
enforcement-surface baseline and requires an explicit re-pin with reason,
offset, and sign-off.

## Limits

- Only Claude Code (`~/.claude/projects`) and Codex (`~/.codex/sessions`,
  `~/.codex/archived_sessions`) are supported.
- Slow-command measurements exist only where records carry a duration field.
- A session whose project cannot be determined is excluded unless `--all` is
  passed.
