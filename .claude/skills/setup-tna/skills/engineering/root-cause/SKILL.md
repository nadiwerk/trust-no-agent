---
name: root-cause
description: "Debugging — find the root cause before proposing any fix. Use when the user reports a bug, error, or failure: broken, 500, sometimes fails, why is this happening."
---

# Root Cause

Fixes are cheap. Knowing what to fix is the entire job. Every hour spent
guessing at a symptom is an hour the real defect spends teaching itself new
ways to hide. This skill exists because the fastest debuggers are not the
ones who type fixes quickest — they are the ones who refuse to type anything
until they know what broke.

## Iron Law

```
NO FIX WITHOUT A KNOWN CAUSE.
```

"Known" means you can say, in one sentence, what mechanism produced the
failure — not which file, not which line, which *mechanism*. If you cannot
say that sentence yet, you are still investigating, and investigation is not
a detour from the work. It is the work.

## When this loads

Any failure you did not predict: a red test, a broken build, a wrong number,
a hang, a crash, a "sometimes". Especially when:

- The fix looks obvious — obvious fixes are how trivial typos become
  three-hour mysteries when the obvious thing was not the thing.
- You are being rushed — pressure is exactly when guessing feels most
  like progress and is least like it.
- A fix already failed once — one failed fix is data; a second blind one
  is a habit.

Never skip because the bug looks small. Small bugs have mechanisms too, and
the small ones you guess at are the ones that come back wearing a different
error message.

## The loop

Not a checklist to rush through — a loop you exit only when the mechanism
is known and proven.

### Phase 1 — Capture the failure exactly as it is

Before changing anything at all:

- Read the whole error. Not the first line — the whole thing, including the
  parts that look like noise. The line you skip is usually the one naming
  the real file.
- Make it happen twice. Once is an anecdote. If you cannot reproduce it,
  your first task is not fixing — it is building the reproduction, because
  an irreproducible bug cannot even confirm its own fix.
- Write down the exact failing state: command, input, output, environment.
  This artifact is what your verification will compare against later.

### Phase 2 — Narrow the search space before forming theories

Guessing is what you do when the search space feels too big. Shrink it
first:

- **What changed?** Diff the last working state against now — commits,
  config, dependencies, environment. Most bugs are born in a diff; read the
  birth certificate.
- **Where does it stop working?** In a chain of components, instrument the
  boundaries once: what goes in, what comes out. One instrumented run
  converts "somewhere in the pipeline" into "in this stage, of this input".
- **What still works?** A neighboring case that passes is a control group.
  Diff the working case against the broken one — every difference is a
  suspect, and small differences are not automatically innocent. (A single
  escaped backslash once cost this project a full scan pipeline: the regex
  was one character wide of correct.)

### Phase 3 — One hypothesis, one test, one variable

Now — and only now — a theory:

- State it as a mechanism: "X happens because Y does Z to the input."
  Write it down. If the sentence is vague, the hypothesis is.
- Test it with the smallest possible probe — ideally one that cannot pass
  for the wrong reason. Change one variable. If you change two and it
  starts working, you have learned nothing except that one of them
  mattered.
- If the probe disproves the theory, that is progress, not failure: the
  search space just shrank again. Form the next hypothesis from what the
  probe taught you. Never stack a second guess on top of an unexamined
  first one.

### Phase 4 — Fix once, at the mechanism

- Reproduce first as a failing test — use `expect-fail`. The test is not
  ceremony: it is the only witness that cannot be talked into believing
  the fix worked.
- Make the one change the mechanism demands. Not the change plus cleanup,
  plus the thing you noticed, plus reformatting. Bundled changes cannot be
  bisected when one of them is wrong.
- Prove it: the failing test now passes, the rest of the suite still
  passes, and the original failing state from step 1 is gone. Then close
  with `receipts` — memory is not evidence.

### Phase 5 — Three failed fixes means the map is wrong, not the driving

Track your fix count honestly. When fix #3 fails:

- Stop writing fixes entirely.
- The pattern to look for: each fix works locally but breaks something
  elsewhere, or each failure appears in a different component than the
  last. That is not bad luck — that is the architecture telling you the
  defect is in the design's assumptions, not in any one line.
- Take it to the user as an architectural finding: what the failed fixes
  have in common, what assumption they all inherited, what redesign would
  remove the class. Do not attempt fix #4 inside the same assumptions.

## Stop-phrases — hearing these means return to step 1

In your own head or anyone else's:

- "Quick fix first, proper look later" — there is no later; the quick fix
  becomes the baseline the next bug hides behind.
- "Let me just try X" — trying is not investigating. A probe tests a
  written hypothesis; a try tests nothing.
- "It's probably X" — probability is not mechanism. Verify or say you
  don't know.
- "Several small changes, then we run the tests" — you will not know which
  one fixed it, or which one broke it further.
- "One more fix" — heard after two failures, this is the sound of fix #3
  arriving. Count.

## Rationalization table

| Excuse | Reality |
|---|---|
| "The bug is trivial, no process needed" | Trivial bugs take minutes with the loop and hours without it — the loop is short when the bug is small, not absent |
| "Production is down, no time for this" | Outages are where guessing costs the most — one wrong hotfix doubles the incident |
| "I can see what's wrong" | Seeing where it hurts is not knowing why it hurts — symptoms are visible, mechanisms are not |
| "Test after, when it works" | A fix written before its test has no witness — you will believe it because you wrote it |
| "Revert and re-try blindly" | A revert restores the absence of the bug, not the understanding of it — it will be back in the next change |
| "Two more small fixes ought to do it" | Count them: at three failed fixes the problem is the architecture, and fix #4 feeds it |
