# claude-plugins

My Claude Code plugins, published as the `dsaenztagarro` marketplace.

```bash
claude plugin marketplace add dsaenztagarro/claude-plugins
```

| Plugin | Does | Install |
|---|---|---|
| [`sdlc`](plugins/sdlc/README.md) | the delivery pipeline on the issue tracker: plan, build, amend, review, close, pause, resume, release and roadmap | `claude plugin install sdlc@dsaenztagarro` |
| [`ds`](plugins/ds/README.md) | the Claude Design handoff: design repositories, briefs, reading an export back and adopting it | `claude plugin install ds@dsaenztagarro` |
| [`relay`](plugins/relay/README.md) | the same pipeline conducted by a workflow: a signed-off ticket to a pull request as one flow, with a person's checkpoint where it waits | `claude plugin install relay@dsaenztagarro` |

Each plugin's README lists its skills and agents.
A plugin is installed once per machine, never copied into a project: every project on the machine reads the same copy, and `claude plugin update` moves them all.

The project template these plugins read from, `AGENTS.md` and its routing table, the bounded decision records and the testing rule, is [agent-sdlc](https://github.com/dsaenztagarro/agent-sdlc).

## Developing

```bash
claude plugin validate .                                   # every manifest, skill, agent and workflow
npm --prefix plugins/sdlc/dev ci && npm --prefix plugins/sdlc/dev test
npm --prefix plugins/sdlc/dev run typecheck
npm --prefix plugins/relay/dev ci && npm --prefix plugins/relay/dev test
npm --prefix plugins/relay/dev run typecheck && npm --prefix plugins/relay/dev run build:check
```

To use the plugins you are changing, add the marketplace from a clone instead of from GitHub; the install names stay `sdlc@dsaenztagarro`, `ds@dsaenztagarro` and `relay@dsaenztagarro`.

```bash
claude plugin marketplace add <path-to-clone>
claude plugin install sdlc@dsaenztagarro
```

A directory marketplace's plugin is read from its folder, never copied, so an edit takes effect at the next session start or `/reload-plugins`, with no `claude plugin update`.
Keep that clone on `master` and make changes in worktrees: every session then runs what has merged.

To try a branch before it merges, start one session on its worktree; the session-only copy replaces the installed plugin of the same name for that session alone.

```bash
claude --plugin-dir <worktree>/plugins/sdlc
```

## License

[MIT](LICENSE) © David Saenz
