# flow

A ticket whose design a person signed off, built to one pull request per repository, with a Workflow script running the middle of the run as one flow from the top over the answers the run holds, and stopping where it waits for a person; and a roadmap of such tickets built unattended, each merged into its epic's branch only through the run's record.

```bash
claude plugin marketplace add dsaenztagarro/claude-plugins
claude plugin install flow@dsaenz
```

| | Does |
|---|---|
| `/flow:design` | settles a ticket's design with you and writes it on the ticket as a `## Design` section — decisions, repositories, acceptance lines — signed off only on your word; for a bug, finds the cause and the failing test first. Changes no code |
| `/flow:build` | builds a signed-off ticket: the plan, the implementation, the gate, the checks and the fix rounds as one workflow flow, with a checkpoint for you after the plan and after the findings, then one pull request per repository and the run's status on the ticket. Never merges |
| `/flow:drive` | builds a roadmap, or one epic of it, ticket after ticket with nobody at the checkpoints: designs the tickets that have no design, decides what they leave open from sources, builds each in a run of its own, merges each into its epic's branch through the record, probes and audits each epic's live checks before it builds, has a navigator re-evaluate the plan while it builds, and with `--merge-epics` merges each finished epic into the default branch. The only command that merges |

`flow` is the same delivery pipeline as [`lean`](../lean/README.md), conducted the other way: `lean` runs every stage from the session, where each one can be seen and steered, and `flow` hands the stretch from the plan to the last check to a workflow, so the order is code and the agents' reports stay out of the session's context.
The two are installed side by side so the same kind of ticket can be built both ways and compared on what each run records.
Neither starts from a phrase: every command of both runs only when you type it, so which pipeline builds a ticket is always your choice.

It needs Node 22.18 or later, and each repository it builds needs a `flow.json` at its root: the steps that prove a change, and the subsystems they belong to. A session below no `.flow/runs` folder never runs Node.

## How a run goes

```
 /flow:design <ticket>     questions, then "## Design" on the ticket, **Signed off:**
        |
        v
 /flow:build <ticket>
        |
   session    intake -> preflight -> record start -> worktrees
   workflow   plan
        |     <-- waits for you: approve the plan, or a note that asks the planner again
   workflow   tests -> implement -> gate rounds -> checks
        |     <-- waits for you, when a fix is due: dismiss, decide a question, a note for the fixer, approve
   workflow   fix rounds, each rechecked by the verifier -> prove again
        |
   session    publish: one commit + push + one pull request per repository -> close -> status on the ticket
```

The three workflow rows are one flow, written once in the workflow. Every start of it, from `run-record.mts args`, runs the flow from the top over the answers the run holds: a step that has an answer asks no agent again, and a step whose agent answers nothing ends the start. The record says what comes next by running the same flow with no agent.

The plan is a text: one test-author writes its tests across every repository of the run, then one implementer writes the code until they pass.

The checks a change calls for are read from the files the gate round found changed: the reviewer, the rules agent, the Judge and the prover check every change, and the security check runs only when the change touches code or configuration that ships, not tests, docs or styles alone. A repository's tests are the files its `flow.json` subsystems name under `tests`, else the files named and placed like tests.

A run is known by the content of its worktrees, committed or not, measured from the commit each was cut from: the agents are told nothing about commits, and whatever one commits, amends or merges in moves the run only as far as it moved the files.
Every commit, push and pull request goes through `run-record.mts publish`, which refuses until the gate ran on the worktrees' content as it stands and every check finished. It writes one commit per repository of that content over the commit the worktree was cut from, under the hooks and to the origin recorded at the cut, and opens each pull request with a description it renders from the record around the summary the session gives. A gate still red once its fix rounds are spent, or red only by steps red on the base too, publishes its pull request as a draft, with each red step named under Still open. A check answers that it ran, that it was not needed, or that it did not run, each with why; a check that did not run is asked again once, and a second miss publishes the run as a draft with the check named under Still open. While a run is open below the session, a raw `git push`, `gh pr create` or `gh api` call that opens a pull request is refused, whatever repository it names.

### Live checks

A design may carry `### Live checks` before `### Acceptance`: one bullet per check, with indented `role:`, `environment: isolated | shared`, `access: read | write`, one or more `run:` commands in order, and `expect:` with an exit code and a regular expression over stdout.
A check with no `expect:`, no command that drives it, or no role or access is an open point, never a live check.

When a design has live checks the checks include a `live` node beside review, judge and prove: `flow:live-checker` runs each line through `live.mts`, which records its exit codes and output against the content of the worktrees.
A line passes only on a recorded run on the content the gate last ran on whose output matches its oracle; an agent's word for it counts for nothing.
A red line is a finding the fix rounds take and recheck by running it again.
A line red by its environment — a role with no target, a missing tool, a failing setup or teardown, a write on a read-only role — goes to no fixer.
A command declared `read` is not sandboxed, so a read-only role should be given read-only credentials.
The commands run only as you approved them: `/flow:build` shows every `run:` command verbatim before the run starts and asks, and the approval is pinned by the digest of the lines in the run's record, never in the ticket.
An edit to the ticket's live checks after the approval stops the run, and a design with live checks and no approval does not launch; the commands run with your whole environment, which is why they are shown.
A red line with no round left, or red by its environment, publishes the pull request as a draft with the line under Still open.

`flow.json` declares what the lines run against, and is read at the run's base:

```json
{
  "live": {
    "roles": { "staging": { "access": "write", "variable": "STAGING_URL" }, "prod": { "access": "read", "variable": "PROD_URL" } },
    "environment": { "setup": "make env-up", "teardown": "make env-down" }
  }
}
```

A role's target is the value of its variable, else its entry under `targets` in `flow.local.json`, an uncommitted file that supplies targets only and is refused if it sets a role's access.
`gate.mts preflight --brief <file>` checks both for the roles a line of the ticket names, and only names any other unresolved role.

## Every way to call it

### Design

```bash
/flow:design #12                 # issue 12 of this checkout's GitHub origin
/flow:design 12                  # the same
/flow:design api#12              # in a workspace: issue 12 of the api sub-folder's origin
/flow:design acme/api#12         # that repository's issue, from anywhere
/flow:design https://github.com/acme/api/issues/12
/flow:design SHOP-41             # a Jira key, when a checkout's AGENTS.md names the project
/flow:design                     # proposes the ticket the current branch names, and asks
```

A Jira key needs `JIRA_BASE_URL`, `JIRA_EMAIL` and `JIRA_API_TOKEN`.
A pull request, an epic or a closed ticket is refused, naming the command that applies: an epic names `/flow:design` for each of its children.

### Build

Every form above, and:

```bash
/flow:build #12                  # stops at the plan and the findings checkpoints
/flow:build #12 --straight       # runs without stopping at the checkpoints
/flow:build #12 --rounds 3       # three fix rounds per node instead of two (0 to 9)
/flow:build #12 --straight --rounds 0   # no fix rounds: findings go under Still open
```

A ticket with no signed-off design is refused before anything starts, naming `/flow:design`.

### Drive

```bash
/flow:drive acme/api#9                    # a roadmap: an issue whose children are epics (or an epic whose children are tickets)
/flow:drive https://github.com/acme/api/issues/9
/flow:drive SHOP-40                       # a Jira roadmap, when a checkout's AGENTS.md names the project
/flow:drive acme/api#9 --merge-epics      # merge each finished epic into the default branch, and go on to the next
/flow:drive acme/api#9 --max-tickets 5    # start at most five tickets, then stop
/flow:drive acme/api#9 --max-failures 2   # stop after two tickets in a row end failed or unverified (the default)
/flow:drive acme/api#9                    # again, after a stop or a dead session: resumes from what `drive.mts next` says
```

Without `--merge-epics` the drive stops at the first epic boundary, and a person merges the epic's pull requests.
A `Decisions: <id>` line in the roadmap's body names the ticket that keeps every autonomous decision, which is never a child of the roadmap or of an epic; the skill creates one when there is none.

A drive designs and builds only a ticket whose author, and every editor of its body over its whole edit history, may write: `admin` or `write` on every repository the ticket touches on GitHub, Edit Issues on the issue on Jira.
The same holds for its epic's body, and a ticket that fails is blocked alone, as a refused point; a read the tracker refuses stops the drive.
A drive runs with a person's token and environment, never an app's, and a Jira drive needs Administer Projects on the project, since that is what reads another user's permission.
A drive's live targets come from the variables the repositories' `flow.json` roles declare, and from nothing else.

An autonomous design carries `**Autonomous:**` where a person's `**Signed off:**` would stand, and `/flow:build` refuses it, naming the drive; a person makes it theirs by replacing that line with `**Signed off:**`.

### Picking a run back up

A session that ended mid-run, or a workflow that died, continues with the same command: `/flow:build #12` finds the run's record and does what `run-record.mts next 'acme/api#12'` says, starting the workflow again under the run's one launch id, so no agent that already answered is asked again.

### Where to start a session

As with `lean`: in the repository's checkout, or, for a ticket whose `### Repositories` lists several, in the folder that holds their checkouts. The run lives below it, in `.flow/runs/<ticket>/`, with one worktree per repository in `ws/`; your checkouts are never written.

## A run's record against a `lean` run

| | `/lean:run` | `/flow:build` |
|---|---|---|
| conducts the order | the session, from the skill's text | the record and a workflow, in code |
| stops for a person | clarify questions and the design gate, before code | the plan and the findings checkpoints, where the flow waits for an answer; the design is settled before, by `/flow:design` |
| the agents' reports | land in the session's context | go to the record through hooks; the session reads only what `next` prints |
| the gate | the project's `AGENTS.md` command, run by the session | `flow.json`'s steps, run by `gate.mts`, which writes each round's result against the content it ran on |
| what holds the rules | the skills' text, which a session keeps | hooks and the record, which refuse |
| what is measured | the `FINDINGS:` comment on the ticket: rounds per checking agent, findings by id | `run-record.mts status`: each node's wall-clock, rounds per node, findings raised, fixed, dismissed and left open, posted on the ticket |

To compare them, build like tickets with each and read the status `flow` posts beside the `FINDINGS:` comment `lean` keeps.

## The scripts

| | |
|---|---|
| `item.mts` | resolves the argument to one ticket and its repositories, and refuses one it cannot use |
| `gate.mts` | `preflight` checks each repository's `flow.json`, and with `--brief` the live roles a ticket names; `round` runs a gate round |
| `live.mts` | `run` runs one live line and records the run against the content it ran on; the only way a line counts |
| `drive.mts` | a drive's command line: `start`, `sync`, `estimate`, `next`, `status`, `signals`, `args`, `ingest`, `design-body`, `decisions-body`, `posted`, `probe`, `replan`, `run`, `approve`, `merge`, `epic-pr`, `merge-epic`, `stop`, `resume`, `end`; the only script that merges, and only through the record's rules |
| `run-record.mts` | the run's record: `start`, `worktrees`, `args`, `approve`, `plan`, `note`, `dismiss`, `decide`, `next`, `still-open`, `notes`, `status`, `diff`, `publish`, `close`, `abandon`; `publish` is the only writer of a run's commits |

The agents — planner, test-author, implementer, gate, reviewer, rules, security, judge, prover, live-checker, verifier, fixer — are dispatched by the `build-nodes` workflow only.
The drive's agents — designer, clarifier, decider, epic-reviewer, verification-auditor, navigator — are dispatched by the `drive-nodes` workflow only, each answering with structured output the drive's `ingest` holds to a contract; a plugin agent runs only `drive.mts next`, `status`, `signals` and `estimate`.

Its tests: `npm --prefix plugins/flow/dev ci && npm --prefix plugins/flow/dev test`.
