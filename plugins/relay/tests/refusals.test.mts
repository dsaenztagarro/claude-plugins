// The remedies the refusals of publish and of the worktrees' cut state, each
// run. Contract: every refusal either states a remedy the session can run,
// and running it as written reaches what the text promises, or says that the
// session cannot and names who acts. A source test holds every refusal of
// those modules to a case here. Without it, three rounds of review found a
// refusal whose stated remedy was itself refused.
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { round } from '../scripts/gate.mts';
import { main } from '../scripts/run-record.mts';
import { labelOf } from '../scripts/run/labels.mts';
import { next, state } from '../scripts/run/lifecycle.mts';
import { publish, type Gh } from '../scripts/run/publish.mts';
import { find } from '../scripts/run/record.mts';
import { dispatches } from '../scripts/run/rules/triage.mts';
import { view } from '../scripts/run/view.mts';
import { cut, keepWork } from '../scripts/run/workspace.mts';
import { answer, buildLeg, folder, git, launched, planLeg, repository, run, take, write, type Run } from './run-fixture.mts';

const plugin = path.resolve(import.meta.dirname, '..');
const SAID = { title: 'feat: total', summary: 'Totals the cart.' };

/** A fake forge that opens every pull request it is asked for. */
const forge = (): Gh => {
  const opened = new Map<string, string>();
  return (args, cwd) => {
    const branch = args[args.indexOf('--head') + 1]!;
    if (args[1] === 'list') return opened.get(`${cwd} ${branch}`) ?? '';
    if (args[1] !== 'create') return '';
    const url = `https://example.test/pull/${opened.size + 1}`;
    opened.set(`${cwd} ${branch}`, url);
    return url;
  };
};

const said = (fn: () => unknown): string => {
  try {
    fn();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('no refusal');
};

/** A straight run, planned and built, its gate green and its checks answered. */
function built(): Run {
  const r = run({ straight: true });
  planLeg(r);
  buildLeg(r);
  return r;
}

/** Do what `next` names until it says to publish: a build leg that proves the content again, answered as the fixture's agents would. */
function followNext(r: Run): void {
  for (let legs = 0; legs < 3 && view(r.record).nextLeg !== null; legs++) {
    expect(view(r.record).nextLeg).toBe('build');
    const launch = launched(r);
    for (const d of dispatches('prove', ['api'])) answer(r, launch, labelOf('check', { node: 'prove', ...d }), d.agent, { findings: [] });
    take(r);
  }
  expect(next(r.record)).toMatch(/^Nothing is left for the workflow: publish/);
}

/** The text's commands in backticks that start with `git`, run in a shell as written. */
const runGitCommands = (text: string) => [...text.matchAll(/`(git [^`]+)`/g)].forEach((m) => execSync(m[1]!, { stdio: 'ignore' }));

/** A hook recorded as the repository's hooks path, as a cut would have found it. */
function hooked(r: Run, hook: string, script: string): void {
  const hooks = path.join(r.record.folder, 'hooks.api');
  write(hooks, { [hook]: `#!/bin/sh\n${script}\n` });
  fs.chmodSync(path.join(hooks, hook), 0o755);
  r.record.append('cloned', { ...r.record.last('cloned'), cuts: { api: { ...r.record.cuts().api!, hooks } } });
}

/** Each case: the refusal's source line, how to meet it, and what its remedy promises once run. */
const CASES: { source: RegExp; name: string; check: () => void }[] = [
  {
    source: /is \$\{v\.ended\}/, name: 'a closed run says the session cannot publish it and names who acts',
    check: () => {
      const r = built();
      r.record.append('closed');
      expect(said(() => publish(r.record, SAID, forge()))).toBe('12 is closed: nothing is published from it, and building the ticket again is a new pass, which a person decides on');
    },
  },
  {
    source: /needs its title/, name: 'a missing title is given with --title, and publish goes on',
    check: () => {
      const r = built();
      expect(said(() => publish(r.record, { ...SAID, title: ' ' }, forge()))).toMatch(/--title "<Conventional Commit title>"$/);
      expect(publish(r.record, SAID, forge())).toHaveLength(1);
    },
  },
  {
    source: /needs the change\\?'s summary/, name: 'a missing summary is given with --summary, and publish goes on',
    check: () => {
      const r = built();
      expect(said(() => publish(r.record, { ...SAID, summary: '' }, forge()))).toMatch(/--summary "<what the change does, compared with the base branch>"$/);
      expect(publish(r.record, SAID, forge())).toHaveLength(1);
    },
  },
  {
    source: /may not be published yet/, name: 'content the gate never ran on is published after the round and what next names',
    check: () => {
      const r = built();
      write(r.worktree, { 'a.rb': 'total = 3\n' });
      expect(said(() => publish(r.record, SAID, forge()))).toMatch(/`gate\.mts round 12`, then do what `run-record\.mts next 12` names until it says to publish$/);
      round(r.record);
      followNext(r);
      expect(publish(r.record, SAID, forge())).toHaveLength(1);
    },
  },
  {
    source: /may not be opened yet/, name: 'a check not finished is finished by what next names, and publish goes on',
    check: () => {
      const r = built();
      write(r.worktree, { 'a.rb': 'total = 3\n' });
      round(r.record);
      expect(said(() => publish(r.record, SAID, forge()))).toMatch(/may not be opened yet: prove has not finished: the build leg stopped before it finished: launch it again/);
      followNext(r);
      expect(publish(r.record, SAID, forge())).toHaveLength(1);
    },
  },
  {
    source: /no longer fetches and pushes/, name: 'an origin moved since the cut is pointed back by the commands the refusal names',
    check: () => {
      const r = built();
      const elsewhere = path.join(folder(), 'elsewhere.git');
      git(path.dirname(elsewhere), 'init', '-q', '--bare', elsewhere);
      git(r.worktree, 'remote', 'set-url', '--push', 'origin', elsewhere);
      const text = said(() => publish(r.record, SAID, forge()));
      expect(text).toMatch(/`git -C .+ remote set-url origin .+` and `git -C .+ remote set-url --push origin .+`/);
      runGitCommands(text);
      expect(publish(r.record, SAID, forge())).toHaveLength(1);
    },
  },
  {
    source: /there is nothing to publish/, name: 'a run that holds no change is abandoned with the command the refusal names',
    check: () => {
      const r = built();
      write(r.worktree, { 'a.rb': 'total = 1\n' });
      round(r.record);
      followNext(r);
      const text = said(() => publish(r.record, SAID, forge()));
      const abandon = /`run-record\.mts (abandon 12 "<why>")`/.exec(text)?.[1];
      expect(abandon).toBeDefined();
      vi.spyOn(process.stdout, 'write').mockReturnValueOnce(true);
      expect(main(['abandon', '12', 'nothing to change'], r.record.folder)).toBe(0);
      expect(state(find(r.record.folder, '12')!)).toBe('abandoned');
    },
  },
  {
    source: /a commit the run never wrote/, name: 'a branch someone else moved is a person\'s to decide on',
    check: () => {
      const r = built();
      git(r.worktree, 'push', '-q', 'origin', `${r.base}:refs/heads/theirs`);
      const theirs = git(git(r.worktree, 'remote', 'get-url', 'origin'), '-c', 'user.name=o', '-c', 'user.email=o@example.com', 'commit-tree', '-m', 'theirs', `${r.base}^{tree}`);
      git(git(r.worktree, 'remote', 'get-url', 'origin'), 'update-ref', `refs/heads/${r.record.branch}`, theirs);
      expect(said(() => publish(r.record, SAID, forge()))).toMatch(/someone else moved it, and nothing is replaced: a person decides what becomes of that commit$/);
    },
  },
  {
    source: /\$\{by\}, so nothing is pushed/, name: 'a commit the hooks refuse is published after the fix, the round and what next names',
    check: () => {
      const r = built();
      hooked(r, 'pre-commit', 'test -f approved || { echo "the total needs approved" >&2; exit 1; }');
      expect(said(() => publish(r.record, SAID, forge()))).toMatch(/fix what they say in the worktree, then `gate\.mts round 12`, then do what `run-record\.mts next 12` names until it says to publish, and publish again$/);
      write(r.worktree, { approved: 'yes\n' });
      round(r.record);
      followNext(r);
      expect(publish(r.record, SAID, forge())).toHaveLength(1);
    },
  },
  {
    source: /files are not the content the gate proved/, name: 'a commit the hooks rewrite is published once the worktree holds what they write',
    check: () => {
      const r = built();
      hooked(r, 'pre-commit', 'echo "total = 2 # formatted" > a.rb && git add a.rb');
      expect(said(() => publish(r.record, SAID, forge()))).toMatch(/fix what they say in the worktree, then `gate\.mts round 12`, then do what `run-record\.mts next 12` names until it says to publish, and publish again$/);
      write(r.worktree, { 'a.rb': 'total = 2 # formatted\n' });
      round(r.record);
      followNext(r);
      expect(publish(r.record, SAID, forge())).toHaveLength(1);
    },
  },
  {
    source: /an earlier pass's work beyond its base/, name: 'an earlier pass\'s work is cut away with --force on the developer\'s word, and restored by the command named',
    check: () => {
      const checkout = repository(path.join(folder(), 'checkout'));
      const base = git(checkout, 'rev-parse', 'HEAD');
      const dest = path.join(folder(), 'ws', 'api');
      cut(checkout, 'relay/12', base, dest);
      write(dest, { 'a.rb': 'total = 99\n' });
      const kept = keepWork(checkout, dest, 'relay/12-2', base, [], 'refs/relay/kept/12/pass-1/api', 'kept')!;
      const text = said(() => cut(checkout, 'relay/12-2', base, dest, false, kept));
      expect(text).toMatch(/only on their word, run `worktrees` again with --force/);
      const restore = /`(git -C \S+ worktree add --detach <folder> \S+)`/.exec(text)![1]!;
      cut(checkout, 'relay/12-2', base, dest, true, kept);
      expect(git(dest, 'symbolic-ref', '--short', 'HEAD')).toBe('relay/12-2');
      const back = path.join(folder(), 'back');
      execSync(restore.replace('<folder>', back), { stdio: 'ignore' });
      expect(fs.readFileSync(path.join(back, 'a.rb'), 'utf-8')).toBe('total = 99\n');
    },
  },
  {
    source: /is not a worktree of/, name: 'a folder of another repository in a worktree\'s place is a person\'s to move',
    check: () => {
      const one = repository(path.join(folder(), 'one'));
      const other = repository(path.join(folder(), 'other'));
      const stranger = path.join(folder(), 'stranger');
      git(other, 'worktree', 'add', '-q', '-b', 'elsewhere', stranger);
      expect(said(() => cut(one, 'run', 'HEAD', stranger, true))).toMatch(/is left where it is: a person moves or removes that folder, then `worktrees` runs again$/);
    },
  },
];

describe('every remedy a refusal of publish or of the cut states', () => {
  for (const c of CASES) test(c.name, c.check, 30_000);

  test('every refusal of publish and of the worktrees\' cut has a case that runs its remedy', () => {
    const refusals = ['publish.mts', 'workspace.mts'].flatMap((file) => fs.readFileSync(path.join(plugin, 'scripts', 'run', file), 'utf-8').split('\n')
      .flatMap((line, i, lines) => (/new Refused\(/.test(line) ? [`${file}: ${line}${/\);\s*$/.test(line) ? '' : lines[i + 1] ?? ''}`] : [])));
    expect(refusals.filter((line) => CASES.filter((c) => c.source.test(line)).length !== 1).map((line) => line.slice(0, 160))).toEqual([]);
  });
});
