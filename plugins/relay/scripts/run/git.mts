// Git, called one way: in a named worktree, with its failure kept in git's
// own words for the refusal that quotes it.
import { execFileSync } from 'node:child_process';

export class GitFailure extends Error {}

/** The command's verb, past the `-c` settings given before it. */
const verbOf = (args: string[]) => args.find((arg, i) => !arg.startsWith('-') && args[i - 1] !== '-c') ?? args[0];

export function git(worktree: string, args: string[], env: NodeJS.ProcessEnv = process.env): string {
  try {
    return execFileSync('git', ['-C', worktree, ...args], { encoding: 'utf-8', env, stdio: ['ignore', 'pipe', 'pipe'] }).replace(/\n$/, '');
  } catch (error: any) {
    const said = [String(error.stderr ?? '').trim(), String(error.stdout ?? '').trim()].filter(Boolean).join('\n');
    throw new GitFailure(`git ${verbOf(args)} in ${worktree}: ${said || error.message}`);
  }
}

export const head = (worktree: string) => git(worktree, ['rev-parse', 'HEAD']);

/** The parents of a commit. */
export const parentsOf = (worktree: string, commit: string): string[] => git(worktree, ['rev-list', '--parents', '-n', '1', commit]).split(' ').slice(1);

/** Where a worktree's origin fetches from and pushes to, as git expands them. */
export interface Origin { fetch: string; push: string }

export const originOf = (worktree: string): Origin => ({
  fetch: git(worktree, ['remote', 'get-url', 'origin']),
  push: git(worktree, ['remote', 'get-url', '--push', 'origin']),
});

/** The folder whose hooks git runs in a worktree, absolute. */
export const hooksOf = (worktree: string): string => git(worktree, ['rev-parse', '--path-format=absolute', '--git-path', 'hooks']);

/**
 * The one commit of a run's work: the branch moved to `base`, its index set to `content`, and one commit of it made
 * with `message`, under the hooks in `hooks`. The commit the branch was at is returned, for a caller that takes the
 * commit back when a hook refuses it.
 */
export function commitOver(worktree: string, base: string, content: string, message: string, hooks: string): string {
  const was = git(worktree, ['rev-parse', 'HEAD']);
  git(worktree, ['reset', '-q', '--soft', base]);
  git(worktree, ['read-tree', content]);
  try {
    git(worktree, ['-c', `core.hooksPath=${hooks}`, 'commit', '-q', '-m', message]);
  } catch (error) {
    git(worktree, ['reset', '-q', '--soft', was]);
    throw error;
  }
  return was;
}

/** The branch a worktree is on taken back to a commit, with its files and its index left as they are. */
export const moveBranch = (worktree: string, commit: string) => git(worktree, ['reset', '-q', '--soft', commit]);

/**
 * The one push of a run's work: HEAD to the branch of the same name at origin, which becomes its upstream, under the
 * hooks in `hooks`. It replaces the branch only while origin still has it at `leased`, the commit the run last pushed
 * there, or does not have it when `leased` is null.
 */
export const push = (worktree: string, branch: string, hooks: string, leased: string | null) =>
  git(worktree, ['-c', `core.hooksPath=${hooks}`, 'push', `--force-with-lease=refs/heads/${branch}:${leased ?? ''}`, '--set-upstream', 'origin', `HEAD:refs/heads/${branch}`]);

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
