# lean

The agent-sdlc delivery pipeline on the issue tracker (GitHub Issues or Jira), as skills and agents only: plan, build, review, close and release, one ticket or one epic at a time.

```bash
claude plugin marketplace add dsaenztagarro/claude-plugins
claude plugin install lean@dsaenz
```

Nothing in it names a project: what it needs to know, it reads from the adopter's `AGENTS.md`.

| | Does |
|---|---|
| `/lean:plan` | publishes a confirmed plan as a marked section of the epic, with the tickets it calls for |
| `/lean:run` | takes a ticket, or an epic's next batch one ticket at a time, to a checked and walked pull request, then closes it once merged |
| `/lean:review` | reviews a pull request, proves each finding by walking the product, fixes what pays for itself, and posts the rest on the pull request |
| `/lean:amend` | moves new scope on near-ready work into the ticket or epic that owns it |
| `/lean:close` | closes a ticket with evidence for each done-when line |
| `/lean:pause`, `/lean:resume` | leave and pick up a "Where I stopped" note on the ticket, including runs in flight |
| `/lean:release` | versions merged work from its Conventional Commit types, with a CHANGELOG entry and a tag |
| `/lean:roadmap` | says where the project stands across its epics, and housekeeps and audits on request |
| `/lean:git-push` | pushes with a rebase first, never forcing past a refusal |
| `/lean:template-feedback` | sends a reusable workflow improvement upstream, as one item on the template's open feedback issue |

A project with a product-owned UI also needs [`ds`](../ds/README.md): `/lean:run`'s design gate calls it, and stops when it is missing.

The plugin is Markdown only: skills, agents and the references they read. A session runs no hook and no script of it, and it needs nothing installed but `gh`.
Its text is checked by an [eval suite](evals/README.md), run with Anthropic's `claude plugin eval`; only someone changing the plugin needs it.
`/lean:run` and `/lean:review` dispatch the plugin's agents — clarifier, design-gate, builder, checker, rules, verifier, security, fixer, walker — each with its own tools and model.
Every command starts only when you type it: Claude never starts one from a phrase, so a request in plain words never leaves it choosing between this pipeline and [`flow`](../flow/README.md). Two skills are the exception, since each exists to be reached during other work: `/lean:git-push` before every push, and `/lean:template-feedback` when a reusable improvement surfaces.
Their findings live in one `FINDINGS:` comment on the ticket, each with an id, and the rules that make fix rounds converge or stop are the skills' own text: a session keeps them, and nothing refuses a session that does not. [`flow`](../flow/README.md) is the same pipeline with those rules held by code.
A code-intelligence plugin for the project's language gives the agents diagnostics and references through the LSP tool, and turning on push notifications in `/config` tells you when a run needs you.

## How to use it

### Where to start a session

A session runs in one of two places, and the plugin tells which by looking at the folder:

```
 a checkout                          a workspace
 ~/code/api/          <-- claude     ~/code/              <-- claude
   .git                                api/        one checkout per repository,
   ...                                 web/        each a sub-folder
                                       docs/
```

Either way, a run works in one worktree per repository it changes, and the branch you have checked out is never touched:

```
 <checkout>/.claude/worktrees/<item>/
```

A GitHub issue belongs to one repository, and **a ticket changes only its own repository** unless its description has a `### Repositories` section listing every repository it changes, its own included:

```markdown
### Repositories

acme/api
acme/web
```

`/lean:plan` writes that section only for a ticket that needs it.

### Naming a ticket or a pull request

| Passed | Taken as | Where |
|---|---|---|
| `12`, `#12` | issue or pull request 12 of the checkout's GitHub origin | in a checkout |
| `<folder>#12` | issue or pull request 12 of that sub-folder's origin | in a workspace |
| `owner/repo#12` | that repository's issue or pull request | anywhere |
| `https://github.com/owner/repo/issues/12`, `…/pull/12` | that item | anywhere |
| `PROJ-123`, or its Jira browse URL | that Jira issue | when an `AGENTS.md` line here names the Jira project `PROJ`, and `JIRA_BASE_URL`, `JIRA_EMAIL` and `JIRA_API_TOKEN` are set |

Anything else is refused with this table. A wrong kind is redirected to the right command: a pull request passed to `/lean:run` names `/lean:review` for it and `/lean:run` for the ticket it closes, and a ticket passed to `/lean:review` with no pull request yet names `/lean:run`. A bare number in a workspace is ambiguous, so it names every `<folder>#12` that exists. With no argument, `/lean:run` proposes the ticket your branch names, the ticket of an open pause note, and the roadmap's next batch, and asks.

### Trackers

Tickets live in GitHub Issues by default, and pull requests always live on GitHub.
A project whose tickets live in Jira says so in its `AGENTS.md`, on a line naming the Jira project (`Tickets live in the Jira project SHOP.`), and the machine sets `JIRA_BASE_URL` (the site, such as `https://acme.atlassian.net`), `JIRA_EMAIL` and `JIRA_API_TOKEN`.
A Jira ticket changes the repository of the checkout whose `AGENTS.md` names its project, unless its `### Repositories` section lists others, and its pull requests are the ones whose body closes or carries its key (`Closes SHOP-41`, `Part of SHOP-41`).

The skills name no provider: one reference says how each is reached, a tracker for tickets and a forge for pull requests, so another tracker joins as one more section of it.

### Every combination, with what to type

| Session started in | Ticket lives in | `### Repositories` | What happens |
|---|---|---|---|
| a checkout | that repository | none | one worktree, one pull request |
| a checkout | another repository | none | refused: start in that repository's checkout |
| a checkout | that repository | lists others | refused: names the folder holding them all to start in |
| a workspace | one of its checkouts | none | one worktree in that repository, one pull request |
| a workspace | one of its checkouts | lists others | one worktree and one pull request per repository, naming each other |
| a workspace | a repository not cloned there | any | refused: names the repository to clone |

**One repository, from its checkout:** the everyday case.

```
cd ~/code/api && claude
/lean:run 12              # takes issue 12 of acme/api to a checked and walked pull request
/lean:review 40           # a review round on pull request 40, when you want one
/lean:run 12              # after you merge: closes ticket 12 out with evidence
```

**One repository, from a workspace:**

```
cd ~/code && claude
/lean:run api#12          # same ticket, named by its folder
/lean:review web#40
/lean:close api#12
```

**A ticket that spans repositories:** issue 30 in acme/api lists acme/api and acme/web under `### Repositories`.

```
cd ~/code && claude
/lean:run api#30          # one worktree and one pull request in each of api and web
```

**From a worktree of a checkout:** for example, one made by `claude --worktree`. A ticket for that repository runs there as in a checkout. A ticket that spans repositories names the folder that holds your checkouts, not the worktree's.

**Any repository, by its full name or URL:**

```
/lean:run acme/api#12
/lean:review https://github.com/acme/web/pull/40
```

### Short names

A plugin's skill also answers to its bare name when nothing else has that name. So `/close`, `/amend`, `/pause`, `/release` and `/roadmap` reach this plugin's skills. Claude Code ships its own `/plan`, `/resume`, `/review` and `/run`, so those four keep the prefix: `/lean:plan`, `/lean:resume`, `/lean:review`, `/lean:run`.

## The contract, by hand

Without the plugin, follow its contract by hand:

- **A plan is a marked section of the parent issue's description**, replaced in place when it changes.
- **Every ticket and every pull request opens with `## Sequence`:** the previous and the next.
- **One worktree per writer, one pull request per batch and repository;** a person merges.
- **A ticket changes its own repository,** unless a `### Repositories` section lists every repository it changes.
- **Review findings are threads on the pull request**, fixed one commit each.
- **A finding has an id, kept in one comment on the ticket, and a recheck answers it by id**, fixed or open, and adds no finding; at most three fix rounds, none after a round that fixed nothing or changed no file, and what is left is listed under Still open in the pull request.
- **A single ticket is checked once,** by an agent that did not write it; an epic's batch is also reviewed as a whole.
- **A finding is high, medium or low on one scale:** high breaks a done-when line, loses or exposes data, opens a security hole, or blocks a person; medium is a real defect no line covers; low is a note, at most three per check, listed under Notes and never fixed.
- **A verdict carries its evidence:** a refutation names the file and line that refute it, or the finding holds; a finding the ticket cannot settle is a question for a person, never a fix.
- **Where the ticket is silent, the builder picks the narrowest option** and the pull request lists it under Assumptions.
- **A ticket closes only with evidence:** each done-when line against a named test or a command's real output; a live check an agent cannot run goes to a person as exact commands.
- **A release versions from the Conventional Commit types** since the last tag, into a CHANGELOG entry and an annotated tag.
