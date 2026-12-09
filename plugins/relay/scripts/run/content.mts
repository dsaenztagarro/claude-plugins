// What a worktree holds: its content id, the tree git gives everything in it
// as it stands, committed or not, minus what it ignores. A run is known by
// its content, never by the commits its agents made: an agent that commits,
// amends, resets or merges another branch in moves the content only as far
// as it moved the files.
//
// The id is taken over a copy of the worktree's index, so the worktree's own
// index, and what an agent staged in it, is never touched. This module alone
// spells the git commands that take it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.mts';
import type { Repo } from './record.mts';

/** The content id of a worktree: the tree of every file in it, committed or not. */
export function contentOf(worktree: string): string {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-index-'));
  try {
    const index = git(worktree, ['rev-parse', '--path-format=absolute', '--git-path', 'index']);
    const env = { ...process.env, GIT_INDEX_FILE: path.join(scratch, 'index') };
    if (fs.existsSync(index)) {
      fs.copyFileSync(index, env.GIT_INDEX_FILE);
      // Git trusts a cached entry only when the file is older than the index. A copy is newer than its original, so
      // it gets the original's time, floored: a file edited in that second is hashed again.
      const written = Math.floor(fs.statSync(index).mtimeMs / 1000);
      fs.utimesSync(env.GIT_INDEX_FILE, written, written);
    }
    git(worktree, ['add', '-A'], env);
    return git(worktree, ['write-tree'], env);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/** Each repository's content id, by its name. */
export const contents = (repos: readonly Repo[]): Record<string, string> =>
  Object.fromEntries(repos.map((repo) => [repo.name, contentOf(repo.worktree)]));

/** The content id of a commit: its tree, comparable with a worktree's. */
export const contentAt = (worktree: string, commit: string): string => git(worktree, ['rev-parse', `${commit}^{tree}`]);

/** The change from the recorded base to a content, tree to tree, as a patch or only its files' names. */
export const diffOf = (worktree: string, base: string, content: string, nameOnly = false): string =>
  git(worktree, ['diff', ...(nameOnly ? ['--name-only'] : []), base, content]);

/** The files that differ between the recorded base and a content. */
export const changedFiles = (worktree: string, base: string, content: string): string[] =>
  diffOf(worktree, base, content, true).split('\n').filter(Boolean);
