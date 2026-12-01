// Publishing a run: each worktree's branch pushed to its origin, and one pull
// request opened per repository. It is the only way a run's work leaves the
// machine: the guard refuses a raw push or pull request from the session while
// a run is open, so the order the record keeps cannot be skipped by a command
// spelled some other way.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { GitFailure, git, head } from './git.mts';
import { Refused, publicationOf, publishRefusal, pushRefusal } from './lifecycle.mts';
import type { RunRecord } from './record.mts';
import { view } from './view.mts';

/** Runs `gh` in a folder and returns what it printed. */
export type Gh = (args: string[], cwd: string) => string;

export const gh: Gh = (args, cwd) => {
  try {
    return execFileSync('gh', args, { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (error: any) {
    throw new Refused(`gh ${args.slice(0, 2).join(' ')} in ${cwd}: ${String(error.stderr ?? '').trim() || error.message}`);
  }
};

export interface Publishing {
  title: string;
  /** Per repository of the run, the file that holds its pull request's body. */
  bodies: Record<string, string>;
}

export interface Published { repo: string; branch: string; url: string; opened: boolean; draft?: boolean }

function branchOf(worktree: string): string | null {
  try {
    return git(worktree, ['symbolic-ref', '--short', '-q', 'HEAD']) || null;
  } catch (error) {
    if (error instanceof GitFailure) return null;
    throw error;
  }
}

/**
 * Push every worktree's branch, then open each repository's pull request, or find the one already open for its
 * branch. Refused, with nothing pushed, while the gate or a check before publish says no; opened as a draft while the
 * gate is red with no fix round left for it.
 */
export function publish(record: RunRecord, publishing: Publishing, run: Gh = gh): Published[] {
  const v = view(record);
  if (v.ended) throw new Refused(`${record.key} is ${v.ended}`);
  const missing = v.repos.filter((r) => !publishing.bodies[r.name] || !fs.existsSync(publishing.bodies[r.name]!)).map((r) => r.name);
  if (missing.length) throw new Refused(`no pull request body for ${missing.join(', ')}: pass <repo>=<body file> for each repository of the run`);
  if (!publishing.title.trim()) throw new Refused('a pull request needs its title: --title "<Conventional Commit title>"');

  const heads = Object.fromEntries(v.repos.map((r) => [r.name, head(r.worktree)]));
  const draft = publicationOf(record, heads).publish === 'draft';
  const push = pushRefusal(record, heads);
  if (push) throw new Refused(`${record.key} may not be pushed yet: ${push}`);
  const open = publishRefusal(record);
  if (open) throw new Refused(`${record.key}'s pull requests may not be opened yet: ${open}`);
  const branches = Object.fromEntries(v.repos.map((r) => [r.name, branchOf(r.worktree)]));
  const detached = v.repos.filter((r) => !branches[r.name]).map((r) => r.name);
  if (detached.length) throw new Refused(`on no branch: ${detached.join(', ')}; a worktree of a run is on the branch it was cut with`);

  for (const repo of v.repos) git(repo.worktree, ['push', '--set-upstream', 'origin', `HEAD:refs/heads/${branches[repo.name]}`]);

  return v.repos.map((repo) => {
    const branch = branches[repo.name]!;
    const found = run(['pr', 'list', '--head', branch, '--state', 'open', '--json', 'url', '--jq', '.[0].url'], repo.worktree);
    const url = found || run(['pr', 'create', '--head', branch, '--title', publishing.title, '--body-file', publishing.bodies[repo.name]!, ...(draft ? ['--draft'] : [])], repo.worktree);
    record.append('published', { repo: repo.name, branch, url, head: heads[repo.name], ...(draft ? { draft } : {}) });
    return { repo: repo.name, branch, url, opened: !found, ...(draft ? { draft } : {}) };
  });
}
