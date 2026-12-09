# Workflow-conducted runs

**Status:** Accepted

How `relay` takes a signed-off ticket to a pull request with a Workflow script as the conductor: what a run records, the one flow every start of the workflow runs, what it trusts from an agent, and what each repository declares for its gate.
What ships, and why `relay` is a plugin of its own beside `sdlc`, is the distribution record.

## Context

A session that conducts a pipeline keeps the order in a prompt, and every agent's report lands in its context, where a compaction can drop the round count or the finding it was fixing.
A Workflow script keeps the order in code and the reports out of the session, but it cannot stop for a person, and it is resumed only in the session that started it.
Its agents are not dispatched through the Agent tool, and its journal's layout is Claude Code's own, undocumented, and would break on any machine whose version moved it.

## Decisions

### A run is a record, and every judgement is read from it

A run's record is one append-only `record.jsonl` in `.relay/runs/<ticket>/`, below the folder the session started in, beside the run's worktrees.
It holds facts only: the run's launch and each start of its workflow, each agent's answer, each gate round, each live run, and each approval, note, dismissal and decision.
Where the run stands — the next step, a checkpoint it waits at, the open findings, whether a fix moved anything — is derived from those facts each time it is read, by one view that every reader asks; nothing writes a judgement down, so a later fact never leaves one stale.
A record carries its format, and a version of the plugin refuses a pass written in another format rather than guess at it, naming the relay version that finishes it. A drive's record is refused the same way, naming its `start`, which opens a new record over it as a run's start opens a new pass.
Format 2 adds what a drive needs of a start — the drive it belongs to, the repositories' sources and the base branch each pull request opens against — and who answered at a checkpoint.
Format 3 names content in place of commits: each gate round, live run and check's answer records the content it ran on, a cut records its origin and hooks, and a publish records each commit it writes before pushing it.
Format 4 holds one launch per pass and the answers under it, with each label naming its step in the one flow, and no fact an ingest derived from them.
Only the plugin's scripts write the record and the gate's results; the hooks refuse an edit of either.

### Every rule of a run has one module, which the record and the workflow both ask

When a loop gets another fix round, what is red on the change, which findings block, which checks are needed, when the proof is taken again, where the flow waits for an answer and how the run publishes each live in one module of `scripts/run/rules/`, stated in its header and by its tests.
The flow hands a rule facts and takes its answer, and the record's view asks the flow; neither restates a rule, and a test on the source refuses any other file that decides it.
Two copies of a rule drift: the record then names a step the workflow would not ask, or the workflow stops a run the record still means to fix.

A round that moved the worktrees gives the gate new code, whichever loop's round it was, so it ends a gate loop's "changed nothing".
A round that changed nothing showed no progress, whether or not a recheck answered; a round no recheck answered has otherwise not shown it fixed none.

### A run proves content against a recorded base, and a commit belongs to publish

A change is its content: a worktree's content id is the tree git gives its files as they stand, committed or not, taken over a copy of the worktree's index so its own is never touched, and `run/content.mts` alone spells the git commands that take it.
Every record of a proof names the content it ran on — a gate round, a live line's run, a check's answer, taken by the hook as the answer arrives — and whether such a record holds for a content is answered by one function, `holds` in `rules/proof.mts`, for a gate round taken again, a round that moved, the proof and a live line alike; a record that names no content holds for none.
A gate round on the content a green round before it ran on runs nothing again: it is that round's result, which moved nothing. A red one runs again, since its environment may have been mended.
A proof stands only on a content the gate has a word on, a round the record holds having run on it, and the flow takes it again once a round moved the content since.
A prover that moves the content each time it is asked would be asked for ever, so a proof answered on content its own check moved is counted, and once the count passes the run's fix rounds the proof is not asked again: the run publishes as a draft, with the count and the files the last move left under Still open, as a loop that stopped with no progress does.
The workflow reads no file, so it learns the content from the gate rounds the record hands it, and asks the same rule.

The base is recorded once, when `worktrees` cuts the worktree: the commit it stands on, its origin's fetch and push URLs as git expands them, and its hooks path.
No reader asks git for the base again, and every reader of the change reads from that base to a content, tree to tree — the gate's changed files, and the diff a check is handed through `run-record.mts diff` — so the base a run is measured from never moves, whatever an agent merges into the worktree.
A file a gate step writes and the repository does not ignore moves the content under the round: the round takes the content again after its steps, records the content it leaves, and carries a problem naming each such file and the remedy, to ignore it or make it part of the change. A file a live command writes is content too.

The agents are told nothing about commits, and a plugin agent's git is refused only a push and a write to the stash: its commit, amend, reset or merge is its own business.
Publish is the only writer of a commit.
It refuses while the gate has not proved the worktrees' content as it stands, then writes exactly one commit per repository of that content over the recorded base, with the pull request's Conventional Commit title as its message, under the recorded hooks path.
It makes that commit with `git commit` in the agents' worktree, where the repository's hooks find what they need, such as dependencies the repository ignores, and its own settings, signing included, apply. Whatever git state an agent left there — commits, an index, an unconcluded merge, another branch or none — it sets aside by plumbing that touches no file: an operation in progress forgotten with its `--quit`, HEAD pointed at the run's branch and the branch at the recorded commit with `symbolic-ref` and `update-ref`, the index set to the content id with `read-tree` and no `-u`. It checks the files are the proven content before the commit and the commit's tree after it; a commit the hooks refuse, or one whose files the hooks change, stops it with nothing pushed and the work left in the worktree.
A commit in a scratch worktree of the base was rejected: it holds only tracked files, so a hook that needs anything else could never pass.
A repository the gate's latest round found holding no change gets no commit, push or pull request, and an `unchanged` fact says so; the others' descriptions, the status, the drive's view and its merge rule read it, so such a ticket is published and merges on the repositories it changed. A run in which none holds a change is refused.
Every refusal of publish and of the cut states a remedy a test runs as written, or says the session cannot act and names who does.
It records each commit it writes, with its content and branch, before it pushes it, and that fact alone says whether a commit is publish's: a commit is reused only when publish wrote it for this content, and any other, an agent's included, is folded into one publish writes under the recorded hooks.
It pushes only to an origin that still fetches and pushes where the cut recorded, and only while origin's branch is absent or at a commit publish wrote, which it replaces under a lease; a branch at any other commit is someone else's and is refused. A publish cut short — a push refused, a pull request that failed to open — continues from those facts on the next. It renders each pull request's description from the record as it runs, and a later publish replaces an open pull request's description and sets its draft state either way: the session supplies a summary, the one part the record cannot know, and nothing else.
The ticket's previous and next pull requests are not in the description, since the record holds neither: the ticket the Sequence names carries them.

### One flow, run from the top over the answers a run holds

A run's order is written once, in the workflow's flow: the plan, the implementation, the gate's round and its fix rounds, the checks and the verifier, then the fix rounds and the proof taken again.
A run's progress is the set of its step labels that have an answer that stands: from the agent type its label names, in the shape the answer contract gives its kind, for a gate step naming a round the record holds, and, for a proof, on a content a round ran on.
Every start of the workflow is handed the answers the run holds and runs the flow from its first stage: a step that has an answer starts no agent, and a step that answers nothing ends the start, since every later step reads its answer.

The record describes no order of its own.
To say what comes next, which findings stand and how many rounds each loop spent, it runs the same flow, imported from the source the bundle is built from, over the same answers with a driver that starts no agent; the flow is a generator, so the workflow's driver awaits each agent and the record's answers each step from what it holds.
What an agent could misreport is taken from the record instead of the agent: a gate round has the number the gate's command prints, a gate step's answer names it and stands only when the record holds that round, whose result is the gate's own file, and a live check's or a live recheck's answer is the lines' recorded runs, which count only on the content the gate last ran on before the step.
The gate's word on a content is the latest round the record holds on it, whoever ran it and wherever the flow stands: a proof stands on a content a round ran on, while a live line's run counts only on the content of the round the flow last took, and the latest round on other content than the flow's last is taken as the gate's word on the content as it stands, so a round the session runs settles what it ran on. No reader takes a round by its place among the answers.
Whether the content moved across a fix is read from the content of the rounds the flow took, never from a round's own flag, which measured against whichever round ran before it, one an agent ran and died before answering included.
The workflow reads no file, so a step whose result the record reads from a file ends the start once an agent answered it, and the next start reads that result from the record: a start never acts on an agent's word where the record reads a file. It costs one start for each gate round and live check an agent runs; the recorded runs take two to five starts each, against one to three when the flow read the gate agent's answer, and the alternative, reading that answer within the start, lets the start and the record take different paths whenever the two disagree.

A place the run waits for a person is an input the flow reads, not a state: the plan checkpoint after a plan, unless the start is straight, and the findings checkpoint once the checks are verified and a fix round is due.
The record reads where a run waits as a start that stops for a person would, whatever the last start was, and every verb that answers or starts asks that one reading.
The flow ends there while the record holds no answer of the person's: an approval or a note at the plan, an approval at the findings after any dismissals, decisions and notes.
A checkpoint the run already went past, which the record shows by holding an answer recorded after it, is none.
A plan that breaks the run's rules twice in a row waits for a note, on a straight start too, since asked again unchanged it would break them again.
A drive's run never waits for a person: it waits at the plan for a note on a refused plan and at the findings while a question the verifier sent back is open, and the decider's answer, which the drive's ingest alone records, is the same input.
`rules/checkpoint.mts` alone says where the flow waits.

A run has one launch id, drawn by its first `args` with what that start fixes: the run's checking nodes and its fix rounds.
Whether a start stops for a person is each start's to say.
A start is held to nothing but the launch id: the hooks record each answer under it as it arrives, and the record reads the answers in the order it holds them, whatever arguments the session gave the workflow.
A stopped workflow is started again with what `args` prints then, in the same session or another, and never resumed by its run id.
A start is handed only what the flow reads; on the largest recorded run that is about 2.5 KB, and the answers stay inline until a start passes 64 KB, past which the session's copy of them on every start costs more than the agents they spare.

The drive's workflow takes the same form on the same drivers: one flow over the designers, the clarifier, the deciders, the verification auditor, the navigator and the epic's reviewer, each stage asking only what the drive hands it, and a launch the drive has not ingested handed again with the answers it already holds.

Records of real runs, with every machine path removed, are kept with the tests and replayed: what each derives — its nodes, findings, rounds, next step, status and description — is held to a pinned copy that changes only through the tests' update step.

### Whoever answers at a checkpoint is recorded, and a decision makes a question fixable

An approval, a note, a dismissal and a decision at a checkpoint carry `by`: `developer` from the command line, which takes no `--by` and refuses one, or `relay:decider` from a drive's ingest alone.
A drive's run takes no answer from the command line at all, `approve-live` included: nobody is present in an unattended drive, so `developer` would record a word nobody gave.
A decision turns a question — a finding the verifier sent back as `needs-design` — into an upheld one and hands the decision to the fixer.
The round cap does not move for it: a decided question with no fix round left stays under Still open, where the drive's merge rule refuses its ticket, since a decision that bought a round would be a second place deciding whether a loop gets one.
A question whose decision is to leave it as it is is dismissed instead, which clears it.
A pull request opens against the base branch its run recorded, the repository's default branch when none is.
`worktrees` cuts each worktree from that same base and records its commit as the base the gate and the checkers measure from, so what they approve is what the pull request carries.

### A live check runs inside the run, against declared targets

A design may list live checks — commands run against a target, each with an exit code and a pattern over stdout — and an unattended run is only worth trusting if every one has run, on the content it publishes, before anything merges.
`live` is a check node beside review, judge and prove, due only when the design has live lines.
The record takes the parsed lines from the brief once, as a `live-lines` fact before the first launch, and the view reads whether the node is due from it; a check with no oracle, command, role or access is an open point, never a line.
`live.mts` is the only seam that runs a line: it records exit codes and output against the content it ran on as the gate records a round, and a line passes only on a recorded run on the content the gate last ran on whose output matches its oracle.
An agent runs the lines but is trusted for nothing about them: the record raises a finding for each line red by its change, and a recheck's answer is the recorded run's.

Targets are read at the base, as the gate's contract is.
`relay.json`'s `live` declares each role, its access and the variable naming its target, and an isolated environment's setup and teardown; the uncommitted `relay.local.json` supplies targets only and is refused whole if it sets a role's access, so a change or a machine cannot make a read-only role writable.
`live.mts` refuses a write line on a read-only role before running anything.
A line's commands run only as the approver read them: the approval is pinned in the record by the digest of the parsed lines, and `args` takes the lines from the brief only when their digest equals it.
The ticket body is not trusted input, and a digest written in it was rejected because anyone who edits the body can recompute it.
A command declared `read` is not sandboxed, so a read-only role should be given read-only credentials.
Preflight checks both, and fails only for a role a line of the ticket names, saying of any other that it has no target.

A red line is a finding the fix rounds take and rechecks by running it again; publish holds while one is red with rounds left, and publishes as a draft with it under Still open once they are spent.
A line red by its environment — setup or teardown failing, a role with no target, a missing tool, a refused write — goes to no fixer, as a step red on the base does, and publishes as a draft with it under Still open.
An interactive check counts only when a command drives it through `live.mts` with its output recorded.

### Hooks record the answers, and the flow decides what counts

Each agent answers with structured output that carries its label and the run's launch id; a hook writes it to the record as it arrives, another writes each start of the workflow, and another each agent that stops.
No hook holds a turn: nothing is left unread once the record reads the answers whenever it is asked.

The record trusts an agent for what only it can say: a plan, a finding, a verdict with the line that refutes it, a recheck's answer by id.
What an agent could misreport, the record recomputes: whether content moved from the worktrees' content id, a gate round's result from the gate's own file, a live line's state from its recorded run.

### Each repository declares its gate in `relay.json`

A repository the run changes declares, at its root, the steps that prove a change — install, build, check, test — and its subsystems with their paths, test files and the command that runs only their tests.
The gate runs what is declared, at the change's blast radius, reads the contract at the base so a change cannot edit its own gate, and writes each round's result against the content it ran on; a step red on the base too is the environment's, and no fixer is sent after it.
A gate that records its result against the content is what lets publish refuse content the gate never ran on.
The contract is JSON, not YAML: Node parses it with nothing installed, and an install of the plugin carries no package.

A round also records the files the change touches and which of them are tests — those its subsystems name, else those named and placed like tests — and the checks a change calls for are read from that: the security check is not needed for a change to tests, docs or styles alone.
The gate's agent hands the workflow the checks that are not needed, since the workflow reads no file; the record hands the flow the round's own file, and the start ends on the gate agent's answer, so a misreport steers nothing.

### A run's worktrees are cut by one seam from the source its start recorded

`run-record.mts start --source <repo>=<checkout>` records each repository's source, and `worktrees` fetches it, reads the default branch with `git ls-remote --symref`, cuts the worktree on the pass's branch and records `cloned`; the build skill spells no worktree command.
Whatever a worktree an earlier pass left holds beyond the latest base any pass recorded for its folder and the commits publish wrote there — uncommitted, committed on its branch or on a detached HEAD, decided by its content id and HEAD and never by `git status` — is kept before the worktree is removed, as a commit of its content over that base, made without hooks since it is no publish, under `refs/relay/kept/<key>/<repo>/<commit>`, and recorded in a `kept` fact; with no base recorded at all, anything the worktree holds is work. Every cut answers whether the worktree holds work before it removes it, and a later keep never overwrites an earlier one. It is the one thing relay keeps under a ref of its own: it is work on no branch, and anything else that references it — a tree id, a reflog entry — git prunes. The cut is refused while such work is kept; the refusal and `worktrees --force`, which the skill passes on the developer's word alone, both name the ref and one restore command, which fails loudly when the ref is gone.
One module owns each kind of IO: `run/workspace.mts` every worktree command, `run/forge-write.mts` opening and finding a pull request, `run/git.mts` the push of a branch; a source test refuses any other file that spells them, the guard excepted, since it names them to refuse them.

### A run's work leaves the machine through the record

`run-record.mts publish` commits, pushes each worktree's branch and opens one pull request per repository, once the gate ran on the worktrees' content and every check before publishing finished.
A gate red with a fix round left for it holds the push; one red once its rounds are spent, or red only by steps red on the base too, publishes as a draft, each red step named under Still open.
While a run below the session is open, the hooks refuse a raw push or pull request from the session, whatever it names, and point to `publish`.
The same hooks refuse the session's `gh pr merge`, the REST merge endpoint, `gh pr ready` and a `gh api graphql` call carrying `mergePullRequest`, `enablePullRequestAutoMerge`, `enqueuePullRequest` or `markPullRequestReadyForReview`, and the repository's `merges` endpoint: a person merges the published pull request.
A plugin agent is refused every merge, the GraphQL merge and auto-merge mutations included, whatever is open, and is refused `run-record.mts approve`, `note`, `dismiss`, `decide` and `approve-live`, so `by: developer` always means the session's person.
The merge and GraphQL patterns are read on the command as written, heredoc bodies included; a `gh api graphql` call whose query comes from `--input` or a `-F name=@file` field cannot be read, so it is refused to the session while a run is open and always to an agent.
The verb is read with or without quotes, after the script's path or after `node` and a variable holding it; a path built by a command substitution is a limit the hooks do not read.
A plugin agent is also refused any Bash command naming `record.jsonl`, the gate's `round.*` and `live.*` files or an import of `scripts/run/`, the shell's counterpart of the refusal to edit those files by hand; the scripts agents are told to run (`gate.mts round`, `live.mts run`, `run-record.mts` read-only verbs) pass.
The guard reads text, so it does not close every spelling: `sh -c`, `eval`, an alias, a script written then run, `curl` to the API and a query built from pieces stay open, and the record keeps a note of the limit.
The hooks start below any folder holding `.relay`, so a drive with no run yet is guarded too.
A closed or abandoned run guards nothing.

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
`relay:clarifier` merges the raw points (a design's open points, a plan the record refused, a question the verifier sent back) and attaches every ticket each affects; each point carries the `path:line` of the code it touches and a theme, the file name of one of the adopter's decision records or `none`, so that a later look across the epic can count them.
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

### A run posts its status on the ticket when it closes

The status is what two pipelines are compared on: each node with its wall-clock, the fix rounds each node took, and the findings raised, refuted, fixed, dismissed and left open.

## Rejected

- **An agent's merge, or a squash or rebase merge into an epic branch.** The commit that lands would not be the one the gate ran on.
- **Reading the workflow's journal for the agents' answers.** Its layout is undocumented and moves with Claude Code's version; the hooks see the same answers through documented events.
- **Guarding a raw push by guessing its run from the command's text** — the folder it changes to, a `git -C` path, a branch it names. Every other spelling of the same act gets through.
- **One workflow start that waits for a person.** A workflow cannot stop for a person, so the checkpoints would move into the agents' prompts, where nothing holds them; the flow ends where a person's answer is missing instead.
- **Legs, each a launch drawn between two checkpoints, with a rule for what remains of each.** The order was written three times, in the legs, the rule and the record's next leg, and every place they could disagree stopped a run that did nothing wrong.
- **A description of what remains of a launch kept beside the workflow.** It is a second copy of the flow's order.
- **A rule in the record that names the next step from the labels answered.** The second copy again, however short.
- **The workflow reporting where it ended.** A launch that dies reports nothing.
- **A start that acts on the gate agent's or the live checker's answer, which the record reads from a file instead.** The start and the record then take different paths, number findings differently and reuse a step's label for another round, and a run can never finish.
- **Vouching for a launch by the script's identity and the arguments the record printed.** It refused honest launches, a checkout's line endings and a plugin upgraded mid-run among them, and the launch id alone ties an answer to its run.
- **A Stop hook holding the session's turn while a launch is unread.** Nothing is unread once the record reads the answers whenever it is asked.
- **A seal that commits what the agents left before each round, and reports a new file outside a commit as left behind.** It made a run's correctness depend on how an agent used git, and a scratch file it left out was still in the tree the steps ran on.
- **A commit per step, told to the implementer, the test-author and the fixer.** Nothing read the commits but the rules that then had to reason about HEAD, and an agent that amended, squashed or forgot a file broke a run whose code was right.
- **A pull request body written by the session.** It could state what the record does not hold.

## Left open

- **Two starts of one run at once.** Nothing refuses a second start while one runs: both carry the one launch id and ask the same steps, so two agents can edit one worktree. A start's end is seen by the hooks only at the Stop that ends the session's turn after the workflow's notification, when the task has left `background_tasks`, which is later than the session's next start in that same turn, so a refusal keyed to it would refuse an honest start. Two live sessions on one run are a person's to avoid. Reopens when a hook marks a workflow's end as it happens.
- **Handing a start its answers in a file.** The workflow reads no file, so the answers would reach the flow through an agent whose word the record would then take. Reopens when a start passes 64 KB and the Workflow runtime can read a file the record names.
- **A run driven by an outside engine, fixing an open pull request's red build and review threads, gate extensions a repository owns with their credentials, proof pictures, performance and accessibility checks.** Each reopens when a ticket needs it.
- **Proving a new test red on the base in the gate.** It needs a per-framework way to run one test; reopens when a contract can declare one.
- **A mainline an agent merges into a worktree.** Its files become content like any other: the gate runs on them, the checks read them in the diff from the recorded base, and publish's one commit carries them into the pull request. Nothing refuses it today; publish refusing a worktree whose commits reach any commit not descended from the recorded base would. Reopens when a run shows an agent doing it.
- **What only a sandbox around the agents would stop.** An agent can still change the origin or the hooks of the checkout its worktree belongs to, edit a hooks folder that lives in the repository, or write outside its worktree; publish refuses a changed origin and runs the hooks recorded at the cut, but the hooks' own files and anything outside the worktrees are not held. Reopens when the agents run in a sandbox that confines them to their worktree.

## References

`npm --prefix plugins/relay/dev test` states the run's rules, and the record's, the gate's, the workflow's, the hooks' and the skills'.
