# Workflow-conducted runs

**Status:** Accepted.
Being built under epic #125: a section that names an open ticket states a position its code does not hold yet, and loses the name when the ticket closes.

How `relay` takes a signed-off ticket to a pull request with a Workflow script as the conductor: what a run records, the one flow every start of the workflow runs, what it trusts from an agent, and what may leave the machine.
What a repository declares for its gate and live checks is the gate record; when a check is worth building is the principles record; what ships, and why `relay` is a plugin of its own beside `sdlc`, is the distribution record.

## Context

A session that conducts a pipeline keeps the order in a prompt, and every agent's report lands in its context, where a compaction can drop the round count or the finding it was fixing.
A Workflow script keeps the order in code and the reports out of the session, but it cannot stop for a person, reads no file, runs no command, and is resumed only in the session that started it.
Its agents are not dispatched through the Agent tool, and its journal's layout is Claude Code's own, undocumented, and would break on any machine whose version moved it.

## Decisions

### A run is a record, and every judgement is read from it

A run's record is one append-only file in `.relay/runs/<ticket>/`, below the folder the session started in, beside the run's worktrees.
It holds facts only: the run's launch and each start of its workflow, each agent's answer, each gate round, each live run, each publish, and each approval, note, dismissal and decision.
Where the run stands — the next step, a checkpoint it waits at, the open findings, whether a fix moved anything — is derived from those facts each time it is read, by one view that every reader asks; nothing writes a judgement down, so a later fact never leaves one stale.
A record carries its format, and a version of the plugin refuses a pass written in another format rather than guess at it, naming the relay version that finishes it; a drive's record is refused the same way, naming the command that opens a new record over it.
Only the plugin's scripts write the record and the gate's results; the hooks refuse an edit of either.

### Every rule of a run has one module, which the flow and the record both ask

When a loop gets another fix round, what is red on the change, which findings block, which checks are needed, when the proof is taken again, where the flow waits for an answer and how the run publishes each live in one module, stated in its header and by its tests.
The flow hands a rule facts and takes its answer, and the record's view asks the flow; neither restates a rule, and a test on the source refuses any other file that decides it.
Two copies of a rule drift: the record then names a step the workflow would not ask, or the workflow stops a run the record still means to fix.

A round that moved the worktrees gives the gate new code, whichever loop's round it was, so it ends a gate loop's "changed nothing".
A round that changed nothing showed no progress, whether or not a recheck answered; a round no recheck answered has otherwise not shown it fixed none.

### One flow, run from the top over the answers a run holds

_Built by #127._

A run's order is written once, in the workflow's flow: the plan, the tests, the implementation, the gate's round and its fix rounds, the checks, then the fix rounds with their rechecks and the proof taken again.
A run's progress is the set of its step labels that have an answer that stands: from the agent type its label names, in the shape the answer contract gives its kind, for a gate step naming a round the record holds, and, for a proof, on a content a round ran on.
Every start of the workflow is handed the answers the run holds and runs the flow from its first stage: a step that has an answer starts no agent, and a step that answers nothing ends the start, since every later step reads its answer.

The record describes no order of its own.
To say what comes next, which findings stand and how many rounds each loop spent, it runs the same flow, from the source the bundle is built from, over the same answers with a driver that starts no agent.
What an agent could misreport is taken from the record instead of the agent: a gate round's result is the gate's own file, and a live line's state is its recorded runs, which count only on the content the gate last ran on before the step.
The gate's word on a content is the latest round the record holds on it, whoever ran it and wherever the flow stands, so a round the session runs settles what it ran on; no reader takes a round by its place among the answers.
Whether the content moved across a fix is read from the content of the rounds the flow took, never from a round's own flag.
The workflow reads no file, so a step whose result the record reads from a file ends the start, and the next start reads that result from the record: a start never acts on an agent's word where the record reads a file.

A place the run waits for a person is an input the flow reads, not a state: the plan checkpoint after a plan, unless the start is straight, and the findings checkpoint once the checks answered and a fix round is due.
The record reads where a run waits as a start that stops for a person would, whatever the last start was, and every command that answers or starts asks that one reading.
The flow ends there while the record holds no answer of the person's: an approval or a note at the plan, an approval at the findings after any dismissals, decisions and notes.
A checkpoint the run already went past, which the record shows by holding an answer recorded after it, is none.
A drive's run never waits for a person: it waits at the findings while a question a check raised is open, and the decider's answer, which only the drive records, is the same input.
A plan is never refused: it is a text, and the rules a plan of steps could break — a step outside the run's repositories, code landing before its tests — have no steps left to hold, while its shape is held by its schema.
A person's run does not stop for a question alone: it publishes with each open question under Still open.

A run has one launch id, drawn by its first start with what that start fixes: the run's checking nodes and its fix rounds.
Whether a start stops for a person is each start's to say.
A start is held to nothing but the launch id: the hooks record each answer under it as it arrives, and the record reads the answers in the order it holds them, whatever arguments the session gave the workflow.
A stopped workflow is started again with what the record prints then, in the same session or another, and never resumed by its run id.
A start is handed only what the flow reads; the answers stay inline until a start passes 64 KB.

The drive's workflow takes the same form on the same drivers: one flow over the drive's agents, each stage asking only what the drive hands it.

Records of real runs, with every secret and machine path removed, are kept with the tests and replayed: what each derives — its nodes, findings, rounds, next step, status and description — is held to a pinned copy that changes only through the tests' update step.

### A run has one test-author and one implementer, and a finding goes to its fix as its check reported it

_Built by #127._

The planner plans every run and answers a summary and the plan's text, which the record writes to the file the writing agents read.
A run then has exactly one test-author, then one implementer, each working across every worktree of the run; the plan is a text they read, not a list of steps the workflow dispatches.
A split per repository and module bought nothing: on a sibling pipeline's largest recorded run, one test-author and eight implementers spent 313 requests and 39.7M cache-read tokens, no step compiled on its own, steps edited each other's files, and the first fix round repaired the seams between them.
The test-author stays apart from the implementer: the tests are what proves a run's acceptance, and tests written beside the code are biased by it.

A blocking finding goes to the fix rounds as its check reported it.
A check that finds a problem no fix can answer without changing a decision of the design says so on the finding, with its question; no fix round takes it, and it waits for a person, or under a drive for the decider.
The verifier answers only after a fix round, whether each open finding of the review and the judge is fixed, from the code as it stands; a proof and a live line are answered again by their own agent, since only taking them again shows them fixed.
A verifier asked about every finding before its fix gave 34 verdicts and refuted none across that pipeline's six recorded runs, at one serial agent per run; it reopens when a run's record shows a fix round spent on a finding the code refutes.

A checking agent answers one of three ways: that the check ran, with what it found; that it was not needed, with why; or that it did not run, with why.
One rule decides whether a check's answer stands: a first miss — a check that did not run, or a not-needed the gate round's triage contradicts — is no answer, so the next start asks the check again; a second finishes its node as not run, and the run publishes as a draft with it under Still open.

### An answer's shape is declared once, and its readers' type is derived from it

_Built by #127._

Each kind of answer is declared once, as the JSON schema its agent answers in, and the type its readers use is derived from that schema at the type level, adding nothing at run time.
A field, an enum value or whether a field is required is changed in the schema alone, and a reader that no longer fits fails the type check; the record still holds each answer to its schema when it reads it, since an agent's output is data.
What a schema can state, it states, so the structured output refuses an answer to the agent that gave it, which can then correct it: a recheck names only the findings it was handed, a sentence a person reads has its length, and the notes have their cap.
A schema holds no union, which the API refuses at the top level of a tool's input.
A schema built at run time narrows one declared once — the label and launch an answer echoes, pinned to the step's, and a recheck's findings, named by the ids it was handed — so its answer keeps the type derived from the declared schema, and no type is written by hand.

### Whoever answers at a checkpoint is recorded, and a decision makes a question fixable

An approval, a note, a dismissal and a decision carry who gave it: `developer` from the command line, which cannot name anyone else, or `relay:decider` from a drive alone.
A drive's run takes no answer from the command line at all, the approval of its live lines included: nobody is present in an unattended drive, so `developer` would record a word nobody gave.
A decision turns a question into a finding the fix rounds take, and hands the decision to the fixer.
The round cap does not move for it: a decided question with no fix round left stays under Still open, where the drive's merge rule refuses its ticket, since a decision that bought a round would be a second place deciding whether a loop gets one.
A question whose decision is to leave it as it is is dismissed instead, which clears it.

### A run proves content against a recorded base, and a commit belongs to publish

A change is its content: a worktree's content id is the tree git gives its files as they stand, committed or not, taken without touching the worktree's own index, and one module alone takes it.
Every record of a proof names the content it ran on — a gate round, a live line's run, a check's answer — and one rule answers whether such a record holds for a content; a record that names no content holds for none.
A gate round on the content a green round before it ran on runs nothing again; a red one runs again, since its environment may have been mended.

The base is recorded once, when the worktree is cut: the commit it stands on, its origin's fetch and push URLs as git expands them, and its hooks path.
No reader asks git for the base again, and every reader of the change reads from that base to a content, tree to tree, so the base a run is measured from never moves, whatever an agent merges into the worktree.
A pull request opens against the base branch its run recorded, the repository's default branch when none is, so what the gate and the checks approve is what the pull request carries.
A file a gate step writes and the repository does not ignore moves the content under the round: the round records the content it leaves, and carries a problem naming each such file and the remedy, to ignore it or make it part of the change.

The agents are told nothing about commits, and a plugin agent's git is refused only a push and a write to the stash.
Publish is the only writer of a commit.
A run in which no repository holds a change is refused before any commit.
It refuses while the gate has not proved the worktrees' content as it stands, then writes exactly one commit per repository of that content over the recorded base, with the pull request's Conventional Commit title as its message, under the recorded hooks path, in the agents' worktree, where the repository's hooks find what they need and its own settings, signing included, apply.
Whatever git state an agent left there it sets aside without touching a file, and it checks the files are the proven content before the commit and the commit's tree after it; a commit the hooks refuse, or one whose files they change, stops it with nothing pushed and the work left in the worktree.
It records each commit it writes before it pushes it, and that fact alone says whether a commit is publish's.
It pushes only to an origin that still fetches and pushes where the cut recorded, and only while origin's branch is absent or at a commit publish wrote, which it replaces under a lease; a branch at any other commit is someone else's and is refused.
A publish cut short — a push refused, a pull request that failed to open — continues from its facts on the next.
It renders each pull request's description from the record, and a later publish replaces an open pull request's description and sets its draft state either way: the session supplies a summary, the one part the record cannot know, and nothing else.
The description names the ticket and the run's other pull requests; the ticket's previous and next pull requests are not in it, since the record holds neither, and the ticket's own Sequence carries them.
Every refusal of publish and of the cut states a remedy a test runs as written, or says the session cannot act and names who does.

### What a ticket publishes is one fact, naming every repository

_Built by #133._

Each publish records one fact naming every repository of the run: published at a commit, unchanged, or withdrawn.
A publish that cannot bring every repository to its state records none as done, a run whose latest such fact is incomplete does not close, and a drive merges a ticket's pull requests only from one fact that names them all, so a ticket's repositories publish and merge together or not at all.
A repository whose content is back at its base after it was published is withdrawn: publish closes its pull request and removes its branch.
A gate red with a fix round left for it holds the push; one red once its rounds are spent, or red only by steps red on the base too, publishes as a draft, each red step named under Still open.

### A run's worktrees are cut by one seam, and a replaced one is recorded by its content

A run's start records each repository's source, and the cut fetches it, reads the default branch from the remote and cuts the worktree on the pass's branch; the build skill spells no worktree command.
One module owns each kind of IO — the worktrees, the forge's pull requests, the push of a branch — and a source test refuses any other file that spells them.

_Built by #133:_ a worktree a cut replaces is recorded by its content id, and nothing else is kept of it: taking the id writes its tree into the repository's object store, and the cut prints the one command that restores it.
No cut is refused for what an earlier pass left, and relay keeps nothing under a ref of its own.
The restore window is git's: a tree no ref names is pruned once its grace period has passed, two weeks by default.

### What an agent's shell may run is derived from what its repository declares

_Built by #130._

An agent that writes code — the planner, the test-author, the implementer and the fixer — runs in its shell only a program a declared step of its repository's `relay.json` starts with, read at the base; git, less a push and a write to the stash; and the relay scripts it is told to run.
A command of several segments is held segment by segment, and a pipe into a text filter passes.
It reads with its own tools and writes with its own edits.
The rule is derived from the declaration, so it covers today's way of merging, opening a pull request or reaching an API and the next one, with no list of them; a contract the change edits does not widen it.
Every plugin agent is refused a push, a write to the stash, every command that records a person's word, and a write to the record or the gate's results.
It is no sandbox: it holds agents to their own tools, which is what goes wrong, and what only a sandbox stops is left open below.

### The session's own shell is held while a run or a drive is open

While a run or a drive below the session is open, the hooks refuse the session a raw push or pull request, whatever it names, and every way to merge a pull request or mark one ready, and point to publish and to the drive's merge: a person merges what a person's run published.
They refuse it a write to a record or the gate's results and an import of the modules that write them, since a single shell line could otherwise append a fact only a script may.
The guard reads a command's text, so a command run through another shell, built at run time, written to a script then run, or sent to the forge's API by another tool stays open; the boundary that holds an unattended merge is the forge's branch protection, which the drive never bypasses.
The hooks start below any folder holding `.relay`, so a drive with no run yet is guarded too, and a session below none starts no process for them.
A closed or abandoned run guards nothing.

### A run posts its status on the ticket when it closes

The status is what two pipelines are compared on: each node with its wall-clock, the fix rounds each node took, and the findings raised, fixed, dismissed and left open.

### A drive's work merges through the record

A drive builds a roadmap one ticket at a time, each in a run of its own, and its record (`.relay/drives/<roadmap>/record.jsonl`, in a format of its own) holds facts only: what the tracker showed, each epic branch made, each run started, each merge, each epic pull request and live run, each stop.
One view reads it: the queue in the tracker's sub-issue order, a ticket ready when it is open and every blocker is closed or merged in this drive, and each ticket's state.
A run's outcome is read through the run's own view, never by folding its events, and `next` names the one action that is due, so a session that died resumes from it.
Readiness, both merges and stopping are one rule each, in `rules/queue.mts`, `rules/merge.mts` and `rules/stop.mts`, and a source test refuses any other file that decides them.

The drive owns one bare clone per repository and cuts each ticket's worktree from it, so the person's checkouts are never written; `run-record.mts worktrees` cuts from the base branch the run recorded, which is the epic's branch, made lazily from the default branch.
A ticket joins its epic branch by a fast-forward push of the commit publish wrote, only when the run is closed, published and not a draft, the gate's latest round and every live line are green on the content that commit holds, no blocking finding is open, and the epic branch's tip is the commit the run was cut from.
Every repository's conditions are checked before any push; a tip that already is the published commit counts as merged there, so a retry finishes a merge a crash cut short, and a tip anywhere else is an order conflict that blocks the ticket and stops the drive, never a rebuild on a guess.
The ticket's worktree is removed once it has merged.
The push goes through the git seam as a plain push of a given commit: no upstream, never forced, so a branch that moved is refused by the remote.

An outcome is `failed` for an abandoned run, a draft red on its change, or a run closed with a blocking finding open; `unverified` for a draft no change of its own caused; `blocked` for a ticket a rule refused.
`failed` and `unverified` count toward `--max-failures` and `blocked` does not, a merge resets the count, and the drive goes on to the next epic only when the current one has no ticket that is not merged and no live line red on its head: verified over more.

An epic merges into the default branch through one pull request per repository, only with `--merge-epics`, with every ticket merged, each ticket's live lines run again on the epic head by the drive itself in a detached worktree (each as its run approved it, its `relay.json` read at its own run's base, its targets from the roles' variables alone), the reviewer's approval of that head, and the forge reporting the pull request clean with its required checks green.
The merge is a merge commit pinned to the approved head with `--match-head-commit`, never `--admin`, `--auto`, `--squash` or `--rebase`, and its state is read back: a pull request the forge left unmerged (queued, auto-merge enabled, merge commits not allowed) stops the drive at the epic boundary for a person.
A merge commit keeps each ticket's published commit, whose content the gate proved, on the default branch; a squash or a rebase would write commits no gate ran on.
A drive's live approval is pinned from what the drive posted, never from the session: `drive.mts approve` appends it to the run's record after the brief is written, and a ticket whose design has live lines nobody posted is blocked.
A ticket's run under a drive therefore takes its steps in one order, `worktrees`, the brief, then `approve`, and a launch the run refuses for want of an approval names `drive.mts approve`, never `run-record.mts approve-live`, which a drive's run refuses.

While a drive is open, stopped or not, the guard refuses the session's raw push and pull request, a merge in any spelling, `gh pr ready` and the GraphQL merge, auto-merge and ready mutations, naming `drive.mts merge` and `merge-epic`; a drive guards until its `ended` fact.
The drive's record and result files are script-owned like a run's, and a plugin agent runs only `drive.mts`'s read-only `next`, `status`, `signals` and `estimate`, every other verb being refused, so a verb added later is refused by default.

### A drive designs and decides what a ticket leaves open, autonomously

A ticket with no signed-off design is designed by `relay:designer`, which follows the design skill's procedure and answers with structured output instead of asking; what only a decision settles it returns as an open point.
`drive.mts design-body` renders the design block with `**Autonomous:** relay:drive <roadmap>, <date>` where a person's `**Signed off:**` would stand, so an autonomous design is never read as signed off.
`relay:clarifier` merges the raw points (a design's open points, a plan the record refused, a question a check asked) and attaches every ticket each affects; each point carries the `path:line` of the code it touches and a theme, the file name of one of the adopter's decision records or `none`, so that a later look across the epic can count them.
`relay:decider` decides each point with a rationale and sources, researching the code, the records and the web, and `relay:epic-reviewer` reviews an epic's diff against every ticket's design.
Agents that write and agents that judge run on different models.

`rules/decision.mts` alone decides that a decision stands: with a rationale and at least one source, a `path:line`, a decision-record path or an `https://` URL.
Anything less is refused, and a refused point blocks only the tickets it names; the drive goes on with every independent one.
A ticket named by a point not yet decided is `deferred-on-decision`, and one with no design waits as `designing`.

The `drive-nodes` workflow runs these agents over what `drive.mts args` draws for the agents the drive is at and records with a launch id.
The hooks record the workflow's start and each answer in the drive's record by that id, as a run's are, and `drive.mts ingest` takes an answer only from the agent type its label names, in the shape the drive contract gives it, and only for what the launch was handed.
The decider's answers reach a run's checkpoint through that ingest alone, as `note`, `dismiss` or `decide` with `by: relay:decider`; the command line takes no `--by` and refuses a drive's run, and a source test refuses any other module naming the decider's word.

The drive never writes to the tracker itself, since the Tracker port is read-only and a Jira write goes through an MCP server a script cannot call.
`design-body` and `decisions-body` print each write, the session makes it, and `posted` records it.
The bodies a drive prints, those of a re-plan too, are files in the drive's `bodies` folder, which the guard does not hold to the scripts: the session passes one to the tracker with `--body-file`, and a body edited there is caught at `posted`, which reads the tracker back.
The `results` folder stays script-owned, and no `--body-file` argument is stripped from a command before the guard reads it.
`posted` takes the digest of the live lines from the designer's ingested answer, never from a body the session passes, and is refused when the ticket read back from the tracker parses to other live lines.
A ticket whose live lines differ from that digest later runs none of them and becomes a refused point, while any other edit of the body passes, since the drive writes its own outcome lines there.

While a run or a drive below the session is open, the session's own shell is refused what a plugin agent's is: a write to a record or to the gate's or the drive's results, and an import of `scripts/run/`.
A single shell line could otherwise append a fact only a script may, `posted` or a hook-style answer as the decider's, and an unattended drive's threat is the session itself steered by ticket text.
The scripts' own verbs and the readers, `jq` among them, pass, and with nothing open the session's shell is untouched.
The guard reads text, so a script written then run, a path built from a variable, `eval` or an alias still pass; the boundary that holds an unattended `--merge-epics` is the forge's branch protection, which `merge-epic` never bypasses.
Signing each fact was rejected, since the session can read any key the scripts can.

### A drive builds only from text whose writers may write

A ticket's text steers the designer that writes and approves the live commands a drive then runs with a person's whole environment, so the drive designs and builds only a ticket whose author, and every editor of its body over the whole edit history, may write: `admin` or `write` on the repository its issue lives in and on every repository its `## Repositories` section lists on GitHub, Edit Issues on the issue on Jira.
The home repository is always judged beside the listed ones, because an issue's text gains authority where it is filed, and anyone can open an issue on a public repository; judging only the listed repositories would let an outsider who administers their own repository pass by listing only it.
Refusing listed repositories outside the roadmap's owner was rejected: it would refuse a legitimate cross-owner ticket.
The same holds for its epic's body (the roadmap's, when the roadmap is the epic), and an epic that fails refuses each of its tickets; any other ticket is a refused point that blocks only that ticket.
`rules/intake.mts` alone decides, and computes which repositories are judged (`judgedRepos`), and a source test refuses any other file that does.
An actor the rule cannot judge (a deleted user, a missing editor, a bot or app, a changelog entry with no author) refuses its ticket, and a read the tracker refuses (401, 403, a missing permission) stops the drive with the tracker's reason, since a drive that guessed at what it could not read would build from whoever it could not name.

The facts come through two Tracker reads, `actors` and `mayWrite`, which sit in both plugins' adapters and are tested in `sdlc`'s suite so the copies stay identical: GitHub reads the issue's author and its `userContentEdits` page by page, and each repository's collaborator permission; Jira reads the creator, the changelog's `description` entries and the users who hold Edit Issues on the issue.
`sync` reads and records the verdict for every open ticket and every epic, and every later read of a body the drive hands an agent or builds from goes through one function, `liveBody`, which reads the body and its writers again and asks the rule again, so an edit made after `sync` is judged at the next read.
Its limits are stated rather than closed: a Jira editor is judged by Edit Issues on the issue, not by write on the repositories, since Jira holds no such fact, and a Jira drive needs Administer Projects to read it; comments are never read, and the drive agents are told to read none; the history is the tracker's own, so an edit its author removed from it is not seen; and a drive runs with a person's token, never an app's, whose edits the rule would refuse.

The resolver has two drive forms.
`item.mts resolve --for drive` takes a roadmap or an epic, which a build refuses, and `--for build --drive <roadmap>` accepts an autonomous design only while that drive is open and building that ticket.
A plain `/relay:build` refuses it, naming the drive, even with a `**Signed off:**` line beside the `**Autonomous:**` line: `**Autonomous:**` wins until a person replaces it with `**Signed off:**`, so a person's word is never inferred from a line that sits next to the drive's.
The decisions ticket is named by a `Decisions: <id>` line in the roadmap's body and is never a child of the roadmap or an epic, which `sync` stops the drive on; the navigator is handed the decisions as `drive-render.mts` renders them from the record, never the tracker's body.

### A drive audits an epic's live lines before it builds, and navigates it while it does

No ticket of an epic builds until the epic's live lines are autonomous, and the drive decides that, not an agent.
After it has designed every ticket and settled their points, the drive probes each live line itself (`drive.mts probe`, which runs `live.mts probe` over the line) and records each result as a `probed` fact: `relay.json` is read through git from the drive's bare clone at the epic branch's tip, or `origin/<default>` before the branch exists, and targets come from the roles' variables alone, never from a committed `relay.local.json`.
`relay:verification-auditor` then judges every line beside its recorded probe and maps every line of the epic's done-when to the live lines that prove it; it has no shell and reports no probe result, and an answer that carries one is read for its judgement alone.
`rules/verifiable.mts` alone decides: a line is autonomous only when its structure is complete (a step with no command or oracle is manual), the drive's probe is green and the auditor judged it so; a done-when line mapped to no ticket's live line fails the same way.

A failing line is a raw point like any other, and its decision must be a re-plan: an autonomous equivalent as a new ticket, an enabling ticket placed first, or a redesign of a ticket the drive designed.
The re-plan must touch the line's ticket (amend or supersede it) or create a ticket that blocks it; a plan that does neither is refused, as is a decision without a re-plan, which blocks the ticket the line belongs to and stops the drive at that epic.
A line stays failing until its digest changes or its ticket is superseded: an unrelated ticket never adapts it.
An enabling ticket holds the failure off only while it is unbuilt, and once it is built the line is probed and audited again before its ticket builds; a step that states no command or oracle is never held off by one.
A manual step in a ticket a person signed off therefore always stops the drive: nothing may edit it, and the person who wrote it is the one to change it.

`relay:navigator`, fresh on every dispatch, looks across the epic with the plan, the remaining designs, the decisions ticket, each repository's epic branch head and `drive.mts signals`, and answers `continue`, `amend`, `insert` or `redirect` with its evidence; an answer with no evidence is `continue`.
`rules/navigate.mts` decides when it runs: after a merge only when a count crossed its threshold since it last ran (a file in findings from three tickets, a theme decided twice), once when merged tickets first reach half of the epic's, and before the epic merges, after `epic-pr` has run the live lines on the head and before the review, with or without `--merge-epics`.
Signals are derived from the records when read and never stored: each run's fix rounds, findings per file and red live lines, every decision point by the paths and theme it carries, and every refused plan, each with the tickets it touches.
The auditor and the navigator are stages of the `drive-nodes` workflow, drawn by `drive.mts args` and taken by `ingest` like the others.

A re-plan is a decision applied through the tracker: `drive.mts replan` prints each write (a ticket to create with its parent and blockers, a ticket to close as superseded with the comment linking its replacement, a description to replace), the session makes it, and `posted <write>` records it only after reading the tracker back.
`rules/replan.mts` refuses a plan that names a repository no ticket of the roadmap touches, amends a ticket's repositories, gives a title a shell would expand, edits, supersedes or closes a ticket whose design carries `**Signed off:**`, that touches a merged ticket, or that writes a sign-off; a navigator's refused plan is a refused point that blocks nothing.
A ticket the drive closed as superseded is `superseded`, never `done`: the epic merge skips it, and neither the done-when mapping nor the midpoint counts it.
Once a write is read back the drive reads the tracker again, and the audit runs again before another ticket builds.
Whether a review covers an epic's heads is `rules/merge.mts`' to answer, and `nextStep` asks it; a source test refuses any other file comparing heads.
Every verb added here that writes (`probe`, `replan`) and the write form of `posted` are refused to plugin agents by the allowlist of read-only verbs.
A decision to let a manual step through as accepted, or to run the navigator after every merge, was rejected: the first makes the autonomy check a label, the second spends an agent per ticket for a pattern that crosses a threshold once.

## Rejected

- **An agent's merge, or a squash or rebase merge.** The commit that lands would not be the one the gate ran on.
- **Reading the workflow's journal for the agents' answers.** Its layout is undocumented and moves with Claude Code's version; the hooks see the same answers through documented events.
- **Guarding a raw push by guessing its run from the command's text.** Every other spelling of the same act gets through.
- **One workflow start that waits for a person.** A workflow cannot stop for a person, so the checkpoints would move into the agents' prompts, where nothing holds them.
- **Legs, each a launch drawn between two checkpoints, with a rule for what remains of each.** The order was written three times, and every place the three could disagree stopped a run that did nothing wrong.
- **A description of what remains of a launch kept beside the workflow, or a rule in the record that names the next step.** Each is a second copy of the flow's order.
- **The workflow reporting where it ended.** A launch that dies reports nothing.
- **A start that acts on an agent's word where the record reads a file.** The start and the record then take different paths, and a run can never finish.
- **Vouching for a launch by the script's identity and the arguments the record printed.** It refused honest launches, and the launch id alone ties an answer to its run.
- **A Stop hook holding the session's turn while a launch is unread.** Nothing is unread once the record reads the answers whenever it is asked.
- **A seal that commits what the agents left before each round, or a commit per step told to the agents.** A run's correctness then depended on how an agent used git.
- **Publish's commit made in a scratch worktree of the base.** It holds only tracked files, so a hook that needs anything else could never pass.
- **A pull request body written by the session.** It could state what the record does not hold.
- **Implement split per repository and module, each step its own agent.** The split cost more and its steps did not compile on their own.
- **One build agent that writes the tests and then the code.** Tests written beside the code are biased by it.
- **A design that declares small scale to skip the planner.** It brings back a plan written by code under a size bound that cannot be checked before the code is read.
- **A verifier asked about every finding before its fix.** It refuted none of 34 findings in the runs that measured it.
- **Deriving the answers' types with a schema library.** A dependency the workflow's sources import, for what a few lines of types give.
- **Keeping a replaced worktree's content under a ref.** It needed a rule for what counts as work, a refusal and a flag to pass it, and the rule refused clean worktrees. Reopens when a run loses work a ref would have held.
- **Leaving a withdrawn pull request open for a person.** The drive would then need a rule for a pull request it must not merge.
- **Lists of the spellings an agent's shell is refused.** Each next spelling was a change to the guard; a rule derived from what is declared covers them all.
- **Restricting the arguments of git or of a declared program.** It guards against misuse no run has shown.
- **An allowlist for the session's shell.** It is a person's own shell.

## Left open

- **Two starts of one run at once.** Nothing refuses a second start while one runs, so two agents can edit one worktree; the hooks see a start's end only after the session's next start in that turn, so a refusal keyed to it would refuse an honest one. Reopens when a hook marks a workflow's end as it happens.
- **Handing a start its answers in a file.** The workflow reads no file. Reopens when a start passes 64 KB and the Workflow runtime can read a file the record names.
- **A run driven by an outside engine, fixing an open pull request's red build and review threads, proof pictures, performance and accessibility checks.** Each reopens when a ticket needs it.
- **A mainline an agent merges into a worktree.** Its files are content like any other, which the gate runs and publish's one commit carries. Reopens when a run shows an agent doing it.
- **What only a sandbox around the agents would stop.** An agent can still change its checkout's origin or hooks, edit a hooks folder that lives in the repository, or write outside its worktree; publish refuses a changed origin and runs the hooks recorded at the cut, but the hooks' own files and anything outside the worktrees are not held. Reopens when a run loses work or publishes what no gate proved.
- **Evidence that a check read what it says it read,** from its own transcript. Reopens when a run shows a check that claimed to read what it did not.

## References

`npm --prefix plugins/relay/dev test` states the run's rules, and the record's, the workflow's, the hooks' and the skills'.
