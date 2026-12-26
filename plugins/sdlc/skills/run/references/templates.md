# Templates: comments, briefs and the pull request body

Read by `/sdlc:run` before it posts its first comment or dispatches its first agent. Use each as written; a line with nothing to say stays, with `none`.

## Comments on the ticket

Each is one comment, opening with its marker in capitals on a line of its own. `FINDINGS:` is in `findings.md`.

```
CLARIFIED:
- Q: <the question> — A: <the answer chosen>
(or: No questions.)
```

```
DESIGN:
- <surface>: drawn — <page>
- <surface>: undrawn — <the ask, and the brief it joined>
- <surface>: conflict — <what disagrees, and where it went>
Parked: <done-when lines waiting for the export, or none>
```

```
BUILT:
Commits: <first sha>..<last sha>
- <done-when line>: done | blocked on <ticket> | parked
```

## An agent's brief

A brief is these fields and nothing else: no summary of the ticket, no view of the change, no hint of where to look. Dispatch as `sdlc:<agent>`, without `model`.

| agent | fields |
|---|---|
| `clarifier` | `Ticket:` key · `Repository:` path · `Base:` branch · `Batch:` yes, with its tickets, for an epic |
| `design-gate` | `Ticket:` key, or every ticket of the batch · `Repository:` path |
| `builder` | `Ticket:` key · `Worktrees:` path and base commit, one per repository · `Built before:` tickets on the branch, or none · `Design:` the pages and the parked lines, or none · `Decision:` one to record, or none |
| `checker` | `Ticket:` key · `Worktrees:` paths · `Branch:` name · `Started from:` the commit before this ticket's first |
| `rules` | `Worktrees:` paths · `Base:` · `Branch:` |
| `security` | `Worktrees:` paths · `Base:` · `Branch:` · `Scan:` the output of `/security-review` |
| `verifier` | `Worktrees:` paths · `Base:` · `Branch:` · `Findings:` the new ids, one line each as the comment holds them |
| `fixer` | `Round:` the checking agent and the round's number · `Findings:` its open ids, one line each · `Worktrees:` paths and base |
| a recheck | the same agent's brief, then `Recheck:` the round's ids, one line each |
| `walker` | `Tickets:` keys · `Pull request:` · `Branch:` · `Run command:` the project's |

## The pull request body

```
## Sequence

- Ticket: <ticket or epic>
- Previous: <pull request, or none>
- Next: <pull request or ticket, or none>
- Beside: <this run's pull requests in other repositories, or none>

## What this changes

<against the base branch: what the code did, and what it does now; for a batch, one line per ticket>

Closes <owner/repo#N>          (or: Part of <owner/repo#N>, when lines are parked)

## Gate

<the gate command and its output>

## Mutation checks

<one line per test the ticket names: what was broken, and that the test went red>

## Parked

<done-when lines waiting on a design export, or none>

## Still open

<every finding the comment holds as open or accepted, or none>

## Notes

<every N line of the comment, or none>

## Assumptions

<one line per choice the builder reported where the ticket was silent, or none>

<!-- acceptance-walk:start -->
<!-- acceptance-walk:end -->
```
