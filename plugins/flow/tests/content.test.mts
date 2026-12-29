// What a run is known by: the content of its worktrees, measured from the
// base recorded when each was cut. Contract: a content id is the same whatever
// an agent committed, taking it touches nothing in the worktree, and what the
// gate and a check read runs from the recorded base to the content, tree to
// tree. Without it, a run depended on its agents committing in one exact way:
// an agent that amended, squashed, merged the mainline in or left a file
// uncommitted broke a rule that had nothing to do with whether the code was
// right.
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { round } from '../scripts/gate.mts';
import { main } from '../scripts/run-record.mts';
import { contentOf } from '../scripts/run/content.mts';
import { git, run, write } from './run-fixture.mts';

test('a worktree\'s content id is the same whether its files are committed or not', () => {
  const r = run();
  write(r.worktree, { 'a.rb': 'total = 2\n', 'lib/total.rb': 'TOTAL = 2\n' });
  const loose = contentOf(r.worktree);
  git(r.worktree, 'add', 'a.rb');
  expect(contentOf(r.worktree)).toBe(loose);
  git(r.worktree, 'add', '-A');
  git(r.worktree, 'commit', '-qm', 'one');
  expect(contentOf(r.worktree)).toBe(loose);
  git(r.worktree, 'reset', '-q', '--soft', r.base);
  git(r.worktree, 'commit', '-qm', 'squashed');
  expect(contentOf(r.worktree)).toBe(loose);
  expect(loose).not.toBe(git(r.worktree, 'rev-parse', `${r.base}^{tree}`));
});

test('taking a content id leaves the worktree\'s index as it was', () => {
  const r = run();
  write(r.worktree, { 'a.rb': 'total = 2\n', 'staged.rb': 'x\n', 'loose.rb': 'y\n' });
  git(r.worktree, 'add', 'staged.rb');
  const index = git(r.worktree, 'rev-parse', '--path-format=absolute', '--git-path', 'index');
  const before = [git(r.worktree, 'status', '--porcelain'), fs.readFileSync(index)];
  contentOf(r.worktree);
  expect([git(r.worktree, 'status', '--porcelain'), fs.readFileSync(index)]).toEqual(before);
  expect(String(before[0]).split('\n').map((line) => line.trim()).sort()).toEqual(['?? loose.rb', 'A  staged.rb', 'M a.rb']);
});

test('a mainline an agent merges into the worktree is carried into the change, measured from the base the cut recorded', () => {
  const r = run();
  const elsewhere = path.join(r.record.folder, 'elsewhere');
  git(r.record.folder, 'clone', '-q', git(r.worktree, 'remote', 'get-url', 'origin'), elsewhere);
  git(r.worktree, 'push', '-q', 'origin', `${r.base}:refs/heads/main`);
  git(elsewhere, 'fetch', '-q', 'origin');
  git(elsewhere, 'checkout', '-q', '-B', 'main', 'origin/main');
  write(elsewhere, { 'mainline.rb': 'later = 1\n' });
  git(elsewhere, 'add', '-A');
  git(elsewhere, '-c', 'user.name=dev', '-c', 'user.email=dev@example.com', 'commit', '-qm', 'on the mainline');
  git(elsewhere, 'push', '-q', 'origin', 'main');

  write(r.worktree, { 'a.rb': 'total = 2\n' });
  git(r.worktree, 'commit', '-qam', 'the change');
  git(r.worktree, 'fetch', '-q', 'origin');
  git(r.worktree, 'merge', '-q', '--no-edit', 'origin/main');

  expect(r.record.repos()[0]!.base).toBe(r.base);
  expect(round(r.record).changed).toEqual({ api: ['a.rb', 'mainline.rb'] });
  let printed = '';
  const out = process.stdout.write;
  process.stdout.write = ((text: string) => ((printed += text), true)) as typeof process.stdout.write;
  try {
    expect(main(['diff', '12', '--name-only'], r.record.folder)).toBe(0);
  } finally {
    process.stdout.write = out;
  }
  expect(printed).toBe('a.rb\nmainline.rb\n');
});
