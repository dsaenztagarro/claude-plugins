// The forge, written to: finding a branch's open pull request, opening one,
// updating its description and draft state, merging an epic's and reading
// one back. This module alone spells the `gh pr`
// commands that change what a forge holds, so every caller opens and merges a
// pull request the same way.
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

/** The url of the open pull request from `branch` of this repository into `base`, or an empty string: a fork's pull request from a branch of the same name is not it. */
export function findEpicPull(run: Gh, cwd: string, branch: string, base: string): string {
  const raw = run(['pr', 'list', '--head', branch, '--state', 'open', '--json', 'url,baseRefName,isCrossRepository'], cwd);
  const rows: { url: string; baseRefName: string; isCrossRepository: boolean }[] = raw ? JSON.parse(raw) : [];
  return rows.find((r) => !r.isCrossRepository && r.baseRefName === base)?.url ?? '';
}

/** The head the reviewer approved, merged with a merge commit: never `--admin`, `--auto`, `--squash` or `--rebase`, and `--match-head-commit` refuses a head that moved. */
export const mergeApproved = (run: Gh, cwd: string, url: string, head: string): string =>
  run(['pr', 'merge', url, '--merge', '--match-head-commit', head], cwd);

/** A pull request as the forge reports it now. */
export interface Pull { state: 'OPEN' | 'MERGED' | 'CLOSED'; head: string; clean: boolean; checksGreen: boolean; base: string; crossRepository: boolean }

const PASSED = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);

/** A pull request read back from the forge: whether it merged, its head, whether it is clean and its checks green. */
export function pullState(run: Gh, cwd: string, url: string): Pull {
  const raw = JSON.parse(run(['pr', 'view', url, '--json', 'state,headRefOid,mergeStateStatus,statusCheckRollup,baseRefName,isCrossRepository'], cwd));
  const checks: { status?: string; conclusion?: string; state?: string }[] = raw.statusCheckRollup ?? [];
  const green = (c: (typeof checks)[number]) => (c.state !== undefined ? c.state === 'SUCCESS' : c.status === 'COMPLETED' && PASSED.has(c.conclusion ?? ''));
  return { state: raw.state, head: raw.headRefOid, clean: raw.mergeStateStatus === 'CLEAN', checksGreen: checks.every(green), base: raw.baseRefName, crossRepository: raw.isCrossRepository === true };
}

export interface Opening { branch: string; title: string; bodyFile: string; base?: string; draft?: boolean }

/** An open pull request's description replaced with the file's. */
export const describe = (run: Gh, cwd: string, url: string, bodyFile: string): string => run(['pr', 'edit', url, '--body-file', bodyFile], cwd);

/** Whether the forge holds a pull request as a draft. */
export const isDraft = (run: Gh, cwd: string, url: string): boolean => run(['pr', 'view', url, '--json', 'isDraft', '--jq', '.isDraft'], cwd) === 'true';

/** A pull request made a draft, or ready for review. */
export const setDraft = (run: Gh, cwd: string, url: string, draft: boolean): string => run(['pr', 'ready', url, ...(draft ? ['--undo'] : [])], cwd);

/** Open a pull request from `opening.branch` and return its url. */
export const open = (run: Gh, cwd: string, opening: Opening): string =>
  run(['pr', 'create', '--head', opening.branch, '--title', opening.title, '--body-file', opening.bodyFile, ...(opening.base ? ['--base', opening.base] : []), ...(opening.draft ? ['--draft'] : [])], cwd);
