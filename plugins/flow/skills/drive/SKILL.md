---
name: drive
description: "Build a roadmap, or one epic of it, ticket after ticket without a person at each checkpoint: designs the tickets that have none, decides what they leave open from sources, builds each in a run of its own, merges each into its epic's branch through the record, and with --merge-epics merges each epic into the default branch."
argument-hint: "<owner/repo#N | PROJ-123 | URL> [--merge-epics] [--max-tickets N] [--max-failures N]"
disable-model-invocation: true
---

# Drive a roadmap

A drive builds a roadmap's epics in the tracker's order, each ticket in a run of its own, and nobody is at the command line while it goes.
The drive's record decides what is next; the session carries out what `drive.mts next` says, one step at a time, and never decides the order itself.
It never merges by hand, never signs a design off, and never posts a decision point by hand: every one of those is a `drive.mts` verb, held to the record's rules.

- `drive.mts`, `item.mts` and `run-record.mts` are `node ${CLAUDE_PLUGIN_ROOT}/scripts/<name>`; they need Node 22.18 or later.
- Every command runs from the folder the session started in: the drive's record lives in `.flow/drives/<roadmap>/` below it, and each ticket's run beside it in `.flow/runs/<ticket>/`.
- Names are the ids the scripts print, in single quotes: `owner/repo#12` on GitHub, `PROJ-123` on Jira.
- A drive runs with the person's own token and environment, never an app's: it reads who wrote each ticket and what they may write, and a Jira drive needs Administer Projects on the project for that read.
- The drive's live targets come from the variables the repositories' `flow.json` roles declare, and from nothing else.

## 0. A drive already started

`drive.mts next '<roadmap>'` names what is due; when it answers, the drive exists, and the session carries on from §2 and never starts it again.
A session that died while a drive-nodes workflow ran finds `ingest` or `launch` named: do what it says; a start that stopped is started again with what `drive.mts args` prints, which hands it the answers its launch already holds.
A session that died in a ticket's run start, between `worktrees` and the brief or the approval, finds the run's `next` and `args` naming the brief and the approval that are missing: it resumes there, with §3's steps 3 and 4, and never starts the run again.

## 1. Intake

Stop, and say why, at the first of these that fails:

- **The argument resolves to a roadmap or an epic.** `item.mts resolve --for drive <argument>` prints it; on exit 2, show the message, which lists the accepted forms, and stop.
- **The decisions ticket exists.** It is the ticket named by a `Decisions: <id>` line in the roadmap's body; without one, create a ticket in the roadmap's repository or project, never as a child of the roadmap or of an epic, and link it by adding that line to the roadmap's body. Its id is passed as `--decisions`; `sync` stops the drive when it is a child.
- **The drive starts:** `drive.mts start '<roadmap>' [--merge-epics] [--max-tickets N] [--max-failures N] --decisions '<id>'`, then `drive.mts sync '<roadmap>'`. `--merge-epics` lets the drive merge each finished epic into the default branch, on the forge's own branch protection; without it the drive stops at the first epic boundary.
- **The cost is stated.** `drive.mts estimate '<roadmap>'` prints the dispatches left by role, fewest to most. Say it, with the terms the drive started on, before the loop runs.

## 2. The loop

Run `drive.mts next '<roadmap>'` and do what it names, until it says the roadmap is finished or the drive stops.

| `next` names | the session does |
|---|---|
| `sync` | `drive.mts sync '<roadmap>'` |
| `launch`, `ingest`, `clarify`, `decide`, `design`, `audit`, `navigate`, `review` | the drive's agents, below |
| `post` | `drive.mts design-body '<roadmap>' '<ticket>'` prints a tracker write: make it exactly, then `drive.mts posted '<roadmap>' '<ticket>'` |
| `probe` | `drive.mts probe '<roadmap>' '<epic>'` |
| `replan` | `drive.mts replan '<roadmap>'` prints each write: make each, then `drive.mts posted '<roadmap>' '<write id>' ['<new ticket>']` for each write, then `drive.mts sync '<roadmap>'`; design, probe and audit then run again |
| `run`, `build` | a ticket's run, §3 |
| `merge` | `drive.mts merge '<roadmap>' '<ticket>'` |
| `epic-pr`, `merge-epic` | `drive.mts epic-pr '<roadmap>' '<epic>'`, `drive.mts merge-epic '<roadmap>' '<epic>'` |
| `resume` | the drive is stopped: show why, and stop for the developer; once it is settled, `drive.mts resume '<roadmap>'` |
| `stop` | `drive.mts stop '<roadmap>' '<why>'` with the reason `next` prints, then §5 |
| `end` | `drive.mts end '<roadmap>' finished`, then §6 |

The drive's agents are run the same way each time:

1. `drive.mts args '<roadmap>'` prints what the start is handed, as JSON: what the drive has for the agents it is at, and the answers the launch already holds.
2. Start the `Workflow` tool with `name: "flow:drive-nodes"` and `args` set to that JSON as an object, as printed. Never pass a script, never set `resumeFromRunId`.
3. The workflow runs in the background. Wait for its notification; a turn ended while it runs is a wait.
4. `drive.mts ingest '<roadmap>'` takes the launch's answers into the record and prints what is next.

After the deciders, `drive.mts decisions-body '<roadmap>'` prints the write that keeps the decisions ticket current: make it.
A refusal from a script is followed, never worked around: it names the step that is due.
A tracker write the drive prints is made with the printed command and nothing else; `drive.mts posted` reads the tracker back before it records anything.

## 3. A ticket's run

`drive.mts run '<roadmap>' '<ticket>'` prepares the drive's clones and the epic's branch and prints a `run-record.mts start` line. Take these steps in order:

1. Run that line exactly as printed.
2. `run-record.mts worktrees '<ticket>'`.
3. The brief: `item.mts resolve --for build --drive '<roadmap>' '<ticket>' --brief <run folder>/brief.md`, the run folder being the one `start` printed. An autonomous design resolves only here, while the drive is open and building that ticket.
4. `drive.mts approve '<roadmap>' '<ticket>'`, when the drive posted live lines for the ticket. A run that refuses to launch for want of an approval names this command; `run-record.mts approve-live` is refused on a drive's run.

When the run waits at a checkpoint, its `next` names `drive.mts next '<roadmap>'`: follow it, since a question a check asked or a plan the record refused is a raw point the drive's clarify and decide agents answer. The session never stops for a person at a drive's checkpoint, and never runs `approve`, `note`, `dismiss` or `decide`.

Then the run is conducted as `${CLAUDE_PLUGIN_ROOT}/skills/build/SKILL.md` says in §4 to §6, under its "Under a drive" section: read that file, since `/flow:build` is a command only a person types. It covers every start of the workflow, the publication and the close, with the run's own `run-record.mts next '<ticket>'` naming what is due.
When the run is closed, `drive.mts next` names its merge.

## 4. The epic boundary

When every ticket of an epic is merged into its branch, `next` names `epic-pr`: the drive opens the epic's pull requests, runs its live lines again on the head, and has the navigator look across the epic before the reviewer reads it.
With `--merge-epics` the drive then merges the epic through the record, on the reviewer's approval of that exact head and the forge's own checks, and goes on to the next epic.
Without it `next` names a stop at the epic boundary, which says a person merges its pull requests: stop, and report.

## 5. The stop conditions

The drive stops, and the session stops with it, when `next` says so: a ticket failed or left unverified, the failure or ticket limit, a ticket blocked, nothing ready, an order conflict, a live line red on an epic's head, a reviewer that did not approve, a pull request the forge left unmerged, a tracker read the tracker refused, the decisions ticket linked as a child, or an epic boundary without `--merge-epics`.
A ticket whose writers may not be built from is blocked alone and the drive goes on, and only a person clears it: grant the writer write access, or replace the ticket with a fresh issue and unlink the old one from the epic, since an edit cannot clear a ticket's edit history and closing it does not either; then `drive.mts sync '<roadmap>'` reads it again, and then `drive.mts resume '<roadmap>'`, which alone does not; a manual or red live line in a ticket a person signed off stops it until a person edits that ticket.
Say why it stopped, in the words `next` and `status` print, and what a person does to go on: fix the cause, `drive.mts sync '<roadmap>'` when the cause is a ticket's writers or its design, then `drive.mts resume '<roadmap>'`.

## 6. Report

`drive.mts status '<roadmap>'`: each epic and its tickets with their state and the reason a blocked one is blocked, the pull requests opened, the points decided and refused with the decisions ticket they are on, and why the drive stopped or ended.
