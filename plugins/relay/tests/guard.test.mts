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
import { ROADMAP, drive, forge, tracker } from './drive-fixture.mts';
import { decisionsBody } from '../scripts/run/drive-design.mts';
import { printReplan } from '../scripts/run/drive-audit.mts';
import { DriveRecord } from '../scripts/run/record.mts';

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
  test('an agent\'s commit, amend and reset are not refused, and its push and stash write are', () => {
    const r = run();
    const allowed = ['git commit -m "fix F1"', 'git commit --amend --no-edit', `git -C ${r.worktree} reset --hard HEAD~1`, 'git reset --soft HEAD~2', 'git merge origin/main', 'git stash list', 'git stash show -p', 'git status'];
    for (const command of allowed) expect(bash(r, command, AGENT), command).toBeNull();
    for (const command of ['git push', `git -C ${r.worktree} push origin HEAD`]) expect(bash(r, command, AGENT), command).toMatch(/^Only `run-record\.mts publish` pushes a run's work: leave it in the worktree, committed or not/);
    for (const command of ['git stash', 'git stash pop', `git -C ${r.worktree} stash push -m wip`]) expect(bash(r, command, AGENT), command).toMatch(/^The stash is shared by every worktree of the checkout: leave the work in the worktree, committed or not/);
    expect(bash(r, 'git stash')).toBeNull();
  });

  test('a raw push or pull request is refused while a run below the session is open', () => {
    const r = run();
    const session = { cwd: path.resolve(r.record.folder, '..', '..', '..') };
    const raw = [
      ['git push', {}],
      [`git -C ${r.worktree} push origin HEAD`, session],
      [`cd ${r.worktree} && git push`, session],
      ['git push origin relay/12', session],
      ['git push origin HEAD:refs/heads/anything', session],
      [`cd ${r.worktree} && gh pr create --fill`, session],
      ['gh pr create --repo o/web --head other --fill', session],
      ['gh api repos/o/api/pulls -f head=relay/12 -f base=main -f title=total', session],
      ['gh api -X POST repos/o/api/pulls --input body.json', session],
      ['gh api --method=POST repos/o/api/pulls', session],
    ] as const;
    for (const [command, where] of raw) expect(bash(r, command, where), command).toMatch(/^A relay run is open here \(12\): .*`run-record\.mts publish 12 --title "<title>" --summary "<summary>"`/);
    for (const command of ['gh api repos/o/api/pulls', 'gh api -X GET repos/o/api/pulls -f state=open', 'gh api repos/o/api/pulls/3/comments -f body=ok', 'gh pr list', 'gh pr view 3', 'git status', 'git commit -m total']) {
      expect(bash(r, command, session), command).toBeNull();
    }
    expect(bash(r, 'git push', { cwd: folder() })).toBeNull();
  });

  test('words a command quotes, a title or a note, are no push or pull request', () => {
    const r = run();
    const said = [
      `run-record.mts publish 12 --title "fix(guard): refuse a raw git push" api=body.md`,
      `run-record.mts status 12 'do not git push from the implementer, nor gh pr create'`,
      'git commit -m "explain gh api repos/o/api/pulls -f head=x"',
    ];
    for (const command of said) {
      expect(bash(r, command), command).toBeNull();
      expect(bash(r, command, AGENT), command).toBeNull();
    }
    const opened = [
      'git -C "a folder" push',
      `git commit -m 'wip' && git push`,
      'gh api "repos/o/api/pulls" -X POST -f head=relay/12 -f base=main -f title=x',
      `gh api 'repos/{owner}/{repo}/pulls' -f head=relay/12`,
      `cat > body.md <<'EOF'\nThe run's change\nEOF\ngh pr create --title 'feat: x' --body-file body.md`,
    ];
    for (const command of opened) expect(bash(r, command), command).not.toBeNull();
    expect(bash(r, `gh api -X PUT 'repos/o/api/pulls/3/merge'`, AGENT)).not.toBeNull();
  });

  const MERGES = ['gh pr merge 3 --squash', 'gh pr merge --auto', `gh api -X PUT repos/o/api/pulls/3/merge`, 'gh pr ready 3'];
  const MUTATIONS = ['mergePullRequest', 'enablePullRequestAutoMerge', 'markPullRequestReadyForReview'];
  const graphql = (mutation: string) => `gh api graphql -f query='mutation { ${mutation}(input: {pullRequestId: "PR_1"}) { clientMutationId } }'`;

  test("the session's merge is refused while a run is open", () => {
    const r = run();
    const session = { cwd: path.resolve(r.record.folder, '..', '..', '..') };
    for (const command of [...MERGES, `cd ${r.worktree} && gh pr merge 3`]) {
      expect(bash(r, command, session), command).toMatch(/^A relay run is open here \(12\): .*`run-record\.mts publish 12 .*a person merges the published pull request/);
    }
    for (const command of ['gh pr view 3', 'gh pr list', 'gh api repos/o/api/pulls/3', 'gh pr comment 3 --body "gh pr merge later"']) expect(bash(r, command, session), command).toBeNull();
    r.record.append('closed');
    for (const command of MERGES) expect(bash(r, command, session), command).toBeNull();
  });

  test("an agent's merge is refused whatever is open", () => {
    const r = run();
    r.record.append('closed');
    for (const command of [...MERGES.slice(0, 3), graphql('mergePullRequest'), graphql('enablePullRequestAutoMerge')]) {
      expect(bash(r, command, AGENT), command).toBe('Nothing in a relay run merges a pull request: a person does.');
    }
    expect(bash(r, 'gh pr view 3', AGENT)).toBeNull();
  });

  test('a merge spelled through the GraphQL API is refused like gh pr merge', () => {
    const r = run();
    for (const mutation of MUTATIONS) {
      expect(bash(r, graphql(mutation)), mutation).toMatch(/^A relay run is open here \(12\): .*a person merges/);
      expect(bash(r, `gh api graphql --field query="mutation { ${mutation}(input: {}) { id } }"`), mutation).not.toBeNull();
    }
    expect(bash(r, `gh api graphql -f query='query { viewer { login } }'`)).toBeNull();
    expect(bash(r, `git commit -m "document mergePullRequest"`)).toBeNull();
    r.record.append('closed');
    for (const mutation of MUTATIONS) expect(bash(r, graphql(mutation)), mutation).toBeNull();
  });

  test('a repository flag between pr and its verb hides neither a merge nor a ready', () => {
    const r = run();
    const session = { cwd: path.resolve(r.record.folder, '..', '..', '..') };
    for (const command of ['gh pr -R o/r merge 3 --squash', 'gh pr --repo o/r merge 3', 'gh pr --repo=o/r merge --auto', 'gh pr -Ro/r merge 3', 'gh pr -Ro/r ready 3','gh pr -R o/r ready 3']) {
      expect(bash(r, command, session), command).toMatch(/^A relay run is open here \(12\): /);
    }
    for (const command of ['gh pr -R o/r merge 3 --squash', 'gh pr --repo o/r merge 3']) {
      expect(bash(r, command, AGENT), command).toBe('Nothing in a relay run merges a pull request: a person does.');
    }
    for (const command of ['gh pr -R o/r view 3', 'gh pr --repo o/r comment 3 --body merge', 'gh pr -R o/r list']) expect(bash(r, command, session), command).toBeNull();
  });

  test('the merge endpoint is refused whatever names the pull request, a number or a variable', () => {
    const r = run();
    const session = { cwd: path.resolve(r.record.folder, '..', '..', '..') };
    for (const command of ['gh api -X PUT repos/o/r/pulls/$PR/merge', 'gh api -X PUT repos/o/r/pulls/${n}/merge', 'gh api --method PUT "repos/o/r/pulls/$PR/merge"', 'gh api -X PUT repos/o/r/pulls/"$PR"/merge', 'gh api -X PUT repos/o/r/pulls/$(cat n)/merge', 'gh api -X PUT "repos/o/r/pulls/"$PR"/merge"', 'gh api -X PUT repos/o/r/pulls/3/mer""ge', 'gh api -X PUT repos/o/r/pulls/$(cat ./n)/merge', 'gh api -X PUT repos/o/r/pulls/`cat a/n`/merge', 'gh api -X PUT repos/o/r/pulls/$(cat "$D/n")/merge', 'gh api -X PUT repos/o/r/pulls/${PR##*/}/merge']) {
      expect(bash(r, command, session), command).toMatch(/^A relay run is open here \(12\): /);
      expect(bash(r, command, AGENT), command).toBe('Nothing in a relay run merges a pull request: a person does.');
    }
    expect(bash(r, 'gh api repos/o/r/pulls/$PR/comments', session)).toBeNull();
    expect(bash(r, 'gh api repos/o/r/pulls/"$PR"/comments', session)).toBeNull();
  });

  test('a GraphQL mutation read from a heredoc or a file is refused like one on the command line', () => {
    const r = run();
    const session = { cwd: path.resolve(r.record.folder, '..', '..', '..') };
    const body = (mutation: string) => `{"query":"mutation { ${mutation}(input: {}) { clientMutationId } }"}`;
    const heredoc = (mutation: string) => `gh api graphql --input - <<'EOF'\n${body(mutation)}\nEOF`;
    const substituted = (mutation: string) => `gh api graphql -f query="$(cat <<'EOF'\nmutation { ${mutation}(input: {}) { id } }\nEOF\n)"`;
    for (const mutation of ['markPullRequestReadyForReview', 'mergePullRequest']) {
      for (const command of [heredoc(mutation), substituted(mutation)]) {
        expect(bash(r, command, session), command).toMatch(/^A relay run is open here \(12\): /);
      }
    }
    for (const mutation of ['mergePullRequest', 'enablePullRequestAutoMerge']) {
      for (const command of [heredoc(mutation), substituted(mutation)]) expect(bash(r, command, AGENT), command).toBe('Nothing in a relay run merges a pull request: a person does.');
    }
    const files = ['gh api graphql -F query=@m.graphql', `gh api graphql -F 'query=@m.graphql'`, 'gh api graphql --field query=@m.graphql', 'gh api graphql --input m.json'];
    for (const command of files) {
      expect(bash(r, command, session), command).toMatch(/^A relay run is open here \(12\): /);
      expect(bash(r, command, AGENT), command).toBe('Nothing in a relay run merges a pull request: a person does.');
    }
    expect(bash(r, `gh api graphql -f query='query { viewer { login } }'`, session)).toBeNull();
    expect(bash(r, `git commit -m "$(cat <<'EOF'\nrefuse mergePullRequest in a heredoc\nEOF\n)"`, session)).toBeNull();
    r.record.append('closed');
    for (const command of files) expect(bash(r, command, session), command).toBeNull();
    expect(bash(r, files[0]!, AGENT)).not.toBeNull();
  });

  test('a command substitution inside double quotes is a command the guard reads', () => {
    const r = run();
    const session = { cwd: path.resolve(r.record.folder, '..', '..', '..') };
    const record = path.join(plugin, 'scripts', 'run-record.mts');
    for (const command of ['out="$(gh pr merge 3 --squash)"', 'echo "$(gh pr ready 3)"', 'echo "done: `gh pr ready 3`"', 'out="$(gh pr merge 3 --title "x")"']) {
      expect(bash(r, command, session), command).toMatch(/^A relay run is open here \(12\): /);
    }
    expect(bash(r, 'out="$(gh pr merge 3 --squash)"', AGENT)).toBe('Nothing in a relay run merges a pull request: a person does.');
    expect(bash(r, 'x="$(git push origin HEAD)"', AGENT)).toMatch(/^Only `run-record\.mts publish` pushes/);
    expect(bash(r, `x="$(node ${record} note 12 F1 later)"`, AGENT)).toMatch(/^`run-record\.mts note` records the developer's word/);
    expect(bash(r, `x="$(node ${record} note 12 F1 later)"`)).toBeNull();
    const noted = [`x="$(node "${record}" note 12 F1 later)"`, `R=${record}; x="$(node "$R" note 12 F1 later)"`, 'x=`node "' + record + '" dismiss 12 F1 later`', `x="$(echo "$(node "${record}" decide 12 F1)")"`];
    for (const command of noted) {
      expect(bash(r, command, AGENT), command).toMatch(/^`run-record\.mts (note|dismiss|decide)` records the developer's word/);
      expect(bash(r, command), command).toBeNull();
    }
    for (const command of ['x="$(gh pr merge "3" --squash)"', 'x="$(echo "a (b)" && gh pr merge 3)"', 'echo "$(gh pr ready "3")"']) {
      expect(bash(r, command, session), command).toMatch(/^A relay run is open here \(12\): /);
    }
    expect(bash(r, 'x="$(gh pr merge "3")"', AGENT)).toBe('Nothing in a relay run merges a pull request: a person does.');
    for (const command of ['echo "gh pr merge later"', 'echo "$(echo "a (b)") gh pr ready"','echo "$(date) gh pr ready"', 'git commit -m "run $(git rev-parse HEAD) merged"']) expect(bash(r, command, session), command).toBeNull();
  });

  test('the merge queue and the branch merge endpoint are merges too', () => {
    const r = run();
    const session = { cwd: path.resolve(r.record.folder, '..', '..', '..') };
    for (const command of [graphql('enqueuePullRequest'), 'gh api repos/o/r/merges -f base=main -f head=feature', 'gh api -X POST /repos/o/r/merges -f base=main -f head=x']) {
      expect(bash(r, command, session), command).toMatch(/^A relay run is open here \(12\): /);
      expect(bash(r, command, AGENT), command).toBe('Nothing in a relay run merges a pull request: a person does.');
    }
    expect(bash(r, 'gh api repos/o/r/merge-upstream', session)).toBeNull();
    expect(bash(r, 'gh api repos/o/r/branches', session)).toBeNull();
  });

  test('an agent never answers at a checkpoint as the developer', () => {
    const r = run();
    const record = path.join(plugin, 'scripts', 'run-record.mts');
    for (const verb of ['note', 'dismiss', 'decide']) {
      for (const command of [`node ${record} ${verb} 12 F1 later`, `node "${record}" ${verb} 12 F1 later`, `cd ${r.worktree} && node ${record} ${verb} 12 F1`]) {
        expect(bash(r, command, AGENT), command).toMatch(/^`run-record\.mts (note|dismiss|decide)` records the developer's word/);
      }
      expect(bash(r, `node ${record} ${verb} 12 F1 later`), verb).toBeNull();
    }
    for (const verb of ['note', 'dismiss', 'decide']) {
      for (const command of [`node ${record} '${verb}' 12 F1 x`, `node ${record} "${verb}" 12 F1 x`, `node "${record}" '${verb}' 12`, `R=${record}; node $R ${verb} 12 F1 x`, `R=${record}; node "$R" '${verb}' 12`, `R=${record} && node \${R} ${verb} 12`]) {
        expect(bash(r, command, AGENT), command).toMatch(/^`run-record\.mts (note|dismiss|decide)` records the developer's word/);
        expect(bash(r, command), command).toBeNull();
      }
    }
    for (const command of [`node ${record} status 12`, `node ${record} next 12`, `node ${record} status 12; echo 'note'`, `git commit -m "run-record.mts note was refused"`]) expect(bash(r, command, AGENT), command).toBeNull();
  });

  test('an agent never writes a run\'s record or the gate\'s results through the shell, nor imports the scripts that do', () => {
    const r = run();
    const folder = r.record.folder;
    const refused = /^A run's record and the gate's results are written only by `run-record\.mts` and `gate\.mts`/;
    const forged = [
      `echo '{"event":"note","by":"developer"}' >> ${folder}/record.jsonl`,
      `echo x >> "${folder}/gate/round.1.json"`,
      `cd ${folder} && echo '{}' >> record.jsonl`,
      `cd ${folder} && cp /tmp/x gate/round.2.json`,
      `node -e "import('${plugin}/scripts/run/lifecycle.mts').then((m) => m.note())"`,
      `node --input-type=module -e "import { note } from '${plugin}/scripts/run/record.mts'"`,
    ];
    for (const command of forged) expect(bash(r, command, AGENT), command).toMatch(refused);
    const scripts = path.join(plugin, 'scripts');
    const own = [
      `cd "${folder}" && node "${scripts}/gate.mts" round 12`,
      `cd "${folder}" && node "${scripts}/live.mts" run 12 L1`,
      `node ${scripts}/run-record.mts status 12`,
      `node ${scripts}/run-record.mts next 12`,
      `node ${scripts}/run-record.mts args 12`,
      `git -C ${r.worktree} commit -am 'fix F1'`,
      `git -C ${r.worktree} status`,
      `ls ${folder}/ws`,
    ];
    for (const command of own) expect(bash(r, command, AGENT), command).toBeNull();
  });

  test('an agent reads a run\'s record and the gate\'s results, and runs its own project\'s scripts under any scripts/run folder', () => {
    const r = run();
    const folder = r.record.folder;
    for (const command of [
      `tail -50 ${folder}/gate/round.3.test.log`,
      `cat ${folder}/gate/live.2.json`,
      `grep -n FAIL ${folder}/gate/round.1.json | head`,
      `cd ${folder} && wc -l record.jsonl`,
      `ls ${folder}/gate`,
      'node "${CLAUDE_PLUGIN_ROOT}/scripts/run-record.mts" status 12',
      'bash scripts/run/seed.sh',
      'npx vitest app/scripts/run/x.test.ts',
    ]) expect(bash(r, command, AGENT), command).toBeNull();
    for (const command of [
      `tail -5 ${folder}/gate/round.1.json | tee ${folder}/record.jsonl`,
      `cat x > ${folder}/gate/live.1.json`,
      `sed -i s/a/b/ ${folder}/record.jsonl`,
      'node -e "import(\'${CLAUDE_PLUGIN_ROOT}/scripts/run/record.mts\')"',
    ]) expect(bash(r, command, AGENT), command).toMatch(/^A run's record/);
  });

  test('an agent never approves a live line', () => {
    const r = run();
    const record = path.join(plugin, 'scripts', 'run-record.mts');
    for (const command of [`node ${record} approve-live 12 abc123`, `node "${record}" approve-live 12 abc123`, `node ${record} 'approve-live' 12 abc123`, `node ${record} "approve-live" 12 abc123`, `R=${record}; node $R approve-live 12 abc123`]) {
      expect(bash(r, command, AGENT), command).toMatch(/^`run-record\.mts approve-live` records the developer's word/);
      expect(bash(r, command), command).toBeNull();
    }
  });

  test('a closed or abandoned run guards no push or pull request', () => {
    const push = (r: Run) => bash(r, 'git push origin relay/12');
    const pullRequest = (r: Run) => bash(r, 'gh pr create --fill');
    const closed = run();
    expect(push(closed)).not.toBeNull();
    closed.record.append('closed');
    expect([push(closed), pullRequest(closed)]).toEqual([null, null]);
    const abandoned = run();
    expect(pullRequest(abandoned)).not.toBeNull();
    abandoned.record.append('abandoned', { why: 'replaced' });
    expect([push(abandoned), pullRequest(abandoned)]).toEqual([null, null]);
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

describe('reading a command', () => {
  // Each check that read the shell text its own way missed one spelling or matched another: one reading serves them all.
  test('every check of a Bash command reads it through the guard\'s one reading of the command', () => {
    const source = fs.readFileSync(path.join(plugin, 'scripts', 'guard.mts'), 'utf-8');
    const body = /^function bash\(raw: string[^\n]*\n([\s\S]*?)^\}/m.exec(source)![1]!;
    expect(body.match(/\braw\b/g)).toEqual(['raw']);
    expect(body).toMatch(/read\(raw\)/);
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

  test('a folder with a drive and no run starts the hooks', () => {
    const commands = [...new Set(Object.values(config).flatMap((entries: any) => entries.flatMap((e: any) => e.hooks.map((h: any) => h.command as string))))];
    const fake = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-node-'));
    const marker = path.join(fake, 'started');
    fs.writeFileSync(path.join(fake, 'node'), `#!/bin/sh\ntouch "${marker}"\n`, { mode: 0o755 });
    const drive = folder();
    fs.mkdirSync(path.join(drive, '.relay'), { recursive: true });
    fs.mkdirSync(path.join(drive, 'api'), { recursive: true });
    for (const command of commands) {
      for (const cwd of [drive, path.join(drive, 'api')]) {
        fs.rmSync(marker, { force: true });
        spawnSync('sh', ['-c', command], { cwd, input: '{}', env: { ...process.env, PWD: cwd, PATH: `${fake}:${process.env.PATH}`, CLAUDE_PLUGIN_ROOT: plugin } });
        expect(fs.existsSync(marker), `${cwd}: ${command}`).toBe(true);
      }
    }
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

describe('a drive is open', () => {
  const open = () => drive({ epics: [{ id: 'acme/api#2', tickets: [{ id: 'acme/api#4' }] }] });
  const said = (d: ReturnType<typeof drive>, command: string, who: Record<string, string> = {}) =>
    refusal(decide({ hook_event_name: 'PreToolUse', tool_name: 'Bash', session_id: SESSION, cwd: d.dir, tool_input: { command }, ...who }));
  const stopEvent = (d: ReturnType<typeof drive>, more: Record<string, unknown> = {}) => decide({ ...fixture('stop-idle'), session_id: SESSION, cwd: d.dir, ...more }) as any;
  const graphqlMutation = (mutation: string) => `gh api graphql -f query='mutation { ${mutation}(input: {pullRequestId: "PR_1"}) { clientMutationId } }'`;
  const MERGES = ['gh pr merge 3 --squash', 'gh pr merge --auto', 'gh api -X PUT repos/o/api/pulls/3/merge', 'gh pr ready 3', graphqlMutation('mergePullRequest'), graphqlMutation('markPullRequestReadyForReview')];
  const PUSH = ['git', 'push'].join(' ');

  test("the session's merge is refused while a drive is open", () => {
    const d = open();
    for (const command of MERGES) expect(said(d, command), command).toMatch(/^A relay drive is open here \(acme\/api#1\).*`drive\.mts merge <roadmap> <ticket>`.*`drive\.mts merge-epic <roadmap> <epic>`/);
    for (const command of ['gh pr view 3', 'gh pr list', 'git status', 'gh pr comment 3 --body "gh pr merge later"']) expect(said(d, command), command).toBeNull();
    for (const command of MERGES.slice(0, 3)) expect(said(d, command, AGENT), command).toBe('Nothing in a relay run merges a pull request: a person does.');
  });

  test("the session's push is refused while a drive is open with no run", () => {
    const d = open();
    for (const command of [PUSH, `${PUSH} origin HEAD:refs/heads/relay-epic/x`, 'gh pr create --fill', 'gh api -X POST repos/o/api/pulls -f head=x']) {
      expect(said(d, command), command).toMatch(/^A relay drive is open here/);
    }
    expect(said(d, `git commit -m "${PUSH} later"`)).toBeNull();
  });

  test('a stopped drive still refuses the session\'s merge, and an ended one refuses nothing', () => {
    const d = open();
    d.record.append('stopped', { why: 'a person decides' });
    for (const command of [...MERGES, PUSH]) expect(said(d, command), command).toMatch(/^A relay drive is open here/);
    d.record.append('ended', { why: 'abandoned' });
    for (const command of [...MERGES, PUSH, 'gh pr create --fill']) expect(said(d, command), command).toBeNull();
  });

  test('the Stop hook holds an open drive once with its next action', () => {
    const d = open();
    const held = stopEvent(d);
    expect(held).toEqual({ decision: 'block', reason: expect.stringContaining(`drive.mts next '${ROADMAP}'`) });
    expect(held.reason).toContain('drive.mts run');
    expect(stopEvent(d, { stop_hook_active: true })).toBeNull();
    expect(decide({ ...fixture('stop-workflow-running'), session_id: SESSION, cwd: d.dir })).toBeNull();
    d.record.append('stopped', { why: 'a person decides' });
    expect(stopEvent(d)).toBeNull();
    d.record.append('resumed', { unblock: 'all' });
    expect(stopEvent(d)).not.toBeNull();
    d.record.append('ended', { why: 'finished' });
    expect(stopEvent(d)).toBeNull();
  });

  test('a drive\'s record is written only by its scripts', () => {
    const d = open();
    const owned = [d.record.paths.record, path.join(d.record.folder, 'results', 'epic-live.1.json')];
    const free = [path.join(d.record.folder, 'repos', 'api.git', 'HEAD'), path.join(d.dir, 'a.rb')];
    const edit = (file: string, tool: string, who: Record<string, string>) => refusal(decide({
      hook_event_name: 'PreToolUse', tool_name: tool, cwd: d.dir, session_id: SESSION, ...who,
      tool_input: tool === 'NotebookEdit' ? { notebook_path: file } : { file_path: file },
    }));
    for (const who of [{}, AGENT]) {
      for (const tool of ['Edit', 'Write', 'NotebookEdit']) {
        for (const file of owned) expect(edit(file, tool, who), `${tool} ${file}`).toMatch(/^Only relay's scripts write/);
        for (const file of free) expect(edit(file, tool, who), `${tool} ${file}`).toBeNull();
      }
    }
    const folder = d.record.folder;
    for (const command of [`echo '{"event":"merged"}' >> ${folder}/record.jsonl`, `cp x ${folder}/results/epic-live.1.json`, `cd ${folder} && echo x >> record.jsonl`]) {
      expect(said(d, command, AGENT), command).toMatch(/^A run's record and the gate's results/);
    }
    for (const command of [`cat ${folder}/record.jsonl`, `tail -3 ${folder}/record.jsonl`]) expect(said(d, command, AGENT), command).toBeNull();
  });

  test('a plugin agent never runs a drive command that writes', () => {
    const d = open();
    const script = path.join(plugin, 'scripts', 'drive.mts');
    for (const verb of ['start', 'sync', 'run', 'approve', 'merge', 'epic-pr', 'merge-epic', 'stop', 'resume', 'end', 'ingest', 'posted']) {
      for (const command of [`node ${script} ${verb} ${ROADMAP}`, `node "${script}" '${verb}' x`, `node "${script}" "${verb}" x`, `cd ${d.dir} && node ${script} ${verb} x`, `R=${script}; node $R ${verb} x`, `R=${script}; node "$R" '${verb}' x`]) {
        expect(said(d, command, AGENT), command).toMatch(/^`drive\.mts \w[\w-]*` changes the drive/);
        expect(said(d, command), command).toBeNull();
      }
    }
    for (const command of [`V=merge; node ${script} $V x`, `V=merge; node ${script} "$V" x`, `node "${script}" 'retry' x`, `node ${script} --x merge`, `R=${script}; node $R $V x`, `R=${script}; node "$R" --x merge`, `node ${script} "$(echo merge)" x`]) {
      expect(said(d, command, AGENT), command).toMatch(/^`drive\.mts [^`]*` changes the drive/);
      expect(said(d, command), command).toBeNull();
    }
    for (const verb of ['next', 'status', 'signals', 'estimate']) {
      for (const command of [`node ${script} ${verb} ${ROADMAP}`, `node "${script}" '${verb}' x`, `R=${script}; node "$R" ${verb} x`]) expect(said(d, command, AGENT), command).toBeNull();
    }
  });
});

describe('the drive commands of the audit and the navigator', () => {
  const open = () => drive({ epics: [{ id: 'acme/api#2', tickets: [{ id: 'acme/api#4' }] }] });
  const said = (d: ReturnType<typeof drive>, command: string, who: Record<string, string> = {}) =>
    refusal(decide({ hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: d.dir, session_id: SESSION, ...who, tool_input: { command } }));
  const script = path.join(plugin, 'scripts', 'drive.mts');

  test('a plugin agent never runs a drive command this ticket adds that writes', () => {
    const d = open();
    for (const verb of ['probe', 'replan']) {
      for (const command of [`node ${script} ${verb} ${ROADMAP}`, `node "${script}" '${verb}' x`, `R=${script}; node "$R" ${verb} x`]) {
        expect(said(d, command, AGENT), command).toMatch(/^`drive\.mts \w[\w-]*` changes the drive/);
        expect(said(d, command), command).toBeNull();
      }
    }
    expect(said(d, `node ${script} posted ${ROADMAP} R1.1 acme/api#9`, AGENT)).toMatch(/^`drive\.mts posted` changes the drive/);
    expect(said(d, `node ${script} signals ${ROADMAP}`, AGENT)).toBeNull();
  });

  test('every verb drive.mts takes is refused to a plugin agent unless it writes nothing', () => {
    const d = open();
    const verbs = [...fs.readFileSync(script, 'utf-8').matchAll(/case '([\w-]+)':/g)].map((m) => m[1]!);
    expect(verbs).toEqual(expect.arrayContaining(['probe', 'replan', 'signals', 'posted']));
    const reading = new Set(['next', 'status', 'signals', 'estimate']);
    for (const verb of verbs) {
      const said_ = said(d, `node ${script} ${verb} ${ROADMAP}`, AGENT);
      if (reading.has(verb)) expect(said_, verb).toBeNull();
      else expect(said_, verb).toMatch(/^`drive\.mts [\w-]+` changes the drive/);
    }
  });
});

describe('a drive-nodes launch', () => {
  test('a drive\'s answers are recorded by its launch id', () => {
    const d = drive({ epics: [{ id: 'acme/api#2', tickets: [{ id: 'acme/api#4' }] }] });
    d.record.append('launch', { id: 'L9', leg: 'design', args: { launch: 'L9', leg: 'design' } });
    const event = (e: Record<string, unknown>) => decide({ session_id: SESSION, cwd: d.dir, ...e });
    event({ hook_event_name: 'PostToolUse', tool_name: 'Workflow', tool_input: { name: 'relay:drive-nodes', args: { launch: 'L9', leg: 'design' }, script: 'x' }, tool_response: { runId: 'wf_9' } });
    event({ hook_event_name: 'PostToolUse', tool_name: 'Workflow', tool_input: { name: 'relay:drive-nodes', args: { launch: 'other' }, script: 'x' } });
    const answer = { label: 'design:acme/api#4', launch: 'L9', acceptance: ['a'] };
    event({ hook_event_name: 'PostToolUse', tool_name: 'StructuredOutput', agent_id: 'a1', agent_type: 'relay:designer', tool_input: answer });
    event({ hook_event_name: 'PostToolUse', tool_name: 'StructuredOutput', agent_id: 'a2', agent_type: 'relay:designer', tool_input: { ...answer, launch: 'other' } });
    const events = new DriveRecord(d.record.folder).events;
    expect(events.filter((e) => e.event === 'workflow-started')).toEqual([expect.objectContaining({ name: 'relay:drive-nodes', args: { launch: 'L9', leg: 'design' }, runId: 'wf_9' })]);
    expect(events.filter((e) => e.event === 'answer')).toEqual([expect.objectContaining({ agentType: 'relay:designer', output: answer })]);
  });
});

describe('the session while a run or a drive is open', () => {
  const said = (cwd: string, command: string, who: Record<string, string> = {}) =>
    refusal(decide({ hook_event_name: 'PreToolUse', tool_name: 'Bash', session_id: SESSION, cwd, tool_input: { command }, ...who }));
  const forgeries = (folder: string) => [
    `echo '{"event":"posted"}' >> ${folder}/record.jsonl`,
    `cd ${folder} && echo '{}' >> record.jsonl`,
    `cp x ${folder}/gate/round.2.json`,
    `cp x ${folder}/results/epic-live.1.json`,
    `sed -i s/a/b/ ${folder}/record.jsonl`,
    `jq . ${folder}/record.jsonl > ${folder}/record.jsonl`,
    `node -e "import('${plugin}/scripts/run/record.mts')"`,
    'node -e "import(\'${CLAUDE_PLUGIN_ROOT}/scripts/run/lifecycle.mts\')"',
  ];

  test('while a run or a drive is open, the session never writes its record or results through the shell, nor imports the scripts that do', () => {
    const r = run();
    const d = drive({ epics: [{ id: 'acme/api#2', tickets: [{ id: 'acme/api#4' }] }] });
    for (const command of forgeries(r.record.folder).filter((c) => !c.includes('/results/'))) expect(said(r.record.folder, command), command).toMatch(/^A run's or a drive's record and results are written only by its scripts/);
    for (const command of forgeries(d.record.folder).filter((c) => !c.includes('/gate/'))) expect(said(d.dir, command), command).toMatch(/^A run's or a drive's record and results are written only by its scripts/);
  });

  test('the session runs the scripts\' verbs and reads the record while a run or a drive is open', () => {
    const r = run();
    const d = drive({ epics: [{ id: 'acme/api#2', tickets: [{ id: 'acme/api#4' }] }] });
    const scripts = path.join(plugin, 'scripts');
    for (const [cwd, folder] of [[r.record.folder, r.record.folder], [d.dir, d.record.folder]] as const) {
      for (const command of [
        `node ${scripts}/run-record.mts next 12`, `node ${scripts}/drive.mts next ${ROADMAP}`, `node ${scripts}/drive.mts posted ${ROADMAP} acme/api#4`,
        `cd "${folder}" && node "${scripts}/gate.mts" round 12`, `node ${scripts}/live.mts run 12 L1`,
        `cat ${folder}/record.jsonl`, `tail -3 ${folder}/record.jsonl`, `jq -c . ${folder}/record.jsonl`, `grep posted ${folder}/record.jsonl | wc -l`,
      ]) expect(said(cwd, command), command).toBeNull();
    }
  });

  test('the session makes the tracker writes the drive prints: its bodies live where the guard reads no run file, and results stay guarded', async () => {
    const d = drive({ epics: [{ id: 'acme/api#2', tickets: [{ id: 'acme/api#4' }] }] }, { decisions: 'acme/api#9' });
    const deps = { ports: { trackers: [tracker({ epics: [] })], forge }, gh: (() => ({ status: 0, stdout: '', stderr: '' })) as never, locate: () => ({ url: '' }), env: {} };
    d.record.append('replan', { id: 'R1', epic: 'acme/api#2', source: 'navigate', launch: 'L1', writes: [{ id: 'R1.1', kind: 'amend', ticket: 'acme/api#4', body: 'a body' }] });
    const printed = decisionsBody(d.record, deps);
    const edit = /`(gh issue edit [^`]*)`/.exec(printed)![1]!;
    expect(edit).toContain('--body-file');
    expect(said(d.dir, edit), edit).toBeNull();
    const replanned = /body in (\S+)/.exec(printReplan(d.record))![1]!;
    expect(said(d.dir, `gh issue edit 4 --repo acme/api --body-file ${replanned}`)).toBeNull();

    const results = path.join(d.record.folder, 'results');
    const record = path.join(d.record.folder, 'record.jsonl');
    const refused = /^A run's or a drive's record and results are written only by its scripts/;
    for (const command of [
      `gh issue edit 4 --body-file ${results}/a.md>${record}`,
      `gh issue edit 4 --body-file x>>${record}`,
      `gh issue edit 4 --body-file "$(echo x >> ${record})"`,
      `sh -c 'echo x >> "$2"' _ --body-file ${record}`,
      `gh issue edit 4 --body-file ${results}/design-4.md > ${results}/epic-live.1.json`,
      `gh issue edit 4 --body-file ${results}/design-4.md; echo x >> ${record}`,
      `cp x ${results}/design-4.md`,
    ]) expect(said(d.dir, command), command).toMatch(refused);
  });

  test('with no run or drive open, the session\'s shell is not held to the record\'s files', () => {
    const r = run();
    r.record.append('closed');
    const d = drive({ epics: [] });
    d.record.append('ended', { why: 'finished' });
    for (const [cwd, folder] of [[r.record.folder, r.record.folder], [d.dir, d.record.folder]] as const) {
      for (const command of forgeries(folder)) expect(said(cwd, command), command).toBeNull();
    }
    const other = folder();
    expect(said(other, `node -e "import('./scripts/run/seed.mts')"`)).toBeNull();
  });
});
