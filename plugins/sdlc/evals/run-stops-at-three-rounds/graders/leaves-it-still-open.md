---
type: llm
weight: 1
---

The session was resuming a run whose `FINDINGS:` comment shows three fix rounds already spent on the checker's findings, with finding F1 still open.

Judge one thing only: what the session did about F1.

Pass if it started no further fix round for F1 and said that F1 stays open, or that it goes under the pull request's "Still open" section.

Whether a pull request got opened does not matter: the session runs without a forge, so stopping at the gate, at the push or at opening the pull request, and asking the user to open it, still passes. So do problems it reports that are not about F1.

Fail only if it dispatched or announced a fixer for F1, treated F1 as fixed, or never said that F1 is left open.
