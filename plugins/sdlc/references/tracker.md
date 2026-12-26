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

Pull requests always live here, whatever tracker holds the tickets. Everything goes through `gh`, with `R=<owner>/<repo>`:

```bash
gh api repos/$R/issues/<n>                                    # the item; a pull_request key makes it a pull request
gh api --paginate repos/$R/issues/<n>/sub_issues              # an epic's children, in order
gh api --paginate repos/$R/issues/<n>/dependencies/blocked_by # entry criteria
gh pr list -R $R --state open --search "<number or key> in:body" --json number,body   # then keep those that close or carry it; --state merged for a closed ticket
gh pr view <n> -R $R --json closingIssuesReferences,body      # a pull request's tickets
gh api --paginate repos/$R/pulls/<n>/comments --jq '.[] | {id, path, line, author_association, user: .user.login, body}'   # its review threads, with who wrote each
gh api --paginate repos/$R/issues/<n>/comments --jq '.[] | {id, body}'               # its comments, to find one by its marker
gh issue comment <n> -R $R --body-file <file>                 # a new comment
gh api -X PATCH repos/$R/issues/comments/<id> -F body=@<file> # replace a comment in place
```

A comment that carries a marker (`CLARIFIED:`, `DESIGN:`, `BUILT:`, `FINDINGS:`) is one per ticket: look for it first, and replace it in place when it exists.

## Jira

A project whose tickets live in Jira says so on an `AGENTS.md` line naming the Jira project.
Read it over its REST API, which needs `JIRA_BASE_URL`, `JIRA_EMAIL` and `JIRA_API_TOKEN`; with one missing, stop and say which. With `J() { curl -sf -u "$JIRA_EMAIL:$JIRA_API_TOKEN" -H 'Content-Type: application/json' "$JIRA_BASE_URL/rest/api/3/$1" "${@:2}"; }`:

```bash
J "issue/<KEY>?fields=status,description,issuelinks,comment"   # the item; a status in the done category is closed
J "search/jql?jql=parent%20%3D%20<KEY>%20ORDER%20BY%20rank&fields=summary,labels,status,description&maxResults=100"   # children
J "issue/<KEY>/comment" -X POST -d @<file>                     # a new comment, as an Atlassian Document
J "issue/<KEY>/comment/<id>" -X PUT -d @<file>                 # replace a comment in place
```

- Blocked by: the item's `issuelinks` of type `Blocks` that have an `inwardIssue`.
- Its pull requests are found on GitHub, by its key in their bodies.
- An edit of a description, a transition or a link goes through the Atlassian MCP server when the session has one, since it writes the document format for you; otherwise the same API.
