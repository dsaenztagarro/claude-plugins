---
name: build
description: "Build a ticket whose design is signed off to one pull request per repository, with relay's build-nodes workflow running the plan, the implementation, the gate, the checks and the fix rounds as one flow, and stopping at a person's checkpoint after the plan and after the findings. Never merges. Use when asked to build or run a ticket with relay, or for /relay:build <ticket>."
argument-hint: "[#N | <folder>#N | owner/repo#N | URL | PROJ-123] [--straight] [--rounds N]"
---

# Build a signed-off ticket to a pull request

The session conducts the run's ends — intake, worktrees, the person's answers at a checkpoint, publishing — and a workflow conducts its middle.
The order of the middle is written once, in the workflow's flow: every start of the workflow runs it from the top, handed the answers the run holds, and asks only the steps with no answer. The record says what comes next by running the same flow; the session asks it, and never decides the order itself.

- `item.mts`, `run-record.mts` and `gate.mts` are `node ${CLAUDE_PLUGIN_ROOT}/scripts/<name>`; they need Node 22.18 or later.
- Every `run-record.mts` and `gate.mts` command runs from the folder the session started in: the record lives in `.relay/runs/<key>/` below it, and the hooks find it by walking up from where each tool call runs.
- The key is the ticket's `id`, as `item.mts` prints it — `owner/repo#12` on GitHub, `PROJ-123` on Jira — the one form that names the ticket from every folder; `start` refuses a reference relative to a folder, such as `#12`. Every command names it in single quotes, as the scripts print it.
- `--straight` is passed to each `run-record.mts args`, and that start runs without stopping at the checkpoints; `--rounds N`, given at `start`, sets the fix rounds per node, 2 by default.

## The flow

| stage | what the workflow runs | then |
|---|---|---|
| plan | `relay:planner`, on the brief and the code | the plan checkpoint |
| implement | `relay:test-author` and `relay:implementer`, step by step, each repository's in order and the repositories at once | |
| gate | `relay:gate`'s round, and the gate's fix rounds while it is red on the change | |
| checks | `relay:reviewer` per repository, `relay:rules`, `relay:security`, `relay:judge`, `relay:prover` at once; `relay:verifier` on every blocking finding | the findings checkpoint, when a fix round is due |
| fix | the fix rounds the gate and each check still have, each a fixer the workflow alone dispatches, rechecked by id; the proof made again when a fix moved the code | |

When the design has `### Live checks`, the checks also run the `live` node: `relay:live-checker` runs each line through `live.mts`, which records the run against the content of the worktrees. A red line is a finding the fix rounds take and recheck by running it again, and a line red by its environment goes to no fixer; either publishes as a draft, named under Still open, once no round is left.
Targets are named by the variables `relay.json`'s `live` roles declare, or by the uncommitted `relay.local.json`, which supplies targets only.

The session dispatches none of these: the workflow does, and the hooks record each answer as it arrives.

A plan that breaks the run's rules twice in a row stops at the `plan` checkpoint, on a straight start as well: asked again unchanged, it would break them again.

## 0. A run already started

Once the ticket resolves (§1's first line), `run-record.mts next <key>`: when it names a step, the run exists, and the session carries on from that step at §4 — never `start` it again, which would open a new pass.
A session that died while the workflow ran, in this session or another, starts it again as §4 says: the run has one launch id, every start runs the flow from the top over the answers the record holds, so no agent that already answered is asked again.
When `next` says the run is closed or abandoned, building the ticket again is a new pass from §1, on a branch of its own (§3).

## 1. Intake

Stop, and say why, at the first of these that fails:

- **The ticket resolves and its design is signed off.** `item.mts resolve --for build <argument>` prints the ticket; on exit 2, show its message — the accepted forms, the ticket to build instead, or `/relay:design` for a ticket with no signed-off design — and stop. With no argument, propose the ticket `item.mts from-branch <current branch>` names and ask.
- **The session's folder holds every repository** in its `repositories`: `item.mts check <repositories>`; on exit 2, show where to start or what to clone.
- **Every repository's gate can run, and the ticket's live checks can:** write the ticket as resolved to a file outside every checkout with `item.mts resolve --for build <argument> --brief <file>`, then `gate.mts preflight --brief <file> <checkout>...`; on exit 1, show the problems, and the starter `relay.json` it prints for a repository that has none. It fails only for a live role a line of the ticket names; any other role with no target on this machine is printed and does not stop the run.
- **Each checkout is clean.** The worktrees are cut from freshly fetched bases, not from a checkout's local work.

Say what the run costs before it starts: a planner, a test-author or implementer per step, a gate round per change, a reviewer per repository and a rules, security, judge and prover agent, a verifier, and a fixer and a recheck per fix round.

## 2. Start the record

- `run-record.mts start <key> --kind <design.kind> [--rounds N] --source <name>=<checkout>...`, with the ticket's `id` as the key and one `--source` per repository, `<name>` being the repository's name without its owner and `<checkout>` its checkout in the session's folder; it prints the run's folder and the branch its worktrees are cut on, one per pass.
- `item.mts resolve --for build <argument> --brief <run folder>/brief.md`: the ticket as the run read it, its design included, which every agent is handed.
- **The live checks run only as you approve them.** `item.mts live --brief <run folder>/brief.md` prints each live line's role, access and every `run:` command verbatim, then `digest: <hex>`; with `no live checks`, nothing is asked. Show that output unedited and ask with `AskUserQuestion` whether these exact commands may run on this machine, with its whole environment. On yes, `run-record.mts approve-live <key> <digest>`; on no, stop. Never edit a printed command, and never take a digest from the ticket: `run-record.mts args` refuses a design whose live lines were never approved, or that differ from what was approved.

## 3. The worktrees

`run-record.mts worktrees <key>` cuts one worktree per repository, from the source `start` recorded, on the branch `start` printed.
It fetches each checkout, reads the default branch from git, cuts the worktree into `<run folder>/ws/<name>`, and records `cloned` with the commit each worktree stands on, its origin's fetch and push URLs and its hooks path: the base every reader measures from and what publish hands the work on with. The session spells no git command for it.
A worktree already at `ws/<name>` is one of two things:

- **This pass's**, on the branch `start` printed, when `next` said no worktree is recorded: a session died after cutting it and before `cloned`. It is kept, and the commit it stands on is recorded as the base.
- **An earlier pass's**, on another branch. Whatever it holds beyond its recorded base and the commits its publish wrote — uncommitted, committed on its branch or on a detached HEAD — is kept first, as a commit under a ref of relay's own (`refs/relay/kept/...`) that git never prunes, and the cut is refused naming that ref and the one command that restores its files into a new folder, which fails when the ref is gone. Show both to the developer, and run `run-record.mts worktrees <key> --force` only on their word; it removes the worktree, and the same command still restores the work. A worktree holding nothing beyond its base is removed with nothing kept.

## 4. The workflow

1. `run-record.mts args <key> [--straight]` prints what this start is handed, as JSON: the run's one launch id, the terms its first start fixed, and the answers the run holds.
2. Start the `Workflow` tool with `name: "relay:build-nodes"` and `args` set to that JSON as an object, as printed. Never pass a script, and never set `resumeFromRunId`: a start that stopped is started again with what `args` prints then, never by replaying a workflow's cached answers.
3. The workflow runs in the background. Wait for its notification; a turn ended while it runs is a wait.
4. `run-record.mts next <key>` names what is due. Do what it says.

When `next` names a checkpoint, stop for the developer and ask with `AskUserQuestion`:

- **At `plan`:** show `run-record.mts plan <key>`, or, after a refused plan, the refusal `next` prints. Approved, `run-record.mts approve <key>`. A change is `run-record.mts note <key> "<what to change>"`, which the planner is handed. Then start the workflow again.
- **At `findings`:** show `run-record.mts still-open <key>`. A finding the developer leaves unfixed is `run-record.mts dismiss <key> <id> "<why>"`; a question under `needs design` is answered with `run-record.mts decide <key> <id> "<decision>"`, which the fixer is handed when a fix round is left; what the fixer should know is a `note`. Then `run-record.mts approve <key>`, and start the workflow again.

Repeat until `next` says nothing is left for the workflow. A refusal from a script is followed, never worked around: it names the step that is due.

## 5. Publish

`run-record.mts publish <key> --title "<Conventional Commit title>" --summary "<what the change does, compared with the base branch>"`.
The summary is the one part of the description the record cannot know; the session writes nothing else of it.
Once the gate ran on the worktrees' content as it stands and every check finished, publish writes one commit per repository of that content over the commit the worktree was cut from, with the title as its message, under the hooks recorded at the cut; it pushes each to the origin recorded at the cut, and opens each pull request with the description it renders from the record: `## Sequence` with the ticket and the run's pull request in each other repository, the summary, the gate's last round, `## Still open`, `## Notes`, the run's status, and `Closes <id>` in the last repository's.
A commit the repository's hooks refuse stops it with their output, and nothing is pushed: fix what they say in the worktree, then `gate.mts round <key>`, then do what `run-record.mts next <key>` names until it says to publish — the flow takes that round as the gate's word on the content as it stands, so the prover is asked again — and publish again.
Publish records each commit it writes before it pushes it, so a publish cut short — a push refused, a pull request that failed to open — is taken up by publishing again.
A raw `git push`, `gh pr create` or `gh api` call that opens a pull request is refused while the run is open.

## 6. Close

- `run-record.mts close <key> <still-open file>`, with the file holding `run-record.mts still-open <key>`.
- Post `run-record.mts status <key>` on the ticket as one comment: each node's wall-clock, the fix rounds per node and the findings by outcome. **GitHub:** `gh issue comment <N> --repo <owner/repo> --body-file <file>`, from the `id` `item.mts` printed. **Jira:** through the Atlassian MCP server or `acli`.
- A run stopped by the developer, or blocked on them, ends with `run-record.mts abandon <key> "<why>"` instead.

Never merge: a person does, or a drive through its record (see Under a drive).

## 7. Report

The pull requests, the status the run posted, what is still open and why, and the next step: a person reviews and merges.

## Under a drive

A ticket the drive runs (`/relay:drive`) is built by this skill's workflow, and everything around it belongs to the drive:

- **Intake, `start`, the live approval and every checkpoint are the drive's.** §0 to §3 are not run here: the drive skill takes `drive.mts run`'s `start` line, `run-record.mts worktrees`, the brief written by `item.mts resolve --for build --drive <roadmap>` and `drive.mts approve`, in that order. The drive's run never stops for a person, takes no answer from the command line, and its design may be autonomous, which this skill's plain intake refuses.
- **The drive answers a checkpoint.** A drive's run waits only for the decider: when the run's `next` names a checkpoint, it names `drive.mts next`, which says when the drive's clarify and decide agents answer a question the verifier sent back or a refused plan. Never stop for a person; `approve`, `note`, `dismiss` and `decide` are refused on a drive's run.
- **§4's workflow, §5's publish and §6's close run as written.** Publish opens each pull request against the base branch the run's record holds, which is the epic's branch, and the ticket's `Closes` line closes nothing until the epic's own pull request, which carries its own, merges.
- **Merging is `drive.mts merge`, never a person's or the session's.** It joins the commit publish wrote to the epic's branch only when the record's merge rule allows it, and the guard refuses every other spelling of a merge while the drive is open.
