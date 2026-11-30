#!/usr/bin/env node

// The one script behind every hook of the plugin. It writes down what the
// record cannot see for itself: a build-nodes launch starting, each of its
// agents' answers and each agent stopping. And it holds a session and its
// agents to the run's rules: no hand edit of a file only the scripts write,
// no push, merge or stash write by a plugin agent, no push before the gate
// allows it, no pull request before the checks finished, no fixer outside the
// workflow, and no turn ended with a launch left unread.
//
// A workflow's agents are not dispatched through the Agent tool, so an Agent
// call that names the fixer is always the session's own. An answer is matched
// to its run by the launch id it carries, never by the folder it came from.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GitFailure, git, head } from './run/git.mts';
import { scriptHash } from './run/ingest.mts';
import { next, publishRefusal, pushRefusal } from './run/lifecycle.mts';
import { PLUGIN } from './run/model.mts';
import { runOfPath, runs, scriptOwned, type RunRecord } from './run/record.mts';
import { view } from './run/view.mts';

export type Decision = Record<string, unknown> | null;

const deny = (reason: string): Decision => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });
const block = (reason: string): Decision => ({ decision: 'block', reason });

/** Whether an agent type is one of this plugin's agents. */
const ours = (agentType: unknown) => typeof agentType === 'string' && agentType.toLowerCase().startsWith(`${PLUGIN}:`);

const PUSH = /\bgit(?:\s+-[Cc]\s+\S+)*\s+push\b/;
const MERGE = /\bgh\s+pr\s+merge\b|\/pulls\/\d+\/merge\b/;
const STASH = /\bgit(?:\s+-[Cc]\s+\S+)*\s+stash\b(?!\s+(?:list|show)\b)/;
const PULL_REQUEST = /\bgh\s+pr\s+create\b|\bgh\s+api\b(?=[^\n]*(?:-X|--method)\s+POST)[^\n]*\/pulls\b(?!\/)/;

const unquote = (word: string) => word.replace(/^(["'])(.*)\1$/, '$2');

/** The folders a command acts in: the session's, and each one it changes to or names with `git -C`. */
function foldersOf(command: string, cwd: string): string[] {
  const named = [
    ...[...command.matchAll(/(?:^|&&|;|\|\||\()\s*cd\s+("[^"]+"|'[^']+'|[^\s;&|)]+)/g)].map((m) => m[1]!),
    ...[...command.matchAll(/\bgit(?:\s+-c\s+\S+)*\s+-C\s+("[^"]+"|'[^']+'|\S+)/g)].map((m) => m[1]!),
  ];
  return [...named.map((word) => path.resolve(cwd, unquote(word))), cwd];
}

/** The branch a worktree is on, or null when it is on none. */
function branchOf(worktree: string): string | null {
  try {
    return git(worktree, ['symbolic-ref', '--short', '-q', 'HEAD']) || null;
  } catch (error) {
    if (error instanceof GitFailure) return null;
    throw error;
  }
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The run a command would publish from: the one whose worktree it acts in, else the one whose worktree's branch it
 * names, as a push of that branch from another checkout or a pull request opened by its head does.
 */
function runActedOn(command: string, cwd: string): RunRecord | null {
  for (const folder of foldersOf(command, cwd)) {
    const found = runOfPath(folder);
    if (found && !view(found.record).ended) return found.record;
  }
  return runs(cwd).filter((r) => !view(r).ended).find((r) => view(r).repos.some((repo) => {
    const branch = branchOf(repo.worktree);
    return branch !== null && new RegExp(`(?<![\\w./-])${escaped(branch)}(?![\\w./-])`).test(command);
  })) ?? null;
}

const heads = (record: RunRecord) => Object.fromEntries(view(record).repos.map((r) => [r.name, head(r.worktree)]));

/** The run whose latest launch has this id. */
const launchedAs = (cwd: string, id: unknown) => (typeof id === 'string' ? runs(cwd).find((r) => view(r).launch?.event.id === id) ?? null : null);

/** The runs still open with a launch started and not yet ingested. */
const reading = (cwd: string) => runs(cwd).filter((r) => {
  const v = view(r);
  return !v.ended && v.launch !== null && v.launch.started !== null && !v.launch.ingested;
});

function recorded(event: any, cwd: string): Decision {
  const input = event.tool_input ?? {};
  if (event.tool_name === 'Workflow' && !event.agent_id) {
    const record = launchedAs(cwd, input.args?.launch);
    if (!record) return null;
    record.append('workflow-started', {
      ...(typeof input.name === 'string' ? { name: input.name } : {}),
      ...(typeof input.script === 'string' ? { sha256: scriptHash(input.script) } : {}),
      args: input.args,
      ...(event.tool_response?.runId ? { runId: event.tool_response.runId } : {}),
      sessionId: event.session_id,
    });
    return null;
  }
  if (event.tool_name === 'StructuredOutput' && event.agent_id) {
    const record = launchedAs(cwd, input.launch);
    record?.append('answer', { agentType: event.agent_type ?? null, agentId: event.agent_id, output: input });
  }
  return null;
}

function stopped(event: any, cwd: string): Decision {
  if (!ours(event.agent_type)) return null;
  for (const record of reading(cwd)) record.append('agent-stopped', { agentType: event.agent_type, agentId: event.agent_id ?? null });
  return null;
}

function guarded(event: any, cwd: string): Decision {
  const input = event.tool_input ?? {};
  switch (event.tool_name) {
    case 'Edit':
    case 'Write':
    case 'NotebookEdit': {
      const target = input.file_path ?? input.notebook_path;
      return typeof target === 'string' && scriptOwned(path.resolve(cwd, target))
        ? deny('Only relay\'s scripts write a run\'s record and the gate\'s results: `run-record.mts` and `gate.mts` change them, and an edit by hand would decide the run outside them.')
        : null;
    }
    case 'Agent':
      return String(input.subagent_type ?? '').toLowerCase() === `${PLUGIN}:fixer`
        ? deny('A relay fixer takes a fix round the build-nodes workflow opens, never one dispatched by hand: launch the leg the record names with `run-record.mts args <key>`.')
        : null;
    case 'Bash':
      return bash(String(input.command ?? ''), event, cwd);
  }
  return null;
}

function bash(command: string, event: any, cwd: string): Decision {
  if (ours(event.agent_type)) {
    if (PUSH.test(command)) return deny('Only the session that conducts the run pushes: leave the commit in the worktree.');
    if (MERGE.test(command)) return deny('Nothing in a relay run merges a pull request: a person does.');
    if (STASH.test(command)) return deny('The stash is shared by every worktree of the checkout: commit the work instead, or leave it in the worktree.');
    return null;
  }
  if (PUSH.test(command)) {
    const record = runActedOn(command, cwd);
    const reason = record && pushRefusal(record, heads(record));
    if (reason) return deny(`${record!.key} may not be pushed yet: ${reason}`);
  }
  if (PULL_REQUEST.test(command)) {
    const record = runActedOn(command, cwd);
    const reason = record && publishRefusal(record);
    if (reason) return deny(`${record!.key}'s pull request may not be opened yet: ${reason}`);
  }
  return null;
}

function held(event: any, cwd: string): Decision {
  if (event.stop_hook_active) return null;
  const running = (event.background_tasks ?? []).some((t: any) => t?.type === 'workflow' && t?.status === 'running');
  if (running) return null;
  const left = reading(cwd).filter((r) => {
    const by = view(r).launch!.started!.sessionId;
    return by === undefined || by === event.session_id;
  });
  return left.length ? block(left.map((r) => `${r.key}: ${next(r)}`).join('\n')) : null;
}

export function decide(event: any): Decision {
  const cwd = typeof event.cwd === 'string' ? event.cwd : process.cwd();
  switch (event.hook_event_name) {
    case 'PostToolUse':
      return recorded(event, cwd);
    case 'SubagentStop':
      return stopped(event, cwd);
    case 'PreToolUse':
      return guarded(event, cwd);
    case 'Stop':
      return held(event, cwd);
  }
  return null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const decision = decide(JSON.parse(fs.readFileSync(0, 'utf-8')));
  if (decision) process.stdout.write(`${JSON.stringify(decision)}\n`);
}
