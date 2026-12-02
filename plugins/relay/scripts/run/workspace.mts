// Where a repository's source is, and the life of a worktree cut from it. A
// source is a checkout, or a bare clone this seam makes; either way a worktree
// is cut from it the same way, and this module alone spells the git worktree
// commands, so the build's checkouts and any other source share one set of
// rules for what an earlier pass left behind.
import fs from 'node:fs';
import path from 'node:path';
import { GitFailure, fetch, git, trackOrigin } from './git.mts';
import { Refused } from './lifecycle.mts';

/**
 * A bare clone of `url` at `dest`, with a refspec that makes a fetch move `origin/*`, and fetched. With a checkout
 * to borrow objects from the clone is quick to make, and is dissociated from it so deleting the checkout breaks
 * nothing. A clone already at `dest` is only fetched.
 */
export function ensureClone(url: string, dest: string, checkout?: string): string {
  if (!fs.existsSync(path.join(dest, 'HEAD'))) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    git(path.dirname(dest), ['clone', '--bare', ...(checkout ? ['--reference', checkout, '--dissociate'] : []), url, dest]);
  }
  trackOrigin(dest);
  fetch(dest);
  return dest;
}

export interface Cut { head: string; adopted: boolean }

/** The branch a worktree is on, or null when it is on none. */
function branchAt(worktree: string): string | null {
  try {
    return git(worktree, ['symbolic-ref', '--short', '-q', 'HEAD']) || null;
  } catch (error) {
    if (error instanceof GitFailure) return null;
    throw error;
  }
}

/** The source a worktree belongs to: its common git folder. */
const sourceOf = (worktree: string) => path.resolve(worktree, git(worktree, ['rev-parse', '--git-common-dir']));

/** Take a worktree away, with the branch it was on left where it is. */
export function remove(dest: string, force = false): void {
  git(sourceOf(dest), ['worktree', 'remove', ...(force ? ['--force'] : []), path.resolve(dest)]);
}

/**
 * Cut `branch` from `base` into `dest`. A worktree already there is either this pass's, on `branch`, left by a
 * session that died after cutting it, and is adopted as it stands; or an earlier pass's, whose commits stay on its
 * own branch, so the folder alone goes. One holding uncommitted changes is refused with its status unless `force`.
 */
export function cut(source: string, branch: string, base: string, dest: string, force = false): Cut {
  if (fs.existsSync(dest)) {
    if (branchAt(dest) === branch) return { head: git(dest, ['rev-parse', 'HEAD']), adopted: true };
    const status = git(dest, ['status', '--porcelain', '--untracked-files=all']);
    if (status && !force) {
      throw new Refused(`${dest} holds uncommitted changes of an earlier pass:\n${status}\n`
        + 'Show them to the developer; only on their word, run `worktrees` again with --force, which discards them.');
    }
    if (fs.realpathSync(sourceOf(dest)) !== fs.realpathSync(sourceOf(source))) {
      throw new Refused(`${dest} is not a worktree of ${source}, and is left where it is`);
    }
    remove(dest, true);
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  git(source, ['worktree', 'add', '-b', branch, dest, base]);
  return { head: git(dest, ['rev-parse', 'HEAD']), adopted: false };
}

/** A detached worktree of `commit` at `dest`, replacing what a killed round left there. */
export function cutDetached(source: string, dest: string, commit: string): void {
  if (fs.existsSync(dest)) {
    fs.rmSync(dest, { recursive: true, force: true });
    git(source, ['worktree', 'prune']);
  }
  git(source, ['worktree', 'add', '--detach', '-f', dest, commit]);
}
