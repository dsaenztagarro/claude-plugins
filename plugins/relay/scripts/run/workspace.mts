// Where a repository's source is, and the life of a worktree cut from it. A
// source is a checkout, or a bare clone this seam makes; either way a worktree
// is cut from it the same way, and this module alone spells the git worktree
// commands, so the build's checkouts and any other source share one set of
// rules for what an earlier pass left behind.
import fs from 'node:fs';
import path from 'node:path';
import { contentOf } from './content.mts';
import { GitFailure, fetch, git, trackOrigin } from './git.mts';
import { Refused } from './lifecycle.mts';
import { shellWord } from './model.mts';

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

/** Work an earlier pass left beyond its base, kept under a ref of relay's own. */
export interface Kept { ref: string; commit: string; content: string }

/** What an earlier pass's publish wrote in a repository: commits that are its own, which hold nothing to keep. */
export interface Written { commit: string; content: string }

/**
 * Keep whatever an earlier pass's worktree at `dest` holds beyond the latest `base` any pass recorded for it and the
 * commits publish wrote there, uncommitted, committed on its branch or on a detached HEAD alike, before a cut removes
 * it: a commit of its content over the base, made without hooks since it is no publish, under a ref below `refs`
 * named by that commit, so git never prunes it and a later keep never overwrites an earlier one; work already kept
 * under a ref still there is answered with it. With no base recorded, anything the worktree holds is work, kept over
 * its HEAD. Null when the worktree is this pass's, another repository's, or holds nothing beyond its base.
 */
export function keepWork(source: string, dest: string, branch: string, base: string | null, wrote: Written[], kept: Kept[], refs: string, message: string): Kept | null {
  if (!fs.existsSync(dest) || branchAt(dest) === branch) return null;
  if (fs.realpathSync(sourceOf(dest)) !== fs.realpathSync(sourceOf(source))) return null;
  const content = contentOf(dest);
  const head = git(dest, ['rev-parse', 'HEAD']);
  if (base !== null) {
    const contents = [git(dest, ['rev-parse', `${base}^{tree}`]), ...wrote.map((w) => w.content)];
    if (contents.includes(content) && [base, ...wrote.map((w) => w.commit)].includes(head)) return null;
  }
  const already = kept.findLast((k) => k.content === content && refHolds(dest, k.ref, k.commit));
  if (already) return already;
  const commit = git(dest, ['commit-tree', content, '-p', base ?? head, '-m', message]);
  const ref = `${refs}/${commit}`;
  git(dest, ['update-ref', ref, commit]);
  return { ref, commit, content };
}

/** Whether a ref is still at the commit it was given. */
function refHolds(dest: string, ref: string, commit: string): boolean {
  try {
    return git(dest, ['rev-parse', '--verify', '-q', ref]) === commit;
  } catch (error) {
    if (error instanceof GitFailure) return false;
    throw error;
  }
}

/** The one command that restores kept work's files, into a new folder of the person's choosing; it fails when the ref is gone. */
export const restoreCommand = (source: string, ref: string) => `git -C ${shellWord(source)} worktree add --detach <folder> ${ref}`;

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
 * session that died after cutting it, and is adopted as it stands; or an earlier pass's. Work that pass left beyond its
 * base, which the caller kept as `kept`, refuses the cut unless `force`, and both name the command that restores it;
 * the folder then goes.
 */
export function cut(source: string, branch: string, base: string, dest: string, force = false, kept: Kept | null = null): Cut {
  if (fs.existsSync(dest)) {
    if (branchAt(dest) === branch) return { head: git(dest, ['rev-parse', 'HEAD']), adopted: true };
    if (kept && !force) {
      throw new Refused(`${dest} holds an earlier pass's work beyond its base:\n${git(dest, ['status', '--porcelain', '--untracked-files=all']) || `commits up to ${git(dest, ['rev-parse', 'HEAD'])}`}\n`
        + `It is kept under ${kept.ref}: \`${restoreCommand(source, kept.ref)}\` restores its files into a new folder you choose. `
        + 'Show it to the developer; only on their word, run `worktrees` again with --force, which removes the worktree.');
    }
    if (fs.realpathSync(sourceOf(dest)) !== fs.realpathSync(sourceOf(source))) {
      throw new Refused(`${dest} is not a worktree of ${source}, and is left where it is: a person moves or removes that folder, then \`worktrees\` runs again`);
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
