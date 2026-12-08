// Where a run's worktrees come from: a repository's source, a bare clone made
// beside a checkout or the checkout itself, and the life of the worktree cut
// from it. Contract: `run-record.mts worktrees` fetches the source, reads its
// default branch from git, cuts each repository's worktree on the pass's branch
// and records `cloned` with the base, origin and hooks publish hands the work on
// with, so the build skill spells no git command for it; a
// worktree an earlier pass left is never removed over uncommitted changes
// unless the developer's word was passed as --force. Without the seam, the
// drive's bare clones and the build's checkouts would each cut worktrees their
// own way.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { main } from '../scripts/run-record.mts';
import { execSync } from 'node:child_process';
import { contentOf } from '../scripts/run/content.mts';
import { find } from '../scripts/run/record.mts';
import { cut, ensureClone } from '../scripts/run/workspace.mts';
import { folder, git, repository, write } from './run-fixture.mts';

afterEach(() => vi.restoreAllMocks());

/** An origin repository, and a checkout of it beside it. */
function remote() {
  const dir = folder();
  const origin = repository(path.join(dir, 'origin'));
  const checkout = path.join(dir, 'checkout');
  git(dir, 'clone', '-q', origin, checkout);
  for (const [name, value] of Object.entries({ 'user.name': 'dev', 'user.email': 'dev@example.com', 'commit.gpgsign': 'false' })) git(checkout, 'config', name, value);
  return { dir, origin, checkout, branch: git(origin, 'symbolic-ref', '--short', 'HEAD') };
}

const commit = (repo: string, file: string) => {
  write(repo, { [file]: `${file}\n` });
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', file);
  return git(repo, 'rev-parse', 'HEAD');
};

function captured() {
  const err: string[] = [];
  vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  vi.spyOn(process.stderr, 'write').mockImplementation((text) => (err.push(String(text)), true));
  return err;
}

const begin = (cwd: string, checkout: string) => main(['start', 'acme/api#12', '--kind', 'story', '--source', `api=${checkout}`], cwd);

test('a run\'s worktree is cut from its recorded source on its branch', () => {
  captured();
  const { origin, checkout, branch } = remote();
  const cwd = folder();
  expect(begin(cwd, checkout)).toBe(0);
  const newest = commit(origin, 'later.txt');

  expect(main(['worktrees', 'acme/api#12'], cwd)).toBe(0);
  const record = find(cwd, 'acme/api#12')!;
  const worktree = path.join(record.paths.ws, 'api');
  expect(git(worktree, 'symbolic-ref', '--short', 'HEAD')).toBe(record.branch);
  expect(git(worktree, 'rev-parse', 'HEAD')).toBe(newest);
  expect(record.repos()).toEqual([{ name: 'api', base: newest, worktree }]);
  expect(record.cuts()).toEqual({ api: { origin: { fetch: origin, push: origin }, hooks: path.join(fs.realpathSync(checkout), '.git', 'hooks') } });
  expect(git(checkout, 'rev-parse', `origin/${branch}`)).toBe(newest);
  expect(git(checkout, 'status', '--porcelain')).toBe('');

  expect(main(['worktrees', 'acme/api#12'], cwd)).toBe(1);
});

test('a run with a recorded base branch is cut from it, and that commit is the base the checkers measure from', () => {
  captured();
  const { origin, checkout } = remote();
  git(origin, 'checkout', '-q', '-b', 'epic/x');
  const onEpic = commit(origin, 'epic.txt');
  git(origin, 'checkout', '-q', '-');
  commit(origin, 'default-only.txt');
  const cwd = folder();
  expect(main(['start', 'acme/api#12', '--kind', 'story', '--source', `api=${checkout}`, '--base', 'api=epic/x'], cwd)).toBe(0);

  expect(main(['worktrees', 'acme/api#12'], cwd)).toBe(0);
  const record = find(cwd, 'acme/api#12')!;
  const worktree = path.join(record.paths.ws, 'api');
  expect(git(worktree, 'rev-parse', 'HEAD')).toBe(onEpic);
  expect(record.repos()).toEqual([{ name: 'api', base: onEpic, worktree }]);
  expect(fs.existsSync(path.join(worktree, 'default-only.txt'))).toBe(false);
});

test('a worktree of this pass left by a dead session is adopted, and one of an earlier pass is removed', () => {
  const { checkout } = remote();
  const dest = path.join(folder(), 'ws', 'api');
  expect(cut(checkout, 'relay/12', 'HEAD', dest).adopted).toBe(false);
  const left = commit(dest, 'half.txt');

  expect(cut(checkout, 'relay/12', 'HEAD', dest)).toEqual({ head: left, adopted: true });

  expect(cut(checkout, 'relay/12-2', 'HEAD', dest).adopted).toBe(false);
  expect(git(dest, 'symbolic-ref', '--short', 'HEAD')).toBe('relay/12-2');
  expect(fs.existsSync(path.join(dest, 'half.txt'))).toBe(false);
  expect(git(checkout, 'branch', '--list', 'relay/12')).toContain('relay/12');
});

test('an earlier pass\'s worktree holding work beyond its base is removed only with --force', () => {
  const err = captured();
  const { checkout } = remote();
  const cwd = folder();
  expect(begin(cwd, checkout)).toBe(0);
  expect(main(['worktrees', 'acme/api#12'], cwd)).toBe(0);
  const first = find(cwd, 'acme/api#12')!;
  const worktree = path.join(first.paths.ws, 'api');
  write(worktree, { 'a.rb': 'total = 99\n', 'new.rb': 'x\n' });

  expect(begin(cwd, checkout)).toBe(0);
  expect(find(cwd, 'acme/api#12')!.branch).toBe('relay/acme-api-12-2');
  err.length = 0;
  expect(main(['worktrees', 'acme/api#12'], cwd)).toBe(1);
  expect(err.join('')).toMatch(/an earlier pass's work beyond its base[\s\S]*M a\.rb[\s\S]*\?\? new\.rb[\s\S]*--force/);
  expect(git(worktree, 'symbolic-ref', '--short', 'HEAD')).toBe('relay/acme-api-12');
  expect(fs.readFileSync(path.join(worktree, 'a.rb'), 'utf-8')).toBe('total = 99\n');

  expect(main(['worktrees', 'acme/api#12', '--force'], cwd)).toBe(0);
  expect(git(worktree, 'symbolic-ref', '--short', 'HEAD')).toBe('relay/acme-api-12-2');
  expect(fs.readFileSync(path.join(worktree, 'a.rb'), 'utf-8')).toBe('total = 1\n');
});

/** A run cut on `checkout`, its worktree left by `leave`, and its next pass started: what the next cut meets. */
function leftByAPass(leave: (worktree: string) => void) {
  const err = captured();
  const out: string[] = [];
  (process.stdout.write as any).mockImplementation((text: unknown) => (out.push(String(text)), true));
  const { checkout } = remote();
  const cwd = folder();
  expect(begin(cwd, checkout)).toBe(0);
  expect(main(['worktrees', 'acme/api#12'], cwd)).toBe(0);
  const worktree = path.join(find(cwd, 'acme/api#12')!.paths.ws, 'api');
  leave(worktree);
  const content = contentOf(worktree);
  expect(begin(cwd, checkout)).toBe(0);
  return { err, out, checkout, cwd, worktree, content, kept: () => find(cwd, 'acme/api#12')!.events.filter((e) => e.event === 'kept') };
}

/** The one restore command a text names, run with the folder given: it fails loudly when the kept work is gone. */
const restoreFrom = (text: string, into: string) => {
  const command = /`(git -C \S+ worktree add --detach <folder> refs\/relay\/kept\/\S+)`/.exec(text)?.[1];
  expect(command, text).toBeDefined();
  execSync(command!.replace('<folder>', into), { stdio: 'pipe' });
};

test('an earlier pass\'s commits on a detached HEAD are kept before its worktree is removed', () => {
  const pass = leftByAPass((worktree) => {
    git(worktree, 'checkout', '-q', '--detach');
    commit(worktree, 'work.rb');
  });
  expect(main(['worktrees', 'acme/api#12'], pass.cwd)).toBe(1);
  expect(pass.kept()).toEqual([expect.objectContaining({ repo: 'api', content: pass.content, ref: expect.stringMatching(/^refs\/relay\/kept\//) })]);
  const back = path.join(folder(), 'back');
  restoreFrom(pass.err.join(''), back);
  expect(fs.readFileSync(path.join(back, 'work.rb'), 'utf-8')).toBe('work.rb\n');
});

test('the kept work survives git gc --prune=now, and the command the cut and --force name restores its files', () => {
  const pass = leftByAPass((worktree) => write(worktree, { 'a.rb': 'total = 99\n', 'new.rb': 'x\n' }));
  expect(main(['worktrees', 'acme/api#12'], pass.cwd)).toBe(1);
  expect(main(['worktrees', 'acme/api#12', '--force'], pass.cwd)).toBe(0);
  git(pass.checkout, 'gc', '-q', '--prune=now');
  const back = path.join(folder(), 'back');
  restoreFrom(pass.out.join(''), back);
  expect([fs.readFileSync(path.join(back, 'a.rb'), 'utf-8'), fs.readFileSync(path.join(back, 'new.rb'), 'utf-8')]).toEqual(['total = 99\n', 'x\n']);
  git(pass.checkout, 'update-ref', '-d', pass.kept()[0]!.ref);
  expect(() => restoreFrom(pass.out.join(''), path.join(folder(), 'gone'))).toThrow();
});

test('a pass abandoned before its cut does not hide the work of the pass before it from the next cut', () => {
  const pass = leftByAPass((worktree) => write(worktree, { 'a.rb': 'total = 99\n', 'new.rb': 'x\n' }));
  expect(main(['abandon', 'acme/api#12', 'not now'], pass.cwd)).toBe(0);
  expect(begin(pass.cwd, pass.checkout)).toBe(0);
  expect(main(['worktrees', 'acme/api#12'], pass.cwd)).toBe(1);
  expect(pass.err.join('')).toMatch(/holds an earlier pass's work beyond its base/);
  expect(main(['worktrees', 'acme/api#12', '--force'], pass.cwd)).toBe(0);
  const back = path.join(folder(), 'back');
  restoreFrom(pass.out.join(''), back);
  expect(fs.readFileSync(path.join(back, 'new.rb'), 'utf-8')).toBe('x\n');
});

test('a cut refused, then more work, then another pass keeps the later work', () => {
  const pass = leftByAPass((worktree) => write(worktree, { 'a.rb': 'total = 99\n' }));
  expect(main(['worktrees', 'acme/api#12'], pass.cwd)).toBe(1);
  write(pass.worktree, { 'later.rb': 'more\n' });
  expect(begin(pass.cwd, pass.checkout)).toBe(0);
  pass.out.length = 0;
  expect(main(['worktrees', 'acme/api#12', '--force'], pass.cwd)).toBe(0);
  const back = path.join(folder(), 'back');
  restoreFrom(pass.out.join(''), back);
  expect([fs.readFileSync(path.join(back, 'a.rb'), 'utf-8'), fs.readFileSync(path.join(back, 'later.rb'), 'utf-8')]).toEqual(['total = 99\n', 'more\n']);
});

test('an earlier pass\'s worktree holding nothing beyond its base is removed with nothing kept', () => {
  const pass = leftByAPass(() => {});
  expect(main(['worktrees', 'acme/api#12'], pass.cwd)).toBe(0);
  expect(pass.kept()).toEqual([]);
  expect(git(pass.worktree, 'symbolic-ref', '--short', 'HEAD')).toBe('relay/acme-api-12-2');
});

test('a repository name that is not one plain folder name is refused at start', () => {
  const err = captured();
  const { checkout } = remote();
  const cwd = folder();
  for (const name of ['..', '.', '../x', 'a/b', '-x']) {
    expect(main(['start', 'acme/api#12', '--kind', 'story', '--source', `${name}=${checkout}`], cwd), name).not.toBe(0);
  }
  expect(find(cwd, 'acme/api#12')).toBeNull();
  expect(err.join('')).toContain('a repository name');
});

test('a folder that is a worktree of another repository is never removed in place of this source\'s', () => {
  captured();
  const one = remote();
  const other = remote();
  const stranger = path.join(one.dir, 'stranger');
  git(other.checkout, 'worktree', 'add', '-q', '-b', 'elsewhere', stranger);
  expect(() => cut(one.checkout, 'run', `origin/${one.branch}`, stranger, true)).toThrow(/not a worktree of/);
  expect(fs.existsSync(stranger)).toBe(true);
});

test('a bare clone fetches the remote\'s branches into origin', () => {
  const { origin } = remote();
  git(origin, 'branch', 'epic');
  const clone = path.join(folder(), 'clones', 'api.git');
  ensureClone(origin, clone);
  expect(git(clone, 'rev-parse', 'origin/epic')).toBe(git(origin, 'rev-parse', 'epic'));

  git(origin, 'checkout', '-qb', 'later');
  const moved = commit(origin, 'later.txt');
  ensureClone(origin, clone);
  expect(git(clone, 'rev-parse', 'origin/later')).toBe(moved);
});

test('a clone made beside a checkout does not depend on it afterwards', () => {
  const { dir, origin, checkout, branch } = remote();
  const clone = path.join(dir, 'clones', 'api.git');
  ensureClone(origin, clone, checkout);
  const tip = git(clone, 'rev-parse', `origin/${branch}`);
  fs.rmSync(checkout, { recursive: true, force: true });
  expect(git(clone, 'fsck', '--connectivity-only')).not.toMatch(/error|missing/);
  expect(git(clone, 'cat-file', '-t', tip)).toBe('commit');
  expect(fs.existsSync(path.join(clone, 'objects', 'info', 'alternates'))).toBe(false);
});
