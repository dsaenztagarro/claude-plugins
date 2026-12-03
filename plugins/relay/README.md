# relay

A ticket whose design a person signed off, built to one pull request per repository, with a Workflow script conducting the middle of the run in legs and a person's checkpoint between them.

```bash
claude plugin marketplace add dsaenztagarro/claude-plugins
claude plugin install relay@dsaenztagarro
```

| | Does |
|---|---|
| `/relay:design` | settles a ticket's design with you and writes it on the ticket as a `## Design` section — decisions, repositories, acceptance lines — signed off only on your word; for a bug, finds the cause and the failing test first. Changes no code |
| `/relay:build` | builds a signed-off ticket: the plan, the implementation, the gate, the checks and the fix rounds in three workflow legs, then one pull request per repository and the run's status on the ticket. Never merges |

`relay` is the same delivery pipeline as [`sdlc`](../sdlc/README.md), conducted the other way: `sdlc` runs every stage from the session, where each one can be seen and steered, and `relay` hands the stretch from the plan to the last check to a workflow, so the order is code and the agents' reports stay out of the session's context.
The two are installed side by side so the same kind of ticket can be built both ways and compared on what each run records.

It needs Node 22.18 or later, and each repository it builds needs a `relay.json` at its root: the steps that prove a change, and the subsystems they belong to. A session below no `.relay/runs` folder never runs Node.

## How a run goes

```
 /relay:design <ticket>     questions, then "## Design" on the ticket, **Signed off:**
        |
        v
 /relay:build <ticket>
        |
   session   intake -> preflight -> record start -> worktrees
   leg 1     workflow: plan
        |    <-- checkpoint: approve the plan, or a note that replans
   leg 2     workflow: implement -> gate rounds -> checks -> verifier
        |    <-- checkpoint: dismiss a finding, or a note for the fixer
   leg 3     workflow: fix rounds -> prove again
        |
   session   publish: push + one pull request per repository -> close -> status on the ticket
```

A plan the run refuses — a step in a repository the ticket does not touch, code before its tests — stops at the plan checkpoint even on a straight run, and the plan launched after it is handed the refusal and your note.

The checks a change calls for are read from the files the gate round found changed: the reviewer, the rules agent, the Judge and the prover check every change, and the security check runs only when the change touches code or configuration that ships, not tests, docs or styles alone. A repository's tests are the files its `relay.json` subsystems name under `tests`, else the files named and placed like tests.

Every push and pull request goes through `run-record.mts publish`, which refuses until the gate ran on HEAD and every check finished. A gate still red once its fix rounds are spent, or red only by steps red on the base too, publishes its pull request as a draft, with each red step named under Still open. While a run is open below the session, a raw `git push`, `gh pr create` or `gh api` call that opens a pull request is refused, whatever repository it names.

### Live checks

A design may carry `### Live checks` before `### Acceptance`: one bullet per check, with indented `role:`, `environment: isolated | shared`, `access: read | write`, one or more `run:` commands in order, and `expect:` with an exit code and a regular expression over stdout.
A check with no `expect:`, no command that drives it, or no role or access is an open point, never a live check.

When a design has live checks the build leg runs a `live` node beside review, judge and prove: `relay:live-checker` runs each line through `live.mts`, which records its exit codes and output against HEAD.
A line passes only on a recorded run on the current HEAD whose output matches its oracle; an agent's word for it counts for nothing.
A red line is a finding the fix rounds take and recheck by running it again.
A line red by its environment — a role with no target, a missing tool, a failing setup or teardown, a write on a read-only role — goes to no fixer.
A command declared `read` is not sandboxed, so a read-only role should be given read-only credentials.
The commands run only as you approved them: `/relay:build` shows every `run:` command verbatim before the run starts and asks, and the approval is pinned by the digest of the lines in the run's record, never in the ticket.
An edit to the ticket's live checks after the approval stops the run, and a design with live checks and no approval does not launch; the commands run with your whole environment, which is why they are shown.
A red line with no round left, or red by its environment, publishes the pull request as a draft with the line under Still open.

`relay.json` declares what the lines run against, and is read at the run's base:

```json
{
  "live": {
    "roles": { "staging": { "access": "write", "variable": "STAGING_URL" }, "prod": { "access": "read", "variable": "PROD_URL" } },
    "environment": { "setup": "make env-up", "teardown": "make env-down" }
  }
}
```

A role's target is the value of its variable, else its entry under `targets` in `relay.local.json`, an uncommitted file that supplies targets only and is refused if it sets a role's access.
`gate.mts preflight --brief <file>` checks both for the roles a line of the ticket names, and only names any other unresolved role.

## Every way to call it

### Design

```bash
/relay:design #12                 # issue 12 of this checkout's GitHub origin
/relay:design 12                  # the same
/relay:design api#12              # in a workspace: issue 12 of the api sub-folder's origin
/relay:design acme/api#12         # that repository's issue, from anywhere
/relay:design https://github.com/acme/api/issues/12
/relay:design SHOP-41             # a Jira key, when a checkout's AGENTS.md names the project
/relay:design                     # proposes the ticket the current branch names, and asks
```

A Jira key needs `JIRA_BASE_URL`, `JIRA_EMAIL` and `JIRA_API_TOKEN`.
A pull request, an epic or a closed ticket is refused, naming the command that applies: an epic names `/relay:design` for each of its children.

### Build

Every form above, and:

```bash
/relay:build #12                  # stops at the plan and the findings checkpoints
/relay:build #12 --straight       # runs the three legs without stopping
/relay:build #12 --rounds 3       # three fix rounds per node instead of two (0 to 9)
/relay:build #12 --straight --rounds 0   # no fix rounds: findings go under Still open
```

A ticket with no signed-off design is refused before anything starts, naming `/relay:design`.

### Picking a run back up

A session that ended mid-run continues it with the same command: `/relay:build #12` finds the run's record and does what `run-record.mts next 'acme/api#12'` says, ingesting a leg the session never read and launching what is left, without asking any agent that already answered again.

### Where to start a session

As with `sdlc`: in the repository's checkout, or, for a ticket whose `### Repositories` lists several, in the folder that holds their checkouts. The run lives below it, in `.relay/runs/<ticket>/`, with one worktree per repository in `ws/`; your checkouts are never written.

## A run's record against an `sdlc` build

| | `/sdlc:build` | `/relay:build` |
|---|---|---|
| conducts the order | the session, from the skill's text | the record and a workflow, in code |
| stops for a person | clarify questions and the design gate, before code | the plan and the findings checkpoints, between legs; the design is settled before, by `/relay:design` |
| the agents' reports | land in the session's context | go to the record through hooks; the session reads only what `ingest` prints |
| the gate | the project's `AGENTS.md` command, run by the session | `relay.json`'s steps, run by `gate.mts`, which writes each round's result against HEAD |
| what is measured | the findings ledger: rounds per node, findings by id | `run-record.mts status`: each leg's wall-clock, rounds per node, findings raised, refuted, fixed, dismissed and left open, posted on the ticket |

To compare them, build like tickets with each and read the status `relay` posts beside the ledger `sdlc` keeps.

## The scripts

| | |
|---|---|
| `item.mts` | resolves the argument to one ticket and its repositories, and refuses one it cannot use |
| `gate.mts` | `preflight` checks each repository's `relay.json`, and with `--brief` the live roles a ticket names; `round` runs a gate round |
| `live.mts` | `run` runs one live line and records the run against HEAD; the only way a line counts |
| `run-record.mts` | the run's record: `start`, `worktrees`, `cloned`, `args`, `ingest`, `checkpoint`, `plan`, `note`, `dismiss`, `decide`, `next`, `still-open`, `notes`, `status`, `publish`, `close`, `abandon` |

The agents — planner, test-author, implementer, gate, reviewer, rules, security, judge, prover, live-checker, verifier, fixer — are dispatched by the `build-nodes` workflow only.

Its tests: `npm --prefix plugins/relay/dev ci && npm --prefix plugins/relay/dev test`.
