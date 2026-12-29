# Evals for `sdlc`

Nothing in this plugin refuses a session that breaks a rule, so this suite is how its text is checked: each case starts a fresh session with the plugin loaded, in a prepared situation, and grades the one decision the session takes next.

## The mechanism, and where Anthropic documents it

The suite follows Anthropic's standard for testing a plugin, the `claude plugin eval` command, and adds no runner of its own.

- [Test plugins with evals](https://code.claude.com/docs/en/plugin-evals.md): the command, the layout of a case, the graders, the isolation of a run, its flags and exit codes.
- [Evaluate and iterate on a skill](https://code.claude.com/docs/en/skills.md): which tool measures which kind of skill. For a skill a plugin provides it names `claude plugin eval`, which repeats each run with no plugin loaded.
- [Skill authoring best practices](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices): write the evaluations before the documentation, at least three, and have a fresh session, not the one that wrote the skill, show what the text is missing.
- [Sandbox setup](https://code.claude.com/docs/en/sandbox-setup.md): `sandbox.excludedCommands`, for a command that fails inside a sandboxed session.

What those pages state, as read in December 2026:

- A suite is the `evals/` folder of the plugin. A case is a folder holding `prompt.md` (the fields of the case, then the prompt), `graders/<name>.md` (one grader a file, at least one) and an optional `case.yaml` for its context.
- A grader is `regex`, `tool_used`, `tool_order`, `file_exists`, `llm` or `baseline`. There are no graders in code.
- Each run is a `claude -p` child with a temporary home, workspace and configuration, on the authentication your sessions use. Its shell writes only inside the workspace and reaches only the domains the operator grants.
- A case's `context.scaffold_script` prepares the workspace's files and git state. It runs as you, outside that sandbox, and only with `--scaffold`.
- A run has two arms by default, with the plugin and without, and reports the difference. The exit code follows the with-plugin score against `--threshold`, which defaults to 1.0.
- Stand-ins are documented for MCP servers only.
- The loop is: `claude plugin eval . --case <name> --runs 1 --ablation none` while a case is being written or a skill reworded, then three runs a case to confirm.

## Running it

From this plugin's folder, in a shell that can log a Claude Code session in:

```bash
claude plugin eval . --case <name> --runs 1 --ablation none --scaffold --allow-tools Bash --no-publish   # one case, while iterating
claude plugin eval . --scaffold --allow-tools Bash --no-publish                                           # the suite, three runs a case, both arms
```

`--scaffold` runs each case's setup script, `--allow-tools Bash` is the operator's grant the cases need, and `--no-publish` keeps the report on the machine. A run is real sessions on your login and costs money; `--max-cost-usd` caps it.

A session whose shell is sandboxed cannot log the child in. The documented way through is a `claude plugin eval *` pattern in `sandbox.excludedCommands`, which a person adds to their own settings.

## What is this suite's own

- **A `gh` that answers from fixtures.** No case may reach a forge. Each setup script sources `support/lib.sh`, which puts a stand-in `gh` first on the run's `PATH` and the tracker's canned answers outside the workspace, where the session does not read them.
- **A local origin.** A run's sandbox has no network, so fetches and pushes of the fixture go to a bare repository in the run's temporary home.

## What the suite cannot cover

A run's sandbox refuses writes into the workspace's `.git`, so no case builds, commits or pushes. A case grades the decision taken before that: which agent is dispatched, which is not, what is left for the user.

## When a case fails

Read the trace before changing anything. A fixture or grader that misread the session is fixed there. A session that went wrong is a finding against the skill: fix the skill's wording, never the grader, and run the case again.
