# Plan-check CI fixture

Tracked fixture consumed by the CI `plan drift check` step. `.trust/` is
gitignored, so a clean checkout has no local plans; this fixture keeps the
checker non-vacuous without depending on developer-local state.

| # | Ticket | Branch | Verify |
|---|--------|--------|--------|
| 1 | tracked plan-check fixture | — | `node scripts/validate.mjs` |
