# OpenCode wiring boundary

For a project-local plugin install, project-local auto-discovery is canonical:
`.opencode/plugins/tna-gate/` is the copy onboarding owns. Explicit registration
is canonical only for a plugin install outside auto-discovery (for example a
vendored `./vendor/tna-gate/` directory listed in `plugins`); relative entries
resolve from the config file that declares them, and configured local paths must
be directories. The legacy `plugin` key and current `plugins` key are both
inspected because mixed v1/v2 config shapes exist.

Never combine the auto-discovery copy with an explicit TNA registration, and do
not repeat explicit entries. Upstream deduplication is version- and
name-dependent, so duplicate registration is a defect rather than assumed safe.
Doctor reports that state as `duplicate`; onboarding never creates it — when
explicit or foreign wiring already exists, it skips the canonical copy and says
why instead. Ordered control entries are honored: a final `-*` or `-tna-gate` is
deliberate disablement (`declined`), while a later positive registration can
re-enable/load the plugin. Global auto-discovery copies, ancestor `.opencode`
copies, and the legacy singular `.opencode/plugin/` directory are
foreign/non-canonical wiring; migrate them deliberately to the canonical model
rather than letting two copies coexist.


## User-level scope contract (measured OpenCode 1.19.x)

OpenCode autoloads both `~/.opencode/plugins` and `<project>/.opencode/plugins`
in the same session; the scopes are additive, not a project-over-user override.
A user-level TNA copy therefore does not provide safe global coverage: once a
project is wired, both copies load and duplicate approval-consuming gates run
(`scripts/opencode-wiring.mjs` reports that duplicate state). The project-level
`.opencode/plugins/tna-gate.js` discovery shim plus its `tna-gate/` tree is the
single canonical install vector. Projects that have not adopted TNA carry zero
enforcement until `setup-tna` wires them deliberately.
