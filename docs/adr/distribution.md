# Distribution

**Status:** Accepted

How the kit — the delivery pipeline, the design skills and the tools around them — reaches a machine and a project, and what ships at all.

## Context

The kit lived in four places at once: a package deployed into each project, a private config repository copying user-level skills onto each machine, a private package draft that never went live, and hand-forked copies inside projects.
Each copy drifted in its own way, and an adopter could not tell which one was current.
It also grew by accretion: commands with identical bodies under two names, skills that restated a built-in command, and workflows that spent tens of agents where one session reached the same outcome.

## Decisions

### The kit ships as Claude Code plugins from this repository's marketplace

This repository is the public marketplace `dsaenz`, with three plugins: `lean`, the delivery pipeline as skills and agents only, `ds`, the Claude Design handoff, and `flow`, the delivery pipeline conducted by a workflow.
`lean` and `ds` stay two because a project without a product-owned UI needs the pipeline and none of the design skills, and they meet at one seam: `/lean:run`'s design gate calls `/ds:handoff`, and nothing in `ds` calls back.
A public, project-agnostic plugin joins this marketplace with a `README.md` of its own in its directory; the root README indexes the plugins.
A plugin is installed once per machine, every project on that machine reads the same copy, and `claude plugin update` moves them all.
A project keeps only what is its own: its `AGENTS.md`, its path-scoped rules, and a skill only it uses.
A project never carries a copy of a plugin's skill or agent; what its copy did differently is a rule in its `AGENTS.md`.

### The plugins and the project template are two repositories

The marketplace is `dsaenztagarro/claude-plugins`; the template a project is created from is `dsaenztagarro/agent-sdlc`.
They change for different readers: a plugin moves every machine on `claude plugin update`, while the template is copied once into each new project and never updates in place.
Kept together, every adopter's first commit deleted the marketplace from its copy, and a plugin that is not about the delivery pipeline had no honest home.
The marketplace is named for its owner, not for one plugin, so installs read `lean@dsaenz` and a new plugin joins without a rename; a generic name such as `claude-plugins` would read as Anthropic's own.
It takes the owner's bare name, and a private marketplace of the same owner carries a suffix, so the name alone says which of the two is public.
Workflow feedback from either goes to one `template-feedback` issue on the plugins repository, where the pipeline is maintained.

### The public boundary is a stranger's machine

A skill ships here only if it works, and is safe to publish, on a machine that is not the maintainer's: no home-directory path, no employer, tracker site or product name, no secret's location.
Anything tied to one machine, employer or person ships from a private marketplace instead.
A skill or script takes such a fact as a required argument, never a default.
A test holds what the plugins ship to that boundary: no home folder, no forge but GitHub, no owner but as the marketplace a plugin is installed from.

### A session starts in a checkout or a workspace, and a run works in worktrees

A session starts in one checkout, or in a workspace: a folder whose sub-folders are checkouts, one per repository.
A GitHub issue belongs to one repository, so a ticket changes that repository alone unless a `### Repositories` section lists every one it changes; each gets its own worktree and pull request.
One checkout stays a first-class place to start, since most projects are one repository and a parent folder would buy them nothing.
A `lean` run cuts each worktree inside its repository's checkout, where Claude Code keeps its own, so the branch a person has checked out is never written; a `flow` run keeps its worktrees below the session's folder, beside its record, where its hooks guard them.

### Items resolve through a tracker and a forge

A ticket lives on a tracker and a pull request on a forge: two roles, not one, because Jira is only a tracker, and a Jira ticket's pull requests still live on a forge, found by its key in their bodies.
So the same pipeline runs a project whose tickets live in GitHub Issues and one whose tickets live in Jira.
In `lean` the two roles are one reference every skill that takes an item reads: the accepted forms, what resolving must answer, when to refuse, and one section per provider saying how it is reached. The skills' own text names no provider, and another tracker joins as one more section.
In `flow` they are two ports in code with an adapter each, which call CLIs and REST and never an MCP server, since a script must answer the same way whatever the model does.

### The namespace replaces the prefix

The plugin's name already says what a skill belongs to, so a skill drops the prefix it carried at user level: `/lean:plan`, not `/lean:tracker-plan`.
Two components of one plugin never share a name: a workflow named like a skill shadows it, and only one of them is listed.

A plugin is named for what tells it apart from the others, in a word that needs no explaining: `lean` is the pipeline as skills and agents only, and `flow` the pipeline a workflow conducts as one flow.
`sdlc` names the pipeline itself and its template, `agent-sdlc`, so no plugin carries it: both pipelines are that pipeline.
A name is judged on what it says. Whether a community marketplace ships a plugin of the same name is not weighed, since only these plugins are installed beside Anthropic's own.
A name is short, since every call types it, and kebab-case; `claude plugin validate` rejects a third party's `claude-` or `anthropic-` prefix.
The design plugin is `ds`, after the `<project>-ds` design repository it works on, not `design`: Anthropic's knowledge-work marketplace ships a `design` plugin with its own `design-handoff` skill, and a marketplace plugin outranks a synced one of the same name, so one would hide the other.

### A skill runs when a person types it

Every skill is a command: it starts when a person types `/<plugin>:<skill>`, and the model is not offered it.
Two pipelines installed side by side answer the same request, so a skill the model may start from a phrase leaves it choosing between two plugins' skills for one job; a typed command leaves that choice with the person.

Four skills are offered to the model, each because it exists to be reached without anyone naming it: `lean`'s push skill, before every push; its template feedback, when a reusable improvement surfaces during other work; `ds`'s handoff, which the design gate looks for among the available skills; and its Figma reader, on a Figma link.
None of the four has a counterpart in another plugin.

A typed skill cannot be called by another skill, nor preloaded by an agent.
Where a step of one skill is another's, the text names that skill's file and the session reads it and carries the procedure out; a mention that tells the person what to type next stays a command.
A typed skill's description is read by a person choosing from the menu, so it says what the skill does and never when to use it.

Accepted: a request in plain words, "where are we" or "pause here", starts nothing until its command is typed.

### A plugin can ship Workflow scripts; `lean` ships none, and `flow` is the pipeline that does

A plugin's `workflows/` directory is discovered like its skills, and a script is invoked by its `meta.name` under the plugin's namespace, so a paused run is relaunched by name on any machine with the plugin.
`lean` ships none: `/lean:run` builds an epic one ticket at a time with plain subagents, since parallel writers buy wall-clock only and pay for it in alignment, coherence review and integration, and `/lean:review` splits a large change into one fresh reviewer per pull request.
A ticket has one writer and stages in a fixed order, two of them stopped by a person answering; a workflow pays for parallel writers, their integration and the replay of unchanged agent calls, and a ticket uses none of them.

`flow` conducts the same pipeline with a workflow, `build-nodes`, which runs the stretch from the plan to the last check where nobody is needed; the steps that need a person stay in the session.
It ships two workflows, `build-nodes` for a ticket's run and `drive-nodes` for a drive's designing, deciding, auditing, navigating and reviewing, and `/flow:drive` is the only command that merges: through `drive.mts`, whose merges are record-gated scripts that push the commit the gate ran on, or merge an epic on the reviewer's approval of its head, and never an agent's or the session's.
It is a whole pipeline of its own — agents, run record, gate, hooks — and not a second conductor over `lean`'s parts, because the comparison is between two pipelines and is measured by what a run records.
It is a plugin apart, not a second skill in `lean`: one pipeline shipped as a skill and as a workflow under two names writes its rules twice, in prose and in code, and they drift.
How it runs is the workflow-runs record.

### `lean` is skills and agents only, and `flow` is where the rules are code

`lean` ships Markdown: skills, agents and the references they read. A session runs no hook and no script of it, and it needs nothing installed but `gh`.
Why: the two pipelines differ in who holds the rules. In `flow` a record and its hooks hold them and refuse what breaks one; in `lean` the session holds them from the skills' text, where each stage can be seen and steered. A `lean` that also carried a ledger script, a guard and hooks was a second enforced pipeline, lighter than `flow` in nothing but its conductor, and it made every tool call below a run start a process.
The cost is stated: a round cap or a model is a rule a session can break, and nothing refuses it. Whoever needs that held uses `flow`.

Every stage of a run is a plugin agent whose file fixes its tools and model, the two that read a ticket before any code included, so none runs on the session's model: the agents that check and verify run on a different model from the agents whose work they check, and an agent is dispatched without a model of its own.
Every checking agent writes a finding as `- [high|medium|low] <file>:<line>: <what>`, on one severity scale; a verifier refutes each before any fix spends work on it, as Anthropic's own review plugins do; and a path-scoped rules agent holds each changed file to the `.claude/rules/` that match it, since a rule loads only when a matching file is read.

**A run's findings live in one comment on the ticket,** replaced in place: each finding's id, the agent that filed it, its state, and the fix rounds spent.
Why the tracker: it is where a compaction, a dead session and another machine all find it, and a file on one machine's disk is none of those. The rounds converge by these rules:

- **The set of findings only shrinks once a round starts.** A recheck answers the ids its round carried, and a finding it adds is not recorded. A recheck that may add findings never shows a loop converging; a defect a fix introduces is left to the gate and the review.
- **A low finding is a note:** three per agent at most, listed apart, never verified, fixed or rechecked, so a round's work goes to what breaks something.
- **A verdict counts only with its evidence.** A refutation names the file and line that refute it, or the finding holds. A finding the ticket cannot settle is answered `needs-design`: a question for the user, which no fixer takes.
- **Progress is a commit that changed something.** At most three rounds per checking agent, and none after a round that fixed nothing or left no new commit.

**A single ticket is checked once.** Its checker, rules agent and verifier hold the whole diff to the ticket's lines, and the run goes from the pull request to the acceptance walk. A review runs inside a run only for an epic's batch, where it reads what no per-ticket checker saw: the tickets together.

**Skill text loads when its path is taken.** What only an epic needs, the findings' rules and the templates are references a run reads when it reaches them, so a single ticket's conductor carries none of them.

**With nothing to enforce them, the skills are written to be followed.** They are held to Anthropic's authoring guidance for skills and subagents. The rules that must hold all run long open the skill, as standing instructions, inside what a skill keeps after a compaction; each step names the artefact it leaves on the tracker, and the next starts by finding it; a fragile sequence is given as exact commands and every comment, brief and pull request body as a template. The guidance's own answer for a rule that must hold every time is a hook, which is `flow`'s.

**The skills are measured by an eval suite, run with Anthropic's own command.** `claude plugin eval` starts a fresh session with the plugin loaded, in a prepared situation, and grades the decision it takes; the suite is the plugin's `evals/` folder, one case per decision a hook would otherwise hold, and its README names the pages that document the mechanism.
Why the standard command and nothing of our own around it: the format, the isolation and the baseline without the plugin are Anthropic's to keep working. Its limits are accepted: a run's sandbox refuses writes into a workspace's `.git`, so no case covers a build or a push, and stand-ins exist only for MCP servers, so the suite's one device is a `gh` on the run's `PATH` that answers from fixtures. An eval measures what sessions do; it refuses nothing.

### The pipeline uses what Claude Code already ships

A stage reaches for a built-in before writing its own: `/security-review` feeds the security reviewer, the LSP tool gives the writing and checking agents diagnostics and references where a code-intelligence plugin is installed, the Monitor tool waits for CI instead of a polling loop, and a push notification tells the user when a run stops on them.
Two are kept out on purpose: `isolation: worktree` branches from the default branch, where an epic builds on its batch branch, and `/code-review --fix` would apply fixes outside the findings' rounds.
`/simplify` and `/run` are left out until it is shown that the model can invoke them, which their documentation does not say.

### Only what earns its place ships

An item ships when nothing built in does its job, and its measured cost is worth its outcome.
A workflow stage that a later stage, or the calling session, already covers is removed rather than kept as a safety net.

## Rejected

- **One marketplace for the public and the private plugins.** A marketplace is one repository with one visibility, and listing the private plugins by reference leaves entries no stranger can install.
- **APM packages deployed into each project.** Every project carried its own copy, and an update reached a project only when someone re-ran the install there.
- **`lean` declaring `ds` in its `plugin.json` `dependencies`.** It would install the design skills on every machine, UI or not; the design gate instead stops and names the install command when a project with a design section lacks the plugin.
- **Copying skills onto each machine from a config repository.** It is the same copy problem one level up, with no namespace and no version.
- **A last fix round on a stronger model than the fixer's own.** It needs an agent that runs on two models, and a round is judged by what it changed, not by which model wrote it.
- **Hooks, a findings ledger and an item resolver as scripts in `lean`.** They made it a second enforced pipeline beside `flow`, needed Node and a minimum Claude Code version on every machine, and started a process on every tool call below a run; the rules are the skills' text and the findings a comment on the ticket.
- **`direct`, `solo`, `easy` or `my` as the name of the skills-only pipeline.** `direct` and `solo` each need a sentence to explain, `easy` is a judgement, and `my` names the owner, which the marketplace already does.
- **Keeping `relay` as the name of the workflow-conducted pipeline.** It named a run's legs, which a run no longer has; `flow` names what conducts a run, in the word the plugin's own records already use for a run's order.
- **Leaving the model to start a skill from a phrase, with the two pipelines told apart by their descriptions.** A description is a hint the model weighs, not a rule, and two plugins that do one job describe it in the same words.
- **Reviewing a single ticket's pull request after its check.** Both readers hold the same diff on the same head to the same lines, each with a rules agent and a verifier behind it.

## Left open

- **A plugin per concern, such as a separate `git` or `release` plugin.** Reopens when a project wants one of the pipeline's skills without the rest.
- **A forge other than GitHub.** The forge port has one adapter, GitHub's, and the skills drive `gh`; another forge needs its adapter and the skills' forge lines. Reopens when an adopter on another forge asks.
- **Which conductor one merged pipeline keeps:** the session's, as `lean` has it, or the workflow's, as `flow` has it. Both ship until the comparison settles it. Reopens once each has built ten tickets, on the status `flow` posts and the findings comment `lean` keeps for like tickets.
- **A verifier only for `high` findings, and no walk for a product without a UI whose gate ran every scenario.** Each trades a check for speed with no run to show what it would lose. Reopens when the findings comments of ten tickets show how many findings the verifier refutes, and how many walks found what the gate had not.

## References

`claude plugin validate .` checks every manifest and every skill, agent and workflow they ship.
`npm --prefix plugins/flow/dev test` states the run record's, the gate's, the workflow's and the hooks' rules. `lean`'s rules are its skills' and agents' text, measured by `claude plugin eval` over `plugins/lean/evals/`, as [Test plugins with evals](https://code.claude.com/docs/en/plugin-evals.md) documents.
