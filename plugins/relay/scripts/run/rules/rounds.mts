// When a loop gets another fix round:
//
//   the gate   a step is red on the change, not only on the base
//   a node     a blocking finding the verifier upheld is still open
//
// and, for both, rounds are left and the last round neither changed nothing
// nor fixed none. A round no recheck answered has not shown it fixed none.
// The record and the workflow both pass it facts, never conclusions, and it is
// the only place a run's rounds are compared with its cap. The workflow is
// bundled from it, so it imports nothing.

/** How a loop's last fix round ended. `moved`: whether the gate after it found any worktree's content moved. `progress`:
 *  whether its recheck answered a fix. Null is not known: no round yet, or a round cut short before the fact was taken. */
export interface LastRound { moved: boolean | null; progress: boolean | null }

/** A loop's rounds as they stand: how many it spent, and how the last one ended. */
export interface RoundFacts extends LastRound { spent: number }

export const NO_ROUND: LastRound = { moved: null, progress: null };

/** The loop whose rounds fix a red gate. */
export const GATE_LOOP = 'verify';

/** Every loop's last round once the gate after `loop`'s round found whether it moved the worktrees. "Moved" is the
 *  worktrees', not the loop's: another loop's round that moved them gives the gate new code, so the gate loop's "changed
 *  nothing" no longer stands. */
export function afterMoved(last: Record<string, LastRound>, loop: string, moved: boolean | null): Record<string, LastRound> {
  const next = { ...last, [loop]: { ...(last[loop] ?? NO_ROUND), moved } };
  if (moved && loop !== GATE_LOOP && last[GATE_LOOP]?.moved === false) next[GATE_LOOP] = { ...last[GATE_LOOP], moved: null };
  return next;
}

/** Whether a loop that spent `spent` rounds has one left of the run's `cap`. */
export const roundsLeft = (spent: number, cap: number): boolean => spent < cap;

/** Whether a proof the prover itself moved `moved` times may be asked again: while it moved the content no more times than the run has rounds. */
export const proofMayRepeat = (moved: number, cap: number): boolean => moved <= cap;

/** How many of the run's `cap` rounds a loop that spent `spent` has left. */
export const roundsLeftOf = (spent: number, cap: number): number => Math.max(0, cap - spent);

/** Whether the loop can have a further round at all: rounds are left, and its last round neither changed nothing nor fixed
 *  none. */
export const mayContinue = (facts: RoundFacts, cap: number): boolean =>
  roundsLeft(facts.spent, cap) && facts.moved !== false && facts.progress !== false;

/** Whether the gate gets a fix round: a step is red on the change, not only on the base, and the loop may continue. */
export const gateMayFix = (redOnChange: boolean, facts: RoundFacts, cap: number): boolean => redOnChange && mayContinue(facts, cap);

/** Whether a node gets a fix round: a blocking finding the verifier upheld is open, and the loop may continue. */
export const nodeMayFix = (open: boolean, facts: RoundFacts, cap: number): boolean => open && mayContinue(facts, cap);

/** Whether a round showed progress: its content moved and its recheck answered a fix. A round that changed nothing showed
 *  none; one no recheck answered, cut short or never rechecked, has not shown otherwise, so it is null. `answered` is
 *  whether any recheck of the round answered. */
export function progressOf(round: { moved: boolean | null; answered: boolean; fixed: boolean }): boolean | null {
  if (round.moved === false) return false;
  if (!round.answered) return null;
  return round.fixed;
}

/** Why a loop with something still open stopped: its rounds spent, or its last round showed no progress. Null when
 *  nothing is open or it may go on. */
export function stopOf(open: boolean, facts: RoundFacts, cap: number): 'limit' | 'no-progress' | null {
  if (!open) return null;
  if (!roundsLeft(facts.spent, cap)) return 'limit';
  return mayContinue(facts, cap) ? null : 'no-progress';
}
