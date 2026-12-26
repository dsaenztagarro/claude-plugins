# Naming an item and reaching its tracker

Read by every skill that takes a ticket, an epic or a pull request as its argument.
Resolve the argument before anything else starts, and stop with the reason at the first rule below it breaks.

## Where the session runs

- **A checkout:** `git rev-parse --show-toplevel` answers. A worktree of a checkout counts as that checkout.
- **A workspace:** a folder that is no checkout and whose sub-folders are checkouts, one per repository.

## Accepted forms

| Passed | Taken as | Where |
|---|---|---|
| `12`, `#12` | issue or pull request 12 of the checkout's origin | in a checkout |
| `<folder>#12` | issue or pull request 12 of that sub-folder's origin | in a workspace |
| `owner/repo#12` | that repository's issue or pull request | anywhere |
| an issue or pull request URL | that item | anywhere |
| `PROJ-123`, or its browse URL | that ticket of a tracker without repositories | when an `AGENTS.md` line here names the tracker and the project `PROJ` |

- Anything else is refused with this table.
- A bare number in a workspace is ambiguous: name every `<folder>#12` that exists, and ask.
- With no argument, a skill proposes the ticket the current branch names, where the branch carries exactly one.
- Refer to an item by the shortest form that names it from where the session runs.

## What resolving answers

- **Kind and state:** an issue or a pull request, open or closed.
- **An epic:** an item with child issues, or labelled an epic. Its children are read in the tracker's own order.
- **Repositories:** the ticket's own repository, unless its description has a `### Repositories` section, which then lists every repository it changes, its own included. An epic's are those of all its children. A ticket of a tracker without repositories changes the repository of the checkout whose `AGENTS.md` names its project.
- **Entry criteria:** the tickets the tracker's blocking link says block this one. An open one names the ticket that closes it.
- **A ticket's pull requests:** in each repository it changes, those whose body closes or carries it (`Closes`, `Fixes`, `Part of`, by reference, URL or key). A body that only mentions the ticket, such as a `## Sequence` neighbour, is not one.
- **A pull request's tickets:** the issues it closes, and every key its body closes or carries.

## The session's folder holds every repository

| Session in | Ticket changes | Then |
|---|---|---|
| a checkout | that repository only | go on |
| a checkout | another repository | stop: start the session in that repository's checkout |
| a checkout | several | stop: name the folder that holds them all, and what to clone into it |
| a workspace | repositories all cloned there | go on |
| a workspace | one not cloned there | stop: name the repository to clone |

## The wrong kind names the right command

- A pull request passed to a skill that builds: name `/sdlc:review` for it, and `/sdlc:run` for each ticket it closes.
- A ticket with no pull request passed to `/sdlc:review`: name `/sdlc:run` for it.
- A closed ticket passed to `/sdlc:run` comes through only with the merged pull requests that closed it; with none, there is nothing to build.

## GitHub

Pull requests always live here, whatever tracker holds the tickets. Everything goes through `gh`.

- The item: `gh api repos/<owner>/<repo>/issues/<n>`; a `pull_request` key makes it a pull request.
- Children: `gh api --paginate repos/<owner>/<repo>/issues/<n>/sub_issues`.
- Blocked by: `gh api --paginate repos/<owner>/<repo>/issues/<n>/dependencies/blocked_by`.
- A ticket's pull requests: `gh pr list -R <owner>/<repo> --state open|merged --search "<number or key> in:body" --json number,body`, keeping those whose body closes or carries the ticket.
- A pull request's tickets: `gh pr view <n> -R <owner>/<repo> --json closingIssuesReferences,body`.
- A comment: `gh issue comment`; one comment replaced in place: `gh api -X PATCH repos/<owner>/<repo>/issues/comments/<id> -f body=...`.

## Jira

A project whose tickets live in Jira says so on an `AGENTS.md` line naming the Jira project.
Reach it through the Atlassian MCP server or `acli` when the session has one; otherwise through its REST API, with `JIRA_BASE_URL`, `JIRA_EMAIL` and `JIRA_API_TOKEN` set. With none of the three, stop and say which is missing.

- The item: the issue's status and description. A status in the done category is closed.
- Children: `parent = <KEY> ORDER BY rank`.
- Blocked by: the issue's `Blocks` links, inward side.
- Its pull requests are found on GitHub, by its key in their bodies.
