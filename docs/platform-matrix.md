# Platform and shell matrix

Linux and Windows are the supported platforms: both are exercised by CI, and
their path shapes are fixture-tested. macOS is **tier-2** — best-effort and not
promoted to supported until CI covers it. Every other OS is **unsupported** and
is named as such by doctor instead of silently degrading.

| Platform | State | Path shape |
|---|---|---|
| Linux | supported | POSIX paths, `/etc/opencode`, executable-bit hook checks |
| Windows | supported | `%APPDATA%`, `%ProgramData%`, PATHEXT/`.exe`, PowerShell scheduler |
| macOS | tier-2 | POSIX paths plus `/Library/Application Support/opencode`; best-effort |
| other | unsupported | no declared path or scheduler contract |

## Harness shell surfaces

The mechanical veto only sees the shell surfaces a harness exposes. A missing
surface is named `unsupported`; it is never treated as enforcement.

| Harness | Shell surfaces | Linux | Windows | macOS |
|---|---|---|---|---|
| OpenCode | `shell` (V2 canonical tool) | supported | supported | tier-2 |
| Claude Code | Bash, PowerShell/pwsh | supported | supported | tier-2 |
| Codex | `Bash` (canonical tool; PowerShell commands arrive through Bash) | supported | supported | tier-2 |
| omp | bash, PowerShell | supported | supported | tier-2 |
| pi | bash, PowerShell | supported | supported | tier-2 |
| dsh | bash, PowerShell (`pwsh` alias) | supported | supported | tier-2 |
| Devin | bash only (`exec` is mapped to bash) | supported | supported | tier-2 |
| Antigravity | bash only (`run_command` is mapped to bash) | supported | supported | tier-2 |
| Gemini | bash only (`run_shell_command` is mapped to bash) | supported | supported | tier-2 |
| OMO | no mechanical shell veto | unsupported | unsupported | unsupported |

## Runtime requirement for the pi/omp trust-boundary proof

The pi/omp adapters are TypeScript. Their harnesses load `.ts` through the
harness's own loader, so adoption has no node constraint — but the
**proof** (`node scripts/hook-trust-boundary.test.mjs`) imports the adapters
under bare node, which requires type stripping: **node >= 22.18, or any node
24+**. The test probes the capability mechanically rather than parsing a
version string. On an unsupported runtime pi/omp report `inconclusive` —
loudly labeled, exit code 2 — never a pass: negative evidence from a child
that died at import time is evidence of nothing. dsh (plain `.mjs`) is
proven on any supported node. CI runs the proof on node 24.

Named unsupported states:

- Unknown OS → `unsupported` with the supported/tier-2 list named.
- macOS → `tier-2`, never reported as fully supported.
- OMO or any harness with no mechanical shell veto → `unsupported`.
- A shell the harness does not expose — for example PowerShell on Devin, or
  `cmd` anywhere — → `unsupported` with the harness and shell named.

Doctor prints the current platform state at the top of the harness readiness
matrix, so an untested host is visible before its harness rows are read.
