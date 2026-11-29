// The seal: what is committed before a gate round, and how the record knows
// whether a round moved anything.
// Contract: movement is a worktree's tree, so an empty commit is not
// progress, and a new file nothing in the run names stays out of the commit.
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { main } from '../scripts/run-record.mts';
import { seal } from '../scripts/run/seal.mts';
import { STEP, answer, git, launched, run, write } from './run-fixture.mts';

test('the seal commits what a leg left, and leaves a new file nothing in the run names', () => {
  const r = run();
  const launch = launched(r);
  answer(r, launch, 'plan', 'planner', { summary: 's', steps: [{ ...STEP, step: 'add lib/total.rb' }] });
  write(r.worktree, { 'a.rb': 'total = 2\n', 'lib/total.rb': 'TOTAL = 2\n', 'scratch.txt': 'notes to self\n' });
  const sealed = seal(r.record);
  expect(sealed).toMatchObject({ moved: ['api'], swept: ['api'], left: ['api/scratch.txt'] });
  expect(git(r.worktree, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort()).toEqual(['a.rb', 'lib/total.rb']);
  expect(git(r.worktree, 'status', '--porcelain')).toBe('?? scratch.txt');
});

test('an empty commit moves nothing', () => {
  const r = run();
  write(r.worktree, { 'a.rb': 'total = 2\n' });
  expect(seal(r.record).moved).toEqual(['api']);
  git(r.worktree, 'commit', '-q', '--allow-empty', '-m', 'fix: nothing at all');
  const again = seal(r.record);
  expect(again.moved).toEqual([]);
  expect(again.heads.api).toBe(git(r.worktree, 'rev-parse', 'HEAD'));
});

test('a change taken back moves the tree to where the base had it', () => {
  const r = run();
  write(r.worktree, { 'a.rb': 'total = 2\n' });
  seal(r.record);
  write(r.worktree, { 'a.rb': 'total = 1\n' });
  expect(seal(r.record).moved).toEqual(['api']);
});

test('a git failure refuses the round in git\'s own words', () => {
  const r = run();
  fs.rmSync(path.join(r.worktree, '.git'), { recursive: true });
  let said = '';
  const write = process.stderr.write;
  process.stderr.write = ((text: string) => { said += text; return true; }) as typeof process.stderr.write;
  try {
    expect(main(['seal', '12'], r.record.folder)).toBe(1);
  } finally {
    process.stderr.write = write;
  }
  expect(said).toMatch(/^git status in .*ws\/api: fatal: not a git repository/);
  expect(r.record.of('seal')).toEqual([]);
});
