// The hooks: what they write to a run's record, and what they refuse. Their
// contract is the one the capture on the ticket recorded: a workflow agent's
// answer arrives as a StructuredOutput call carrying the agent's type, its
// stop as SubagentStop, a launch as the Workflow call, and the workflow's
// agents never pass through the Agent tool. Without these hooks, a launch's
// answers would reach the record only through the workflow's journal, and
// nothing would stop a push before the gate, or a fixer sent by hand.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, test } from 'vitest';
import { round } from '../scripts/gate.mts';
import { decide } from '../scripts/guard.mts';
import { args } from '../scripts/run/lifecycle.mts';
import { PLUGIN, WORKFLOW } from '../scripts/run/model.mts';
import { RunRecord, layout, roundFile } from '../scripts/run/record.mts';
import { FINDING, buildLeg, folder, git, planLeg, run, take, write, type Run } from './run-fixture.mts';
import { run as conduct } from '../workflows/src/legs.mts';
import { SESSION, hook, leg, runtime, world, type Answerer } from './workflow-harness.mts';

const plugin = path.resolve(import.meta.dirname, '..');
const fixture = (name: string) => JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', `${name}.json`), 'utf-8'));
const refusal = (decision: any): string | null => decision?.hookSpecificOutput?.permissionDecision === 'deny' ? decision.hookSpecificOutput.permissionDecisionReason : null;
const bash = (r: Run, command: string, agent: Record<string, string> = {}) =>
  refusal(decide({ hook_event_name: 'PreToolUse', tool_name: 'Bash', session_id: SESSION, cwd: r.record.folder, tool_input: { command }, ...agent }));
const AGENT = { agent_id: 'a1', agent_type: 'relay:fixer' };

/** Start the shipped workflow on the next launch's arguments, through the hook. */
function started(r: Run, session = SESSION): Record<string, any> {
  const printed = args(r.record, '/plugin/scripts');
  hook(r, { ...fixture('post-tool-use-workflow'), session_id: session, cwd: r.record.folder, tool_input: { name: `${PLUGIN}:${WORKFLOW}`, args: printed, script: 'export const meta = {}\n' } });
  return printed;
}

describe('recording a launch', () => {
  test('a workflow agent\'s answer is recorded with its label, its launch and its agent type', () => {
    const r = run();
    const printed = started(r);
    const answer = { label: 'plan', launch: printed.launch, summary: 'one step', steps: [{ agent: 'implementer', repo: 'api', step: 'add the total' }] };
    hook(r, { ...fixture('post-tool-use-structured-output'), cwd: r.record.folder, agent_type: 'relay:planner', tool_input: answer });
    hook(r, { ...fixture('post-tool-use-structured-output'), cwd: r.record.folder, agent_type: 'relay:planner', tool_input: { ...answer, launch: 'another' } });
    hook(r, { ...fixture('subagent-stop-workflow-agent'), cwd: r.record.folder, agent_type: 'relay:planner' });

    const recorded = r.record.events.filter((e) => e.event === 'answer');
    expect(recorded).toEqual([expect.objectContaining({ agentType: 'relay:planner', output: answer })]);
    expect(r.record.events.filter((e) => e.event === 'agent-stopped')).toEqual([expect.objectContaining({ agentType: 'relay:planner' })]);
    expect(take(r)).toEqual({ took: ['plan'], refused: [], unfinished: [] });
  });
});

describe('the files only the scripts write', () => {
  test('a file only the scripts write is refused to every session and agent', () => {
    const r = run({ straight: true });
    planLeg(r);
    buildLeg(r);
    const owned = [layout(r.record.folder).record, roundFile(r.record.folder, 1)];
    const free = [path.join(r.worktree, 'a.rb'), layout(r.record.folder).brief];
    const edit = (file: string, tool: string, who: Record<string, string>) => refusal(decide({
      hook_event_name: 'PreToolUse', tool_name: tool, cwd: r.record.folder, session_id: SESSION, ...who,
      tool_input: tool === 'NotebookEdit' ? { notebook_path: file } : { file_path: path.relative(r.record.folder, file) },
    }));
    for (const who of [{}, AGENT, { agent_id: 'a2', agent_type: 'general-purpose' }]) {
      for (const tool of ['Edit', 'Write', 'NotebookEdit']) {
        for (const file of owned) expect(edit(file, tool, who), `${tool} ${file}`).toMatch(/^Only relay's scripts write/);
        for (const file of free) expect(edit(file, tool, who), `${tool} ${file}`).toBeNull();
      }
    }
  });
});

describe('outward steps', () => {
  test('no plugin agent pushes, merges or writes the shared stash', () => {
    const r = run();
    for (const command of ['git push', `git -C ${r.worktree} push origin HEAD`, 'gh pr merge 3 --squash', 'gh api -X PUT repos/o/r/pulls/3/merge', 'git stash', 'git stash pop', `git -C ${r.worktree} stash push -m wip`]) {
      expect(bash(r, command, AGENT), command).not.toBeNull();
    }
    for (const command of ['git stash list', 'git stash show -p', 'git status', 'git commit -m "fix F1"']) expect(bash(r, command, AGENT), command).toBeNull();
    expect(bash(r, 'git stash')).toBeNull();
  });

  test('a push is refused until the gate ran green on HEAD, or red with its rounds spent', () => {
    const r = run({ straight: true });
    const push = `git -C ${r.worktree} push origin HEAD`;
    planLeg(r);
    expect(bash(r, push)).toMatch(/the gate has not run on HEAD/);
    buildLeg(r);
    expect(bash(r, push)).toBeNull();
    expect(bash(r, `cd ${r.worktree} && git push`)).toBeNull();
    write(r.worktree, { 'a.rb': 'total = 9\n' });
    git(r.worktree, 'commit', '-qam', 'later');
    expect(bash(r, push)).toMatch(/the gate has not run on HEAD/);
    expect(bash(r, `cd ${r.worktree} && git push`)).toMatch(/the gate has not run on HEAD/);
    expect(bash(r, 'git push', { cwd: folder() })).toBeNull();
    git(r.worktree, 'checkout', '-qb', 'relay/12');
    expect(bash(r, 'git -C ../api push origin relay/12', { cwd: path.resolve(r.record.folder, '..', '..', '..') })).toMatch(/the gate has not run on HEAD/);
    r.record.append('abandoned', { why: 'replaced' });
    expect(bash(r, 'git push origin relay/12', { cwd: path.resolve(r.record.folder, '..', '..', '..') })).toBeNull();

    const red = (rounds: number) => {
      const s = run({ straight: true, rounds });
      planLeg(s);
      buildLeg(s);
      write(s.worktree, { broken: '' });
      git(s.worktree, 'add', 'broken');
      git(s.worktree, 'commit', '-qm', 'breaks the check');
      round(s.record);
      return bash(s, `git -C ${s.worktree} push origin HEAD`);
    };
    expect(red(2)).toMatch(/the gate is red and 2 of its fix rounds are left/);
    expect(red(0)).toBeNull();
  }, 20_000);

  test('a pull request is refused until every check before publish finished', () => {
    const r = run({ straight: true });
    git(r.worktree, 'checkout', '-qb', 'relay/12');
    const session = { cwd: path.resolve(r.record.folder, '..', '..', '..') };
    const opens = [
      [`cd ${r.worktree} && gh pr create --fill`, {}],
      ['gh pr create --repo o/api --head relay/12 --fill', session],
      ['gh api -X POST repos/o/api/pulls -f head=relay/12 -f base=main -f title=total', session],
    ] as const;
    planLeg(r);
    for (const [open, where] of opens) expect(bash(r, open, where), open).toMatch(/^12's pull request may not be opened yet: implement, verify, review, judge, prove have not finished/);
    expect(bash(r, 'gh pr create --repo o/web --head relay/13 --fill', session)).toBeNull();
    buildLeg(r, [FINDING]);
    for (const [open, where] of opens) expect(bash(r, open, where), open).toBeNull();
  });

  test('a fixer the session dispatches is refused', () => {
    const r = run();
    const dispatch = (subagent_type: string, who: Record<string, string> = {}) =>
      refusal(decide({ hook_event_name: 'PreToolUse', tool_name: 'Agent', session_id: SESSION, cwd: r.record.folder, tool_input: { subagent_type, prompt: 'fix F1' }, ...who }));
    expect(dispatch('relay:fixer')).toMatch(/^A relay fixer takes a fix round the build-nodes workflow opens/);
    expect(dispatch('Relay:Fixer', { agent_id: 'a1', agent_type: 'general-purpose' })).not.toBeNull();
    expect(dispatch('relay:reviewer')).toBeNull();
  });
});

describe('ending a turn', () => {
  test('a turn ending while a launch runs is a wait; one ending with a launch not ingested is held', () => {
    const r = run({ straight: true });
    planLeg(r);
    started(r);
    const stop = (name: string, more: Record<string, unknown> = {}) => decide({ ...fixture(name), session_id: SESSION, cwd: r.record.folder, ...more }) as any;

    expect(stop('stop-workflow-running')).toBeNull();
    expect(stop('stop-idle')).toEqual({ decision: 'block', reason: expect.stringContaining('is not ingested: `run-record.mts ingest 12`') });
    expect(stop('stop-idle', { stop_hook_active: true })).toBeNull();
    expect(stop('stop-idle', { session_id: 'another-session' })).toBeNull();
    r.record = new RunRecord(r.record.folder);
    take(r);
    expect(stop('stop-idle')).toBeNull();
  });
});

describe('an ended run', () => {
  test('the guards act only on open runs, listed in one place', () => {
    const source = fs.readFileSync(path.join(plugin, 'scripts', 'guard.mts'), 'utf-8');
    expect(source).toMatch(/\bopenRuns\(/);
    expect(source.match(/(?<![\w.])runs\(|\.ended\b/g) ?? []).toEqual([]);
  });

  test('an abandoned run holds no turn, whatever launch it left', () => {
    const r = run({ straight: true });
    planLeg(r);
    started(r);
    r.record.append('abandoned', { why: 'replaced by another approach' });
    expect(decide({ ...fixture('stop-idle'), session_id: SESSION, cwd: r.record.folder })).toBeNull();
  });
});

describe('a leg launched again', () => {
  test('a leg launched again after it stopped is held until it is ingested', async () => {
    const r = run({ straight: true });
    planLeg(r);
    const judgeDies: Answerer = (label) => (label.parts.agent === 'judge' ? null : { findings: [], notes: [] });
    await leg(r, world(r, { check: judgeDies }));
    const printed = started(r);
    await conduct(printed, runtime(world(r), r).rt);
    const stop = () => decide({ ...fixture('stop-idle'), session_id: SESSION, cwd: r.record.folder }) as any;

    expect(stop()).toEqual({ decision: 'block', reason: expect.stringContaining('is not ingested: `run-record.mts ingest 12`') });
    r.record = new RunRecord(r.record.folder);
    take(r);
    expect(stop()).toBeNull();
  });
});

describe('the hooks themselves', () => {
  const config = JSON.parse(fs.readFileSync(path.join(plugin, 'hooks', 'hooks.json'), 'utf-8')).hooks;

  test('every hook that guards a tool call blocks when the hook itself fails', () => {
    const guards = config.PreToolUse.flatMap((entry: any) => entry.hooks.map((h: any) => ({ matcher: entry.matcher, onFailure: h.onFailure })));
    expect(guards.length).toBeGreaterThan(0);
    expect(guards.every((g: any) => g.onFailure === 'block')).toBe(true);
    expect(guards.flatMap((g: any) => g.matcher.split('|')).sort()).toEqual(['Agent', 'Bash', 'Edit', 'NotebookEdit', 'Write']);
    const failed = spawnSync('node', [path.join(plugin, 'scripts', 'guard.mts')], { input: 'not an event', encoding: 'utf-8' });
    expect(failed.status).not.toBe(0);
    expect(failed.stdout).toBe('');
  });

  test('a session below no run folder starts no Node', () => {
    const commands = [...new Set(Object.values(config).flatMap((entries: any) => entries.flatMap((e: any) => e.hooks.map((h: any) => h.command as string))))];
    const fake = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-node-'));
    const marker = path.join(fake, 'started');
    fs.writeFileSync(path.join(fake, 'node'), `#!/bin/sh\ntouch "${marker}"\n`, { mode: 0o755 });
    const inside = (cwd: string, command: string) => {
      fs.rmSync(marker, { force: true });
      spawnSync('sh', ['-c', command], { cwd, input: '{}', env: { ...process.env, PWD: cwd, PATH: `${fake}:${process.env.PATH}`, CLAUDE_PLUGIN_ROOT: plugin } });
      return fs.existsSync(marker);
    };
    const outside = folder();
    const below = folder();
    fs.mkdirSync(path.join(below, '.relay', 'runs', '12'), { recursive: true });
    for (const command of commands) {
      expect(inside(outside, command), command).toBe(false);
      expect(inside(path.join(below, '.relay', 'runs', '12'), command), command).toBe(true);
    }
  });
});
