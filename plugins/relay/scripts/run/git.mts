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
