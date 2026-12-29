---
name: run
description: "Takes a ticket, or an epic's next batch, to a pull request that is checked, walked and ready to merge, then closes it once merged."
argument-hint: "[#N | <folder>#N | owner/repo#N | URL | PROJ-123]"
disable-model-invocation: true
---

# Run a ticket or an epic to a ready pull request

Item: `$ARGUMENTS`

## Standing rules

These hold from the first step to the last, and after every compaction:

- **You conduct; you never write the change.** Every stage that builds or judges it runs in a plugin agent, and whoever judges it did not write it.
- **Dispatch each agent as `lean:<name>`, without `model`,** with its brief's fields and nothing else. Then wait for its completion notice: never act on a result that has not arrived.
- **Each step leaves its artefact on the tracker before the next starts.** When you have lost your place — after a compaction, a new session, a long wait — read the ticket's comments and the pull request, not your memory, and read again the reference the current step names.
- **Findings only shrink.** Every finding has an id in the ticket's `FINDINGS:` comment; a recheck answers its round's ids and adds none; at most three fix rounds per checking agent, and none after a round that fixed nothing.
- **Never merge, never force-push, never close an epic.** A person merges.
- **Another skill of this plugin is a file to read, never a command to call.** Only a person types `/lean:<skill>`. Where a step is another skill's, read the file the step names and carry its procedure out here; a path that file gives by a variable starts at this plugin's folder, `${CLAUDE_PLUGIN_ROOT}`.

## References

Read each when its step is reached, and again after a compaction:

- [references/tracker.md](${CLAUDE_PLUGIN_ROOT}/references/tracker.md) — the accepted forms of an item, what resolving must answer, when to refuse, and the exact commands for each tracker. Step 0.
- [references/templates.md](${CLAUDE_SKILL_DIR}/references/templates.md) — the `CLARIFIED:`, `DESIGN:` and `BUILT:` comments, each agent's brief, and the pull request body. Before the first comment or dispatch.
- [references/findings.md](${CLAUDE_SKILL_DIR}/references/findings.md) — the `FINDINGS:` comment and the rules of the fix rounds. When the first checking agent reports.
- [references/epic.md](${CLAUDE_SKILL_DIR}/references/epic.md) — what each step does for a batch. Only when the item has children, before step 0.

## Route the item

| the item is | then |
|---|---|
| nothing | propose the ticket the current branch names, the ticket of an open pause note, and the next batch of the roadmap's next epic; ask with `AskUserQuestion`, recommended first; start nothing before the user picks |
| a pull request | stop: name `/lean:review` for it, and `/lean:run` for each ticket it closes |
| an open ticket | steps 0 to 7 |
| an open item with children, or labelled an epic | read `epic.md`, then steps 0 to 7 as it amends them |
| a closed ticket with a merged pull request | step 8 |
| a closed ticket with none | stop: nothing to build |

## Checklist

Copy this checklist into your first answer, with what the run will cost, and tick each line as its artefact exists. A line whose artefact is already there is ticked without running its step.

```
- [ ] 0 Preflight — the item resolves, entry criteria closed, the gate runs, checkouts clean
- [ ] 2 Clarify — a CLARIFIED: comment on the ticket
- [ ] 3 Design gate — a DESIGN: comment, or no design section in AGENTS.md
- [ ] 4a Build — the builder's commits on the run's branch
- [ ] 4b Check — checker, rules and security have reported; a FINDINGS: comment if any finding
- [ ] 4c Fix rounds — no id open without a round spent, a decision or a question asked
- [ ] 4d Gate and pull request — the gate's output quoted, the pull request open, CI's result quoted
- [ ] 6 Walk — the acceptance-walk section in the pull request body, for the head commit
- [ ] 7 Report
```

The cost to state: for a ticket, a clarifier, a builder, a checker and a walker, and only when they apply a design gate, a rules agent, a security reviewer, a verifier, and a fixer with a recheck per fix round.

## 0. Preflight

Stop, and say why, at the first of these that fails:

- **The item resolves,** by `tracker.md`, and the session's folder holds every repository it changes.
- **Its entry criteria are closed.** An open one names the ticket that closes it.
- **The project's gate runs here:** the command its `AGENTS.md` names runs, and the hooks it installs are in place.
- **Each checkout the ticket touches is clean** (`git -C <checkout> status --porcelain` prints nothing).

Note whether the project's `AGENTS.md` has a design section: step 3 turns on it.

## 1. Resume from what the tracker already holds

Read the ticket's comments and its pull requests, and go to the last row that matches:

| found | go to |
|---|---|
| a `CLARIFIED:` comment, and no edit to the description since | 3 |
| also a `DESIGN:` comment that parks no line, or a project with no design section | 4 |
| the run's branch with commits, and no pull request | 4b; the `FINDINGS:` comment says which rounds ran |
| an open pull request for the ticket | 6 |
| an acceptance-walk section in its body for the head commit | 7 |
| a merged pull request for the ticket | 8 |

A `DESIGN:` comment that parked lines sends the run back through step 3.
A `Where I stopped` note from `/lean:pause` is read first, and wins where it disagrees.

## 2. Clarify, before any code

1. Dispatch `lean:clarifier`. It returns at most eight questions, or none.
2. Ask them with `AskUserQuestion`, four at a time, recommended answer first.
3. On the ticket, amend only the lines an answer changes — done-when, Tests, the verification steps. The answers authorise that edit and nothing more.
4. Post the `CLARIFIED:` comment, even when there were no questions.

An answer that clears the decision-record bar goes in the builder's brief as the decision to record.
A contradiction with a decision record is a question, never a silent amendment of either.

**Do not start step 3 until the `CLARIFIED:` comment is on the ticket.**

## 3. The design gate

- **No design section in `AGENTS.md`:** no gate, no agent, no `DESIGN:` comment. Go to step 4.
- **A design section, and `/ds:handoff` not among the available skills:** stop and name `claude plugin install ds@dsaenz`. Another plugin's skill of a similar name is never a stand-in.
- **Otherwise:**
  1. Dispatch `lean:design-gate`. It returns one verdict per surface: drawn, undrawn or conflict.
  2. Add each ask to its theme's open brief in the design repository, by that repository's own workflow; open a brief only for a theme none covers. Add the ticket's checkbox for each ask leaving its brief.
  3. Park the done-when lines an undrawn surface needs, and build the rest: pasting a brief into Claude Design is a person's step.
  4. Post a localised conflict as a ticket comment.
  5. Post the `DESIGN:` comment.

**Do not start step 4 until the `DESIGN:` comment is on the ticket, or the project has no design section.**

## 4. Build

### 4a. Worktrees and the builder

One branch for the run, and one worktree per repository the ticket changes, inside that repository's checkout:

```bash
git -C <checkout> fetch origin
git -C <checkout> worktree add .claude/worktrees/<item> -b <branch> origin/<default branch>
# when <branch> already exists, locally or on origin, continue it instead:
git -C <checkout> worktree add .claude/worktrees/<item> <branch>
```

A worktree `git -C <checkout> worktree list` already shows at that path is an earlier session's: use it as it stands.

Record each worktree's base commit, then dispatch `lean:builder`.

### 4b. Check

Dispatch `lean:checker`, and in the same message `lean:rules` when a `.claude/rules/*.md` matches a changed file. Both are read-only, and the checker's brief never carries the builder's report.
When the checker says `security: yes`, run `/security-review` on the branch, then dispatch `lean:security` with its output.

With no finding from any of them, go to 4d. Otherwise read `findings.md` now.

### 4c. Fix rounds

Follow `findings.md`: write the `FINDINGS:` comment, dispatch `lean:verifier` on the new ids, then per checking agent with a finding that holds, a round — `lean:fixer`, then that agent's recheck — updating the comment after every answer.
Stop when nothing is `open`, or when a rule there ends the rounds. What is left goes to the pull request's `## Still open`; it never holds the pull request.

### 4d. Gate and pull request

1. Run the full gate in each worktree, with that repository's own `AGENTS.md` command, and keep its output.
2. Push with `/lean:git-push`.
3. Open one pull request per repository, with the body of `templates.md` and a Conventional Commit title. `Closes` the ticket when nothing is parked, in the last pull request of the run to open; otherwise `Part of`.
4. Wait for CI with the Monitor tool on `gh pr checks <n> --watch`, never by polling, and quote its result. A run that outlasts Monitor's deadline is reported as unfinished, never as green.

## 5. Review, for an epic's batch only

A single ticket has no review stage: its checker, rules agent and verifier already held the whole diff to the ticket on this head. Go to step 6.
`/lean:review` is for a batch (`epic.md`), and for a person who wants a review round on any pull request.

## 6. The acceptance walk

1. Dispatch `lean:walker`. Its brief carries no account of the change.
2. Write its result into the pull request body between `<!-- acceptance-walk:start -->` and `<!-- acceptance-walk:end -->`, with the head commit it walked.
3. A failure is a finding filed by `walk`: it gets the fix rounds of `findings.md`, each followed by a re-walk.

A walk proves the commit it ran on: whenever a fix round moves HEAD after a walk, walk again on the new head and replace the section.

## 7. Report

- the pull request URL, and per done-when line: done, blocked or parked;
- the fix rounds run, the findings still open and the accepted ones, one line each, and any security finding awaiting the user;
- the parked lines and the brief they wait on;
- the next step: a person merges, then types `/lean:run <ticket>` again to close it out.

Send a `PushNotification` whenever the run stops on the user — clarify questions, a security finding, a `needs-design` question — and when the pull request is ready to merge. The question itself is still asked in the session.

## 8. After the merge: close

- Close every ticket the pull request carried, by the procedure in `${CLAUDE_PLUGIN_ROOT}/skills/close/SKILL.md`.
- A ticket with parked lines stays open: once the export lands, `/lean:run <ticket>` builds them.
- Remove the run's worktrees: `git -C <checkout> worktree remove .claude/worktrees/<item>`.
