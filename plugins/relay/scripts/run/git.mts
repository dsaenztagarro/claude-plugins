// Git, called one way: in a named worktree, with its failure kept in git's
// own words for the refusal that quotes it.
import { execFileSync } from 'node:child_process';

export class GitFailure extends Error {}

export function git(worktree: string, args: string[]): string {
  try {
    return execFileSync('git', ['-C', worktree, ...args], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).replace(/\n$/, '');
  } catch (error: any) {
    throw new GitFailure(`git ${args[0]} in ${worktree}: ${String(error.stderr ?? '').trim() || error.message}`);
  }
}

export const head = (worktree: string) => git(worktree, ['rev-parse', 'HEAD']);

/** The one push of a run's work: HEAD to the branch of the same name at origin, which becomes its upstream. */
export const push = (worktree: string, branch: string) => git(worktree, ['push', '--set-upstream', 'origin', `HEAD:refs/heads/${branch}`]);

/**
 * A given commit pushed to a branch of origin: a plain fast-forward, which the remote refuses for a branch that has
 * moved. It sets no upstream, never forces, and works from a bare clone, where a worktree's commits already are.
 */
export const pushTo = (repo: string, commit: string, branch: string) => git(repo, ['push', 'origin', `${commit}:refs/heads/${branch}`]);

/** The commit a branch of origin is at now, asked of the remote itself, or null when it has no such branch. */
export function remoteTip(repo: string, branch: string): string | null {
  const [line] = git(repo, ['ls-remote', 'origin', `refs/heads/${branch}`]).split('\n');
  return line ? line.split(/\s+/)[0]! : null;
}

/** The commit a ref names in a repository. */
export const revParse = (repo: string, ref: string) => git(repo, ['rev-parse', '--verify', `${ref}^{commit}`]);

/** Make a fetch in a bare clone move origin's branches into `origin/*`, as it does in a checkout. */
export const trackOrigin = (repo: string) => git(repo, ['config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*']);

export const fetch =(repo: string) => git(repo, ['fetch', 'origin']);

/** The branch origin's HEAD names, which is its default branch, read the same way on a checkout and a bare clone. */
export function defaultBranch(repo: string): string {
  const named = /^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(git(repo, ['ls-remote', '--symref', 'origin', 'HEAD']));
  if (!named) throw new GitFailure(`origin of ${repo} names no default branch`);
  return named[1]!;
}
