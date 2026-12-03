---
name: design
description: "Settle a ticket's design with the developer and write it on the ticket as a signed-off `## Design` section — the decisions, the repositories, the acceptance lines — that /relay:build builds from. For a bug, find the cause and the test that fails on it first. Changes no code. Use when asked to design, investigate or prepare a ticket for /relay:build."
argument-hint: "[#N | <folder>#N | owner/repo#N | URL | PROJ-123]"
---

# Design a ticket, and have it signed off

`/relay:build` builds only from a design a person signed off: the run's checks hold the change to its acceptance lines, and nobody is asked again once the run starts.
This skill writes that design. It reads, asks and writes to the tracker; it changes no code and starts no run.

`item.mts` is `node ${CLAUDE_PLUGIN_ROOT}/scripts/item.mts`; it needs Node 22.18 or later.

## 1. The ticket

- `item.mts resolve --for design <argument>` turns the argument into one open ticket; on exit 2, show its message, which names the accepted forms or the command to run, and stop. With no argument, propose the ticket `item.mts from-branch <current branch>` names and ask.
- Read the ticket and its comments, its epic's plan, `AGENTS.md`, the decision records, `.claude/rules/` and the code the ticket touches. A ticket that already has a `## Design` section is revised, never replaced blind: show what it says and ask what changes.

## 2. For a bug, the cause first

Reproduce it from the ticket, read the code down to the cause, and name the test that fails on it now and passes once fixed: its file, its name, and the layer it runs at.
A cause two readings of the code both explain is a question for the developer, never a guess.
When the cause cannot be found from what is here, say what a person must provide — a log, data, an environment — and stop without writing a design.

## 3. What the ticket leaves open

List what the ticket does not settle: a state it implies but never answers (empty, error, no permission, at the limit, recovery), a repository it may touch, a name two places define differently, a contradiction with a decision record or with the code as it stands.
Ask the developer with `AskUserQuestion`, up to four at a time, each with two to four answers and the one you recommend first.
A question whose every answer builds the same thing is not asked. No questions is a valid result.

## 4. The design section

Write it into the ticket's description between `<!-- design:start -->` and `<!-- design:end -->`, replacing that block when one exists and leaving the rest of the description as it is:

```
<!-- design:start -->
## Design

**Kind:** story | bug

### Decisions
- one line per decision, and why

### Repositories
- owner/repo, one per line, the ticket's own included; anything after it on the line is a comment

### Live checks
- one bullet per check a command can run against a declared target, before any merge
  - role: the target's role, as `relay.json` declares it
  - environment: isolated | shared
  - access: read | write
  - run: a command that drives the check; one line per command, in order
  - expect: exit 0, stdout /a regular expression/

### Acceptance
- one line per behaviour the change must show, each one a test or a command can prove

**Signed off:** <who>, <date>
<!-- design:end -->
```

- A bug adds `### Cause` — the cause in a sentence, and the failing test by file and name — before `### Acceptance`, and its first acceptance line is that test passing.
- `### Repositories` names every repository the change touches; the build cuts one worktree per line, and a ticket with a single repository may leave the section out.
- `### Live checks` is written only when the ticket needs a check against a running target, and sits before `### Acceptance`. A check with no `expect:`, no `run:` command that drives it, or no role or access is an open point: say so to the developer, and it is never a live check. A `write` line is allowed only on a role `relay.json` declares writable.
- Acceptance lines state behaviour as a user meets it, never a class or a file to create.

Show the section to the developer first. Write `**Signed off:**` only when they say they sign it off, with their name and the date; until then write the section with no such line, and say that `/relay:build` will refuse it.

- **GitHub:** `gh issue view <N> --repo <owner/repo> --json body` for the current description, then `gh issue edit <N> --repo <owner/repo> --body-file <file>` with the file outside every checkout; `<owner/repo>#<N>` is the `id` `item.mts` printed, and `--repo` makes the call work from a workspace, which is no git checkout.
- **Jira:** the same edit of the description through the Atlassian MCP server or `acli`.

## 5. Report

The ticket, its kind, its repositories, the acceptance lines, whether it is signed off, and the next step: `/relay:build <ticket>`.
