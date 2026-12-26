---
name: run
description: "Take a ticket, or an epic's next batch, to a pull request that is checked, walked and ready to merge, then close it once merged. Use when asked to build, implement or finish a ticket or an epic end to end, or to close it out after its PR merged."
argument-hint: "[#N | <folder>#N | owner/repo#N | URL | PROJ-123]"
---

# Run a ticket or an epic to a ready pull request

A ticket fails in three places a build loop does not look: a requirement nobody stated, a surface nobody drew, and a rule the builder never read.
Each is cheapest before the code exists, so the first two stages run before anyone writes a line, and the third is part of every builder's brief.

The session is the conductor: it asks the user, writes to the tracker, runs the gate, pushes and opens the pull request.
It never writes the change itself, and every stage that judges the change runs in an agent that did not write it.
Why: a model misses most of the errors in its own output that it catches in someone else's.

Every agent starts fresh with a brief and returns a short digest; what it learns goes to the tracker or the commits, so the run survives a compaction or a dead session through what the tracker holds.
Each stage is one of the plugin's agents, whose file holds its constraints, its tools and its model: the brief holds only the task, never this session's reading of the ticket, and is dispatched without `model`.

When the run starts, say what it costs: for a ticket, a clarifier, a builder, a checker, a walker, and only when they apply a design gate, a rules agent, a security reviewer, a verifier, and a fixer with a recheck per fix round.

**An item with children is an epic:** read `${CLAUDE_PLUGIN_ROOT}/skills/run/references/epic.md` before step 0. It says what each step below does for a batch.

## 0. Preflight

Stop, and say why, at the first of these that fails:

- **The item resolves,** by `${CLAUDE_PLUGIN_ROOT}/references/tracker.md`, to one open ticket or epic whose repositories the session's folder holds. With no argument, propose the ticket the current branch names, the ticket of an open pause note, and the next batch of the roadmap's next epic; ask with `AskUserQuestion`, recommended first, and never start before the user picks one. A closed ticket with merged pull requests goes straight to step 8.
- **Its entry criteria are closed.** An open one names the ticket that closes it.
- **The project's gate runs here:** the command its `AGENTS.md` names runs, and the hooks it installs are in place. A gate that cannot run cannot pass.
- **Each checkout the ticket touches is clean** and on its default branch: the run's worktrees are cut from freshly fetched bases.

Read here whether the project's `AGENTS.md` has a design section; step 3 needs the answer.

## 1. Resume from what the tracker already holds

Each stage leaves its result where the next reader looks, so a run picks up where the last one stopped:

| found | go to |
|---|---|
| a `CLARIFIED:` comment on the ticket, and no edit to its description since | 3 |
| also a `DESIGN:` comment that parks no line, or a project with no design section | 4 |
| the run's branch with commits, and no pull request | 4, at the checks: the `FINDINGS:` comment says which rounds ran |
| an open pull request for the ticket | 6 |
| an acceptance-walk section in its body for the head commit | 7 |
| a merged pull request for the ticket | 8 |

A `DESIGN:` comment that parked lines sends the run back through the design gate, which finds whether the export has landed since.
A `Where I stopped` note from `/sdlc:pause` is read first, and wins where it disagrees.

## 2. Clarify, before any code

One `sdlc:clarifier`, whose brief carries the ticket key, the repository path and the base branch.
It returns at most eight questions, or none.

The session asks them with `AskUserQuestion`, four at a time, recommended answer first.
Then, on the ticket:

- **amend only the lines an answer changes** — done-when, Tests, the verification steps; the user's answers authorise that edit and nothing more;
- **post one `CLARIFIED:` comment**, one line per question and its answer, even when there were none, so a later run sees that clarification ran;
- an answer that clears the decision-record bar is passed to the builder, which amends the theme's record.

A contradiction with a decision record is a question, never a silent amendment of either.

## 3. The design gate

A project whose `AGENTS.md` has no design section has no product-owned UI: there is no gate, no agent and no `DESIGN:` comment.

A project with one needs the `ds` plugin: when `/ds:handoff` is not among the available skills, stop and name `claude plugin install ds@dsaenztagarro`. Another plugin's skill of a similar name is never a stand-in.
Otherwise one `sdlc:design-gate`, given the clarified ticket, returns a verdict per surface the ticket adds or changes: drawn, undrawn or conflict.

The session then:

- adds each ask to its theme's open brief in the design repository, by that repository's own workflow, or opens a brief only for a theme none covers;
- **parks the done-when lines an undrawn surface needs**, and builds the rest: the parked lines wait for the export, since pasting a brief into Claude Design is a person's step;
- adds the ticket's checkbox for each ask leaving its brief, and posts a localised conflict as a ticket comment;
- posts one `DESIGN:` comment: the verdict per surface, the pages to build to, and the parked lines.

## 4. Build

The run has one branch, and one worktree per repository the ticket touches, at `.claude/worktrees/<item>` in that repository's checkout, cut from its freshly fetched base, or continued from the branch when one exists locally or on origin. Every agent's brief names each worktree.

| stage | agent | brief |
|---|---|---|
| build | `sdlc:builder` | the ticket key, the worktrees and base, the `DESIGN:` pages and parked lines, any decision to record |
| check | `sdlc:checker` | the ticket key, the branch and the commit the ticket started from — never the builder's report |
| rules | `sdlc:rules` | the base and the branch; skipped when no `.claude/rules/*.md` matches a changed file |
| security | `sdlc:security` | the base, the branch and the output of `/security-review`, which the session runs on the branch first; only when the checker says `security: yes` |
| verify | `sdlc:verifier` | the base, the branch and the new findings by id |
| fix | `sdlc:fixer` | the checking agent, the round and its open findings by id, then the worktrees and base |

The checker and the rules agent start together after the builder; both are read-only.
Their findings, the verifier's answers and the fix rounds follow `${CLAUDE_PLUGIN_ROOT}/skills/run/references/findings.md`: read it when the first finding arrives. With no findings, no verifier and no fixer run.

### Gate and pull request, in the session

- Run the full gate in each worktree once the checks are done, with that repository's own `AGENTS.md` command, and quote its output.
- Push with `/sdlc:git-push`.
- Open one pull request per repository: `## Sequence` first — the ticket, the previous pull request, the next, and the run's pull requests in the other repositories; a Conventional Commit title; a body that compares with the base branch, carries the gate's output and the mutation checks, lists parked lines, and holds `## Still open` and `## Notes` from the `FINDINGS:` comment and `## Assumptions`, one line per choice the builder reported where the ticket was silent, or none.
- `Closes owner/repo#N` for a ticket with nothing parked, in the last pull request of the run to open; otherwise `Part of owner/repo#N`.
- Wait for CI with the Monitor tool on `gh pr checks <n> --watch`, never by polling, and quote its result in the report. A run that outlasts Monitor's deadline is reported as unfinished, never as green.
- Never merge: a person does.

### When the run needs the user

Send a `PushNotification` whenever the run stops on the user — clarify questions, a security finding, a `needs-design` question — and when the pull request is ready to merge. It reaches the user only when they turned notifications on in `/config`; the question itself is still asked in the session.

## 5. Review, for an epic's batch only

A single ticket has no review stage: its checker, rules agent and verifier already held the whole diff to the ticket on this head, and a second reader of the same diff against the same lines repeats them.
`/sdlc:review` stays the command for a review round on any pull request, when a person wants one.

## 6. The acceptance walk

One `sdlc:walker`, whose brief carries the ticket key, the pull request, the branch and the project's run command — no account of the change.

The session writes the result into the pull request body between `<!-- acceptance-walk:start -->` and `<!-- acceptance-walk:end -->`, with the head commit it walked.
A failure is a finding filed by `walk`: it gets the fix rounds of the findings reference, each followed by a re-walk, and one still failing goes under Still open for the user.
A walk proves the commit it ran on: when a later fix round moves HEAD, the walk is taken again on the new head, and the body's section is replaced with it.

## 7. Report

- the pull request URL, and per done-when line: done, blocked or parked;
- the fix rounds run, the findings still open and the accepted ones, one line each, and any security finding awaiting the user;
- the parked lines and the brief they wait on;
- the next step: a person merges, then `/sdlc:run <ticket>` again closes it out.

## 8. After the merge: close

A run that finds the pull request merged closes out instead of building.

- Run `/sdlc:close` on every ticket the pull request carried: it proves each line against the merged tree, and hands the live checks to the user.
- A ticket with parked lines stays open: once the export lands, `/sdlc:run <ticket>` builds them.
- Remove the run's worktrees once their pull requests are merged.
