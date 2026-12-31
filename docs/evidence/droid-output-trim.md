# Droid — output-trim wrapper receipt (1.42.0)

Fresh live probe on 2026-12-30 in a throwaway project directory using the user-scope trust-no-agent plugin (the manifest's `PreToolUse` `Execute` group invokes `scripts/output-trim.mjs`).

The single prompt asked Droid to run one command through `Execute`: print 200 distinct lines (`0000-` through `0199-`, ~66 bytes each).

Observed:

- `tool_call_counts` in the JSON result: `{"Execute":{"calls":1,"failed":0,"refused":0}}`
- `.trust/output-trim-stats.json`: `{"savedChars":6492,"events":1}`
- `.trust/output-trim-spill/Bash-363eb75d3da0.txt`: 13,200 bytes, original `0000-` through `0199-` lines intact
- The run then ended on a model quota 402 after the tool call (not a hook failure); the probe directory held only hook artifacts.

This closes the live seam proof for the Droid 1.42.0 claim in `docs/compatibility.md`: the binary accepted the hook's `hookSpecificOutput` `permissionDecision:"allow"` plus `updatedInput.command` wrapper and ran the wrapped command, and the trim engine saved 6,492 characters from the 13,200-byte result.
