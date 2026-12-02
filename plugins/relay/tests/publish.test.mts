// How a run's work leaves the machine, and what it says about itself when it
// closes. Contract: a run's branches are pushed and its pull requests opened
// by the record's publish alone, which refuses until the gate ran on HEAD and
// every check finished; the guard refuses the raw commands, so the order holds
// however a push is spelled. The status a run posts on its ticket is what the
// two pipelines are compared on. Without publish, the guard had to guess a
// command's run from its text, and every spelling it missed got through.
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { round } from '../scripts/gate.mts';
import { decide } from '../scripts/guard.mts';
import { Refused } from '../scripts/run/lifecycle.mts';
import { publish, type Gh } from '../scripts/run/publish.mts';
import { status } from '../scripts/run/status.mts';
import { FINDING, buildLeg, folder, git, planLeg, run, write, type Run } from './run-fixture.mts';
import { SESSION, leg, world } from './workflow-harness.mts';

/** A fake `gh` that answers `pr list` from the pull requests it opened, and records every call. */
function fakeGh() {
  const calls: string[][] = [];
  const opened = new Map<string, string>();
  const gh: Gh = (args, cwd) => {
    calls.push(args);
    const branch = args[args.indexOf('--head') + 1]!;
    if (args[1] === 'list') return opened.get(`${cwd} ${branch}`) ?? '';
    const url = `https://example.test/o/api/pull/${opened.size + 1}`;
    opened.set(`${cwd} ${branch}`, url);
    return url;
  };
  return { gh, calls };
}

/** A run whose one worktree is on its branch, with a bare repository as its origin. */
function withOrigin(r: Run): string {
  const origin = path.join(folder(), 'origin.git');
  git(path.dirname(origin), 'init', '-q', '--bare', origin);
  git(r.worktree, 'remote', 'add', 'origin', origin);
  git(r.worktree, 'checkout', '-qb', 'relay/12');
  return origin;
}

const body = (r: Run) => {
  const file = path.join(r.record.folder, 'pr.api.md');
  fs.writeFileSync(file, '## Sequence\n\n- Ticket: #12\n');
  return { title: 'feat: total', bodies: { api: file } };
};

test('a run\'s branches are pushed and its pull requests opened only through the record\'s publish', () => {
  const r = run({ straight: true });
  const origin = withOrigin(r);
  const { gh, calls } = fakeGh();
  const pushed = () => git(origin, 'for-each-ref', '--format=%(objectname)', 'refs/heads/relay/12');

  planLeg(r);
  expect(() => publish(r.record, body(r), gh)).toThrow(/^12 may not be pushed yet: the gate has not run on HEAD/);
  expect([pushed(), calls]).toEqual(['', []]);

  buildLeg(r, [FINDING]);
  expect(publish(r.record, body(r), gh)).toEqual([{ repo: 'api', branch: 'relay/12', url: 'https://example.test/o/api/pull/1', opened: true }]);
  expect(pushed()).toBe(git(r.worktree, 'rev-parse', 'HEAD'));
  expect(calls.filter((c) => c[1] === 'create')).toEqual([['pr', 'create', '--head', 'relay/12', '--title', 'feat: total', '--body-file', body(r).bodies.api]]);
  expect(publish(r.record, body(r), gh)).toEqual([expect.objectContaining({ url: 'https://example.test/o/api/pull/1', opened: false })]);
  expect(calls.filter((c) => c[1] === 'create')).toHaveLength(1);

  const gated = pushed();
  write(r.worktree, { 'a.rb': 'total = 9\n' });
  git(r.worktree, 'commit', '-qam', 'after the gate');
  expect(() => publish(r.record, body(r), gh)).toThrow(/the gate has not run on HEAD/);
  expect(pushed()).toBe(gated);

  const raw = (command: string) => (decide({ hook_event_name: 'PreToolUse', tool_name: 'Bash', session_id: SESSION, cwd: r.worktree, tool_input: { command } }) as any)
    ?.hookSpecificOutput?.permissionDecisionReason;
  expect(raw('git push -u origin relay/12')).toMatch(/run-record\.mts publish 12/);
  expect(raw('gh pr create --fill')).toMatch(/run-record\.mts publish 12/);
}, 20_000);

test('a pull request opens against the base its run recorded', () => {
  const r = run({ straight: true, baseBranches: { api: 'epic/x' } });
  withOrigin(r);
  const { gh, calls } = fakeGh();
  planLeg(r);
  buildLeg(r);
  publish(r.record, body(r), gh);
  expect(calls.filter((c) => c[1] === 'create')).toEqual([['pr', 'create', '--head', 'relay/12', '--title', 'feat: total', '--body-file', body(r).bodies.api, '--base', 'epic/x']]);
}, 20_000);

test('a gate red with a fix round left holds the push, and once its rounds are spent the pull request opens as a draft', () => {
  const redRun = (rounds: number) => {
    const r = run({ straight: true, rounds });
    withOrigin(r);
    planLeg(r);
    buildLeg(r);
    write(r.worktree, { broken: '' });
    git(r.worktree, 'add', 'broken');
    round(r.record);
    return r;
  };
  const waiting = redRun(1);
  const held = fakeGh();
  expect(() => publish(waiting.record, body(waiting), held.gh)).toThrow(/may not be pushed yet: the gate is red and 1 of its fix rounds are left/);
  expect(held.calls).toEqual([]);

  const spent = redRun(0);
  const { gh, calls } = fakeGh();
  expect(publish(spent.record, body(spent), gh)).toEqual([expect.objectContaining({ opened: true, draft: true })]);
  expect(calls.filter((c) => c[1] === 'create')).toEqual([['pr', 'create', '--head', 'relay/12', '--title', 'feat: total', '--body-file', body(spent).bodies.api, '--draft']]);
}, 20_000);

test('publish is refused while a check before it has not finished, or a body is missing', () => {
  const r = run({ straight: true });
  withOrigin(r);
  const { gh, calls } = fakeGh();
  planLeg(r);
  expect(() => publish(r.record, { title: 'feat: total', bodies: {} }, gh)).toThrow(/^no pull request body for api/);
  expect(() => publish(r.record, { ...body(r), title: ' ' }, gh)).toThrow(Refused);
  expect(calls).toEqual([]);
});

test('the status a run posts carries its legs, its rounds per node and its findings by outcome', async () => {
  const r = run({ straight: true });
  planLeg(r);
  const second = { severity: 'medium', where: 'a.rb:1', what: 'the name is unclear' };
  buildLeg(r, [FINDING, second], { 'review:reviewer:api:0': {}, 'review:reviewer:api:1': { refutedBy: 'a.rb:1' } });
  await leg(r, world(r, { fix: () => (write(r.worktree, { 'a.rb': 'total = 100\n' }), { summary: 'fixed' }) }));

  const posted = status(r.record).split('\n');
  expect(posted[0]).toBe('### relay run 12: finished');
  expect(posted.filter((line) => /^\| (plan|build|fix) \| \w+ \| \d+s \|$/.test(line)).map((line) => line.split(' | ')[0])).toEqual(['| plan', '| build', '| fix']);
  expect(posted).toContain('Fix rounds: verify 0, review 1, judge 0, prove 0.');
  expect(posted).toContain('Findings: 2 raised: 1 fixed, 1 refuted, 0 dismissed, 0 open.');
}, 20_000);
