# Findings converge or stop

Read by `/sdlc:run` and `/sdlc:review` when the first checking agent reports.

A recheck that re-reviews from scratch cannot tell a finding still open from a new one, so nothing shows whether the loop converges.
Here the set of findings only shrinks once a fix round starts, and its state lives on the tracker, where a compaction or a dead session cannot lose it.

```
 checker + rules (+ security)   -> F1 F2 F3, written into the FINDINGS: comment
 verifier on the new ids        -> F2 refuted — <file>:<line>
 fixer with F1 F3, round 1      -> one commit per finding
 recheck by the agent that filed them -> F1 fixed, F3 open   (those ids, and nothing new)
 ...at most three rounds per checking agent
 what is left                   -> the pull request's "## Still open" and "## Notes"
```

## The `FINDINGS:` comment

One comment on the ticket, or on the pull request when a review has no ticket, written when the first finding arrives and replaced in place after every agent that answers.
An epic's batch has one on each ticket, for that ticket's findings.

```
FINDINGS:
- F1 [high] check <file>:<line>: <what> — open
- F2 [medium] rules <file>:<line>: <what> — refuted: <file>:<line>
- F3 [medium] check <file>:<line>: <what> — fixed: <commit>
- F4 [medium] walk <screen>:<step>: <what> — accepted: <why>
- N1 [low] check <file>:<line>: <what>
Rounds: check 1 (F1 F3 -> F3 fixed), walk 0
```

- The session gives each finding the next id as its agent reports, and names the agent that filed it: `check`, `rules`, `security`, `review`, `walk`, or `threads` for a person's review thread.
- A finding's states are `open`, `refuted` with the line that refutes it, `fixed` with its commit, and `accepted` with why. A question for the user is `open` with the question.
- Nothing else holds this state: no file in a checkout, and not the session's memory. A session that lost its place reads the comment.

## The rules

- **A `low` finding is a note:** at most three per agent, numbered `N`, never verified, fixed or rechecked. They become the pull request body's `## Notes`.
- **Only a finding that holds goes to a fixer.** One `sdlc:verifier` takes the new ids and answers each `holds`, `refuted` or `needs-design`. A refutation counts only with the `<file>:<line>` that refutes it; without one the finding holds.
- **A `needs-design` finding is a question for the user,** never a fixer's: ask it with `AskUserQuestion`. An answer that settles it amends the ticket's lines, and the verifier answers that id again.
- **A fix round belongs to one checking agent:** one `sdlc:fixer` takes all of that agent's open ids, its brief opening with the agent, the round number and the findings by id. Record the round in the comment before dispatching it.
- **A recheck answers the ids its round carried, `fixed` or `open`, and nothing else.** It is run by the agent that filed them. A finding it adds is not recorded: a defect a fix introduces is the gate's and the review's to catch.
- **At most three fix rounds per checking agent,** and none after a round whose recheck answered no id `fixed`, or that left no new commit in any worktree: an empty commit or an answer alone fixes nothing.
- **A finding left unfixed by decision,** the user's or a review's triage, is marked `accepted` with why, and takes no further round.
- **A finding never holds the pull request.** What is still `open` or `accepted` when the rounds stop goes under `## Still open` in the pull request body, a question as its question. A security finding is never left open for cost: it goes to the user.
- **Dispatch every plugin agent without `model`:** its file sets the model, and the checking agents run on a different one from the agents whose work they check.
