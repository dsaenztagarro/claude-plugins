// The gate: what a repository's contract may declare, what a round runs for a
// change, and what its result says.
// Contract: a round runs only the steps the change's blast radius calls for,
// tells a step broken on the base from one the change broke, and names the
// content it ran on. Without the last, nothing can tell a gate that passed on
// this content from one that passed before the last fix.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { main, preflight, round } from '../scripts/gate.mts';
import { main as recordMain } from '../scripts/run-record.mts';
import { STARTER, matches, plan, read, type Contract } from '../scripts/gate/contract.mts';
import { baseWorktree, roundFile, start } from '../scripts/run/record.mts';
import { contentOf } from '../scripts/run/content.mts';
import { folder, git, repository, run, write } from './run-fixture.mts';

const SPLIT: Contract = {
  version: 1,
  steps: { install: 'true', check: 'true', test: 'echo whole' },
  subsystems: [
    { name: 'api', paths: ['src/api/**'], tests: ['test/api/**'], test: 'echo api' },
    { name: 'web', paths: ['src/web/**'], test: 'echo web' },
    { name: 'docs', paths: ['docs/*.md'] },
  ],
};

describe('the contract', () => {
  test('preflight names every problem of a contract, and prints a starter when there is none', () => {
    const bad = repository(folder(), { 'relay.json': JSON.stringify({ version: 2, steps: { lint: 'x', check: '' }, subsystems: [{ name: 'api' }, { name: 'api', paths: ['src/**'] }] }) });
    const none = folder();
    const [first, second] = preflight([bad, none]);
    expect(first!.problems).toEqual([
      'version is 2, and this gate reads 1',
      'steps.lint is not a step: install, build, check, test',
      'steps.check is not a command',
      'api names no paths',
      'api has no test command, and no test step covers it',
      'subsystems[1] repeats the name api',
      'api has no test command, and no test step covers it',
      'a change outside every subsystem has no test to run: declare steps.test',
    ]);
    expect(second).toMatchObject({ starter: true, problems: ['no relay.json: the gate has nothing to run'] });
    expect(read(STARTER).problems).toEqual([]);
  });

  test('a contract with subsystems declares the suite a change outside them runs', () => {
    const each = { version: 1, subsystems: [{ name: 'api', paths: ['src/api/**'], test: 'echo api' }] };
    expect(read(JSON.stringify(each)).problems).toEqual(['a change outside every subsystem has no test to run: declare steps.test']);
    expect(read(JSON.stringify({ ...each, steps: { test: 'echo whole' } })).problems).toEqual([]);
  });

  test('a contract that is not JSON, or declares nothing, is a problem', () => {
    expect(read('steps:\n  check: x').problems[0]).toMatch(/^relay\.json is not JSON/);
    expect(read('{"version":1}').problems).toEqual(['nothing is declared: no step and no subsystem']);
  });

  test('a glob crosses folders only where it says so', () => {
    expect(matches('src/api/**', 'src/api/v1/total.rb')).toBe(true);
    expect(matches('docs/*.md', 'docs/guide/intro.md')).toBe(false);
    expect(matches('**/*.test.ts', 'src/a.test.ts')).toBe(true);
    expect(matches('src/a.b', 'src/axb')).toBe(false);
  });
});

describe('the command line', () => {
  test('a run this version cannot read is refused in words, by the gate and by close', () => {
    const r = run();
    expect(recordMain(['close', '12', '/no/such/file'], r.record.folder)).toBe(1);
    fs.writeFileSync(r.record.paths.record, `${JSON.stringify({ at: 'then', event: 'start', format: 0, key: '12' })}\n`);
    expect(main(['round', '12'], r.record.folder)).toBe(1);
  });
});

describe('the blast radius', () => {
  const commands = (changed: string[]) => plan(SPLIT, changed).map((p) => p.command);

  test('a round runs the steps of the subsystems the change touches, and no others', () => {
    expect(commands(['src/api/total.rb'])).toEqual(['true', 'true', 'echo api']);
    expect(commands(['test/api/total_test.rb', 'src/web/cart.ts'])).toEqual(['true', 'true', 'echo api', 'echo web']);
  });

  test('a change outside every subsystem, or in one with no command of its own, runs the whole suite once', () => {
    expect(commands(['Rakefile', 'src/api/total.rb'])).toEqual(['true', 'true', 'echo whole']);
    expect(commands(['docs/guide.md'])).toEqual(['true', 'true', 'echo whole']);
  });
});

describe('a round', () => {
  test('a step red on the base too is the environment\'s, not the change\'s', () => {
    const broken = run({}, { broken: '' });
    write(broken.worktree, { 'a.rb': 'total = 2\n' });
    expect(round(broken.record)).toMatchObject({ green: false, problems: [], environment: [{ repo: 'api', step: 'check', exit: 1 }] });

    const breaks = run();
    write(breaks.worktree, { broken: '' });
    git(breaks.worktree, 'add', 'broken');
    expect(round(breaks.record)).toMatchObject({ green: false, environment: [], problems: [{ repo: 'api', step: 'check', exit: 1 }] });
    expect(git(breaks.worktree, 'worktree', 'list').split('\n')).toHaveLength(1);
  });

  test('a base worktree left by a round that was killed does not stop the next one', () => {
    const r = run();
    write(r.worktree, { broken: '' });
    git(r.worktree, 'add', 'broken');
    git(r.worktree, 'worktree', 'add', '--detach', baseWorktree(r.record.folder, 1, 'api'), r.base);
    expect(round(r.record)).toMatchObject({ round: 1, problems: [{ step: 'check' }] });
    expect(git(r.worktree, 'worktree', 'list').split('\n')).toHaveLength(1);
  });

  test('a gate round names the content it ran on, and a round on the same content is not run again', () => {
    const r = run({}, { 'relay.json': JSON.stringify({ version: 1, steps: { check: 'echo ran >> ../../runs.log' } }) });
    const ran = () => (fs.existsSync(path.join(r.record.folder, 'runs.log')) ? fs.readFileSync(path.join(r.record.folder, 'runs.log'), 'utf-8').split('\n').filter(Boolean).length : 0);
    write(r.worktree, { 'a.rb': 'total = 2\n' });
    const first = round(r.record);
    expect(first).toMatchObject({ round: 1, green: true, moved: true, contents: { api: contentOf(r.worktree) } });
    expect(JSON.parse(fs.readFileSync(roundFile(r.record.folder, 1), 'utf-8'))).toEqual(first);
    expect(ran()).toBe(1);

    git(r.worktree, 'add', '-A');
    git(r.worktree, 'commit', '-qm', 'the same content, committed');
    expect(round(r.record)).toMatchObject({ round: 2, moved: false, same: 1, contents: first.contents, green: true });
    expect(ran()).toBe(1);

    write(r.worktree, { 'a.rb': 'total = 3\n' });
    expect(round(r.record)).toMatchObject({ round: 3, moved: true, contents: { api: contentOf(r.worktree) } });
    expect(ran()).toBe(2);
    expect(round(start(path.dirname(path.dirname(path.dirname(r.record.folder))), '12', { kind: 'story' }))).toMatchObject({ round: 4 });
  });

  test('only a green round is taken again for its content: a red one runs its steps again', () => {
    const r = run({}, { 'relay.json': JSON.stringify({ version: 1, steps: { check: 'test -f ../../db-up' } }) });
    write(r.worktree, { 'a.rb': 'total = 2\n' });
    expect(round(r.record)).toMatchObject({ round: 1, green: false, environment: [{ step: 'check' }] });
    fs.writeFileSync(path.join(r.record.folder, 'db-up'), '');
    const again = round(r.record);
    expect(again).toMatchObject({ round: 2, green: true, moved: false, environment: [] });
    expect(again.same).toBeUndefined();
  });

  test('a gate step that writes a file the repository does not ignore is a problem naming it, on the content the round leaves', () => {
    const r = run({}, { 'relay.json': JSON.stringify({ version: 1, steps: { check: 'echo ran > report.txt' } }) });
    write(r.worktree, { 'a.rb': 'total = 2\n' });
    const first = round(r.record);
    expect(first).toMatchObject({ green: false, contents: { api: contentOf(r.worktree) }, problems: [{ repo: 'api', step: 'wrote' }] });
    expect(fs.readFileSync(first.problems[0]!.log, 'utf-8')).toMatch(/report\.txt[\s\S]*\.gitignore/);
    expect(round(r.record)).toMatchObject({ green: true, moved: false, problems: [] });
  });

  test('a step after a red one does not run', () => {
    const r = run({}, { 'relay.json': JSON.stringify({ version: 1, steps: { install: 'false', check: 'true', test: 'true' } }) });
    expect(round(r.record).steps.map((s) => s.step)).toEqual(['install']);
  });

  test('a round records the files the change touches and which of them are tests, by the contract\'s subsystems', () => {
    const contract = { version: 1, steps: { test: 'true' }, subsystems: [{ name: 'total', paths: ['lib/**'], tests: ['checks/**'] }] };
    const r = run({}, { 'relay.json': JSON.stringify(contract) });
    write(r.worktree, { 'lib/total.rb': 'x\n', 'checks/total.rb': 'x\n', 'spec/old_spec.rb': 'x\n' });
    git(r.worktree, 'add', '-A');
    expect(round(r.record)).toMatchObject({ changed: { api: ['checks/total.rb', 'lib/total.rb', 'spec/old_spec.rb'] }, tests: { api: ['checks/total.rb'] } });
  });

  test('a round whose contract names no tests takes them by their names, and tells the workflow which checks are not needed', () => {
    const r = run();
    write(r.worktree, { 'spec/total_spec.rb': 'x\n', 'docs/total.md': 'x\n' });
    git(r.worktree, 'add', '-A');
    expect(round(r.record).tests).toEqual({ api: ['spec/total_spec.rb'] });
    write(r.worktree, { 'docs/total.md': 'y\n' });
    let printed = '';
    const original = process.stdout.write;
    process.stdout.write = ((text: string) => ((printed += text), true)) as typeof process.stdout.write;
    try {
      expect(main(['round', '12'], r.record.folder)).toBe(0);
    } finally {
      process.stdout.write = original;
    }
    expect(JSON.parse(printed).notNeeded).toEqual(['security']);
  });

  test('the contract is read at the base, so a change cannot edit its own gate', () => {
    const r = run();
    write(r.worktree, { broken: '', 'relay.json': JSON.stringify({ version: 1, steps: { check: 'true' } }) });
    git(r.worktree, 'add', 'broken');
    expect(round(r.record).problems.map((p) => p.command)).toEqual(['test ! -f broken']);
  });
});
