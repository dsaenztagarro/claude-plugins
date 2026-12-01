# Workflow-conducted runs

**Status:** Accepted

How `relay` takes a signed-off ticket to a pull request with a Workflow script as the conductor: what a run records, how it is split into legs, what it trusts from an agent, and what each repository declares for its gate.
What ships, and why `relay` is a plugin of its own beside `sdlc`, is the distribution record.

## Context

A session that conducts a pipeline keeps the order in a prompt, and every agent's report lands in its context, where a compaction can drop the round count or the finding it was fixing.
A Workflow script keeps the order in code and the reports out of the session, but it cannot stop for a person, and it is resumed only in the session that started it.
Its agents are not dispatched through the Agent tool, and its journal's layout is Claude Code's own, undocumented, and would break on any machine whose version moved it.

## Decisions

### A run is a record, and every judgement is read from it

A run's record is one append-only `record.jsonl` in `.relay/runs/<ticket>/`, below the folder the session started in, beside the run's worktrees.
It holds facts only: a launch printed and started, each agent's answer, each seal, each gate round, each checkpoint and note.
Where the run stands — the next leg, a checkpoint due, the open findings, whether a fix moved anything — is derived from those facts each time it is read, by one view that every reader asks; nothing writes a judgement down, so a later fact never leaves one stale.
A record carries its format, and a version of the plugin refuses a pass written in another format rather than guess at it.
Only the plugin's scripts write the record and the gate's results; the hooks refuse an edit of either.

### Three legs, with a person's checkpoint between them

A run is three Workflow launches: the plan; the implementation, the gate's rounds, the checks and the verifier; the fix rounds.
After the first two the session stops for the developer: at the plan checkpoint to approve the plan or note what to change, at the findings checkpoint to dismiss a finding or note what the fixer should know.
`--straight` runs the legs without stopping.
A first plan that ingest refuses opens the plan checkpoint, on a straight run too, since the same launch would be refused again; the plan launched after it is handed the refusal and the developer's note.

The record draws every launch's arguments, with a fresh launch id, and the workflow refuses to start on anything else.
A leg that stopped before it finished is a new launch drawn from the record as it stands, owing only what no agent has answered, and never a Workflow resume: a resume runs only in the session that started the launch, and it replays the cached answers of a launch the record may have refused.

### Hooks record the answers, and ingest decides what counts

Each agent answers with structured output that carries its label and the launch id; a hook writes it to the record as it arrives, and another writes the launch as the session starts it.
Nothing counts until `ingest` has vouched for the launch — the workflow the plugin ships, started with the arguments the record printed — and read its answers back: an answer counts only under its launch, from the agent type its label names, and in the shape the answer contract gives its kind, the same schema the workflow handed the agent.

Ingest trusts an agent for what only it can say: a plan, a finding, a verdict with the line that refutes it, a recheck's answer by id.
What an agent could misreport, the record recomputes: whether content moved from the worktrees' content hash, a gate round's result from the gate's own file, which checks are owed from the code as it stands.

### Each repository declares its gate in `relay.json`

A repository the run changes declares, at its root, the steps that prove a change — install, build, check, test — and its subsystems with their paths, test files and the command that runs only their tests.
The gate runs what is declared, at the change's blast radius, reads the contract at the base so a change cannot edit its own gate, and writes each round's result against the commit it ran on; a step red on the base too is the environment's, and no fixer is sent after it.
A gate that records its result against HEAD is what lets the record refuse a push before the gate ran on it.
The contract is JSON, not YAML: Node parses it with nothing installed, and an install of the plugin carries no package.

### A run's work leaves the machine through the record

`run-record.mts publish` pushes each worktree's branch and opens one pull request per repository, once the gate ran on HEAD and every check before publishing finished.
While a run below the session is open, the hooks refuse a raw push or pull request from the session, whatever it names, and point to `publish`.
A closed or abandoned run guards nothing.

### A run posts its status on the ticket when it closes

The status is what two pipelines are compared on: each leg with its wall-clock, the fix rounds each node took, and the findings raised, refuted, fixed, dismissed and left open.

## Rejected

- **Reading the workflow's journal for the agents' answers.** Its layout is undocumented and moves with Claude Code's version; the hooks see the same answers through documented events.
- **Guarding a raw push by guessing its run from the command's text** — the folder it changes to, a `git -C` path, a branch it names. Every other spelling of the same act gets through.
- **One launch for the whole run.** A workflow cannot stop for a person, so the checkpoints would move into the agents' prompts, where nothing holds them.

## Left open

- **A run driven by an outside engine, fixing an open pull request's red build and review threads, gate extensions a repository owns with their credentials, proof pictures, performance and accessibility checks.** Each reopens when a ticket needs it.
- **Proving a new test red on the base in the gate.** It needs a per-framework way to run one test; reopens when a contract can declare one.

## References

`npm --prefix plugins/relay/dev test` states the record's, the gate's, the workflow's, the hooks' and the skills' rules.
