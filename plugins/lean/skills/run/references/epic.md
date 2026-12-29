# An epic's batch

Read by `/lean:run` when the item has children. Each section says what the step of that number does differently for a batch; everything else is as the skill states it for a ticket.

An epic is built one ticket after another, on one branch.
A ticket built on the branch its predecessors already committed reads their code; tickets started together cannot, so no path builds tickets in parallel.

```
 batch branch:  t1 build -> check -> fix -> gate -> BUILT: | t2 build (reads t1's code) -> ... | PR
```

When the run starts, say what it costs: one clarifier and one design gate for the whole batch, then a builder, a checker, a rules agent, a verifier and the fix rounds per ticket, and one review and one walk for the batch's pull request.

## 0. Preflight

- The epic's repositories are those of every child, and the session's folder holds them all.
- **The epic has an implementation plan** in its description, giving the order of its tickets and the batches they ship in. With none, propose the order — dependencies first, each ticket after those whose code it needs — and publish it once the user confirms it, by the procedure in `skills/plan/SKILL.md` of this plugin's folder.
- The run builds the plan's next batch: its open tickets whose entry criteria are closed, in the plan's order.

## 1. Resume

Each row of the table reads per ticket of the batch.
Clarification and the design gate skip only when every ticket has its comment, and a ticket with a `BUILT:` comment whose commits are on the batch branch is not built again.
An open pull request for the batch goes to step 5, not 6.

## 2. Clarify, once for the batch

One `lean:clarifier` reads every ticket of the batch and the epic's plan, and its brief says it is a batch: it then also looks for the gaps between tickets, and returns at most twelve questions, each naming the tickets it amends.
The session amends each ticket an answer changes, and posts a `CLARIFIED:` comment on every ticket of the batch.
Why once: questions asked ticket by ticket stop the run once per ticket, and miss the gaps that only show between tickets.

## 3. The design gate, once for the batch

One `lean:design-gate` gives every surface of every ticket its verdict, so a surface two tickets touch gets one verdict and one ask, and the session posts a `DESIGN:` comment on each ticket.
A ticket all of whose lines are parked leaves the batch, and any ticket that needs its code leaves with it.

## 4. Build, one ticket at a time

Each ticket goes through the whole of step 4 — builder, checker, rules, security, verifier, fix rounds, gate — before the next starts, in the same worktrees, on the commits its predecessors left.
Each gets a fresh builder and a fresh checker, and the builder's brief names the tickets already built on the branch.

- After a ticket's gate passes, post a `BUILT:` comment on it: its commits and its per-line tally.
- When a builder reports that the code makes a later ticket's line wrong, post a `QA:` comment on that ticket, which its builder reads; never edit the later ticket's description during the run.
- A ticket that still fails its gate after the fix rounds stops the batch: the tickets after it would build on a red branch. The pull request opens with what passed, and the report names where it stopped.
- Push and open the pull request once every ticket of the batch is built. Its body says what each ticket does; it closes each ticket with nothing parked, and never the epic.

## 5. Review

Review the batch's pull request by the procedure in `skills/review/SKILL.md` of this plugin's folder: it reads what no per-ticket checker saw, the tickets together.
This session conducted the build, so that skill's rule for a session that wrote the change applies: its review runs in a fresh agent, and this session keeps the walk, the triage and the fix rounds.

## 6. The acceptance walk

One walk over all the batch's tickets, on the finished branch: a walk per ticket would retread the same screens, and would miss what a later ticket broke in an earlier one.

## 7. Report

Per ticket and done-when line: done, blocked or parked; the review's rounds and its accepted edge cases; and where the batch stopped.

## 8. After the merge

A batch left in the plan is the next run: report `/lean:run <epic>` as the next step.
When every child is closed, report `/lean:roadmap housekeep` as the next step: it owns closing epics with evidence.
