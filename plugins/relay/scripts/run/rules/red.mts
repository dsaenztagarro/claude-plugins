// What is red on the change, and so a fix round's to fix, and what is the
// environment's:
//
//   no contract at the base        the environment's: a change cannot edit its own gate
//   a step red on the base too     the environment's: no change can fix it
//   any other red step             a problem of the change
//
// The gate classifies each repository's red with it, and every reader asks
// it whether a round is red on the change.

/** Where a gate round keeps a red step: the change's problems, or the environment's. */
export type Side = 'problems' | 'environment';

/** Where a repository's red goes. `onBase` runs the red steps again on the base, so it is asked only when a contract
 *  was read. */
export function sideOf(red: { contract: false } | { contract: true; onBase: () => boolean }): Side {
  if (!red.contract) return 'environment';
  return red.onBase() ? 'environment' : 'problems';
}

/** Whether a round is red by a step of the change's own: one a fixer can mend. */
export const redOnChange = (round: { problems: readonly unknown[] } | null | undefined): boolean => Boolean(round?.problems.length);
