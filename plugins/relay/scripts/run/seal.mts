// The seal: before a gate round, everything a leg left uncommitted is
// committed, and each worktree's content is recorded by its tree. Whether a
// round moved anything is then a fact of git, never an agent's account: an
// empty commit moves HEAD and leaves the tree where it was.
//
// A new file that nothing in the run names is left out of the commit and
// reported: an agent's scratch file should not ride into a pull request.
import { git } from './git.mts';
import type { Event, RunRecord } from './record.mts';

export interface Seal { trees: Record<string, string>; heads: Record<string, string>; moved: string[]; swept: string[]; left: string[] }

export const tree = (worktree: string, commit: string) => git(worktree, ['rev-parse', `${commit}^{tree}`]);

/** Everything the pass's agents and its plan have said, where a file an agent made on purpose is named. */
const said = (record: RunRecord) => JSON.stringify(record.pass().filter((e) => e.event === 'answer' || e.event === 'plan'));

export function seal(record: RunRecord): Seal {
  const previous: Event | undefined = record.last('seal');
  const names = said(record);
  const result: Seal = { trees: {}, heads: {}, moved: [], swept: [], left: [] };
  for (const repo of record.repos()) {
    const status = git(repo.worktree, ['status', '--porcelain', '--untracked-files=all', '-z']).split('\0').filter(Boolean);
    const untracked = status.filter((entry) => entry.startsWith('?? ')).map((entry) => entry.slice(3));
    const named = untracked.filter((file) => names.includes(file));
    result.left.push(...untracked.filter((file) => !named.includes(file)).map((file) => `${repo.name}/${file}`));
    git(repo.worktree, ['add', '-u']);
    if (named.length) git(repo.worktree, ['add', '--', ...named]);
    if (git(repo.worktree, ['diff', '--cached', '--name-only'])) {
      git(repo.worktree, ['commit', '-q', '-m', `chore: seal what the ${record.key} run left uncommitted`]);
      result.swept.push(repo.name);
    }
    result.heads[repo.name] = git(repo.worktree, ['rev-parse', 'HEAD']);
    result.trees[repo.name] = tree(repo.worktree, 'HEAD');
    const before = previous?.trees?.[repo.name] ?? tree(repo.worktree, repo.base);
    if (before !== result.trees[repo.name]) result.moved.push(repo.name);
  }
  record.append('seal', { ...result });
  return result;
}
