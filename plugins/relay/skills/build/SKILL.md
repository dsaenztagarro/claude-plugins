---
name: build
description: "Build a ticket whose design is signed off to one pull request per repository, with relay's build-nodes workflow conducting the plan, the implementation, the gate, the checks and the fix rounds in legs, and a person's checkpoint between legs. Never merges. Use when asked to build or run a ticket with relay, or for /relay:build <ticket>."
argument-hint: "[#N | <folder>#N | owner/repo#N | URL | PROJ-123] [--straight] [--rounds N]"
---

# Build a signed-off ticket to a pull request

The session conducts the run's ends — intake, worktrees, checkpoints, publishing — and a workflow conducts its middle, in legs.
The run's record decides what comes next; the session asks it, and never decides the order itself.

- `item.mts`, `run-record.mts` and `gate.mts` are `node ${CLAUDE_PLUGIN_ROOT}/scripts/<name>`; they need Node 22.18 or later.
- Every `run-record.mts` and `gate.mts` command runs from the folder the session started in: the record lives in `.relay/runs/<key>/` below it, and the hooks find it by walking up from where each tool call runs.
- The key is the ticket's `id`, as `item.mts` prints it — `owner/repo#12` on GitHub, `PROJ-123` on Jira — the one form that names the ticket from every folder; `start` refuses a reference relative to a folder, such as `#12`. Every command names it in single quotes, as the scripts print it.
- `--straight` runs the legs without stopping at the checkpoints; `--rounds N` sets the fix rounds per node, 2 by default.

## The legs

| leg | what the workflow runs | checkpoint after |
|---|---|---|
| `plan` | `relay:planner`, on the brief and the code | `plan` |
| `build` | `relay:test-author` and `relay:implementer`, step by step; `relay:gate`'s rounds; the checks — `relay:reviewer` per repository, `relay:rules`, `relay:security`, `relay:judge`, `relay:prover`; `relay:verifier` on every blocking finding | `findings` |
| `fix` | the fix rounds the gate and each check still have, each a fixer the workflow alone dispatches, rechecked by id; the proof made again when a fix moved the code | — |

When the design has `### Live checks`, the build leg also runs the `live` node: `relay:live-checker` runs each line through `live.mts`, which records the run against the content of the worktrees. A red line is a finding the fix rounds take and recheck by running it again, and a line red by its environment goes to no fixer; either publishes as a draft, named under Still open, once no round is left.
Targets are named by the variables `relay.json`'s `live` roles declare, or by the uncommitted `relay.local.json`, which supplies targets only.

The session dispatches none of these: the workflow does, and the hooks record each answer.

A refused plan stops at the `plan` checkpoint too, on a straight run as well: launched again unchanged, it would be refused again.

## 0. A run already started

Once the ticket resolves (§1's first line), `run-record.mts next <key>`: when it names a step, the run exists, and the session carries on from that step at §4 — never `start` it again, which would open a new pass.
A session that died during a leg finds the launch not ingested: ingest it, then launch what `next` names. The new launch is drawn from the record as it stands, so no agent that already answered is asked again.
When `next` says the run is closed or abandoned, building the ticket again is a new pass from §1, on a branch of its own (§3).

## 1. Intake

Stop, and say why, at the first of these that fails:

- **The ticket resolves and its design is signed off.** `item.mts resolve --for build <argument>` prints the ticket; on exit 2, show its message — the accepted forms, the ticket to build instead, or `/relay:design` for a ticket with no signed-off design — and stop. With no argument, propose the ticket `item.mts from-branch <current branch>` names and ask.
- **The session's folder holds every repository** in its `repositories`: `item.mts check <repositories>`; on exit 2, show where to start or what to clone.
- **Every repository's gate can run, and the ticket's live checks can:** write the ticket as resolved to a file outside every checkout with `item.mts resolve --for build <argument> --brief <file>`, then `gate.mts preflight --brief <file> <checkout>...`; on exit 1, show the problems, and the starter `relay.json` it prints for a repository that has none. It fails only for a live role a line of the ticket names; any other role with no target on this machine is printed and does not stop the run.
- **Each checkout is clean.** The worktrees are cut from freshly fetched bases, not from a checkout's local work.

Say what the run costs before it starts: a planner, a test-author or implementer per step, a gate round per change, a reviewer per repository and a rules, security, judge and prover agent, a verifier, and a fixer and a recheck per fix round.

## 2. Start the record

- `run-record.mts start <key> --kind <design.kind> [--straight] [--rounds N] --source <name>=<checkout>...`, with the ticket's `id` as the key and one `--source` per repository, `<name>` being the repository's name without its owner and `<checkout>` its checkout in the session's folder; it prints the run's folder and the branch its worktrees are cut on, one per pass.
- `item.mts resolve --for build <argument> --brief <run folder>/brief.md`: the ticket as the run read it, its design included, which every agent is handed.
- **The live checks run only as you approve them.** `item.mts live --brief <run folder>/brief.md` prints each live line's role, access and every `run:` command verbatim, then `digest: <hex>`; with `no live checks`, nothing is asked. Show that output unedited and ask with `AskUserQuestion` whether these exact commands may run on this machine, with its whole environment. On yes, `run-record.mts approve-live <key> <digest>`; on no, stop. Never edit a printed command, and never take a digest from the ticket: `run-record.mts args` refuses a design whose live lines were never approved, or that differ from what was approved.

## 3. The worktrees

`run-record.mts worktrees <key>` cuts one worktree per repository, from the source `start` recorded, on the branch `start` printed.
It fetches each checkout, reads the default branch from git, cuts the worktree into `<run folder>/ws/<name>`, and records `cloned` with the commit each worktree stands on, its origin's fetch and push URLs and its hooks path: the base every reader measures from and what publish hands the work on with. The session spells no git command for it.
A worktree already at `ws/<name>` is one of two things:

- **This pass's**, on the branch `start` printed, when `next` said no worktree is recorded: a session died after cutting it and before `cloned`. It is kept, and the commit it stands on is recorded as the base.
- **An earlier pass's**, on another branch. Whatever it holds beyond its recorded base and the commits its publish wrote — uncommitted, committed on its branch or on a detached HEAD — is kept first, as a commit under a ref of relay's own (`refs/relay/kept/...`) that git never prunes, and the cut is refused naming that ref and the one command that restores its files into a new folder, which fails when the ref is gone. Show both to the developer, and run `run-record.mts worktrees <key> --force` only on their word; it removes the worktree, and the same command still restores the work. A worktree holding nothing beyond its base is removed with nothing kept.

## 4. Each leg

1. `run-record.mts args <key>` prints the launch's arguments as JSON.
2. Start the `Workflow` tool with `name: "relay:build-nodes"` and `args` set to that JSON as an object, exactly as printed. Never edit them, never pass a script, and never set `resumeFromRunId`: a launch is resumed by a new launch the record draws, never by replaying cached answers.
3. The workflow runs in the background. Wait for its notification; a turn ended while it runs is a wait.
4. `run-record.mts ingest <key>` takes the launch's answers into the record and prints what is next. Do what it says.

When `next` names a checkpoint, take it with `run-record.mts checkpoint <key> plan|findings`, then stop for the developer and ask with `AskUserQuestion`:

- **At `plan`:** show `run-record.mts plan <key>`, or, after a refused plan, the refusal `next` prints. Approved, launch the next leg. A change is `run-record.mts note <key> "<what to change>"`, then the plan is launched again.
- **At `findings`:** show `run-record.mts still-open <key>`. A finding the developer leaves unfixed is `run-record.mts dismiss <key> <id> "<why>"`; a question under `needs design` is answered with `run-record.mts decide <key> <id> "<decision>"`, which the fixer is handed when a fix round is left; what the fixer should know is a `note`. Then launch the next leg.

Repeat until `next` says nothing is left for the workflow. A refusal from a script is followed, never worked around: it names the step that is due.

## 5. Publish

`run-record.mts publish <key> --title "<Conventional Commit title>" --summary "<what the change does, compared with the base branch>"`.
The summary is the one part of the description the record cannot know; the session writes nothing else of it.
Once the gate ran on the worktrees' content as it stands and every check finished, publish writes one commit per repository of that content over the commit the worktree was cut from, with the title as its message, under the hooks recorded at the cut; it pushes each to the origin recorded at the cut, and opens each pull request with the description it renders from the record: `## Sequence` with the ticket and the run's pull request in each other repository, the summary, the gate's last round, `## Still open`, `## Notes`, the run's status, and `Closes <id>` in the last repository's.
A commit the repository's hooks refuse stops it with their output, and nothing is pushed: fix what they say in the worktree, then `gate.mts round <key>`, then do what `run-record.mts next <key>` names until it says to publish — the round on the fixed content makes the proof stale, so a build leg proves it again — and publish again.
Publish records each commit it writes before it pushes it, so a publish cut short — a push refused, a pull request that failed to open — is taken up by publishing again.
A raw `git push`, `gh pr create` or `gh api` call that opens a pull request is refused while the run is open.

## 6. Close

- `run-record.mts close <key> <still-open file>`, with the file holding `run-record.mts still-open <key>`.
- Post `run-record.mts status <key>` on the ticket as one comment: its legs and their wall-clock, the fix rounds per node and the findings by outcome. **GitHub:** `gh issue comment <N> --repo <owner/repo> --body-file <file>`, from the `id` `item.mts` printed. **Jira:** through the Atlassian MCP server or `acli`.
- A run stopped by the developer, or blocked on them, ends with `run-record.mts abandon <key> "<why>"` instead.

Never merge: a person does, or a drive through its record (see Under a drive).

## 7. Report

The pull requests, the status the run posted, what is still open and why, and the next step: a person reviews and merges.

## Under a drive

A ticket the drive runs (`/relay:drive`) is built by this skill's legs, and everything around them belongs to the drive:

- **Intake, `start`, the live approval and every checkpoint are the drive's.** §0 to §3 are not run here: the drive skill takes `drive.mts run`'s `start` line, `run-record.mts worktrees`, the brief written by `item.mts resolve --for build --drive <roadmap>` and `drive.mts approve`, in that order. The drive's run is straight, takes no answer from the command line, and its design may be autonomous, which this skill's plain intake refuses.
- **A checkpoint is taken, and then the drive answers it.** At a due checkpoint the run's `next` names `run-record.mts checkpoint <key> <stage>` and then `drive.mts next`: take the checkpoint, never stop for a person, and follow `drive.mts next`. A question the verifier sent back, a refused plan and every other decision belong to the drive's clarify and decide legs, and `drive.mts next` says when each is due. `note`, `dismiss` and `decide` are refused on a drive's run.
- **§4's legs, §5's publish and §6's close run as written.** Publish opens each pull request against the base branch the run's record holds, which is the epic's branch, and the ticket's `Closes` line closes nothing until the epic's own pull request, which carries its own, merges.
- **Merging is `drive.mts merge`, never a person's or the session's.** It joins the commit publish wrote to the epic's branch only when the record's merge rule allows it, and the guard refuses every other spelling of a merge while the drive is open.
