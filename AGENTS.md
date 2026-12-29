# AGENTS.md

Instructions for AI agents working on this repository: the `dsaenz` marketplace of Claude Code plugins.

## What lives here

- `.claude-plugin/marketplace.json` lists the plugins; each plugin is a directory under `plugins/` with its own `.claude-plugin/plugin.json` and `README.md`.
- `sdlc` is the delivery pipeline, `ds` the Claude Design handoff. They meet at one seam: `/sdlc:run`'s design gate calls `/ds:handoff`, and nothing in `ds` calls back.
- `relay` is the same pipeline conducted by a workflow that runs one flow from the top over the answers a run holds. It shares no code with `sdlc`, which is skills and agents only and holds its rules as text, where `relay` holds them in code; `sdlc` is not changed by work on `relay`.
- The project template the plugins read from is [agent-sdlc](https://github.com/dsaenztagarro/agent-sdlc). A change to a contract a plugin reads from an adopter's `AGENTS.md` lands there in a pull request of its own.

## Commands

```bash
claude plugin validate .
npm --prefix plugins/relay/dev ci && npm --prefix plugins/relay/dev test
npm --prefix plugins/relay/dev run typecheck
npm --prefix plugins/relay/dev run build:check    # the committed workflow bundle equals its sources; `run build` rewrites it
(cd plugins/sdlc && claude plugin eval . --scaffold --allow-tools Bash --no-publish)    # real sessions on your login, so it costs money; a sandboxed shell cannot log them in
```

## Rules

- **Decision records** live in `docs/adr/`, one per theme, amended in place, following [agent-sdlc's convention](https://github.com/dsaenztagarro/agent-sdlc/blob/master/docs/adr/README.md). What ships, and how, is the distribution record.
- **The public boundary is a stranger's machine:** nothing here names a home-directory path, an employer, a tracker site, a product or a secret's location.
- **Tests are the specification** for `relay`'s scripts and hooks. `sdlc` and `ds` skills are text: `sdlc` ships no script and no hook.
- **Markdown prose is one line per paragraph** (or semantic line breaks), and diagrams are plain ASCII.

## Development workflow

One coherent change is one branch, in its own worktree, and one pull request with a Conventional Commit title, squashed with that title. The CHANGELOG follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and a release is cut with `/sdlc:release`.

Every pull request opens with `## Sequence`: its ticket, if any, the previous pull request and the next.
