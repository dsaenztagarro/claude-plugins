// The forge, written to: finding a branch's open pull request and opening one.
// This module alone spells the `gh pr` commands that change what a forge
// holds, so every caller opens a pull request the same way.
import { execFileSync } from 'node:child_process';
import { Refused } from './lifecycle.mts';

/** Runs `gh` in a folder and returns what it printed. */
export type Gh = (args: string[], cwd: string) => string;

export const gh: Gh = (args, cwd) => {
  try {
    return execFileSync('gh', args, { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (error: any) {
    throw new Refused(`gh ${args.slice(0, 2).join(' ')} in ${cwd}: ${String(error.stderr ?? '').trim() || error.message}`);
  }
};

/** The url of the open pull request from `branch`, or an empty string. */
export const findOpen = (run: Gh, cwd: string, branch: string): string =>
  run(['pr', 'list', '--head', branch, '--state', 'open', '--json', 'url', '--jq', '.[0].url'], cwd);

export interface Opening { branch: string; title: string; bodyFile: string; base?: string; draft?: boolean }

/** Open a pull request from `opening.branch` and return its url. */
export const open = (run: Gh, cwd: string, opening: Opening): string =>
  run(['pr', 'create', '--head', opening.branch, '--title', opening.title, '--body-file', opening.bodyFile, ...(opening.base ? ['--base', opening.base] : []), ...(opening.draft ? ['--draft'] : [])], cwd);
