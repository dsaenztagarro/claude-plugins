// How a run's work leaves the machine, and what it says about itself when it
// closes. Contract: publish is the only writer of a run's commits and the only
// way its work leaves the machine. It writes one commit per repository of the
// content the gate proved, over the commit the worktree was cut from, whatever
// the agents committed; it pushes it under the hooks and to the origin the cut
// recorded; and it opens each pull request with the description the record
// renders, the session supplying only a summary. The guard refuses the raw
// commands, so the order holds however a push is spelled. Without it, a run
// depended on every agent committing in one exact way, and a pull request's
// body could state what the record does not hold.
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { round } from '../scripts/gate.mts';
import { decide } from '../scripts/guard.mts';
import { main } from '../scripts/run-record.mts';
import { contentOf } from '../scripts/run/content.mts';
import { Refused, next, state } from '../scripts/run/lifecycle.mts';
import { PLUGIN, WORKFLOW } from '../scripts/run/model.mts';
import { description, publish, type Gh } from '../scripts/run/publish.mts';
import { find } from '../scripts/run/record.mts';
import { view } from '../scripts/run/view.mts';
import { status } from '../scripts/run/status.mts';
import { FINDING, answer, buildLeg, folder, git, launched, planLeg, repository, run, take, write, type Run } from './run-fixture.mts';
import { labelOf } from '../scripts/run/labels.mts';
import { dispatches } from '../scripts/run/rules/triage.mts';
import { SESSION, leg, world, type Answerer } from './workflow-harness.mts';

/**
 * A fake `gh` that answers `pr list` from the pull requests it opened, keeps each body it was handed, holds each pull
 * request's body and draft state as an edit or a ready leaves it, and records every call.
 */
function fakeGh(down = { create: false }) {
  const calls: string[][] = [];
  const bodies: string[] = [];
  const opened = new Map<string, string>();
  const held = new Map<string, { body: string; draft: boolean }>();
  const bodyOf = (args: string[]) => fs.readFileSync(args[args.indexOf('--body-file') + 1]!, 'utf-8');
  const gh: Gh = (args, cwd) => {
    calls.push(args);
    if (args[1] === 'edit' || args[1] === 'ready') {
      const was = held.get(args[2]!)!;
      held.set(args[2]!, args[1] === 'edit' ? { ...was, body: bodyOf(args) } : { ...was, draft: args.includes('--undo') });
      return '';
    }
    if (args[1] === 'view') return String(held.get(args[2]!)!.draft);
    const branch = args[args.indexOf('--head') + 1]!;
    if (args[1] === 'list') return opened.get(`${cwd} ${branch}`) ?? '';
    if (down.create) throw new Refused('gh pr create: HTTP 502');
    bodies.push(bodyOf(args));
    const url = `https://example.test/${path.basename(cwd)}/pull/${opened.size + 1}`;
    opened.set(`${cwd} ${branch}`, url);
    held.set(url, { body: bodyOf(args), draft: args.includes('--draft') });
    return url;
  };
  return { gh, calls, bodies, held };
}

const origin = (r: Run) => git(r.worktree, 'remote', 'get-url', 'origin');
const pushed = (r: Run) => git(origin(r), 'for-each-ref', '--format=%(objectname)', `refs/heads/${r.record.branch}`);
const SAID = { title: 'feat: total', summary: 'Totals the cart.' };
/** The prover answers again on the content as it stands, as the build leg a stale proof sends the run back to does. */
function proved(r: Run): void {
  if (view(r.record).nextLeg !== 'build') return;
  const launch = launched(r);
  for (const d of dispatches('prove', ['api'])) answer(r, launch, labelOf('check', { node: 'prove', ...d }), d.agent, { findings: [] });
  take(r);
}
const created = (calls: string[][]) => calls.filter((c) => c[1] === 'create').map((c) => c.filter((_, i) => c[i - 1] !== '--body-file'));

test('a run\'s branches are pushed and its pull requests opened only through the record\'s publish', () => {
  const r = run({ straight: true });
  const { gh, calls } = fakeGh();

  planLeg(r);
  expect(() => publish(r.record, SAID, gh)).toThrow(/^12 may not be published yet: the gate has not run on the worktrees' content as it stands/);
  expect([pushed(r), calls]).toEqual(['', []]);

  buildLeg(r, [FINDING]);
  const [first] = publish(r.record, SAID, gh);
  expect(first).toEqual(expect.objectContaining({ repo: 'api', branch: 'relay/12', url: 'https://example.test/api/pull/1', opened: true }));
  expect(pushed(r)).toBe(first!.commit);
  expect(created(calls)).toEqual([['pr', 'create', '--head', 'relay/12', '--title', 'feat: total', '--body-file']]);
  expect(publish(r.record, SAID, gh)).toEqual([expect.objectContaining({ url: 'https://example.test/api/pull/1', opened: false })]);
  expect(created(calls)).toHaveLength(1);

  const raw = (command: string) => (decide({ hook_event_name: 'PreToolUse', tool_name: 'Bash', session_id: SESSION, cwd: r.worktree, tool_input: { command } }) as any)
    ?.hookSpecificOutput?.permissionDecisionReason;
  expect(raw('git push -u origin relay/12')).toMatch(/run-record\.mts publish 12/);
  expect(raw('gh pr create --fill')).toMatch(/run-record\.mts publish 12/);
}, 20_000);

test('whatever an agent commits, publish hands on one commit over the commit the worktree was cut from', () => {
  const r = run({ straight: true });
  planLeg(r);
  buildLeg(r);
  write(r.worktree, { 'b.rb': 'b = 1\n' });
  git(r.worktree, 'add', '-A');
  git(r.worktree, 'commit', '-qm', 'wip');
  write(r.worktree, { 'b.rb': 'b = 2\n' });
  git(r.worktree, 'commit', '-qam', 'more', '--amend');
  write(r.worktree, { 'c.rb': 'c = 1\n' });
  git(r.worktree, 'add', 'c.rb');
  write(r.worktree, { 'd.rb': 'd = 1\n' });
  round(r.record);
  proved(r);
  const proven = contentOf(r.worktree);

  const [published] = publish(r.record, SAID, fakeGh().gh);
  expect(git(r.worktree, 'rev-list', '--parents', '-n', '1', published!.commit).split(' ').slice(1)).toEqual([r.base]);
  expect(git(r.worktree, 'rev-parse', `${published!.commit}^{tree}`)).toBe(proven);
  expect(git(r.worktree, 'log', '--format=%s', `${r.base}..${published!.commit}`)).toBe('feat: total');
  expect(pushed(r)).toBe(published!.commit);
  expect(git(r.worktree, 'show', '--name-only', '--format=', published!.commit).split('\n').sort()).toEqual(['a.rb', 'b.rb', 'c.rb', 'd.rb']);
}, 20_000);

test('publish refuses a worktree whose content the gate did not prove', () => {
  const r = run({ straight: true });
  const { gh, calls } = fakeGh();
  planLeg(r);
  buildLeg(r);
  write(r.worktree, { 'a.rb': 'total = 9\n' });
  const before = git(r.worktree, 'rev-parse', 'HEAD');
  expect(() => publish(r.record, SAID, gh)).toThrow(/may not be published yet: the gate has not run on the worktrees' content as it stands/);
  expect([pushed(r), calls, git(r.worktree, 'rev-parse', 'HEAD')]).toEqual(['', [], before]);
  round(r.record);
  proved(r);
  expect(publish(r.record, SAID, gh)).toEqual([expect.objectContaining({ opened: true })]);
}, 20_000);

test('publish refuses an origin that no longer pushes where the run recorded', () => {
  const r = run({ straight: true });
  const { gh, calls } = fakeGh();
  planLeg(r);
  buildLeg(r);
  const elsewhere = path.join(folder(), 'elsewhere.git');
  git(path.dirname(elsewhere), 'init', '-q', '--bare', elsewhere);
  git(r.worktree, 'remote', 'set-url', '--push', 'origin', elsewhere);
  const before = git(r.worktree, 'rev-parse', 'HEAD');
  expect(() => publish(r.record, SAID, gh)).toThrow(/^the origin of api no longer fetches and pushes where the run recorded it/);
  expect([pushed(r), git(elsewhere, 'for-each-ref'), calls, git(r.worktree, 'rev-parse', 'HEAD')]).toEqual(['', '', [], before]);
}, 20_000);

test('a commit the repository\'s hooks refuse pushes nothing and leaves the work in the worktree', () => {
  const r = run({ straight: true });
  const hooks = path.join(r.record.folder, 'hooks');
  write(hooks, { 'pre-commit': '#!/bin/sh\necho "the total needs a test" >&2\nexit 1\n' });
  fs.chmodSync(path.join(hooks, 'pre-commit'), 0o755);
  r.record.append('cloned', { ...r.record.last('cloned'), cuts: { api: { ...r.record.cuts().api!, hooks } } });
  const { gh, calls } = fakeGh();
  planLeg(r);
  buildLeg(r);
  const proven = contentOf(r.worktree);

  expect(() => publish(r.record, SAID, gh)).toThrow(/^api's hooks or git refused its commit, so nothing is pushed and the work stays in its worktree:[\s\S]*the total needs a test/);
  expect([pushed(r), calls]).toEqual(['', []]);
  expect(git(r.worktree, 'rev-parse', 'HEAD')).toBe(r.base);
  expect(fs.readFileSync(path.join(r.worktree, 'a.rb'), 'utf-8')).toBe('total = 2\n');
  expect(contentOf(r.worktree)).toBe(proven);
}, 20_000);

test('publish again after the content changed replaces the commit it pushed before', () => {
  const r = run({ straight: true });
  const fake = fakeGh();
  planLeg(r);
  buildLeg(r);
  const [first] = publish(r.record, SAID, fake.gh);
  write(r.worktree, { 'a.rb': 'total = 3\n' });
  round(r.record);
  proved(r);
  const [second] = publish(r.record, SAID, fake.gh);
  expect(second!.commit).not.toBe(first!.commit);
  expect(pushed(r)).toBe(second!.commit);
  expect(git(origin(r), 'log', '--format=%s', `${r.base}..${r.record.branch}`)).toBe('feat: total');
  expect(created(fake.calls)).toHaveLength(1);
}, 20_000);

test('a run\'s branch at a commit the record does not know is refused, and the local branch is left where it was', () => {
  const r = run({ straight: true });
  planLeg(r);
  buildLeg(r);
  const [first] = publish(r.record, SAID, fakeGh().gh);
  const other = git(origin(r), '-c', 'user.name=other', '-c', 'user.email=other@example.com', 'commit-tree', '-p', first!.commit, '-m', 'someone else', `${first!.commit}^{tree}`);
  git(origin(r), 'update-ref', `refs/heads/${r.record.branch}`, other);
  write(r.worktree, { 'a.rb': 'total = 3\n' });
  round(r.record);
  proved(r);
  const before = git(r.worktree, 'rev-parse', 'HEAD');
  expect(() => publish(r.record, SAID, fakeGh().gh)).toThrow(/^relay\/12 at api's origin is at [0-9a-f]+, a commit the run never wrote: someone else moved it, and nothing is replaced/);
  expect([pushed(r), git(r.worktree, 'rev-parse', 'HEAD')]).toEqual([other, before]);
}, 20_000);

/** A hook in a folder of the run's own, recorded as the repository's hooks path as a cut would have found it. */
function hooked(r: Run, repo: string, hook: string, script: string): string {
  const hooks = path.join(r.record.folder, `hooks.${repo}`);
  write(hooks, { [hook]: `#!/bin/sh\n${script}\n` });
  fs.chmodSync(path.join(hooks, hook), 0o755);
  const cuts = r.record.cuts();
  r.record.append('cloned', { ...r.record.last('cloned'), cuts: { ...cuts, [repo]: { ...cuts[repo]!, hooks } } });
  return hooks;
}

test('an agent\'s single commit holding the proven content is not what is pushed: publish writes its own, under the recorded hooks', () => {
  const r = run({ straight: true });
  hooked(r, 'api', 'commit-msg', 'echo hooked >> "$(dirname "$0")/ran"');
  planLeg(r);
  buildLeg(r);
  git(r.worktree, 'add', '-A');
  git(r.worktree, 'commit', '--no-verify', '-qm', 'wip: agent commit');
  const agents = git(r.worktree, 'rev-parse', 'HEAD');
  const [published] = publish(r.record, SAID, fakeGh().gh);
  expect(published!.commit).not.toBe(agents);
  expect(git(origin(r), 'log', '--format=%s', `${r.base}..${r.record.branch}`)).toBe('feat: total');
  expect(fs.readFileSync(path.join(r.record.folder, 'hooks.api', 'ran'), 'utf-8')).toBe('hooked\n');
}, 20_000);

/** A run built and proved, its gate green on the worktree as `leave` left its git state. */
function leftBy(leave: (r: Run) => void): Run {
  const r = run({ straight: true });
  planLeg(r);
  buildLeg(r);
  leave(r);
  round(r.record);
  proved(r);
  return r;
}

/** A mainline commit at origin's `main` that changes a.rb, which a merge of the run's change conflicts with. */
function conflictingMainline(r: Run): void {
  const elsewhere = path.join(r.record.folder, 'elsewhere');
  git(r.worktree, 'push', '-q', 'origin', `${r.base}:refs/heads/main`);
  git(r.record.folder, 'clone', '-q', '-b', 'main', origin(r), elsewhere);
  write(elsewhere, { 'a.rb': 'total = 5\n' });
  git(elsewhere, '-c', 'user.name=dev', '-c', 'user.email=dev@example.com', 'commit', '-qam', 'on the mainline');
  git(elsewhere, 'push', '-q', 'origin', 'main');
  git(r.worktree, 'commit', '-qam', 'wip');
  git(r.worktree, 'fetch', '-q', 'origin');
  try {
    git(r.worktree, 'merge', '-q', '--no-edit', 'origin/main');
  } catch {
    // The merge stops on the conflict, as an agent's would.
  }
}

/** Every file of a worktree, ignored ones included, by its path: what a person or a hook finds there. */
function filesOf(worktree: string): Record<string, string> {
  return Object.fromEntries((fs.readdirSync(worktree, { recursive: true, encoding: 'utf-8' }) as string[])
    .filter((file) => !file.split(path.sep).includes('.git') && fs.statSync(path.join(worktree, file)).isFile())
    .sort().map((file) => [file, fs.readFileSync(path.join(worktree, file), 'utf-8')]));
}

/** Publish's one commit carries the worktree's files as they stand, over the base, and no file of the worktree differs after it. */
function publishesItsFiles(r: Run): void {
  const files = filesOf(r.worktree);
  const proven = contentOf(r.worktree);
  const [published] = publish(r.record, SAID, fakeGh().gh);
  expect(git(r.worktree, 'rev-parse', `${published!.commit}^{tree}`)).toBe(proven);
  expect(git(r.worktree, 'rev-list', '--parents', '-n', '1', published!.commit).split(' ').slice(1)).toEqual([r.base]);
  expect(pushed(r)).toBe(published!.commit);
  expect(filesOf(r.worktree)).toEqual(files);
}

test('a pre-commit hook that needs a file the repository ignores passes on publish', () => {
  const r = run({ straight: true }, { '.gitignore': 'deps/\n' });
  write(r.worktree, { 'deps/tool': 'installed\n' });
  hooked(r, 'api', 'pre-commit', 'test -e deps/tool || { echo "pre-commit: deps/tool not found, run the install" >&2; exit 1; }');
  planLeg(r);
  buildLeg(r);
  publishesItsFiles(r);
}, 20_000);

test('a worktree an agent left in an unconcluded merge publishes the content the gate proved', () => {
  publishesItsFiles(leftBy((r) => {
    conflictingMainline(r);
    write(r.worktree, { 'a.rb': 'total = 7\n' });
  }));
}, 20_000);

test('a worktree with unmerged index entries publishes the content the gate proved', () => {
  publishesItsFiles(leftBy((r) => {
    conflictingMainline(r);
    expect(git(r.worktree, 'ls-files', '--unmerged')).not.toBe('');
  }));
}, 20_000);

test('a worktree on a detached HEAD or on another branch publishes the content the gate proved', () => {
  publishesItsFiles(leftBy((r) => git(r.worktree, 'checkout', '-q', '--detach')));
  publishesItsFiles(leftBy((r) => git(r.worktree, 'checkout', '-q', '-b', 'elsewhere')));
}, 30_000);

test('a worktree an agent left with a git am in progress publishes the content the gate proved', () => {
  publishesItsFiles(leftBy((r) => {
    git(r.worktree, 'commit', '-qam', 'wip');
    git(r.worktree, 'checkout', '-qb', 'other', r.base);
    write(r.worktree, { 'a.rb': 'total = 5\n' });
    git(r.worktree, 'commit', '-qam', 'other');
    git(r.worktree, 'checkout', '-q', r.record.branch);
    const patch = path.join(r.record.folder, 'other.patch');
    fs.writeFileSync(patch, `${git(r.worktree, 'format-patch', '-1', 'other', '--stdout')}\n`);
    try {
      git(r.worktree, 'am', patch);
    } catch {
      // The patch does not apply, and git am stops with its state left, as an agent's would.
    }
    expect(fs.existsSync(path.join(git(r.worktree, 'rev-parse', '--absolute-git-dir'), 'rebase-apply', 'applying'))).toBe(true);
    write(r.worktree, { 'a.rb': 'total = 2\n' });
  }));
}, 20_000);

test('a publish whose pull request failed to open goes through on the retry, after the content changed', () => {
  const r = run({ straight: true });
  const down = { create: true };
  const fake = fakeGh(down);
  planLeg(r);
  buildLeg(r);
  expect(() => publish(r.record, SAID, fake.gh)).toThrow(/HTTP 502/);
  const landed = pushed(r);
  expect(landed).not.toBe('');
  down.create = false;
  write(r.worktree, { 'a.rb': 'total = 3\n' });
  round(r.record);
  proved(r);
  const [published] = publish(r.record, SAID, fake.gh);
  expect(published).toMatchObject({ opened: true });
  expect(pushed(r)).toBe(published!.commit);
  expect(published!.commit).not.toBe(landed);
  expect(git(origin(r), 'log', '--format=%s', `${r.base}..${r.record.branch}`)).toBe('feat: total');
}, 20_000);

test('a publish whose second repository\'s push failed once goes through on the retry', async () => {
  const r = await builtOnTwo();
  const hooks = hooked(r, 'web', 'pre-push', 'echo "pre-push: the network is down" >&2; exit 1');
  const fake = fakeGh();
  expect(() => publish(r.record, SAID, fake.gh)).toThrow(/pre-push: the network is down/);
  fs.rmSync(path.join(hooks, 'pre-push'));
  expect(publish(r.record, SAID, fake.gh).map((p) => [p.repo, p.opened])).toEqual([['api', true], ['web', true]]);
  for (const repo of r.record.repos()) expect(git(git(repo.worktree, 'remote', 'get-url', 'origin'), 'log', '--oneline', `${repo.base}..${r.record.branch}`).split('\n')).toHaveLength(1);
}, 40_000);

test('a remedy for a commit the hooks refuse is the sequence the record accepts', () => {
  const r = run({ straight: true });
  hooked(r, 'api', 'pre-commit', 'test -f approved || { echo "the total needs approved" >&2; exit 1; }');
  planLeg(r);
  buildLeg(r);
  let said = '';
  try {
    publish(r.record, SAID, fakeGh().gh);
  } catch (error) {
    said = (error as Error).message;
  }
  expect(said).toMatch(/fix what they say in the worktree, then `gate\.mts round 12`, then do what `run-record\.mts next 12` names until it says to publish, and publish again$/);
  write(r.worktree, { approved: 'yes\n' });
  round(r.record);
  expect(next(r.record)).toMatch(/^The build leg stopped before it finished|^Launch the build leg/);
  proved(r);
  expect(next(r.record)).toMatch(/^Nothing is left for the workflow: publish/);
  expect(publish(r.record, SAID, fakeGh().gh)).toEqual([expect.objectContaining({ opened: true })]);
}, 20_000);

test('a later publish updates the open pull request to what the record renders then, its description and its draft state', () => {
  const r = run({ straight: true, rounds: 0 });
  const fake = fakeGh();
  planLeg(r);
  buildLeg(r);
  write(r.worktree, { broken: '' });
  round(r.record);
  proved(r);
  const [first] = publish(r.record, SAID, fake.gh);
  expect(fake.held.get(first!.url)).toMatchObject({ draft: true });
  expect(fake.held.get(first!.url)!.body).toMatch(/: red\./);

  fs.rmSync(path.join(r.worktree, 'broken'));
  round(r.record);
  proved(r);
  const [second] = publish(r.record, { ...SAID, summary: 'Totals the cart, again.' }, fake.gh);
  expect(second).toMatchObject({ url: first!.url, opened: false });
  expect(second!.draft).toBeUndefined();
  expect(fake.held.get(first!.url)).toEqual({ body: description(r.record, 'api', 'Totals the cart, again.'), draft: false });
  expect(view(r.record).published).toEqual([expect.objectContaining({ url: first!.url, draft: false, commit: second!.commit })]);

  write(r.worktree, { broken: '' });
  round(r.record);
  proved(r);
  publish(r.record, SAID, fake.gh);
  expect(fake.held.get(first!.url)!.draft).toBe(true);
}, 30_000);

test('a run whose content equals its base is refused before any commit, naming that there is no change', () => {
  const r = run({ straight: true });
  const { gh, calls } = fakeGh();
  planLeg(r);
  buildLeg(r);
  write(r.worktree, { 'a.rb': 'total = 1\n' });
  round(r.record);
  proved(r);
  expect(() => publish(r.record, SAID, gh)).toThrow(/^no repository of 12 holds a change from the commit its worktree was cut from: there is nothing to publish/);
  expect([pushed(r), calls, git(r.worktree, 'rev-parse', 'HEAD')]).toEqual(['', [], r.base]);
}, 20_000);

test('a commit git refuses with no hook to run is reported in git\'s own words, not as the hooks\'', () => {
  const r = run({ straight: true });
  planLeg(r);
  buildLeg(r);
  git(r.worktree, 'config', '--unset', 'user.email');
  git(r.worktree, 'config', '--unset', 'user.name');
  git(r.worktree, 'config', 'user.useConfigOnly', 'true');
  const env = { global: process.env.GIT_CONFIG_GLOBAL, system: process.env.GIT_CONFIG_NOSYSTEM };
  process.env.GIT_CONFIG_GLOBAL = '/dev/null';
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  try {
    expect(() => publish(r.record, SAID, fakeGh().gh)).toThrow(/^git refused api's commit, so nothing is pushed and the work stays in its worktree:\ngit commit in [\s\S]*email/);
  } finally {
    if (env.global === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = env.global;
    if (env.system === undefined) delete process.env.GIT_CONFIG_NOSYSTEM; else process.env.GIT_CONFIG_NOSYSTEM = env.system;
  }
  expect([pushed(r), git(r.worktree, 'rev-parse', 'HEAD')]).toEqual(['', r.base]);
}, 20_000);

test('a pull request opens with the description the record renders as publish runs', () => {
  const r = run({ straight: true, rounds: 0 });
  const { gh, bodies } = fakeGh();
  planLeg(r);
  buildLeg(r, [FINDING]);
  const rendered = description(r.record, 'api', SAID.summary);
  publish(r.record, SAID, gh);

  expect(bodies).toEqual([rendered]);
  expect(rendered).toMatch(/^## Sequence\n\n- Ticket: 12\n/);
  expect(rendered).toContain('## Summary\n\nTotals the cart.\n');
  expect(rendered).toContain('## Still open\n\n- F1 [high] review: a.rb:1: the total is wrong');
  expect(rendered).toContain(status(r.record).split('\n')[0]);
  expect(rendered).toMatch(/\nCloses 12\n$/);
  const said: string[] = [];
  const err = process.stderr.write;
  process.stderr.write = ((text: string) => (said.push(text), true)) as typeof process.stderr.write;
  try {
    expect(main(['publish', '12', '--title', 'feat: total', 'api=body.md'], r.record.folder)).toBe(2);
  } finally {
    process.stderr.write = err;
  }
  expect(said.join('')).toMatch(/publish <key> --title <title> --summary <summary>/);
}, 20_000);

test('a pull request opens against the base its run recorded', () => {
  const r = run({ straight: true, baseBranches: { api: 'epic/x' } });
  const { gh, calls } = fakeGh();
  planLeg(r);
  buildLeg(r);
  publish(r.record, SAID, gh);
  expect(created(calls)).toEqual([['pr', 'create', '--head', 'relay/12', '--title', 'feat: total', '--body-file', '--base', 'epic/x']]);
}, 20_000);

test('a gate red with a fix round left holds the push, and once its rounds are spent the pull request opens as a draft', () => {
  const redRun = (rounds: number) => {
    const r = run({ straight: true, rounds });
    planLeg(r);
    buildLeg(r);
    write(r.worktree, { broken: '' });
    round(r.record);
    if (!rounds) proved(r);
    return r;
  };
  const waiting = redRun(1);
  const held = fakeGh();
  expect(() => publish(waiting.record, SAID, held.gh)).toThrow(/may not be published yet: the gate is red and 1 of its fix rounds are left/);
  expect(held.calls).toEqual([]);

  const spent = redRun(0);
  const { gh, calls } = fakeGh();
  expect(publish(spent.record, SAID, gh)).toEqual([expect.objectContaining({ opened: true, draft: true })]);
  expect(created(calls)).toEqual([['pr', 'create', '--head', 'relay/12', '--title', 'feat: total', '--body-file', '--draft']]);
}, 20_000);

test('publish is refused while a check before it has not finished, or its title or summary is missing', () => {
  const r = run({ straight: true });
  const { gh, calls } = fakeGh();
  planLeg(r);
  expect(() => publish(r.record, { ...SAID, summary: ' ' }, gh)).toThrow(/^a pull request needs the change's summary/);
  expect(() => publish(r.record, { ...SAID, title: ' ' }, gh)).toThrow(Refused);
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

/** Two origins with a checkout each, as a session's folder holds them, and a run started on both and cut by `worktrees`. */
function twoRepositories(): Run {
  const dir = folder();
  for (const name of ['api', 'web']) {
    repository(path.join(dir, 'origins', name));
    git(dir, 'clone', '-q', path.join(dir, 'origins', name), path.join(dir, name));
    for (const [key, value] of Object.entries({ 'user.name': 'dev', 'user.email': 'dev@example.com', 'commit.gpgsign': 'false', 'core.hooksPath': '/dev/null' })) git(path.join(dir, name), 'config', key, value);
  }
  const quiet = process.stdout.write;
  process.stdout.write = (() => true) as typeof process.stdout.write;
  try {
    expect(main(['start', 'acme/api#12', '--kind', 'story', '--straight', '--source', 'api=api', '--source', 'web=web'], dir)).toBe(0);
    expect(main(['worktrees', 'acme/api#12'], dir)).toBe(0);
  } finally {
    process.stdout.write = quiet;
  }
  const record = find(dir, 'acme/api#12')!;
  const shipped = path.join(record.folder, '..', `${WORKFLOW}.js`);
  fs.writeFileSync(shipped, 'export const meta = {}\n');
  return { record, worktree: path.join(record.paths.ws, 'api'), base: record.repos()[0]!.base, shipped, workflow: { name: `${PLUGIN}:${WORKFLOW}`, file: shipped } };
}

/** A run on two repositories, planned and built through the workflow, finished and ready to publish. */
async function builtOnTwo(): Promise<Run> {
  const r = twoRepositories();
  const steps = ['api', 'web'].map((repo) => ({ repo, agent: 'implementer', step: `add the total in ${repo}` }));
  const answerer = world(r, {
    plan: () => ({ summary: 'two steps', steps }),
    implement: (label) => (write(path.join(r.record.paths.ws, label.parts.repo!), { [`${label.parts.repo}.rb`]: 'total = 1\n' }), { summary: 'done' }),
  });
  for (const _ of ['plan', 'build']) await leg(r, answerer);
  expect(state(r.record)).toBe('finished');
  return r;
}

test('a repository of the run that holds no change is left out of publish, and the others\' pull requests and the status say so', async () => {
  const r = twoRepositories();
  const answerer = world(r, {
    plan: () => ({ summary: 'one step', steps: [{ repo: 'api', agent: 'implementer', step: 'add the total' }] }),
    implement: () => (write(path.join(r.record.paths.ws, 'api'), { 'api.rb': 'total = 1\n' }), { summary: 'done' }),
  });
  for (const _ of ['plan', 'build']) await leg(r, answerer);
  const fake = fakeGh();
  const published = publish(r.record, SAID, fake.gh);
  expect(published.map((p) => p.repo)).toEqual(['api']);
  const web = r.record.repos().find((repo) => repo.name === 'web')!;
  expect(git(git(web.worktree, 'remote', 'get-url', 'origin'), 'for-each-ref', `refs/heads/${r.record.branch}`)).toBe('');
  expect(fake.bodies[0]).toContain('- web: holds no change from its base, so it has no pull request');
  expect(fake.bodies[0]).toMatch(/\nCloses acme\/api#12\n$/);
  expect(status(r.record)).toContain('No change in web.');
  expect(r.record.events.filter((e) => e.event === 'unchanged')).toEqual([expect.objectContaining({ repo: 'web' })]);
}, 40_000);

test('a run whose agents never commit publishes one commit per repository', async () => {
  const r = twoRepositories();
  const steps = ['api', 'web'].map((repo) => ({ repo, agent: 'implementer', step: `add the total in ${repo}` }));
  const edit = (repo: string, text: string) => write(path.join(r.record.paths.ws, repo), { [`${repo}.rb`]: text });
  const answerer: Answerer = world(r, {
    plan: () => ({ summary: 'two steps', steps }),
    implement: (label) => (edit(label.parts.repo!, 'total = 1\n'), { summary: 'done' }),
  });
  for (const expected of ['plan', 'build']) {
    const played = await leg(r, answerer);
    expect([played.printed.leg, played.ingested.refused]).toEqual([expected, []]);
  }
  expect(state(r.record)).toBe('finished');
  for (const repo of r.record.repos()) expect(git(repo.worktree, 'rev-parse', 'HEAD')).toBe(repo.base);

  const { gh, bodies } = fakeGh();
  const published = publish(r.record, SAID, gh);
  expect(published.map((p) => p.repo)).toEqual(['api', 'web']);
  for (const p of published) {
    const worktree = path.join(r.record.paths.ws, p.repo);
    const base = r.record.repos().find((repo) => repo.name === p.repo)!.base;
    const origin = git(worktree, 'remote', 'get-url', 'origin');
    expect(git(origin, 'log', '--oneline', `${base}..${r.record.branch}`).split('\n')).toHaveLength(1);
    expect(git(origin, 'rev-parse', `${r.record.branch}^{tree}`)).toBe(contentOf(worktree));
    expect(git(origin, 'show', '--name-only', '--format=', r.record.branch)).toBe(`${p.repo}.rb`);
  }
  expect(bodies[1]).toContain(`- api: ${published[0]!.url}`);
  expect(bodies[1]).toMatch(/\nCloses acme\/api#12\n$/);
}, 30_000);
