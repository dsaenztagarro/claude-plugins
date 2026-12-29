# The gate and live checks

**Status:** Accepted.
Being built under epic #125: a section that names an open ticket states a position its code does not hold yet, and loses the name when the ticket closes.

What a repository declares to `relay`, how a run proves a change against it, and how a design's live checks run.
How the run around them works is the workflow-runs record.

## Context

An agent's word that a change works is only as good as the agent.
A gate that runs what the repository itself declares, records the result against the content it ran on, and is read by publish, makes "the change works" a fact the record holds rather than a claim.

## Decisions

### A repository states itself in one file, `relay.json`, read at the base

A repository the run changes declares, at its root, the steps that prove a change — install, build, check, test — its subsystems with their paths, test files and the command that runs only their tests, and the roles its live checks run as.
It is the only file `relay` reads from a repository.
The gate reads it at the run's recorded base, so a change cannot edit its own gate.
It is JSON: Node parses it with nothing installed, and an install of the plugin carries no package.
Machine facts, such as where a live role's target is, come from environment variables the file names; behaviour the agents follow stays in the repository's `AGENTS.md` and its path-scoped rules.

_Built by #128:_ a live role's target comes only from the variable the role declares, for a person's run as for a drive's, and no second, uncommitted file supplies one.

### The gate runs what is declared, at the change's blast radius

A round runs the declared steps, `check` at the subsystems the change touches and the whole suite where none is declared, and records each step's result against the content it ran on.
A gate that records its result against the content is what lets publish refuse content the gate never ran on.
A step red on the base too is the environment's, and no fixer is sent after it.
A round also records the files the change touches and which of them are tests, and the checks a change calls for are read from that: the security check is not needed for a change to tests, docs or styles alone.

_Built by #128:_ a gate round is run by the session between two starts of the workflow, never by an agent.
The flow ends at a step that has no round on the worktrees' content, the session runs the round, and the next start is handed its result and its triage from the round's file.
A step the record reads from a file ends the start in any case, so running it in the session costs no start and spares an agent.

### A change's new tests are proven red on the base

_Built by #128._

In a worktree of the recorded base, the gate puts the change's test files over the base's code and runs the same declared check: with every other file at the base, a check at the blast radius runs only what the change's tests reach.
A check that is green there is a problem of the round, naming the change's test files, and the run does not publish as ready.
Red is the declared check's exit code; the round reads no test report.
The proof runs after verify, only when verify is green, and is not taken again while its inputs, the base and the change's test files, are unchanged.
The same worktree of the base answers whether a red step is red on the base too.

### A live check runs inside the run, against declared targets

A design may list live checks — commands run against a target, each with an exit code and a pattern over stdout — and an unattended run is only worth trusting if every one has run, on the content it publishes, before anything merges.
The record takes the parsed lines from the brief once, before the first start; a check with no oracle, command, role or access is an open point, never a line.
One seam runs a line: it records exit codes and output against the content it ran on, and a line passes only on a recorded run on the content the gate last ran on whose output matches its oracle.
A file a live command writes and the repository does not ignore moves the content, as a gate step's does.
A red line is a finding the fix rounds take and recheck by running it again: publish holds while one is red with rounds left, and publishes as a draft with it under Still open once they are spent.
A line red by its environment — setup or teardown failing, a role with no target, a missing tool, a refused write — goes to no fixer, and publishes as a draft with it under Still open.
An interactive check counts only when a command drives it through that seam with its output recorded.

_Built by #128:_ the lines run in the session between two starts, as a gate round does, never by an agent.

A line's commands run only as the approver read them: the approval is pinned in the record by the digest of the parsed lines, and a start takes the lines from the brief only when their digest equals it.
A write line on a read-only role is refused before anything runs, and a command declared `read` is not sandboxed, so a read-only role should be given read-only credentials.
Preflight checks each role a line of the ticket names, and fails only for those.

## Rejected

- **A YAML project file.** It needs a parser an install would carry.
- **The commands in a section of `AGENTS.md`, or detected from a package manifest.** Prose is not a contract a gate reads at the base, and a detected command is a guess in the reader for a value the repository can write.
- **A second, uncommitted file for live targets.** It is a second way to say what the role's variable says, with a rule of its own.
- **A gate agent that runs the round and relays its result.** The start ends on its answer anyway, since the record reads the round's file, so the agent buys nothing.
- **A build agent running the declared check before it answers.** In the runs that measured it, it would have avoided one red first round in four.
- **The proof beside verify, at the same time.** It needs a rule for what a machine can run at once, for a saving nobody has timed.
- **A list of tests the contract declares for the proof.** The files the change's tests are, the round already records.
- **A digest of the live lines written in the ticket.** Anyone who edits the body can recompute it.

## Left open

- **Reading a test report a step declares,** so that only an assertion that fails counts on the base and the round names the test: a new test red on the base because it does not compile, or cannot import what the change adds, proves nothing. Reopens on the first run whose new test was red on the base for a reason other than its assertion.
- **Gate extensions a repository owns, with credentials of their own.** Reopens when a declared step needs a secret.
- **An install cache shared between a run's worktrees.** Reopens for a repository whose install is slow enough to time.

## References

`npm --prefix plugins/relay/dev test` states the gate's and the live checks' rules.
